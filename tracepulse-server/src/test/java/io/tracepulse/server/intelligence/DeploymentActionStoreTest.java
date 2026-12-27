package io.tracepulse.server.intelligence;

import io.tracepulse.agent.kubernetes.DeploymentRollouts;
import org.junit.jupiter.api.Test;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.datasource.embedded.EmbeddedDatabaseBuilder;
import org.springframework.jdbc.datasource.embedded.EmbeddedDatabaseType;

import java.time.Instant;

import static org.assertj.core.api.Assertions.assertThat;

class DeploymentActionStoreTest {
    @Test
    void slowVerificationsDoNotStarveLaterApprovals() {
        var db = new EmbeddedDatabaseBuilder().generateUniqueName(true).setType(EmbeddedDatabaseType.H2).build();
        try {
            var jdbc = new JdbcTemplate(db);
            jdbc.execute("CREATE TABLE clusters(id VARCHAR PRIMARY KEY, organization_id VARCHAR)");
            jdbc.execute("CREATE TABLE workloads(id VARCHAR PRIMARY KEY, cluster_id VARCHAR, namespace VARCHAR, name VARCHAR)");
            jdbc.execute("CREATE TABLE recovery_policies(id VARCHAR PRIMARY KEY)");
            new org.springframework.jdbc.datasource.init.ResourceDatabasePopulator(
                    new org.springframework.core.io.ClassPathResource("db/migration/V8__deployment_actions.sql"),
                    new org.springframework.core.io.ClassPathResource("db/migration/V10__scheduled_recovery.sql")).execute(db);
            jdbc.update("INSERT INTO clusters VALUES ('cluster','org')");
            var store = new DeploymentActionStore(jdbc);
            var now = Instant.now();
            for (int i = 100; i <= 125; i++) {
                String id = Integer.toString(i);
                jdbc.update("INSERT INTO workloads VALUES (?, 'cluster', 'ns', ?)", id, id);
                store.create(id, id, "uid", new DeploymentRollouts.Candidate(1L, 1L), null,
                        "system", "test", now, i == 125 ? null : now);
            }
            jdbc.update("UPDATE deployment_actions SET status='VERIFYING', dispatched_at=updated_at WHERE id < '124'");
            var first = store.pendingWork("");
            assertThat(first).hasSize(24).allMatch(a -> a.status() == DeploymentActionStore.Status.VERIFYING);
            var second = store.pendingWork(first.getLast().id());
            assertThat(second).extracting(DeploymentActionStore.Action::id).startsWith("124", "100").doesNotContain("125");
        } finally {
            db.shutdown();
        }
    }
}
