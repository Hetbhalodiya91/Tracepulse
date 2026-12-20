package io.tracepulse.server.repository;

import io.tracepulse.server.domain.WorkloadEntity;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Query;

import java.util.List;
import java.util.Optional;

public interface WorkloadRepository extends JpaRepository<WorkloadEntity, String> {
    List<WorkloadEntity> findByClusterIdOrderByNamespaceAscNameAsc(String clusterId);
    List<WorkloadEntity> findByClusterIdAndNamespaceOrderByNameAsc(String clusterId, String namespace);
    Optional<WorkloadEntity> findByClusterIdAndNamespaceAndName(String clusterId, String namespace, String name);

    @Query("""
            SELECT w FROM WorkloadEntity w WHERE w.id = :id AND EXISTS (
                SELECT c.id FROM ClusterEntity c WHERE c.id = w.clusterId AND c.organizationId = :organization
            )
            """)
    Optional<WorkloadEntity> findOwned(String id, String organization);
}
