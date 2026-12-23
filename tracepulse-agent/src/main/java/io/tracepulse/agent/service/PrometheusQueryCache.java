package io.tracepulse.agent.service;

import java.time.Instant;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.TimeUnit;
import java.util.function.LongSupplier;

/** Briefly reuses successful instant-query results; errors are never cached. */
final class PrometheusQueryCache {
    private static final int MAX_ENTRIES = 512;
    private final PrometheusMetrics prometheus;
    private final long ttlNanos;
    private final LongSupplier clock;
    private final ConcurrentHashMap<String, Entry> entries = new ConcurrentHashMap<>();

    PrometheusQueryCache(PrometheusMetrics prometheus, long ttlMs, LongSupplier clock) {
        if (ttlMs < 0 || ttlMs > 5000) throw new IllegalArgumentException("Prometheus query cache must be between 0 and 5000 ms");
        this.prometheus = prometheus;
        this.ttlNanos = TimeUnit.MILLISECONDS.toNanos(ttlMs);
        this.clock = clock;
    }

    Map<Map<String, String>, Double> query(String expression, Instant time) {
        if (ttlNanos == 0) return prometheus.query(expression, time);
        // Serve fresh immutable snapshots without serializing readers through compute.
        var cached = entries.get(expression);
        if (cached != null && clock.getAsLong() - cached.createdAt() < ttlNanos) return cached.values();
        if (cached == null && entries.size() >= MAX_ENTRIES) {
            long now = clock.getAsLong();
            entries.entrySet().removeIf(entry -> now - entry.getValue().createdAt() >= ttlNanos);
            if (entries.size() >= MAX_ENTRIES) return prometheus.query(expression, time);
        }
        return entries.compute(expression, (key, current) -> {
            if (current != null && clock.getAsLong() - current.createdAt() < ttlNanos) return current;
            // The query targets a fixed instant. Network time consumes its freshness budget.
            long started = clock.getAsLong();
            return new Entry(Map.copyOf(prometheus.query(expression, time)), started);
        }).values();
    }

    private record Entry(Map<Map<String, String>, Double> values, long createdAt) {}
}
