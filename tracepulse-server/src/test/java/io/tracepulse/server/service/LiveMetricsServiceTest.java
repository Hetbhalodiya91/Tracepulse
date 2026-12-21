package io.tracepulse.server.service;

import io.tracepulse.server.domain.ClusterEntity;
import io.tracepulse.server.domain.WorkloadEntity;
import io.tracepulse.core.model.ClusterMode;
import io.tracepulse.server.repository.ClusterRepository;
import io.tracepulse.server.repository.WorkloadRepository;
import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import org.junit.jupiter.api.Test;
import org.springframework.web.servlet.mvc.method.annotation.SseEmitter;

import java.io.IOException;
import java.util.List;
import java.time.Duration;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;

import static org.assertj.core.api.Assertions.assertThatCode;
import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.doNothing;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.mockConstruction;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;
import static org.awaitility.Awaitility.await;
import org.mockito.ArgumentCaptor;

class LiveMetricsServiceTest {
    @Test
    void retainsConfiguredHistoryBeyondDefaultAndChecksOwnership() {
        var cluster = mock(ClusterEntity.class);
        when(cluster.getId()).thenReturn("cluster");
        var workload = mock(WorkloadEntity.class);
        when(workload.getId()).thenReturn("app");
        when(workload.getName()).thenReturn("app");
        when(workload.getNamespace()).thenReturn("demo");
        var workloads = mock(WorkloadRepository.class);
        when(workloads.findByClusterIdOrderByNamespaceAscNameAsc("cluster")).thenReturn(List.of(workload));
        var inventory = mock(ClusterWorkloadService.class);
        var metrics = new LiveMetricsService(mock(ClusterRepository.class), workloads, inventory,
                mock(ClusterClientResolver.class), new SimpleMeterRegistry());
        try {
            org.springframework.test.util.ReflectionTestUtils.setField(metrics, "historyLimit", 150);
            for (int i = 0; i < 160; i++) metrics.acceptMetrics(cluster, List.of());
            assertThat(metrics.history("team", "app")).hasSize(150);
            verify(inventory).getOwnedWorkload("team", "app");
        } finally {
            metrics.close();
        }
    }

    @Test
    void slowClusterDoesNotBlockSchedulerOrStartOverlappingCollection() throws Exception {
        var cluster = mock(ClusterEntity.class);
        when(cluster.getId()).thenReturn("cluster");
        when(cluster.getMode()).thenReturn(ClusterMode.KUBERNETES);
        var clusters = mock(ClusterRepository.class);
        when(clusters.findAll()).thenReturn(List.of(cluster));
        var workloads = mock(WorkloadRepository.class);
        var workload = mock(WorkloadEntity.class);
        when(workload.getId()).thenReturn("workload");
        when(workload.getNamespace()).thenReturn("demo");
        when(workload.getName()).thenReturn("app");
        when(workloads.findByClusterIdOrderByNamespaceAscNameAsc("cluster")).thenReturn(List.of(workload));
        var clients = mock(ClusterClientResolver.class);
        var entered = new CountDownLatch(1);
        var release = new CountDownLatch(1);
        when(clients.collectMetrics(cluster, null)).thenAnswer(invocation -> {
            entered.countDown();
            release.await(5, TimeUnit.SECONDS);
            return List.of();
        });
        var registry = new SimpleMeterRegistry();
        var metrics = new LiveMetricsService(clusters, workloads, mock(ClusterWorkloadService.class), clients, registry);
        try {
            metrics.collect();
            assertThat(entered.await(3, TimeUnit.SECONDS)).isTrue();
            org.junit.jupiter.api.Assertions.assertTimeoutPreemptively(Duration.ofSeconds(2), metrics::collect);
            verify(clients, times(1)).collectMetrics(cluster, null);
            release.countDown();
            await().atMost(Duration.ofSeconds(3)).untilAsserted(() -> assertThat(registry.timer("tracepulse.metrics.collection.duration").count()).isEqualTo(1));
        } finally {
            release.countDown();
            metrics.close();
        }
    }

    @Test
    void publishesDirectCollectionDurationAndLeavesInitialSnapshotUnmeasured() throws IOException {
        var cluster = mock(ClusterEntity.class);
        when(cluster.getId()).thenReturn("cluster");
        when(cluster.getOrganizationId()).thenReturn("organization");
        when(cluster.getMode()).thenReturn(ClusterMode.KUBERNETES);
        var clusters = mock(ClusterRepository.class);
        when(clusters.findAll()).thenReturn(List.of(cluster));
        var inventory = mock(ClusterWorkloadService.class);
        when(inventory.getCluster("organization", "cluster")).thenReturn(cluster);
        var workloads = mock(WorkloadRepository.class);
        when(workloads.findByClusterIdOrderByNamespaceAscNameAsc("cluster")).thenReturn(List.of());
        var metrics = new LiveMetricsService(clusters, workloads, inventory,
                mock(ClusterClientResolver.class), new SimpleMeterRegistry());
        try (var emitters = mockConstruction(SseEmitter.class)) {
            var emitter = metrics.subscribe("organization", "cluster");
            metrics.collect();
            var events = ArgumentCaptor.forClass(SseEmitter.SseEventBuilder.class);
            await().atMost(Duration.ofSeconds(3)).untilAsserted(() -> verify(emitter, times(2)).send(any(SseEmitter.SseEventBuilder.class)));
            verify(emitter, times(2)).send(events.capture());
            var snapshots = events.getAllValues().stream()
                    .flatMap(event -> event.build().stream())
                    .map(part -> part.getData())
                    .filter(LiveMetricsService.Snapshot.class::isInstance)
                    .map(LiveMetricsService.Snapshot.class::cast).toList();
            assertThat(snapshots).hasSize(2);
            assertThat(snapshots.getFirst().collectionDurationMs()).isNull();
            assertThat(snapshots.getLast().collectionDurationMs()).isGreaterThanOrEqualTo(0);
        }
    }

    @Test
    void dropsDisconnectedStreamWithoutInterruptingMetricsAcceptance() throws IOException {
        var cluster = mock(ClusterEntity.class);
        when(cluster.getId()).thenReturn("cluster");
        when(cluster.getOrganizationId()).thenReturn("organization");
        var inventory = mock(ClusterWorkloadService.class);
        when(inventory.getCluster("organization", "cluster")).thenReturn(cluster);
        var workloads = mock(WorkloadRepository.class);
        when(workloads.findByClusterIdOrderByNamespaceAscNameAsc("cluster")).thenReturn(List.of());
        var registry = new SimpleMeterRegistry();
        var metrics = new LiveMetricsService(mock(ClusterRepository.class), workloads, inventory,
                mock(ClusterClientResolver.class), registry);

        try (var emitters = mockConstruction(SseEmitter.class, (emitter, context) -> {
            if (context.getCount() == 1) {
                doNothing().doThrow(new IOException("Client disconnected"))
                        .when(emitter).send(any(SseEmitter.SseEventBuilder.class));
                doThrow(new IllegalStateException("Async request already failed")).when(emitter).complete();
            }
        })) {
            var disconnected = metrics.subscribe("organization", "cluster");
            var connected = metrics.subscribe("organization", "cluster");

            assertThatCode(() -> metrics.acceptMetrics(cluster, List.of())).doesNotThrowAnyException();
            await().atMost(Duration.ofSeconds(3)).untilAsserted(() -> verify(connected, times(2)).send(any(SseEmitter.SseEventBuilder.class)));
            await().atMost(Duration.ofSeconds(3)).untilAsserted(() -> verify(disconnected, times(2)).send(any(SseEmitter.SseEventBuilder.class)));
            metrics.acceptMetrics(cluster, List.of());

            verify(disconnected, times(2)).send(any(SseEmitter.SseEventBuilder.class));
            verify(disconnected, never()).complete();
            await().atMost(Duration.ofSeconds(3)).untilAsserted(() -> verify(connected, times(3)).send(any(SseEmitter.SseEventBuilder.class)));
            org.assertj.core.api.Assertions.assertThat(registry.counter("tracepulse.metrics.stream.write.failures").count()).isEqualTo(1);
        }
    }

    @Test
    void slowSubscriberCannotBlockAnotherSubscriberOrPublisher() throws Exception {
        var cluster = mock(ClusterEntity.class);
        when(cluster.getId()).thenReturn("cluster");
        when(cluster.getOrganizationId()).thenReturn("organization");
        var inventory = mock(ClusterWorkloadService.class);
        when(inventory.getCluster("organization", "cluster")).thenReturn(cluster);
        var workloads = mock(WorkloadRepository.class);
        when(workloads.findByClusterIdOrderByNamespaceAscNameAsc("cluster")).thenReturn(List.of());
        var registry = new SimpleMeterRegistry();
        var metrics = new LiveMetricsService(mock(ClusterRepository.class), workloads, inventory,
                mock(ClusterClientResolver.class), registry);
        var blocked = new CountDownLatch(1);
        var release = new CountDownLatch(1);
        var sends = new AtomicInteger();
        try (var emitters = mockConstruction(SseEmitter.class, (emitter, context) -> {
            if (context.getCount() == 1) {
                org.mockito.Mockito.doAnswer(invocation -> {
                    if (sends.incrementAndGet() > 1) {
                        blocked.countDown();
                        release.await(5, TimeUnit.SECONDS);
                    }
                    return null;
                }).when(emitter).send(any(SseEmitter.SseEventBuilder.class));
            }
        })) {
            metrics.subscribe("organization", "cluster");
            var healthy = metrics.subscribe("organization", "cluster");
            metrics.acceptMetrics(cluster, List.of());
            assertThat(blocked.await(3, TimeUnit.SECONDS)).isTrue();
            await().atMost(Duration.ofSeconds(3)).untilAsserted(() -> verify(healthy, times(2)).send(any(SseEmitter.SseEventBuilder.class)));
            org.junit.jupiter.api.Assertions.assertTimeoutPreemptively(Duration.ofSeconds(2), () -> {
                metrics.acceptMetrics(cluster, List.of());
                metrics.acceptMetrics(cluster, List.of());
            });
            assertThat(registry.counter("tracepulse.metrics.stream.coalesced").count()).isGreaterThanOrEqualTo(1);
        } finally {
            release.countDown();
            metrics.close();
        }
    }
}
