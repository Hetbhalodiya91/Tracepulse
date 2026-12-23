package io.tracepulse.server.repository;

import io.tracepulse.server.domain.ScalingEventEntity;
import org.springframework.data.jpa.repository.JpaRepository;

import java.util.List;

public interface ScalingEventRepository extends JpaRepository<ScalingEventEntity, String> {
    List<ScalingEventEntity> findByWorkloadIdOrderByCreatedAtDesc(String workloadId);
    List<ScalingEventEntity> findTop20ByClusterIdOrderByCreatedAtDesc(String clusterId);
}
