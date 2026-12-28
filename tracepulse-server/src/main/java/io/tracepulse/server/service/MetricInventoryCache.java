package io.tracepulse.server.service;

import io.tracepulse.core.model.WorkloadSummary;

import java.util.List;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.TimeUnit;
import java.util.function.LongSupplier;
import java.util.function.Supplier;

/** Short-lived inventory cache used only for metrics collection, never for scaling reads. */
final class MetricInventoryCache {
    private final long ttlNanos;
    private final LongSupplier clock;
    private final Map<Key, Entry> entries = new ConcurrentHashMap<>();

    MetricInventoryCache(long ttlMs, LongSupplier clock) {
        if (ttlMs < 0 || ttlMs > 5000) throw new IllegalArgumentException("Inventory cache must be between 0 and 5000 ms");
        this.ttlNanos = TimeUnit.MILLISECONDS.toNanos(ttlMs);
        this.clock = clock;
    }

    List<WorkloadSummary> get(String clusterId, String namespace, Supplier<List<WorkloadSummary>> load) {
        if (ttlNanos == 0) return List.copyOf(load.get());
        var key = new Key(clusterId, namespace == null || namespace.isBlank() ? "" : namespace);
        return entries.compute(key, (ignored, entry) -> {
            if (entry != null && clock.getAsLong() - entry.createdAtNanos() < ttlNanos) return entry;
            // A failed refresh is propagated, never returned as a successful stale snapshot.
            return new Entry(List.copyOf(load.get()), clock.getAsLong());
        }).workloads();
    }

    void invalidate(String clusterId) {
        entries.keySet().removeIf(key -> key.clusterId().equals(clusterId));
    }

    private record Key(String clusterId, String namespace) {}
    private record Entry(List<WorkloadSummary> workloads, long createdAtNanos) {}
}
