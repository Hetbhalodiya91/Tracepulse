package io.tracepulse.server.repository;

import io.tracepulse.server.domain.ClusterEntity;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Lock;
import org.springframework.data.jpa.repository.Query;
import jakarta.persistence.LockModeType;

import java.util.List;
import java.util.Optional;

public interface ClusterRepository extends JpaRepository<ClusterEntity, String> {
    List<ClusterEntity> findByOrganizationIdOrderByCreatedAtDesc(String organizationId);
    Optional<ClusterEntity> findByIdAndOrganizationId(String id, String organizationId);
    Optional<ClusterEntity> findFirstByOrganizationIdAndName(String organizationId, String name);
    List<ClusterEntity> findByNameAndAgentUrlIsNotNull(String name);

    @Lock(LockModeType.PESSIMISTIC_WRITE)
    @Query("select c from ClusterEntity c where c.id = :id")
    Optional<ClusterEntity> findForUpdate(String id);
}
