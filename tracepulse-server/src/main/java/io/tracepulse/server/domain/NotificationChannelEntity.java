package io.tracepulse.server.domain;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Table;

import java.time.Instant;
import java.util.UUID;

@Entity
@Table(name = "notification_channels")
public class NotificationChannelEntity {

    @Id
    @Column(length = 36)
    private String id;

    @Column(name = "organization_id", nullable = false, length = 36)
    private String organizationId;

    @Column(nullable = false, length = 120)
    private String name;

    @Column(name = "channel_type", nullable = false, length = 32)
    private String channelType;

    @Column(name = "smtp_host", nullable = false, length = 255)
    private String smtpHost;

    @Column(name = "smtp_port", nullable = false)
    private int smtpPort;

    @Column(name = "smtp_username", length = 255)
    private String smtpUsername;

    @Column(name = "from_address", nullable = false, length = 255)
    private String fromAddress;

    @Column(nullable = false, length = 1000)
    private String recipients;

    @Column(nullable = false)
    private boolean enabled;

    @Column(name = "created_at", nullable = false)
    private Instant createdAt;

    protected NotificationChannelEntity() {
    }

    public NotificationChannelEntity(
            String organizationId,
            String name,
            String smtpHost,
            int smtpPort,
            String smtpUsername,
            String fromAddress,
            String recipients,
            boolean enabled
    ) {
        this.id = UUID.randomUUID().toString();
        this.organizationId = organizationId;
        this.name = name;
        this.channelType = "EMAIL_SMTP";
        this.smtpHost = smtpHost;
        this.smtpPort = smtpPort;
        this.smtpUsername = smtpUsername;
        this.fromAddress = fromAddress;
        this.recipients = recipients;
        this.enabled = enabled;
        this.createdAt = Instant.now();
    }

    public String getId() {
        return id;
    }

    public String getOrganizationId() {
        return organizationId;
    }

    public String getName() {
        return name;
    }

    public String getChannelType() {
        return channelType;
    }

    public String getSmtpHost() {
        return smtpHost;
    }

    public int getSmtpPort() {
        return smtpPort;
    }

    public String getSmtpUsername() {
        return smtpUsername;
    }

    public String getFromAddress() {
        return fromAddress;
    }

    public String getRecipients() {
        return recipients;
    }

    public boolean isEnabled() {
        return enabled;
    }

    public Instant getCreatedAt() {
        return createdAt;
    }
}
