package io.tracepulse.server.service;

import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.ObjectMapper;
import io.tracepulse.core.model.WorkloadMetrics;
import jakarta.annotation.PreDestroy;
import java.sql.Timestamp;
import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.*;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.atomic.AtomicLong;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Service;
import org.springframework.transaction.support.TransactionTemplate;

@Service
public class MetricArchive {
    private final Map<String, WorkloadMetrics> pending = new ConcurrentHashMap<>();
    private final JdbcTemplate db;
    private final ObjectMapper json;
    private final TransactionTemplate tx;
    public final AtomicLong failures = new AtomicLong();
    @Value("${tracepulse.retention.raw-days:30}") int rawDays;
    @Value("${tracepulse.retention.hourly-days:365}") int hourlyDays;
    @Value("${tracepulse.retention.decisions-days:90}") int decisionDays;
    @Value("${tracepulse.retention.incidents-days:365}") int incidentDays;
    @Value("${tracepulse.retention.audit-days:365}") int auditDays;

    public MetricArchive(JdbcTemplate db, ObjectMapper json, TransactionTemplate tx) {
        this.db = db;
        this.json = json;
        this.tx = tx;
    }

    void stage(String id, WorkloadMetrics sample) {
        if (sample.timestamp() != null) pending.merge(id, sample,
                (a, b) -> a.timestamp().isAfter(b.timestamp()) ? a : b);
    }

    @PreDestroy
    @Scheduled(fixedDelayString = "${tracepulse.metrics.archive-ms:30000}")
    public synchronized void flush() {
        if (pending.isEmpty()) return;
        var batch = new HashMap<>(pending);
        try {
            var rows = new ArrayList<Object[]>();
            for (var entry : batch.entrySet()) {
                var p = entry.getValue();
                var ts = Timestamp.from(p.timestamp().truncatedTo(ChronoUnit.MICROS));
                rows.add(new Object[]{entry.getKey(), ts, Timestamp.from(p.timestamp().truncatedTo(ChronoUnit.HOURS)),
                        p.cpuPercent(), p.memoryBytes(), p.requestsPerSecond(), json.writeValueAsString(p), entry.getKey(), entry.getKey(), ts});
            }
            tx.executeWithoutResult(status -> db.batchUpdate("""
                    INSERT INTO metric_samples(workload_id,captured_at,hour_start,cpu,memory_bytes,requests,sample)
                    SELECT ?,?,?,?,?,?,? WHERE EXISTS (SELECT 1 FROM workloads WHERE id=?)
                    AND NOT EXISTS (SELECT 1 FROM metric_samples WHERE workload_id=? AND captured_at=?)
                    """, rows));
            batch.forEach((id, point) -> pending.remove(id, point));
        } catch (RuntimeException | JsonProcessingException failure) {
            failures.incrementAndGet();
            LoggerFactory.getLogger(getClass()).error("Metric archive flush failed ({})", failure.getClass().getSimpleName());
        }
    }

    @Value("${tracepulse.history-cache.enabled:false}") boolean sharedCache;

    // Only archived history, after the caller has checked ownership. Live and policy reads bypass this.
    List<WorkloadMetrics> recent(String id, int limit) {
        if (!sharedCache) return loadRecent(id, limit);
        try {
            var hit = db.queryForList("SELECT payload FROM tp_history_cache WHERE workload_id=? AND row_limit=? AND expires_at>clock_timestamp()",
                    String.class, id, limit);
            if (!hit.isEmpty()) return List.of(json.readValue(hit.getFirst(), WorkloadMetrics[].class));
        } catch (RuntimeException | JsonProcessingException unavailable) {
            cacheFailure();
            return loadRecent(id, limit);
        }
        var samples = loadRecent(id, limit);
        try {
            String payload = json.writeValueAsString(samples);
            if (payload.length() <= 1500000) {
                db.update("""
                    INSERT INTO tp_history_cache(workload_id,row_limit,payload,expires_at)
                    VALUES (?,?,?,clock_timestamp()+interval '2 seconds')
                    ON CONFLICT(workload_id,row_limit) DO UPDATE SET payload=excluded.payload,expires_at=excluded.expires_at
                    WHERE tp_history_cache.expires_at<=clock_timestamp()
                    """, id, limit, payload);
            }
        } catch (RuntimeException | JsonProcessingException unavailable) { cacheFailure(); }
        return samples;
    }

    private final AtomicLong cacheErrors = new AtomicLong();
    private void cacheFailure() {
        if (cacheErrors.getAndIncrement() % 1000 == 0)
            LoggerFactory.getLogger(getClass()).warn("Shared history cache unavailable, using archive directly");
    }

    @Scheduled(fixedDelay = 60000)
    void evictExpired() {
        if (sharedCache) {
            try { db.update("DELETE FROM tp_history_cache WHERE expires_at<=clock_timestamp()"); }
            catch (RuntimeException unavailable) { cacheFailure(); }
        }
    }

    private List<WorkloadMetrics> loadRecent(String id, int limit) {
        return db.query("SELECT sample FROM metric_samples WHERE workload_id=? ORDER BY captured_at DESC LIMIT ?",
                (rs, n) -> {
                    try { return json.readValue(rs.getString(1), WorkloadMetrics.class); }
                    catch (JsonProcessingException e) { throw new java.sql.SQLException("Invalid metric sample", e); }
                }, id, limit);
    }

    private Timestamp cutoff(int days) {
        if (days < 1) throw new IllegalArgumentException("Retention must be positive");
        return Timestamp.from(Instant.now().minus(days, ChronoUnit.DAYS));
    }

    @Scheduled(initialDelay = 60000, fixedDelay = 3600000)
    public void maintain() {
        var end = Timestamp.from(Instant.now().truncatedTo(ChronoUnit.HOURS));
        tx.executeWithoutResult(status -> {
            var last = db.queryForObject("SELECT max(hour_start) FROM metric_hours", Timestamp.class);
            var start = cutoff(rawDays);
            if (last != null && last.after(start)) start = last;
            db.update("DELETE FROM metric_hours WHERE hour_start>=?", start);
            db.update("""
                    INSERT INTO metric_hours(workload_id,hour_start,samples,avg_cpu,avg_memory_bytes,avg_requests)
                    SELECT workload_id,hour_start,count(*),avg(cpu),avg(memory_bytes),avg(requests)
                    FROM metric_samples WHERE hour_start>=? AND hour_start<? GROUP BY workload_id,hour_start
                    """, start, end);
            db.update("DELETE FROM metric_samples WHERE captured_at<?", cutoff(rawDays));
            db.update("DELETE FROM metric_hours WHERE hour_start<?", cutoff(hourlyDays));
            db.update("DELETE FROM scaling_decisions WHERE evaluated_at<?", cutoff(decisionDays));
            db.update("DELETE FROM database_incidents WHERE resolved_at IS NOT NULL AND resolved_at<?", cutoff(incidentDays));
            db.update("DELETE FROM audit_logs WHERE created_at<?", cutoff(auditDays));
        });
    }
}
