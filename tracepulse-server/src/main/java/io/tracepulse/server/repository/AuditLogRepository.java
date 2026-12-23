package io.tracepulse.server.repository;

import io.tracepulse.server.domain.AuditLogEntity;
import org.springframework.data.jpa.repository.JpaRepository;

import java.util.List;

public interface AuditLogRepository extends JpaRepository<AuditLogEntity, String> {
    List<AuditLogEntity> findTop50ByOrganizationIdOrderByCreatedAtDesc(String organizationId);
}
