package io.tracepulse.server.service;

import java.lang.management.ManagementFactory;
import java.lang.management.MemoryPoolMXBean;
import java.lang.management.MemoryType;
import java.util.ArrayDeque;
import org.slf4j.LoggerFactory;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;

@Component
final class HeapTrend {
    private final ArrayDeque<Long> retained = new ArrayDeque<>();
    private long collections = -1;

    // Sample after natural collections only. Growth is a diagnostic signal, not proof of a leak.
    @Scheduled(fixedDelay = 60000)
    void sample() {
        long count = ManagementFactory.getGarbageCollectorMXBeans().stream()
                .mapToLong(gc -> Math.max(0, gc.getCollectionCount())).sum();
        if (count == collections || count == 0) return;
        collections = count;
        long used = ManagementFactory.getMemoryPoolMXBeans().stream()
                .filter(pool -> pool.getType() == MemoryType.HEAP)
                .map(MemoryPoolMXBean::getCollectionUsage).filter(java.util.Objects::nonNull)
                .mapToLong(usage -> usage.getUsed()).sum();
        retained.add(used);
        if (retained.size() < 15) return;
        long max = Runtime.getRuntime().maxMemory();
        long first = retained.removeFirst();
        if (used > max * 0.75 && used - first > max * 0.15) {
            LoggerFactory.getLogger(getClass()).warn("Possible heap retention: post-GC bytes grew from {} to {} over 15 samples", first, used);
            retained.clear();
        }
    }
}
