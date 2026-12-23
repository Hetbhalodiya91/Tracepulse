package io.tracepulse.server.service;

import io.tracepulse.server.domain.AuditLogEntity;
import io.tracepulse.server.repository.AuditLogRepository;
import org.springframework.stereotype.Service;

import java.util.List;

@Service
public class AuditService {

    private final AuditLogRepository auditLogRepository;

    public AuditService(AuditLogRepository auditLogRepository) {
        this.auditLogRepository = auditLogRepository;
    }

    public void record(String organizationId, String actorEmail, String action, String resourceType, String resourceId, String details) {
        auditLogRepository.save(new AuditLogEntity(
                organizationId,
                actorEmail,
                action,
                resourceType,
                resourceId,
                details
        ));
    }

    public List<AuditLogEntity> listRecent(String organizationId) {
        return auditLogRepository.findTop50ByOrganizationIdOrderByCreatedAtDesc(organizationId);
    }
}
