package io.tracepulse.server.service;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.mail.SimpleMailMessage;
import org.springframework.mail.javamail.JavaMailSender;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Service;

import java.net.URI;
import java.sql.Timestamp;
import java.time.Instant;
import java.util.Arrays;
import java.util.Map;

@Service
public class WebsiteAlerts {
    private final JdbcTemplate db;
    private final NotificationService notifications;
    private final AuditService audit;
    private final JavaMailSender mail;
    private final boolean email;
    private final String from;
    private final String webhookHost;
    private final URI webhook;

    public WebsiteAlerts(JdbcTemplate db, NotificationService notifications, AuditService audit, JavaMailSender mail,
                         @Value("${tracepulse.alerts.website-email:false}") boolean email,
                         @Value("${tracepulse.database-monitor.alert-from:tracepulse@localhost}") String from,
                         @Value("${tracepulse.alerts.website-webhook-host:}") String webhookHost,
                         @Value("${tracepulse.alerts.website-webhook:}") String webhook) {
        this.db = db;
        this.notifications = notifications;
        this.audit = audit;
        this.mail = mail;
        this.email = email;
        this.from = from;
        this.webhookHost = webhookHost;
        this.webhook = NotificationService.endpoint(webhook);
    }

    public void enqueue(String host, String name, boolean external, int status, boolean recovered) {
        for (String channel : new String[]{"EMAIL", "WEBHOOK"}) {
            if (!enabled(channel, host)) continue;
            db.update("""
                    INSERT INTO website_alerts(host_id,check_name,scope,http_status,event_type,channel)
                    VALUES(?,?,?,?,?,?)
                    """, host, name, external ? "HTTPS" : "LOCAL", status,
                    recovered ? "website.recovered" : "website.down", channel);
        }
    }

    private boolean enabled(String channel, String host) {
        return "EMAIL".equals(channel) ? email : webhook != null && webhookHost.equals(host);
    }

    private record Event(long id, String org, String host, String server, String name, String scope,
                         int status, String type, String channel, Instant occurred, int attempts) {}

    @Scheduled(fixedDelayString = "${tracepulse.alerts.poll-ms:5000}")
    public void dispatch() {
        var events = db.query("""
                SELECT a.*, h.organization_id, h.name FROM website_alerts a JOIN host_inventory h ON h.id=a.host_id
                WHERE a.available_at <= CURRENT_TIMESTAMP AND NOT EXISTS (
                    SELECT 1 FROM website_alerts b WHERE b.host_id=a.host_id AND b.channel=a.channel
                    AND b.check_name=a.check_name AND b.id<a.id)
                ORDER BY a.id LIMIT 10
                """, (rs, i) -> new Event(rs.getLong("id"), rs.getString("organization_id"),
                rs.getString("host_id"), rs.getString("name"), rs.getString("check_name"), rs.getString("scope"),
                rs.getInt("http_status"), rs.getString("event_type"), rs.getString("channel"),
                rs.getTimestamp("occurred_at").toInstant(), rs.getInt("attempts")));
        for (var event : events) {
            // Claim one delivery at a time. A crashed worker releases its lease after two minutes.
            if (db.update("""
                    UPDATE website_alerts SET attempts=attempts+1, available_at=?
                    WHERE id=? AND attempts=? AND available_at<=CURRENT_TIMESTAMP
                    """, Timestamp.from(Instant.now().plusSeconds(120)), event.id(), event.attempts()) != 1) continue;
            String result = "SKIPPED";
            try {
                if (enabled(event.channel(), event.host()) && send(event)) result = "SENT";
            } catch (RuntimeException ex) {
                if (event.attempts() < 4) {
                    db.update("UPDATE website_alerts SET available_at=? WHERE id=? AND attempts=?",
                            Timestamp.from(Instant.now().plusSeconds(15L << event.attempts())),
                            event.id(), event.attempts() + 1);
                    continue;
                }
                result = "FAILED";
            }
            audit.record(event.org(), "tracepulse", "WEBSITE_ALERT_" + result, "HOST", event.host(),
                    event.channel() + " / " + event.type() + " / " + event.name() + " / " + event.id());
            db.update("DELETE FROM website_alerts WHERE id=? AND attempts=?", event.id(), event.attempts() + 1);
        }
    }

    private boolean send(Event e) {
        if ("WEBHOOK".equals(e.channel())) {
            notifications.postWebsite(webhook, e.host() + "-" + e.id(), Map.of(
                    "type", e.type(), "hostId", e.host(), "server", e.server(), "check", e.name(),
                    "scope", e.scope(), "httpStatus", e.status(), "occurredAt", e.occurred().toString()));
            return true;
        }
        var recipients = notifications.listChannels(e.org()).stream().filter(c -> c.isEnabled())
                .flatMap(c -> Arrays.stream(c.getRecipients().split(","))).map(String::trim)
                .filter(s -> !s.isBlank()).distinct().toArray(String[]::new);
        if (recipients.length == 0) return false;
        var message = new SimpleMailMessage();
        message.setFrom(from);
        message.setBcc(recipients);
        message.setSubject("[TracePulse] " + e.type() + " " + e.name());
        message.setText(String.join("\n", e.server(), e.name(), e.scope(), e.occurred().toString(),
                e.status() == 0 ? "No response" : "HTTP " + e.status()));
        mail.send(message);
        return true;
    }
}
