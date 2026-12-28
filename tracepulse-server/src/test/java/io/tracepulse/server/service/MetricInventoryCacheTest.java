package io.tracepulse.server.service;

import io.tracepulse.core.model.WorkloadSummary;
import org.junit.jupiter.api.Test;

import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicLong;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

class MetricInventoryCacheTest {
    @Test
    void concurrentCollectionsShareOneRefreshPerCluster() throws Exception {
        var cache = new MetricInventoryCache(1000, System::nanoTime);
        var loads = new AtomicInteger();
        var start = new CountDownLatch(1);
        try (var executor = Executors.newVirtualThreadPerTaskExecutor()) {
            var futures = java.util.stream.IntStream.range(0, 40).mapToObj(index -> executor.submit(() -> {
                start.await();
                String cluster = "cluster-" + (index % 4);
                return cache.get(cluster, null, () -> {
                    loads.incrementAndGet();
                    return List.of(new WorkloadSummary(cluster, "demo", "api", "Deployment", 1, 1, 1,
                            "image", Map.of(), Instant.EPOCH));
                }).getFirst().uid();
            })).toList();
            start.countDown();
            for (int index = 0; index < futures.size(); index++) {
                assertThat(futures.get(index).get(5, TimeUnit.SECONDS)).isEqualTo("cluster-" + (index % 4));
            }
            assertThat(loads).hasValue(4);
        }
    }

    @Test
    void scopesEntriesExpiresAndInvalidatesWithoutServingFailedRefresh() {
        var now = new AtomicLong();
        var calls = new AtomicInteger();
        var cache = new MetricInventoryCache(1000, now::get);
        var workload = new WorkloadSummary("uid", "demo", "api", "Deployment", 2, 2, 2,
                "image", Map.of(), Instant.EPOCH);
        java.util.function.Supplier<List<WorkloadSummary>> load = () -> {
            calls.incrementAndGet();
            return List.of(workload);
        };
        assertThat(cache.get("one", null, load)).containsExactly(workload);
        assertThat(cache.get("one", "", load)).containsExactly(workload);
        assertThat(calls).hasValue(1);
        cache.get("one", "demo", load);
        cache.get("two", null, load);
        assertThat(calls).hasValue(3);
        now.set(TimeUnit.MILLISECONDS.toNanos(1000));
        assertThatThrownBy(() -> cache.get("one", null, () -> { throw new IllegalStateException("unavailable"); }))
                .isInstanceOf(IllegalStateException.class);
        cache.get("one", null, load);
        assertThat(calls).hasValue(4);
        cache.invalidate("one");
        cache.get("one", null, load);
        assertThat(calls).hasValue(5);
    }

    @Test
    void allowsCacheToBeDisabledAndRejectsUnsafeBounds() {
        var count = new AtomicInteger();
        var cache = new MetricInventoryCache(0, System::nanoTime);
        cache.get("one", null, () -> { count.incrementAndGet(); return List.of(); });
        cache.get("one", null, () -> { count.incrementAndGet(); return List.of(); });
        assertThat(count).hasValue(2);
        assertThatThrownBy(() -> new MetricInventoryCache(5001, System::nanoTime))
                .isInstanceOf(IllegalArgumentException.class);
    }
}
