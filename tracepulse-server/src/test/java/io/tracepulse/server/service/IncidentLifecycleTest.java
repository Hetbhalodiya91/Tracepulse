package io.tracepulse.server.service;

import com.sun.net.httpserver.HttpServer;
import io.tracepulse.core.model.ClusterMode;
import io.tracepulse.core.model.DatabaseHealth;
import io.tracepulse.core.model.DatabaseHealth.Finding;
import io.tracepulse.core.scaling.ConnectionBudget;
import io.tracepulse.server.domain.ClusterEntity;
import io.tracepulse.server.repository.ClusterRepository;
import io.tracepulse.server.repository.NotificationChannelRepository;
import io.tracepulse.server.security.AuthenticatedUser;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.core.io.ClassPathResource;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.datasource.DataSourceTransactionManager;
import org.springframework.jdbc.datasource.DriverManagerDataSource;
import org.springframework.jdbc.datasource.init.ResourceDatabasePopulator;
import org.springframework.mail.SimpleMailMessage;
import org.springframework.mail.javamail.JavaMailSender;
import org.springframework.transaction.support.TransactionTemplate;
import org.springframework.web.server.ResponseStatusException;

import java.net.InetSocketAddress;
import java.time.Instant;
import java.util.*;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.Executors;

import static io.tracepulse.core.model.DatabaseHealth.Status.*;
import static org.assertj.core.api.Assertions.*;
import static org.mockito.Mockito.*;

class IncidentLifecycleTest {
    private final ClusterRepository repo = mock(ClusterRepository.class);
    private final ClusterEntity cluster = mock(ClusterEntity.class);
    private final NotificationService alerts = mock(NotificationService.class);
    private final AuthenticatedUser user = new AuthenticatedUser("u","owner@example.test","Owner","org","ADMIN");
    private final Finding slow = new Finding("DB-002","Slow query","Review");
    private final Finding lock = new Finding("DB-003","Lock","Review");
    private JdbcTemplate db;
    private TransactionTemplate tx;
    private DatabaseIncidents incidents;

    @BeforeEach
    void setup() throws Exception {
        var source = new DriverManagerDataSource("jdbc:h2:mem:" + UUID.randomUUID() +
                ";MODE=PostgreSQL;DB_CLOSE_DELAY=-1;LOCK_TIMEOUT=20000");
        db = new JdbcTemplate(source);
        tx = new TransactionTemplate(new DataSourceTransactionManager(source));
        db.execute("create table clusters(id varchar(36) primary key, organization_id varchar(36))");
        db.execute("insert into clusters values ('a','org'),('b','other')");
        String migration = new ClassPathResource("db/migration/V2__scaling_and_incidents.sql")
                .getContentAsString(java.nio.charset.StandardCharsets.UTF_8);
        int start = migration.indexOf("CREATE TABLE database_incidents");
        db.execute(migration.substring(start,migration.indexOf(';',start)));
        new ResourceDatabasePopulator(new ClassPathResource("db/migration/V4__incident_deliveries.sql")).execute(source);
        new ResourceDatabasePopulator(new ClassPathResource("db/migration/V13__database_targets.sql")).execute(source);
        when(cluster.getId()).thenReturn("a");
        when(cluster.getOrganizationId()).thenReturn("org");
        when(cluster.getName()).thenReturn("qa");
        when(cluster.getMode()).thenReturn(ClusterMode.AGENT);
        when(repo.findByIdAndOrganizationId("a","org")).thenReturn(Optional.of(cluster));
        when(repo.findAllById(List.of("a"))).thenReturn(List.of(cluster));
        incidents = new DatabaseIncidents(db,tx,repo,alerts,"","","","",5,0,"http://localhost:9090","");
    }

    private void report(DatabaseHealth health) {
        tx.executeWithoutResult(t -> incidents.acceptHealth("a",health));
    }

    private void report(Finding... findings) {
        report(new DatabaseHealth(findings.length==0 ? HEALTHY : DEGRADED, Instant.now(),
                new ConnectionBudget(80,5,false),List.of(findings),List.of()));
    }

    private DatabaseIncidents.Incident only() {
        var rows = incidents.list("org");
        assertThat(rows).hasSize(1);
        return rows.getFirst();
    }

    @Test
    void namedTargetsKeepIncidentsSeparateAndResolveOnlyTheirOwnRules() {
        var degraded = new DatabaseHealth(DEGRADED, Instant.now(), new ConnectionBudget(80, 5, false), List.of(slow), List.of());
        var healthy = new DatabaseHealth(HEALTHY, Instant.now(), new ConnectionBudget(80, 5, false), List.of(), List.of());
        report(degraded);
        tx.executeWithoutResult(t -> incidents.acceptTargetHealth("a", "tickets", degraded));
        tx.executeWithoutResult(t -> incidents.acceptTargetHealth("a", "attendees", degraded));
        assertThat(incidents.list("org")).extracting(DatabaseIncidents.Incident::databaseTarget)
                .containsExactlyInAnyOrder("default", "tickets", "attendees");
        tx.executeWithoutResult(t -> incidents.acceptTargetHealth("a", "tickets", healthy));
        var records = incidents.list("org");
        assertThat(records.stream().filter(row -> row.databaseTarget().equals("tickets")).findFirst().orElseThrow().resolvedAt()).isNotNull();
        assertThat(records.stream().filter(row -> !row.databaseTarget().equals("tickets")))
                .allMatch(row -> row.resolvedAt() == null);
    }

    @Test
    void namedTargetHealthIsOrganizationScopedAndUnavailableBudgetFailsClosed() {
        var props = new DatabaseTargetProperties();
        var target = new DatabaseTargetProperties.Target();
        target.setClusterId("a"); target.setNamespace("demo"); target.setWorkload("tickets");
        target.setUrl("jdbc:postgresql://127.0.0.1:1/demo"); target.setUser("monitor"); target.setConnectionsPerPod(5);
        props.setTargets(Map.of("tickets", target));
        incidents.configureTargets(props);
        assertThat(incidents.targetHealth("org", "a")).singleElement().satisfies(status -> {
            assertThat(status.name()).isEqualTo("tickets");
            assertThat(status.health().status()).isEqualTo(WAITING);
        });
        assertThatThrownBy(() -> incidents.targetHealth("other", "a")).isInstanceOf(ResponseStatusException.class);
        assertThat(incidents.health("org", "a").status()).isEqualTo(WAITING);
        incidents.acceptTargetHealth("a", "tickets", DatabaseHealth.unmeasured(DatabaseHealth.Status.UNREACHABLE));
        // Missing timestamps must never be treated as fresh health.
        assertThat(incidents.health("org", "a").status()).isEqualTo(WAITING);
        assertThat(incidents.cap("a", "demo", "tickets", 2, 2, 5)).isEqualTo(2);
        assertThat(incidents.cap("a", "demo", "unbound", 2, 2, 0)).isNull();
    }

    @Test
    void duplicatesAckRecoveryAndRecurrence() {
        report();
        assertThat(incidents.list("org")).isEmpty();
        report(slow,slow);
        var first = only();
        var ack = incidents.acknowledge(user,first.id());
        assertThat(ack.acknowledgedBy()).isEqualTo(user.email());
        assertThat(incidents.acknowledge(user,first.id()).acknowledgedAt()).isEqualTo(ack.acknowledgedAt());
        report(slow);
        assertThat(only().startedAt()).isEqualTo(first.startedAt());
        assertThat(only().acknowledgedAt()).isEqualTo(ack.acknowledgedAt());
        assertThat(only().resolvedAt()).isNull();
        report();
        var resolved = only().resolvedAt();
        assertThat(resolved).isNotNull();
        report();
        assertThat(only().resolvedAt()).isEqualTo(resolved);
        assertThat(incidents.overlapping("org","a",first.startedAt(),resolved)).hasSize(1);
        report(slow);
        var second = only();
        assertThat(second.id()).isEqualTo(first.id());
        assertThat(second.occurrences()).isEqualTo(2);
        assertThat(second.acknowledgedAt()).isNull();
        assertThat(second.acknowledgedBy()).isNull();
        assertThat(second.resolvedAt()).isNull();
    }

    @Test
    void concurrentReportsAndAcknowledgements() throws Exception {
        try (var pool = Executors.newFixedThreadPool(4)) {
            var jobs = new ArrayList<java.util.concurrent.Future<?>>();
            for(int i=0;i<8;i++) jobs.add(pool.submit(() -> report(slow)));
            for(var job:jobs) job.get();
            var row = only();
            assertThat(row.occurrences()).isOne();
            var a = pool.submit(() -> incidents.acknowledge(user,row.id()));
            var b = pool.submit(() -> incidents.acknowledge(
                    new AuthenticatedUser("v","second@example.test","Second","org","ADMIN"),row.id()));
            assertThat(a.get().acknowledgedBy()).isEqualTo(b.get().acknowledgedBy());
        }
    }

    @Test
    void missingSignalsAndOutageDoNotResolveUnverifiedFindings() {
        report(slow,lock);
        report(DatabaseHealth.unmeasured(WAITING));
        report(DatabaseHealth.unmeasured(UNCONFIGURED));
        report(new DatabaseHealth(UNREACHABLE,Instant.now(),null,List.of(new Finding("DB-011","offline","check")),List.of()));
        assertThat(incidents.list("org")).hasSize(3).allMatch(r -> r.resolvedAt()==null);
        report(new DatabaseHealth(HEALTHY,Instant.now(),null,List.of(),List.of("DB-003")));
        assertThat(incidents.list("org")).filteredOn(r -> r.resolvedAt()==null)
                .extracting("ruleCode").containsExactly("DB-003");
        report();
        assertThat(incidents.list("org")).allMatch(r -> r.resolvedAt()!=null);
    }

    @Test
    void organizationIsolationAndUnknownIds() {
        report(slow);
        var outsider = new AuthenticatedUser("x","x@example.test","Other","other","ADMIN");
        assertThat(incidents.list("other")).isEmpty();
        assertThat(incidents.overlapping("other","a",Instant.EPOCH,Instant.now())).isEmpty();
        assertThatThrownBy(() -> incidents.health("other","a")).isInstanceOf(ResponseStatusException.class).hasMessageContaining("404");
        assertThatThrownBy(() -> incidents.acknowledge(outsider,only().id())).hasMessageContaining("404");
        assertThatThrownBy(() -> incidents.acknowledge(user,"missing")).hasMessageContaining("404");
        assertThat(only().acknowledgedBy()).isNull();
    }

    @Test
    void scalingGuardAndStaleHeartbeat() {
        assertThat(incidents.health("org","a").status()).isEqualTo(WAITING);
        report();
        assertThat(incidents.agentPreviewCap("org","a",2,2,0)).isNull();
        for (var code:List.of("DB-002","DB-003","DB-005","DB-006")) {
            report(new Finding(code,"problem","review"));
            assertThat(incidents.agentPreviewCap("org","a",2,2,0)).isEqualTo(2);
        }
        report();
        when(cluster.getLastHeartbeatAt()).thenReturn(Instant.now().minusSeconds(65));
        assertThat(incidents.health("org","a").status()).isEqualTo(WAITING);
        assertThat(incidents.agentPreviewCap("org","a",2,2,5)).isEqualTo(2);
    }

    @Test
    void retryUntilSuccessAndNotifyAgainOnlyAfterRecurrence() {
        when(alerts.sendDatabaseIncident(eq(cluster),any())).thenReturn(false,true);
        report(slow);
        incidents.collect();
        incidents.collect();
        report(slow);
        incidents.collect();
        verify(alerts,times(2)).sendDatabaseIncident(eq(cluster),any());
        report();
        incidents.collect();
        report(slow);
        incidents.collect();
        verify(alerts,times(3)).sendDatabaseIncident(eq(cluster),any());
    }

    @Test
    void perChannelRetryAndIdempotencyUseOnlyLocalReceivers() throws Exception {
        var mail = mock(JavaMailSender.class);
        db.execute("create table users(id varchar primary key,email varchar)");
        db.execute("create table memberships(user_id varchar,organization_id varchar,role varchar)");
        db.execute("insert into users values ('u','qa@example.test')");
        db.execute("insert into memberships values ('u','org','ADMIN')");
        var keys = new CopyOnWriteArrayList<String>();
        var server = HttpServer.create(new InetSocketAddress("127.0.0.1",0),0);
        server.createContext("/", exchange -> {
            try(exchange) {
                exchange.getRequestBody().readAllBytes();
                keys.add(exchange.getRequestURI().getPath()+" "+exchange.getRequestHeaders().getFirst("Idempotency-Key"));
                exchange.sendResponseHeaders(keys.size()==2 ? 503 : 204,-1);
            }
        });
        server.start();
        try {
            String url = "http://127.0.0.1:"+server.getAddress().getPort();
            var sender = new NotificationService(mock(NotificationChannelRepository.class),mock(AuditService.class),
                    mail,db,"qa@example.test","a",url+"/webhook",url+"/slack");
            assertThat(sender.webhookConfigured("b")).isFalse();
            report(slow);
            String key=only().id()+"-1";
            assertThat(sender.sendDatabaseIncident(cluster,only())).isFalse();
            assertThat(sender.sendDatabaseIncident(cluster,only())).isTrue();
            assertThat(sender.sendDatabaseIncident(cluster,only())).isTrue();
            assertThat(keys).containsExactly("/slack "+key,"/webhook "+key,"/webhook "+key);
            verify(mail,times(1)).send(any(SimpleMailMessage.class));
        } finally { server.stop(0); }
    }
}
