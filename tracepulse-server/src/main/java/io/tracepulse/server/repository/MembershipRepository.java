package io.tracepulse.server.repository;

import io.tracepulse.server.domain.MembershipEntity;
import org.springframework.data.jpa.repository.JpaRepository;

import java.util.Optional;

public interface MembershipRepository extends JpaRepository<MembershipEntity, String> {
    Optional<MembershipEntity> findFirstByUserIdOrderByCreatedAtAsc(String userId);
    Optional<MembershipEntity> findByUserIdAndOrganizationId(String userId, String organizationId);
}
