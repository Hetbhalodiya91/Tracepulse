package io.tracepulse.server.service;

import jakarta.mail.internet.AddressException;
import jakarta.mail.internet.InternetAddress;
import io.tracepulse.server.domain.ClusterEntity;
import io.tracepulse.server.domain.NotificationChannelEntity;
import io.tracepulse.server.repository.NotificationChannelRepository;
import io.tracepulse.server.security.AuthenticatedUser;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.http.MediaType;
import org.springframework.http.HttpStatus;
import org.springframework.http.client.JdkClientHttpRequestFactory;
import org.springframework.mail.MailException;
import org.springframework.mail.SimpleMailMessage;
import org.springframework.mail.javamail.JavaMailSender;
import org.springframework.mail.javamail.JavaMailSenderImpl;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.client.RestClient;
import org.springframework.web.client.RestClientException;
import org.springframework.web.server.ResponseStatusException;

import java.net.URI;
import java.net.http.HttpClient;
import java.time.Duration;
import java.util.List;
import java.util.Properties;
import java.util.Arrays;
import java.util.Map;

@Service
public class NotificationService {
    private static final Logger log = LoggerFactory.getLogger(NotificationService.class);

    private final NotificationChannelRepository channelRepository;
    private final AuditService auditService;
    private final JavaMailSender alertSender;
    private final JdbcTemplate jdbc;
    private final String alertFrom;
    private final String webhookClusterId;
    private final URI webhook;
    private final URI slack;
    private final RestClient client;

    public NotificationService(NotificationChannelRepository channelRepository, AuditService auditService,
                               JavaMailSender alertSender, JdbcTemplate jdbc,
                               @Value("${tracepulse.database-monitor.alert-from:tracepulse@localhost}") String alertFrom,
                               @Value("${tracepulse.alerts.webhook-cluster-id:}") String webhookClusterId,
                               @Value("${tracepulse.alerts.webhook-url:}") String webhookUrl,
                               @Value("${tracepulse.alerts.slack-url:}") String slackUrl) {
        this.channelRepository = channelRepository;
        this.auditService = auditService;
        this.alertSender = alertSender;
        this.jdbc = jdbc;
        this.alertFrom = alertFrom;
        this.webhookClusterId = webhookClusterId;
        webhook = endpoint(webhookUrl);
        slack = endpoint(slackUrl);
        var factory = new JdkClientHttpRequestFactory(HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(3)).build());
        factory.setReadTimeout(Duration.ofSeconds(5));
        client = RestClient.builder().requestFactory(factory).build();
    }

    public boolean webhookConfigured(String clusterId) {
        return clusterId.equals(webhookClusterId) && webhook != null;
    }

    public boolean slackConfigured(String clusterId) {
        return clusterId.equals(webhookClusterId) && slack != null;
    }

    public boolean sendDatabaseIncident(ClusterEntity cluster, DatabaseIncidents.Incident incident) {
        List<String> recipients = listChannels(cluster.getOrganizationId()).stream()
                .filter(NotificationChannelEntity::isEnabled)
                .flatMap(channel -> Arrays.stream(channel.getRecipients().split(",")))
                .map(String::trim).filter(address -> !address.isEmpty()).distinct().toList();
        if (recipients.isEmpty()) {
            recipients = jdbc.queryForList("""
                    SELECT DISTINCT u.email FROM users u JOIN memberships m ON m.user_id = u.id
                    WHERE m.organization_id = ? AND m.role = 'ADMIN'
                    """, String.class, cluster.getOrganizationId());
        }
        String subject = "[TracePulse] " + incident.ruleCode() + " " + incident.summary();
        String text = "Cluster: " + cluster.getName() + "\nDatabase target: " + incident.databaseTarget() + "\n\n" + incident.summary()
                + "\n\nRecommended action\n" + incident.recommendation();
        boolean hasEmail = !recipients.isEmpty();
        boolean success = true;
        if (hasEmail) {
            var message = new SimpleMailMessage();
            message.setFrom(alertFrom);
            message.setBcc(recipients.toArray(String[]::new));
            message.setSubject(subject);
            message.setText(text);
            success = deliver(incident, "EMAIL", () -> alertSender.send(message));
        }
        boolean acceptsWebhooks = cluster.getId().equals(webhookClusterId);
        if (acceptsWebhooks && slack != null) {
            success &= deliver(incident, "SLACK", () -> post(slack, incident, Map.of("text", subject + "\n" + text)));
        }
        if (acceptsWebhooks && webhook != null) {
            success &= deliver(incident, "WEBHOOK", () -> post(webhook, incident,
                    Map.of("type", "database.incident.opened", "cluster", cluster.getName(), "incident", incident)));
        }
        return success && (hasEmail || acceptsWebhooks && (slack != null || webhook != null));
    }

    private boolean deliver(DatabaseIncidents.Incident incident, String channel, Runnable delivery) {
        if (Boolean.TRUE.equals(jdbc.queryForObject("""
                SELECT EXISTS (SELECT 1 FROM incident_deliveries WHERE incident_id = ? AND occurrence = ? AND channel = ?)
                """, Boolean.class, incident.id(), incident.occurrences(), channel))) {
            return true;
        }
        try {
            delivery.run();
        } catch (MailException | RestClientException ex) {
            log.warn("{} delivery failed for incident {} ({})", channel, incident.id(), ex.getClass().getSimpleName());
            return false;
        }
        jdbc.update("""
                INSERT INTO incident_deliveries (incident_id, occurrence, channel, delivered_at)
                VALUES (?, ?, ?, CURRENT_TIMESTAMP)
                """, incident.id(), incident.occurrences(), channel);
        return true;
    }

    private void post(URI destination, DatabaseIncidents.Incident incident, Object payload) {
        client.post().uri(destination).contentType(MediaType.APPLICATION_JSON)
                .header("Idempotency-Key", incident.id() + "-" + incident.occurrences())
                .body(payload).retrieve().onStatus(status -> !status.is2xxSuccessful(), (request, response) -> {
                    throw new RestClientException("Webhook returned HTTP " + response.getStatusCode().value());
                }).toBodilessEntity();
    }

    void postWebsite(URI url, String key, Map<String, Object> payload) {
        var response = client.post().uri(url).header("Idempotency-Key", key)
                .contentType(MediaType.APPLICATION_JSON).body(payload).retrieve().toBodilessEntity();
        if (!response.getStatusCode().is2xxSuccessful()) throw new IllegalStateException("Webhook rejected");
    }

    static URI endpoint(String value) {
        if (value.isBlank()) return null;
        URI endpoint = URI.create(value);
        if (endpoint.getHost() == null || endpoint.getUserInfo() != null || endpoint.getFragment() != null
                || !("https".equalsIgnoreCase(endpoint.getScheme()) || "http".equalsIgnoreCase(endpoint.getScheme())
                && List.of("127.0.0.1", "localhost", "[::1]").contains(endpoint.getHost()))) {
            throw new IllegalArgumentException("Alert endpoints require HTTPS or direct loopback HTTP for development");
        }
        return endpoint;
    }

    public List<NotificationChannelEntity> listChannels(String organizationId) {
        return channelRepository.findByOrganizationIdOrderByCreatedAtDesc(organizationId);
    }

    @Transactional
    public NotificationChannelEntity createEmailChannel(
            AuthenticatedUser actor,
            String name,
            String smtpHost,
            int smtpPort,
            String smtpUsername,
            String fromAddress,
            String recipients,
            boolean enabled
    ) {
        for (String recipient : recipients.split(",", -1)) {
            try {
                InternetAddress address = new InternetAddress(recipient.trim(), true);
                address.validate();
                if (address.isGroup() || address.getPersonal() != null) {
                    throw new AddressException();
                }
            } catch (AddressException ex) {
                throw new IllegalArgumentException("Recipients must be a comma-separated list of email addresses");
            }
        }
        NotificationChannelEntity entity = channelRepository.save(new NotificationChannelEntity(
                actor.organizationId(),
                name.trim(),
                smtpHost.trim(),
                smtpPort,
                smtpUsername != null ? smtpUsername.trim() : "",
                fromAddress.trim(),
                recipients.trim(),
                enabled
        ));
        auditService.record(
                actor.organizationId(),
                actor.email(),
                "NOTIFICATION_CHANNEL_CREATED",
                "NOTIFICATION_CHANNEL",
                entity.getId(),
                "Configured SMTP channel " + entity.getName() + " (" + smtpHost + ":" + smtpPort + ")"
        );
        return entity;
    }

    public void sendTestEmail(AuthenticatedUser actor, String channelId, String smtpPassword) {
        NotificationChannelEntity channel = channelRepository.findByIdAndOrganizationId(channelId, actor.organizationId())
                .orElseThrow(() -> new IllegalArgumentException("Notification channel not found: " + channelId));

        JavaMailSenderImpl mailSender = new JavaMailSenderImpl();
        mailSender.setHost(channel.getSmtpHost());
        mailSender.setPort(channel.getSmtpPort());
        Properties props = mailSender.getJavaMailProperties();
        props.setProperty("mail.smtp.connectiontimeout", "5000");
        props.setProperty("mail.smtp.timeout", "5000");
        props.setProperty("mail.smtp.writetimeout", "5000");
        if (channel.getSmtpUsername() != null && !channel.getSmtpUsername().isBlank()) {
            mailSender.setUsername(channel.getSmtpUsername());
            mailSender.setPassword(smtpPassword != null ? smtpPassword : "");
            props.put("mail.smtp.auth", "true");
            props.put("mail.smtp.starttls.enable", "true");
        }

        SimpleMailMessage msg = new SimpleMailMessage();
        msg.setFrom(channel.getFromAddress());
        msg.setTo(channel.getRecipients().split("\\s*,\\s*"));
        msg.setSubject("[TracePulse] Test Alert Notification - " + channel.getName());
        msg.setText("""
                Hello from TracePulse!

                This is a verification email confirming your SMTP notification channel ("%s") is properly configured.
                Triggered by: %s
                """.formatted(channel.getName(), actor.email()));

        try {
            mailSender.send(msg);
        } catch (MailException ex) {
            throw new ResponseStatusException(HttpStatus.BAD_GATEWAY, "SMTP delivery failed. Check the server and credentials.", ex);
        }

        String details = "Sent test email to " + channel.getRecipients();
        auditService.record(
                actor.organizationId(),
                actor.email(),
                "NOTIFICATION_TEST_SENT",
                "NOTIFICATION_CHANNEL",
                channel.getId(),
                details.length() <= 1000 ? details : "Sent test email for " + channel.getName()
        );
    }
}
