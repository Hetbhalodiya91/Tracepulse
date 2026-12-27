package io.tracepulse.server.intelligence;

import io.tracepulse.core.model.ScalingMode;
import io.tracepulse.core.intelligence.DemandForecast;
import io.tracepulse.core.model.WorkloadMetrics;
import io.tracepulse.core.scaling.ConnectionBudget;
import io.tracepulse.core.scaling.ScalingEngine;
import io.tracepulse.core.scaling.ScalingPolicy;
import io.tracepulse.server.intelligence.HistoricalMetrics.Sample;
import io.tracepulse.server.intelligence.HistoricalMetrics.Signal;

import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.EnumSet;
import java.util.List;
import java.util.Set;

import static io.tracepulse.server.intelligence.HistoricalMetrics.Signal.*;

final class ScalingReplay {
    static final Set<Signal> SIGNALS = EnumSet.of(CPU_PERCENT, MEMORY_BYTES, REQUESTS_PER_SECOND, DESIRED_REPLICAS,
            READY_REPLICAS, USABLE_CONNECTIONS, CONNECTED_CLIENTS, DB_SATURATED, CONTROLLER_CONFLICT);

    private ScalingReplay() {}

    static Result run(List<Sample> samples, int stepSeconds, Scenario scenario) {
        if (samples.isEmpty() || samples.getFirst().value(DESIRED_REPLICAS) == null
                || samples.getFirst().value(READY_REPLICAS) == null) {
            return new Result(scenario.name(), "UNAVAILABLE", null, List.of(),
                    "The first timestamp requires recorded desired and ready replicas.");
        }
        int replicas = samples.getFirst().value(DESIRED_REPLICAS).intValue();
        int ready = Math.min(replicas, samples.getFirst().value(READY_REPLICAS).intValue());
        List<Instant> pending = new ArrayList<>();
        for (int pod = ready; pod < replicas; pod++) {
            pending.add(samples.getFirst().timestamp().plusSeconds(scenario.startupSeconds()));
        }
        var scalingState = ScalingEngine.State.empty();
        int up = 0, down = 0, dbGuards = 0, constraints = 0, peak = replicas, coverage = 0;
        double simulatedHours = 0, actualHours = 0, comparableHours = 0, excessHours = 0, insufficientMinutes = 0;
        List<Frame> frames = new ArrayList<>();
        List<DemandForecast.Observation> trafficHistory = new ArrayList<>();
        for (int index = 0; index < samples.size(); index++) {
            Sample observed = samples.get(index);
            Instant time = observed.timestamp();
            int beforeReady = pending.size();
            pending.removeIf(at -> !at.isAfter(time));
            ready += beforeReady - pending.size();

            Double measuredReady = observed.value(READY_REPLICAS);
            Double cpu = utilization(observed.value(CPU_PERCENT), measuredReady, ready, 0);
            Double memory = utilization(observed.value(MEMORY_BYTES), measuredReady, ready, 0.6);
            var input = new WorkloadMetrics(time, cpu, memory, observed.value(REQUESTS_PER_SECOND), null, replicas, ready);
            if (cpu != null || memory != null || input.requestsPerSecond() != null) {
                coverage++;
            }
            ScalingPolicy policy = scheduledPolicy(scenario, time);
            boolean conflict = Double.valueOf(1).equals(observed.value(CONTROLLER_CONFLICT));
            Integer dbCap = databaseCap(observed, replicas, ready, policy.connectionsPerPod());
            Integer prediction = prediction(scenario, trafficHistory, time, stepSeconds);
            var evaluation = ScalingEngine.evaluate(policy, input, replicas, scalingState, time, dbCap, conflict, prediction);
            if (input.requestsPerSecond() != null) {
                trafficHistory.add(new DemandForecast.Observation(time, input.requestsPerSecond()));
            }
            var decision = evaluation.decision();
            scalingState = evaluation.state();
            if ("DATABASE_CAP".equals(decision.action())) {
                dbGuards++;
            }
            if (List.of("DATABASE_CAP", "CONTROLLER_CONFLICT", "METRICS_UNAVAILABLE", "RATE_LIMITED",
                    "STABILIZING").contains(decision.action())) {
                constraints++;
            }
            if ("SCALE".equals(decision.action())) {
                int target = decision.desiredReplicas();
                if (target > replicas) {
                    up++;
                    for (int pod = replicas; pod < target; pod++) {
                        if (scenario.startupSeconds() == 0) {
                            ready++;
                        } else {
                            pending.add(time.plusSeconds(scenario.startupSeconds()));
                        }
                    }
                } else {
                    down++;
                    while (pending.size() > Math.max(0, target - ready)) {
                        pending.removeLast();
                    }
                    ready = Math.min(ready, target);
                }
                replicas = target;
                scalingState = evaluation.afterScale();
            }
            peak = Math.max(peak, replicas);
            Double actual = observed.value(DESIRED_REPLICAS);
            Double traffic = observed.value(REQUESTS_PER_SECOND);
            Double targetTraffic = policy.targetRequestsPerSecondPerPod();
            Double modeledCapacity = targetTraffic == null ? null : ready * targetTraffic;
            boolean shortage = modeledCapacity != null && traffic != null && traffic > modeledCapacity;
            if (index + 1 < samples.size()) {
                double duration = Math.min(stepSeconds, Duration.between(time, samples.get(index + 1).timestamp()).getSeconds()) / 3600.0;
                simulatedHours += replicas * duration;
                if (actual != null) {
                    actualHours += actual * duration;
                    comparableHours += replicas * duration;
                }
                if (shortage) {
                    insufficientMinutes += duration * 60;
                } else if (modeledCapacity != null && traffic != null) {
                    excessHours += Math.max(0, ready - Math.ceil(traffic / targetTraffic)) * duration;
                }
            }
            frames.add(new Frame(time, actual, replicas, ready, traffic, modeledCapacity, cpu, memory,
                    observed.value(CONTROLLER_CONFLICT) != null, prediction, decision));
        }
        var summary = new Summary(up, down, peak, dbGuards, constraints, coverage, simulatedHours,
                actualHours, actualHours - comparableHours, excessHours, insufficientMinutes);
        return new Result(scenario.name(), coverage == 0 ? "UNAVAILABLE" : "ESTIMATED", summary, List.copyOf(frames),
                "CPU is distributed across ready pods. Memory assumes 60% per-pod overhead. "
                        + "Database pressure and traffic capacity are modeled. Unknown controller state is shown per sample.");
    }

    private static Integer prediction(Scenario scenario, List<DemandForecast.Observation> observed, Instant now, int stepSeconds) {
        if (scenario.predictionHorizonMinutes() == null) {
            return null;
        }
        var projected = DemandForecast.project(observed, now, now.plusSeconds(scenario.predictionHorizonMinutes() * 60L),
                stepSeconds, DemandForecast.Method.EXPONENTIAL);
        return projected.isPresent() ? (int) Math.ceil(projected.getAsDouble() / scenario.policy().targetRequestsPerSecondPerPod()) : null;
    }

    private static ScalingPolicy scheduledPolicy(Scenario scenario, Instant at) {
        var policy = scenario.policy();
        int floor = scenario.schedule() != null && !at.isBefore(scenario.schedule().start())
                && at.isBefore(scenario.schedule().end()) ? scenario.schedule().minReplicas() : policy.minReplicas();
        return new ScalingPolicy(policy.mode(), floor, policy.maxReplicas(), policy.targetCpuPercent(),
                policy.targetRequestsPerSecondPerPod(), policy.targetMemoryBytesPerPod(),
                policy.scaleUpStabilizationSeconds(), policy.scaleDownStabilizationSeconds(), policy.maxPodsPerMinute(),
                policy.connectionsPerPod());
    }

    private static Double utilization(Double value, Double actualReady, int ready, double fixedFraction) {
        if (value == null || actualReady == null || actualReady == 0 || ready == 0) {
            return null;
        }
        if (fixedFraction == 0) {
            return value * actualReady / ready;
        }
        return value * (1 - fixedFraction + fixedFraction * ready / actualReady);
    }

    private static Integer databaseCap(Sample sample, int replicas, int ready, int connectionsPerPod) {
        if (connectionsPerPod == 0) {
            return null;
        }
        Double usable = sample.value(USABLE_CONNECTIONS);
        Double connected = sample.value(CONNECTED_CLIENTS);
        Double historicalReady = sample.value(READY_REPLICAS);
        Double saturated = sample.value(DB_SATURATED);
        if (usable == null || connected == null || saturated == null || historicalReady == null) {
            return replicas;
        }
        double projected = connected + (ready - historicalReady) * connectionsPerPod;
        var budget = new ConnectionBudget(usable.intValue(), (int) Math.clamp(projected, 0, Integer.MAX_VALUE), saturated == 1);
        return budget.replicaCap(replicas, ready, connectionsPerPod);
    }

    public record Scenario(String name, ScalingPolicy policy, int startupSeconds, ScheduledFloor schedule,
                           Integer predictionHorizonMinutes) {
        Scenario(String name, ScalingPolicy policy, int startupSeconds, ScheduledFloor schedule) {
            this(name, policy, startupSeconds, schedule, null);
        }

        void validate() {
            if (name == null || name.isBlank() || name.length() > 60 || policy == null
                    || startupSeconds < 0 || startupSeconds > 3600) {
                throw new IllegalArgumentException("Provide a policy name and a pod startup delay from 0 to 3600 seconds");
            }
            policy.validate();
            if (predictionHorizonMinutes != null && (!List.of(15, 30, 60).contains(predictionHorizonMinutes)
                    || policy.targetRequestsPerSecondPerPod() == null)) {
                throw new IllegalArgumentException("The predictive replay requires a per-pod traffic target and a supported horizon");
            }
            if (schedule != null && (schedule.start() == null || schedule.end() == null
                    || !schedule.end().isAfter(schedule.start()) || schedule.minReplicas() < policy.minReplicas()
                    || schedule.minReplicas() > policy.maxReplicas())) {
                throw new IllegalArgumentException("The scheduled floor must fit within policy limits and have an ordered time range");
            }
        }
    }

    public record ScheduledFloor(Instant start, Instant end, int minReplicas) {}
    public record Frame(Instant timestamp, Double actualReplicas, int simulatedReplicas, int simulatedReadyReplicas,
                        Double requestsPerSecond, Double estimatedCapacity, Double modeledCpuPercent,
                        Double modeledMemoryBytes, boolean controllerStateObserved, Integer predictiveReplicas,
                        ScalingEngine.Decision decision) {}

    public record Summary(int scaleUps, int scaleDowns, int maxReplicas, int databaseGuardPeriods,
                          int constraintPeriods, int samplesWithMetrics, double simulatedPodHours, double observedPodHours,
                          double recoverablePodHours, double excessReadyPodHours, double insufficientCapacityMinutes) {}

    public record Result(String scenario, String status, Summary summary, List<Frame> timeline, String explanation) {}
}
