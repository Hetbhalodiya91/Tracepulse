package io.tracepulse.core.scaling;

import io.tracepulse.core.model.ScalingMode;
import io.tracepulse.core.model.WorkloadMetrics;

import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.stream.Stream;

public final class ScalingEngine {
    private ScalingEngine() {}

    public static Evaluation evaluate(ScalingPolicy policy, WorkloadMetrics sample, int replicas, State state,
                                      Instant now, Integer databaseCap, boolean conflictingController) {
        return evaluate(policy, sample, replicas, state, now, databaseCap, conflictingController, null);
    }

    public static Evaluation evaluate(ScalingPolicy policy, WorkloadMetrics sample, int replicas, State state,
                                      Instant now, Integer databaseCap, boolean conflictingController,
                                      Integer predictiveReplicas) {
        var changes = state.changes().stream().filter(change -> change.at().isAfter(now.minusSeconds(60))).toList();
        State idle = new State(null, null, 0, changes);
        Integer cpu = policy.targetCpuPercent() == null || sample == null || stale(sample.cpuScrapedAt(), now) || !usable(sample.cpuPercent())
                ? null : ceil(replicas * sample.cpuPercent() / policy.targetCpuPercent());
        Integer traffic = policy.targetRequestsPerSecondPerPod() == null || sample == null || stale(sample.requestScrapedAt(), now) || !usable(sample.requestsPerSecond())
                ? null : ceil(sample.requestsPerSecond() / policy.targetRequestsPerSecondPerPod());
        Integer memory = policy.targetMemoryBytesPerPod() == null || sample == null || stale(sample.memoryScrapedAt(), now) || !usable(sample.memoryBytes())
                ? null : ceil(sample.memoryBytes() / policy.targetMemoryBytesPerPod());
        Decision base = new Decision(replicas, replicas, cpu, traffic, memory, databaseCap, "HOLD", now);
        if (policy.mode() == ScalingMode.PAUSED) {
            return new Evaluation(base.withTarget(replicas, "PAUSED"), idle);
        }
        int recommendation = Stream.of(cpu, traffic, memory).filter(java.util.Objects::nonNull)
                .max(Integer::compareTo).orElse(replicas);
        if (predictiveReplicas != null && predictiveReplicas > replicas) {
            recommendation = Math.max(recommendation, predictiveReplicas);
        }
        int target = Math.clamp(recommendation, policy.minReplicas(), policy.maxReplicas());
        boolean missingMetric = (policy.targetCpuPercent() != null && cpu == null)
                || (policy.targetRequestsPerSecondPerPod() != null && traffic == null)
                || (policy.targetMemoryBytesPerPod() != null && memory == null);
        if (conflictingController) {
            return new Evaluation(base.withTarget(replicas, "CONTROLLER_CONFLICT"), idle);
        }
        if (cpu == null && traffic == null && memory == null) {
            return new Evaluation(base.withTarget(replicas, "METRICS_UNAVAILABLE"), idle);
        }
        if (target == replicas || (target < replicas && missingMetric)) {
            return new Evaluation(base.withTarget(replicas, missingMetric ? "METRICS_UNAVAILABLE" : "HOLD"), idle);
        }
        if (target < replicas && sample.readyReplicas() < replicas) {
            return new Evaluation(base.withTarget(replicas, "REPLICAS_NOT_READY"), idle);
        }
        if (target > replicas && databaseCap != null) {
            target = Math.max(replicas, Math.min(databaseCap, target));
            if (target == replicas) {
                return new Evaluation(base.withTarget(replicas, "DATABASE_CAP"), idle);
            }
        }
        int direction = Integer.compare(target, replicas);
        int seconds = direction > 0 ? policy.scaleUpStabilizationSeconds() : policy.scaleDownStabilizationSeconds();
        Instant since = state.since() != null && state.direction() == direction && state.previousReplicas() != null
                && state.previousReplicas() == replicas ? state.since() : now;
        State pending = new State(since, replicas, direction, changes);
        if (now.isBefore(since.plusSeconds(seconds))) {
            return new Evaluation(base.withTarget(target, "STABILIZING"), pending);
        }
        int used = changes.stream().mapToInt(Change::pods).sum();
        int allowance = Math.max(0, policy.maxPodsPerMinute() - used);
        if (allowance == 0) {
            return new Evaluation(base.withTarget(replicas, "RATE_LIMITED"), pending);
        }
        target = replicas + direction * Math.min(allowance, Math.abs(target - replicas));
        String action = switch (policy.mode()) {
            case MONITOR -> "MONITOR";
            case RECOMMEND -> "RECOMMEND";
            case AUTOMATIC -> "SCALE";
            case PAUSED -> "PAUSED";
        };
        return new Evaluation(base.withTarget(target, action), pending);
    }

    private static boolean stale(Instant source, Instant now) {
        return source != null && (source.isBefore(now.minusSeconds(60)) || source.isAfter(now.plusSeconds(5)));
    }

    private static boolean usable(Double value) {
        return value != null && Double.isFinite(value) && value >= 0;
    }

    private static int ceil(double value) {
        return (int) Math.ceil(value);
    }

    public record Decision(int currentReplicas, int desiredReplicas, Integer cpuReplicas, Integer trafficReplicas,
                           Integer memoryReplicas, Integer databaseCap, String action, Instant evaluatedAt) {
        public Decision withTarget(int target, String nextAction) {
            return new Decision(currentReplicas, target, cpuReplicas, trafficReplicas, memoryReplicas,
                    databaseCap, nextAction, evaluatedAt);
        }
    }

    public record Evaluation(Decision decision, State state) {
        public State afterScale() {
            var changes = new ArrayList<>(state.changes());
            changes.add(new Change(decision.evaluatedAt(), Math.abs(decision.desiredReplicas() - decision.currentReplicas())));
            return new State(null, null, 0, List.copyOf(changes));
        }
    }

    public record State(Instant since, Integer previousReplicas, int direction, List<Change> changes) {
        public State {
            changes = changes == null ? List.of() : List.copyOf(changes);
        }

        public static State empty() {
            return new State(null, null, 0, List.of());
        }
    }

    public record Change(Instant at, int pods) {}
}
