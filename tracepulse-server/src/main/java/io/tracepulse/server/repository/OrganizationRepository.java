package io.tracepulse.server.repository;

import io.tracepulse.server.domain.OrganizationEntity;
import org.springframework.data.jpa.repository.JpaRepository;

public interface OrganizationRepository extends JpaRepository<OrganizationEntity, String> {
}
