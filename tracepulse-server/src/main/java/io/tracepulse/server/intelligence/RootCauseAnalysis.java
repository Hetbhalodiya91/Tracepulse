package io.tracepulse.server.intelligence;

import io.tracepulse.server.intelligence.HistoricalMetrics.Sample;
import io.tracepulse.server.intelligence.HistoricalMetrics.Signal;
import io.tracepulse.server.service.DatabaseIncidents;

import java.time.Instant;
import java.util.Comparator;
import java.util.EnumSet;
import java.util.List;
import java.util.Set;
import java.util.function.Predicate;

import static io.tracepulse.server.intelligence.HistoricalMetrics.Signal.*;

final class RootCauseAnalysis {
    static final Set<Signal> SIGNALS = EnumSet.of(CPU_PERCENT, CPU_THROTTLE_RATIO, OOM_EVENTS, POD_RESTARTS,
            PENDING_PODS, READY_REPLICAS, DESIRED_REPLICAS, CRASH_LOOP_PODS, P95_LATENCY_MS, ERROR_RATIO,
            USABLE_CONNECTIONS, CONNECTED_CLIENTS, DB_SATURATED, DB_LOCKS, DB_SLOW_QUERIES, DB_LONG_TRANSACTIONS,
            DB_IO_PRESSURE_RATIO, ROLLOUT_FAILED, NETWORK_ERROR_RATIO, EXTERNAL_ERROR_RATIO);

    private RootCauseAnalysis() {}

    static Result evaluate(List<Sample> samples, Options options, List<DatabaseIncidents.Incident> incidents) {
        Predicate<Sample> impact = sample -> over(sample, ERROR_RATIO, options.errorRatio())
                || over(sample, P95_LATENCY_MS, options.latencyMs()) || readinessGap(sample);
        var rules = List.of(
                new Rule("APP-CPU", "CPU saturation or throttling", "WARNING", List.of(CPU_PERCENT, CPU_THROTTLE_RATIO),
                        sample -> over(sample, CPU_PERCENT, options.cpuPercent()) || over(sample, CPU_THROTTLE_RATIO, 0.10),
                        sample -> below(sample, CPU_PERCENT, 40) && below(sample, CPU_THROTTLE_RATIO, 0.02),
                        "Inspect per-container CPU requests, throttling and demand before changing replica limits."),
                new Rule("APP-MEM", "Memory pressure and OOM restarts", "CRITICAL", List.of(OOM_EVENTS, POD_RESTARTS),
                        sample -> positive(sample, OOM_EVENTS), sample -> below(sample, OOM_EVENTS, 1),
                        "Review container memory limits, working set and recent changes. Investigate leaks."),
                new Rule("APP-PODS", "Pod startup or scheduling failure", "WARNING",
                        List.of(PENDING_PODS, CRASH_LOOP_PODS, READY_REPLICAS, DESIRED_REPLICAS),
                        sample -> positive(sample, PENDING_PODS) || positive(sample, CRASH_LOOP_PODS),
                        sample -> !readinessGap(sample) && sample.value(READY_REPLICAS) != null
                                && sample.value(DESIRED_REPLICAS) != null,
                        "Inspect pod events, scheduling capacity, image pulls and readiness probes."),
                new Rule("DB-CONN", "PostgreSQL connection pressure or lock contention", "CRITICAL",
                        List.of(DB_SATURATED, USABLE_CONNECTIONS, CONNECTED_CLIENTS, DB_LOCKS),
                        sample -> positive(sample, DB_SATURATED) || positive(sample, DB_LOCKS)
                                || connectionRatio(sample) >= options.dbConnectionRatio(),
                        sample -> connectionRatio(sample) >= 0 && connectionRatio(sample) < 0.6 && below(sample, DB_LOCKS, 1),
                        "Inspect pool usage and blocked transactions before increasing application replicas."),
                new Rule("DB-IO", "Database work or I/O pressure", "WARNING",
                        List.of(DB_SLOW_QUERIES, DB_LONG_TRANSACTIONS, DB_IO_PRESSURE_RATIO),
                        sample -> positive(sample, DB_SLOW_QUERIES) || positive(sample, DB_LONG_TRANSACTIONS)
                                || over(sample, DB_IO_PRESSURE_RATIO, 0.8),
                        sample -> below(sample, DB_SLOW_QUERIES, 1) && below(sample, DB_LONG_TRANSACTIONS, 1)
                                && below(sample, DB_IO_PRESSURE_RATIO, 0.4),
                        "Inspect query duration, transactions and database I/O before tuning compute."),
                new Rule("APP-ROLLOUT", "Rollout progression failure", "CRITICAL", List.of(ROLLOUT_FAILED),
                        sample -> positive(sample, ROLLOUT_FAILED), sample -> below(sample, ROLLOUT_FAILED, 1),
                        "Inspect Kubernetes rollout events and compare the release with a stable baseline."),
                new Rule("DEP-NET", "Network or external dependency failures", "WARNING",
                        List.of(EXTERNAL_ERROR_RATIO, NETWORK_ERROR_RATIO),
                        sample -> over(sample, EXTERNAL_ERROR_RATIO, options.errorRatio())
                                || over(sample, NETWORK_ERROR_RATIO, options.errorRatio()),
                        sample -> below(sample, EXTERNAL_ERROR_RATIO, 0.01) && below(sample, NETWORK_ERROR_RATIO, 0.01),
                        "Trace failing requests and check dependency health, DNS and network policies.")
        );
        List<Sample> impacted = samples.stream().filter(impact).toList();
        var hypotheses = rules.stream().map(rule -> {
            var evidence = impacted.stream().filter(rule.supports()).map(sample -> evidence(sample, rule.signals())).toList();
            var contradictions = impacted.stream().filter(rule.contradicts()).map(sample -> evidence(sample, rule.signals())).toList();
            double confidence = Math.min(0.95, (double) evidence.size() / Math.max(3, impacted.size() + contradictions.size()));
            return new Hypothesis(rule.id(), rule.title(), rule.severity(), confidence, rule.signals(),
                    rule.remediation(), evidence, contradictions);
        }).filter(hypothesis -> hypothesis.supporting().size() >= options.minimumSamples())
                .sorted(Comparator.comparingDouble(Hypothesis::confidence).reversed().thenComparing(Hypothesis::rule))
                .toList();
        return new Result(hypotheses.isEmpty() ? "INSUFFICIENT_CORRELATION" : "HYPOTHESES", hypotheses, samples,
                incidents, "Evidence is correlated at each sample timestamp. Cluster database incidents provide context and may affect multiple workloads.");
    }

    private static Evidence evidence(Sample sample, List<Signal> signals) {
        var values = new java.util.EnumMap<Signal, Double>(Signal.class);
        for (Signal signal : signals) {
            if (sample.value(signal) != null) {
                values.put(signal, sample.value(signal));
            }
        }
        return new Evidence(sample.timestamp(), values);
    }

    private static boolean over(Sample sample, Signal signal, double threshold) {
        return sample.value(signal) != null && sample.value(signal) >= threshold;
    }

    private static boolean below(Sample sample, Signal signal, double threshold) {
        return sample.value(signal) != null && sample.value(signal) < threshold;
    }

    private static boolean positive(Sample sample, Signal signal) {
        return sample.value(signal) != null && sample.value(signal) > 0;
    }

    private static boolean readinessGap(Sample sample) {
        return sample.value(READY_REPLICAS) != null && sample.value(DESIRED_REPLICAS) != null
                && sample.value(READY_REPLICAS) < sample.value(DESIRED_REPLICAS);
    }

    private static double connectionRatio(Sample sample) {
        Double clients = sample.value(CONNECTED_CLIENTS);
        Double usable = sample.value(USABLE_CONNECTIONS);
        return clients == null || usable == null || usable <= 0 ? -1 : clients / usable;
    }

    public record Options(double cpuPercent, double errorRatio, double latencyMs, double dbConnectionRatio, int minimumSamples) {
        void validate() {
            if (!(cpuPercent > 0 && cpuPercent <= 10000 && errorRatio > 0 && errorRatio <= 1
                    && latencyMs > 0 && latencyMs <= 600000 && dbConnectionRatio > 0 && dbConnectionRatio <= 1)
                    || minimumSamples < 2 || minimumSamples > 60) {
                throw new IllegalArgumentException("Provide valid CPU, error rate, latency, database and minimum sample thresholds");
            }
        }
    }

    private record Rule(String id, String title, String severity, List<Signal> signals, Predicate<Sample> supports,
                        Predicate<Sample> contradicts, String remediation) {}
    public record Evidence(Instant timestamp, java.util.Map<Signal, Double> values) {}
    public record Hypothesis(String rule, String title, String severity, double confidence, List<Signal> evidenceSignals,
                             String remediation, List<Evidence> supporting, List<Evidence> contradictory) {}
    public record Result(String status, List<Hypothesis> hypotheses, List<Sample> timeline,
                         List<DatabaseIncidents.Incident> relatedIncidents, String explanation) {}
}
