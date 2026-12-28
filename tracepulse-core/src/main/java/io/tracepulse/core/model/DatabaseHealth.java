package io.tracepulse.core.model;

import io.tracepulse.core.scaling.ConnectionBudget;

import java.time.Instant;
import java.util.List;

public record DatabaseHealth(Status status, Instant observedAt, ConnectionBudget connections,
                             List<Finding> findings, List<String> unavailableRules, Activity activity) {
    public DatabaseHealth(Status status, Instant observedAt, ConnectionBudget connections,
                          List<Finding> findings, List<String> unavailableRules) {
        this(status, observedAt, connections, findings, unavailableRules, null);
    }
    public record Activity(long active, long idle, long slowQueries, long lockWaits,
                           long longTransactions, long idleTransactions, long deadlocks, Double cacheHitPercent) {}
    public enum Status { UNCONFIGURED, WAITING, HEALTHY, DEGRADED, UNREACHABLE }

    public static DatabaseHealth unmeasured(Status status) {
        return new DatabaseHealth(status, null, null, List.of(), List.of());
    }

    public record Finding(String code, String summary, String recommendation) {}
}
