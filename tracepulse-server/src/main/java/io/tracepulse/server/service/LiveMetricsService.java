package io.tracepulse.server.service;

import io.tracepulse.core.model.DeploymentMetrics;
import io.tracepulse.core.model.ClusterMode;
import io.tracepulse.core.model.WorkloadMetrics;
import io.tracepulse.server.domain.ClusterEntity;
import io.tracepulse.server.domain.WorkloadEntity;
import io.tracepulse.server.repository.ClusterRepository;
import io.tracepulse.server.repository.WorkloadRepository;
import io.micrometer.core.instrument.Counter;
import io.micrometer.core.instrument.MeterRegistry;
import io.micrometer.core.instrument.Timer;
import jakarta.annotation.PreDestroy;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Service;
import org.springframework.web.servlet.mvc.method.annotation.SseEmitter;

import java.io.IOException;
import java.time.Instant;
import java.util.ArrayDeque;
import java.util.Deque;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.Executors;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Semaphore;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicInteger;

@Service
public class LiveMetricsService {
    private static final Logger log = LoggerFactory.getLogger(LiveMetricsService.class);
    @org.springframework.beans.factory.annotation.Value("${tracepulse.metrics.history-limit:120}")
    private int historyLimit = 120;
    @org.springframework.beans.factory.annotation.Autowired
    private MetricArchive archive;
    private static final long STREAM_TIMEOUT_MS = TimeUnit.MINUTES.toMillis(5);

    private final ClusterRepository clusters;
    private final WorkloadRepository workloads;
    private final ClusterWorkloadService inventory;
    private final ClusterClientResolver clients;
    private final Map<String, Deque<WorkloadMetrics>> history = new ConcurrentHashMap<>();
    private final Map<SseEmitter, Subscription> subscriptions = new ConcurrentHashMap<>();
    private final Semaphore publishers = new Semaphore(8);
    private final java.util.Set<String> inFlight = ConcurrentHashMap.newKeySet();
    private final ExecutorService collectionExecutor = Executors.newVirtualThreadPerTaskExecutor();
    private final ExecutorService deliveryExecutor = Executors.newVirtualThreadPerTaskExecutor();
    private final AtomicInteger rotation = new AtomicInteger();
    private final Timer collectionTimer;
    private final Counter collectionFailures;
    private final Counter unavailableSamples;
    private final Counter streamWriteFailures;
    private final Counter coalescedSnapshots;

    public LiveMetricsService(ClusterRepository clusters, WorkloadRepository workloads,
                              ClusterWorkloadService inventory, ClusterClientResolver clients, MeterRegistry registry) {
        this.clusters = clusters;
        this.workloads = workloads;
        this.inventory = inventory;
        this.clients = clients;
        this.collectionTimer = registry.timer("tracepulse.metrics.collection.duration");
        this.collectionFailures = registry.counter("tracepulse.metrics.collection.failures");
        this.unavailableSamples = registry.counter("tracepulse.metrics.samples.unavailable");
        this.streamWriteFailures = registry.counter("tracepulse.metrics.stream.write.failures");
        this.coalescedSnapshots = registry.counter("tracepulse.metrics.stream.coalesced");
    }

    @Scheduled(fixedDelayString = "${tracepulse.metrics.interval-ms:500}", initialDelay = 2000)
    public void collect() {
        var candidates = clusters.findAll().stream().filter(cluster -> cluster.getMode() != ClusterMode.AGENT).toList();
        if (candidates.isEmpty()) return;
        int offset = Math.floorMod(rotation.getAndIncrement(), candidates.size());
        for (int index = 0; index < candidates.size(); index++) {
            var cluster = candidates.get((offset + index) % candidates.size());
            if (!inFlight.add(cluster.getId())) continue;
            if (!publishers.tryAcquire()) {
                inFlight.remove(cluster.getId());
                continue;
            }
            try {
                collectionExecutor.execute(() -> {
                    long started = System.nanoTime();
                    try {
                        collectCluster(cluster);
                    } catch (RuntimeException ex) {
                        collectionFailures.increment();
                        log.warn("Metrics collection failed for cluster {}", cluster.getId(), ex);
                    } finally {
                        collectionTimer.record(System.nanoTime() - started, TimeUnit.NANOSECONDS);
                        publishers.release();
                        inFlight.remove(cluster.getId());
                    }
                });
            } catch (java.util.concurrent.RejectedExecutionException ex) {
                publishers.release();
                inFlight.remove(cluster.getId());
            }
        }
    }

    private void collectCluster(ClusterEntity cluster) {
        long started = System.nanoTime();
        var registered = workloads.findByClusterIdOrderByNamespaceAscNameAsc(cluster.getId());
        if (registered.isEmpty()) {
            publish(cluster, List.of(), elapsedMs(started));
            return;
        }
        try {
            acceptMetrics(cluster, clients.collectMetrics(cluster, null), registered, started);
        } catch (RuntimeException ex) {
            collectionFailures.increment();
            log.debug("Metric source unavailable for cluster {}", cluster.getId(), ex);
            acceptMetrics(cluster, List.of(), registered, started);
        }
    }

    public void acceptMetrics(ClusterEntity cluster, List<DeploymentMetrics> collected) {
        acceptMetrics(cluster, collected, workloads.findByClusterIdOrderByNamespaceAscNameAsc(cluster.getId()), null);
    }

    private void acceptMetrics(ClusterEntity cluster, List<DeploymentMetrics> collected, List<WorkloadEntity> registered, Long started) {
        Map<List<String>, WorkloadMetrics> live = new HashMap<>();
        for (DeploymentMetrics result : collected) {
            live.put(List.of(result.namespace(), result.workload()), result.sample());
        }
        Instant now = Instant.now();
        List<WorkloadSample> points = registered.stream().map(workload -> {
            WorkloadMetrics point = live.getOrDefault(List.of(workload.getNamespace(), workload.getName()),
                    WorkloadMetrics.unavailable(now, workload.getDesiredReplicas(), workload.getReadyReplicas()));
            if (point.cpuPercent() == null && point.memoryBytes() == null
                    && point.requestsPerSecond() == null && point.p95LatencyMs() == null) {
                unavailableSamples.increment();
            }
            if (archive != null) archive.stage(workload.getId(), point);
            var series = history.computeIfAbsent(workload.getId(), id -> new ArrayDeque<>());
            synchronized (series) {
                while (series.size() >= Math.clamp(historyLimit, 1, 3600)) {
                    series.removeFirst();
                }
                series.addLast(point);
            }
            return view(workload, point);
        }).toList();
        publish(cluster, points, started == null ? null : elapsedMs(started));
    }

    public WorkloadMetrics latest(String workloadId) {
        var series = history.get(workloadId);
        if (series == null) {
            return null;
        }
        synchronized (series) {
            return series.peekLast();
        }
    }

    public List<WorkloadMetrics> history(String organization, String workloadId) {
        inventory.getOwnedWorkload(organization, workloadId);
        var series = history.get(workloadId);
        var combined = new java.util.ArrayList<WorkloadMetrics>();
        if (series != null) {
            synchronized (series) { combined.addAll(series); }
        }
        if (archive != null) {
            var timestamps = new java.util.HashSet<Instant>();
            for (var point : combined) timestamps.add(point.timestamp());
            for (var point : archive.recent(workloadId, Math.clamp(historyLimit, 1, 3600))) {
                if (!timestamps.contains(point.timestamp())) combined.add(point);
            }
            combined.sort(java.util.Comparator.comparing(WorkloadMetrics::timestamp));
        }
        return List.copyOf(combined);
    }

    public SseEmitter subscribe(String organization, String clusterId) {
        List<ClusterEntity> selection = clusterId == null
                ? inventory.listClusters(organization) : List.of(inventory.getCluster(organization, clusterId));
        SseEmitter emitter = new SseEmitter(STREAM_TIMEOUT_MS);
        Subscription subscription = new Subscription(organization, clusterId);
        Runnable cleanup = () -> {
            subscription.closed.set(true);
            subscriptions.remove(emitter, subscription);
        };
        emitter.onCompletion(cleanup);
        emitter.onTimeout(() -> {
            cleanup.run();
            emitter.complete();
        });
        emitter.onError(error -> cleanup.run());
        for (var cluster : selection) {
            var points = workloads.findByClusterIdOrderByNamespaceAscNameAsc(cluster.getId()).stream()
                    .map(w -> {
                        var point = latest(w.getId());
                        return view(w, point != null ? point : WorkloadMetrics.unavailable(
                                Instant.now(), w.getDesiredReplicas(), w.getReadyReplicas()));
                    }).toList();
            if (!send(emitter, SseEmitter.event().name("metrics").data(new Snapshot(cluster.getId(), Instant.now(), points, null)))) {
                subscription.closed.set(true);
                return emitter;
            }
        }
        if (selection.isEmpty()) {
            if (!send(emitter, SseEmitter.event().comment("Connected"))) {
                subscription.closed.set(true);
                return emitter;
            }
        }
        if (!subscription.closed.get()) {
            subscriptions.put(emitter, subscription);
            if (subscription.closed.get()) subscriptions.remove(emitter, subscription);
        }
        return emitter;
    }

    private static double elapsedMs(long started) {
        return (System.nanoTime() - started) / 1_000_000.0;
    }

    private void publish(ClusterEntity cluster, List<WorkloadSample> points, Double collectionDurationMs) {
        Snapshot snapshot = new Snapshot(cluster.getId(), Instant.now(), points, collectionDurationMs);
        subscriptions.forEach((emitter, subscription) -> {
            if (subscription.organization().equals(cluster.getOrganizationId())
                    && (subscription.clusterId() == null || subscription.clusterId().equals(cluster.getId()))) {
                if (subscription.pending.put(cluster.getId(), snapshot) != null) coalescedSnapshots.increment();
                startDelivery(emitter, subscription);
            }
        });
    }

    private void startDelivery(SseEmitter emitter, Subscription subscription) {
        if (subscription.closed.get() || !subscription.writing.compareAndSet(false, true)) return;
        try {
            deliveryExecutor.execute(() -> {
                try {
                    while (!subscription.closed.get()) {
                        var next = subscription.pending.entrySet().stream().findFirst().orElse(null);
                        if (next == null) break;
                        if (!subscription.pending.remove(next.getKey(), next.getValue())) continue;
                        if (!send(emitter, SseEmitter.event().name("metrics").data(next.getValue()))) return;
                    }
                } finally {
                    subscription.writing.set(false);
                    if (!subscription.closed.get() && !subscription.pending.isEmpty()) startDelivery(emitter, subscription);
                }
            });
        } catch (java.util.concurrent.RejectedExecutionException ex) {
            subscription.writing.set(false);
        }
    }

    private boolean send(SseEmitter emitter, SseEmitter.SseEventBuilder event) {
        try {
            emitter.send(event);
            return true;
        } catch (IOException | IllegalStateException ex) {
            streamWriteFailures.increment();
            // The servlet container handles a failed async write. Completing here can race with its error callback.
            var removed = subscriptions.remove(emitter);
            if (removed != null) removed.closed.set(true);
            return false;
        }
    }

    private static WorkloadSample view(WorkloadEntity workload, WorkloadMetrics point) {
        return new WorkloadSample(workload.getId(), workload.getNamespace(), workload.getName(), point);
    }

    @PreDestroy
    void close() {
        subscriptions.forEach((emitter, subscription) -> {
            subscription.closed.set(true);
            emitter.complete();
        });
        subscriptions.clear();
        collectionExecutor.shutdownNow();
        deliveryExecutor.shutdownNow();
    }

    private static final class Subscription {
        private final String organization;
        private final String clusterId;
        private final Map<String, Snapshot> pending = new ConcurrentHashMap<>();
        private final AtomicBoolean writing = new AtomicBoolean();
        private final AtomicBoolean closed = new AtomicBoolean();
        private Subscription(String organization, String clusterId) { this.organization = organization; this.clusterId = clusterId; }
        String organization() { return organization; }
        String clusterId() { return clusterId; }
    }
    public record Snapshot(String clusterId, Instant timestamp, List<WorkloadSample> workloads, Double collectionDurationMs) {}
    public record WorkloadSample(String workloadId, String namespace, String name, WorkloadMetrics sample) {}
}
