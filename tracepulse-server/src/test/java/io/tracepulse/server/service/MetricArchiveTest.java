package io.tracepulse.server.service;

import com.fasterxml.jackson.databind.ObjectMapper;
import io.tracepulse.core.model.WorkloadMetrics;
import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.UUID;
import org.flywaydb.core.Flyway;
import org.junit.jupiter.api.Test;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.datasource.DataSourceTransactionManager;
import org.springframework.jdbc.datasource.DriverManagerDataSource;
import org.springframework.transaction.support.TransactionTemplate;
import static org.assertj.core.api.Assertions.assertThat;

class MetricArchiveTest {
    @Test
    void retainsSamplesAggregatesAndPrunesExpiredReadings() {
        var ds = new DriverManagerDataSource("jdbc:h2:mem:" + UUID.randomUUID()
                + ";MODE=PostgreSQL;DATABASE_TO_LOWER=TRUE;DB_CLOSE_DELAY=-1", "sa", "");
        Flyway.configure().dataSource(ds).load().migrate();
        var db = new JdbcTemplate(ds);
        db.update("INSERT INTO organizations VALUES ('o','local',CURRENT_TIMESTAMP)");
        db.update("INSERT INTO clusters(id,organization_id,name,mode,status,created_at) VALUES ('c','o','local','SIMULATED','CONNECTED',CURRENT_TIMESTAMP)");
        db.update("""
                INSERT INTO workloads(id,cluster_id,namespace,name,kind,desired_replicas,ready_replicas,available_replicas,updated_at)
                VALUES ('w','c','test','app','Deployment',1,1,1,CURRENT_TIMESTAMP)
                """);
        var tx = new TransactionTemplate(new DataSourceTransactionManager(ds));
        var json = new ObjectMapper().findAndRegisterModules();
        var archive = new MetricArchive(db,json,tx);
        archive.rawDays=30;
        archive.incidentDays=archive.auditDays=archive.hourlyDays=365;
        archive.decisionDays=90;
        var now = Instant.now().truncatedTo(ChronoUnit.SECONDS);
        for (int days : new int[]{31, 2, 2, 0}) {
            archive.stage("w",new WorkloadMetrics(now.minus(days,ChronoUnit.DAYS),25.0,100.0,null,null,1,1));
            archive.flush();
        }
        assertThat(archive.failures.get()).isZero();
        assertThat(new MetricArchive(db,json,tx).recent("w",10)).hasSize(3);
        archive.maintain();
        archive.maintain();
        assertThat(archive.recent("w",10)).hasSize(2);
        assertThat(db.queryForObject("SELECT avg_cpu FROM metric_hours",Double.class)).isEqualTo(25.0);
    }
}
