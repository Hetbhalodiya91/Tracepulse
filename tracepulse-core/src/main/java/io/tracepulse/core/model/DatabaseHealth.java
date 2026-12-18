package io.tracepulse.core.model;

import io.tracepulse.core.scaling.ConnectionBudget;

import java.time.Instant;
import java.util.List;

public record DatabaseHealth(Status status, Instant observedAt, ConnectionBudget connections,
                             List<Finding> findings, List<String> unavailableRules) {
    public enum Status { UNCONFIGURED, WAITING, HEALTHY, DEGRADED, UNREACHABLE }

    public static DatabaseHealth unmeasured(Status status) {
        return new DatabaseHealth(status, null, null, List.of(), List.of());
    }

    public record Finding(String code, String summary, String recommendation) {}
}
