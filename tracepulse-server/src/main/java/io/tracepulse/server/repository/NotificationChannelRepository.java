package io.tracepulse.server.repository;

import io.tracepulse.server.domain.NotificationChannelEntity;
import org.springframework.data.jpa.repository.JpaRepository;

import java.util.List;
import java.util.Optional;

public interface NotificationChannelRepository extends JpaRepository<NotificationChannelEntity, String> {
    List<NotificationChannelEntity> findByOrganizationIdOrderByCreatedAtDesc(String organizationId);
    Optional<NotificationChannelEntity> findByIdAndOrganizationId(String id, String organizationId);
}
