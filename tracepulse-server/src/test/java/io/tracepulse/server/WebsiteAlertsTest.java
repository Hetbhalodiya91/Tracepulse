package io.tracepulse.server;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.sun.net.httpserver.HttpServer;
import io.tracepulse.server.api.HostController;
import io.tracepulse.server.api.HostController.Check;
import io.tracepulse.server.api.HostController.Snapshot;
import io.tracepulse.server.security.AuthenticatedUser;
import io.tracepulse.server.service.*;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.mail.javamail.JavaMailSenderImpl;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.transaction.annotation.Transactional;

import java.io.*;
import java.net.*;
import java.nio.charset.StandardCharsets;
import java.util.*;
import java.util.concurrent.*;

import static org.assertj.core.api.Assertions.assertThat;

@SpringBootTest
@AutoConfigureMockMvc
@ActiveProfiles("test")
class WebsiteAlertsTest {
    @Autowired JdbcTemplate db;
    @Autowired NotificationService notifications;
    @Autowired AuditService audit;
    @Autowired ObjectMapper mapper;

    @Test
    @Transactional
    void deliversTransitionsInOrderAndRetriesOnlyFailedChannel() throws Exception {
        String org = UUID.randomUUID().toString();
        db.update("INSERT INTO organizations(id,name,created_at) VALUES (?, 'Website test', CURRENT_TIMESTAMP)", org);
        var user = new AuthenticatedUser("test", "user@example.test", "Test", org, "ADMIN");
        notifications.createEmailChannel(user, "Local", "localhost", 1025, "", "from@example.test", "to@example.test", true);
        var address = new InetSocketAddress("127.0.0.1", 0);
        var webhook = HttpServer.create(address, 0);
        var payloads = new CopyOnWriteArrayList<String>();
        var keys = new CopyOnWriteArrayList<String>();
        webhook.createContext("/", exchange -> {
            try (exchange) {
                payloads.add(new String(exchange.getRequestBody().readAllBytes(), StandardCharsets.UTF_8));
                keys.add(exchange.getRequestHeaders().getFirst("Idempotency-Key"));
                exchange.sendResponseHeaders(payloads.size() == 1 ? 503 : 204, -1);
            }
        });
        webhook.start();
        try (var smtp = new ServerSocket()) {
            smtp.bind(address);
            smtp.setSoTimeout(10000);
            var subjects = CompletableFuture.supplyAsync(() -> receive(smtp));
            var mail = new JavaMailSenderImpl();
            mail.setHost("127.0.0.1");
            mail.setPort(smtp.getLocalPort());
            mail.getJavaMailProperties().put("mail.smtp.timeout", "5000");
            var key = new HostController(db, mapper, audit, new WebsiteAlerts(db, notifications, audit, mail,
                    false, "", "", "")).register(user, new HostController.Registration("probe"));
            var alerts = new WebsiteAlerts(db, notifications, audit, mail, true, "from@example.test",
                    key.id(), "http://127.0.0.1:" + webhook.getAddress().getPort() + "/");
            var hosts = new HostController(db, mapper, audit, alerts);
            for (int failures : new int[]{1, 2, 3, 4, 0}) {
                hosts.report(key.id(), key.token(), new Snapshot(List.of(), List.of(
                        new Check("campus", failures == 0 ? 200 : 503, failures, null, true))));
            }
            alerts.dispatch();
            alerts.dispatch();
            assertThat(payloads).hasSize(1);
            db.update("UPDATE website_alerts SET available_at=CURRENT_TIMESTAMP WHERE host_id=?", key.id());
            alerts.dispatch();
            alerts.dispatch();
            assertThat(subjects.get(10, TimeUnit.SECONDS)).containsExactly(
                    "Subject: [TracePulse] website.down campus", "Subject: [TracePulse] website.recovered campus");
            assertThat(payloads).hasSize(3);
            assertThat(payloads.get(0)).contains("website.down", "HTTPS").doesNotContain(key.token());
            assertThat(keys.get(0)).isNotBlank().isEqualTo(keys.get(1));
            assertThat(payloads.get(2)).contains("website.recovered");
            assertThat(db.queryForObject("SELECT COUNT(*) FROM website_alerts WHERE host_id=?", Integer.class, key.id())).isZero();
        } finally {
            webhook.stop(0);
        }
    }

    private static List<String> receive(ServerSocket server) {
        var subjects = new ArrayList<String>();
        for (int i = 0; i < 2; i++) {
            try (var socket = server.accept()) {
                socket.setSoTimeout(10000);
                var input = new BufferedReader(new InputStreamReader(socket.getInputStream(), StandardCharsets.US_ASCII));
                var out = new PrintWriter(socket.getOutputStream(), true);
                out.print("220 localhost\r\n");
                out.flush();
                boolean data = false;
                String line;
                while ((line = input.readLine()) != null) {
                    if (data && !line.equals(".")) {
                        if (line.startsWith("Subject:")) subjects.add(line);
                        continue;
                    }
                    data = line.equals("DATA");
                    out.print(data ? "354 Continue\r\n" : line.equals("QUIT") ? "221 Bye\r\n" : "250 OK\r\n");
                    out.flush();
                    if (line.equals("QUIT")) break;
                }
            } catch (IOException ex) {
                throw new UncheckedIOException(ex);
            }
        }
        return subjects;
    }
}
