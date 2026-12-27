package io.tracepulse.server;

import com.sun.net.httpserver.HttpServer;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.SQLException;
import java.util.Objects;
import java.util.Properties;

/** Hold a dedicated PostgreSQL session for the lifetime of the active JVM. */
final class PostgresLeadership {
    private static final String LOCK = "SELECT pg_try_advisory_lock(8675309, 41921)";

    static void awaitLeadership() throws Exception {
        var url = Objects.requireNonNull(System.getenv("TRACEPULSE_DB_URL"));
        if (!url.startsWith("jdbc:postgresql:")) throw new IllegalArgumentException("HA requires PostgreSQL");
        var properties = new Properties();
        properties.setProperty("user", System.getenv("TRACEPULSE_DB_USER"));
        properties.setProperty("password", System.getenv("TRACEPULSE_DB_PASSWORD"));
        properties.setProperty("socketTimeout", "5");
        properties.setProperty("connectTimeout", "5");
        properties.setProperty("ApplicationName", "tracepulse-election");
        Connection session = DriverManager.getConnection(url, properties);
        if (!acquire(session)) {
            var env = System.getenv();
            var address = new InetSocketAddress(env.getOrDefault("SERVER_ADDRESS", "0.0.0.0"),
                    Integer.parseInt(env.getOrDefault("SERVER_PORT", "8080")));
            var standby = HttpServer.create(address, 8);
            standby.createContext("/", exchange -> {
                try (exchange) {
                    boolean live = "/actuator/health/liveness".equals(exchange.getRequestURI().getPath());
                    byte[] body = (live ? "{\"status\":\"UP\"}" : "{\"status\":\"DOWN\"}")
                            .getBytes(StandardCharsets.UTF_8);
                    exchange.getResponseHeaders().set("Content-Type", "application/json");
                    exchange.sendResponseHeaders(live ? 200 : 503, body.length);
                    exchange.getResponseBody().write(body);
                }
            });
            standby.start();
            try {
                do {
                    Thread.sleep(2000);
                } while (!acquire(session));
            } finally {
                standby.stop(0);
            }
        }
        // Do not release the lock before Spring's graceful shutdown has completed.
        Thread.ofPlatform().daemon().name("postgres-leadership").start(() -> {
            try {
                while (session.isValid(3)) Thread.sleep(1000);
            } catch (SQLException | InterruptedException ignored) {
                // A lost session must stop schedulers as well as incoming requests.
            }
            System.err.println("PostgreSQL leadership session lost. Stopping control plane.");
            Runtime.getRuntime().halt(1);
        });
    }

    private static boolean acquire(Connection session) throws SQLException {
        try (var statement = session.createStatement(); var result = statement.executeQuery(LOCK)) {
            result.next();
            return result.getBoolean(1);
        }
    }
}
