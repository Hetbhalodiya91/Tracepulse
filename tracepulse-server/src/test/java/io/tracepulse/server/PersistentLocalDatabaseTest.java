package io.tracepulse.server;

import org.flywaydb.core.Flyway;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import java.nio.file.Path;
import java.sql.DriverManager;

import static org.assertj.core.api.Assertions.assertThat;

class PersistentLocalDatabaseTest {
    @TempDir Path directory;

    @Test
    void localFileDatabaseRetainsMigratedDataAfterAllConnectionsClose() throws Exception {
        String path = directory.resolve("tracepulse_local").toString().replace('\\', '/');
        String url = "jdbc:h2:file:" + path + ";MODE=PostgreSQL;DATABASE_TO_LOWER=TRUE;DEFAULT_NULL_ORDERING=HIGH";
        Flyway.configure().dataSource(url, "sa", "").load().migrate();
        try (var connection = DriverManager.getConnection(url, "sa", "");
             var statement = connection.prepareStatement("INSERT INTO organizations (id, name, created_at) VALUES (?, ?, CURRENT_TIMESTAMP)")) {
            statement.setString(1, "test-organization");
            statement.setString(2, "Persistence test");
            statement.executeUpdate();
        }
        try (var connection = DriverManager.getConnection(url, "sa", "");
             var statement = connection.prepareStatement("SELECT name FROM organizations WHERE id = ?")) {
            statement.setString(1, "test-organization");
            try (var result = statement.executeQuery()) {
                assertThat(result.next()).isTrue();
                assertThat(result.getString(1)).isEqualTo("Persistence test");
            }
        }
    }
}
