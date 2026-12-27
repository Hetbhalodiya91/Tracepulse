package io.tracepulse.server.intelligence;

import io.tracepulse.core.model.InfrastructureSnapshot;
import io.tracepulse.server.domain.WorkloadEntity;
import io.tracepulse.server.intelligence.HistoricalMetrics.Sample;
import io.tracepulse.server.intelligence.HistoricalMetrics.Signal;
import io.tracepulse.server.service.DatabaseIncidents;
import org.springframework.stereotype.Service;
import org.springframework.web.client.RestClientException;

import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.EnumSet;
import java.util.List;
import java.util.Objects;
import java.util.Set;

import static io.tracepulse.server.intelligence.HistoricalMetrics.Signal.*;

@Service
class ReleaseIntelligence {
    private static final Set<Signal> SIGNALS = EnumSet.of(REQUESTS_PER_SECOND, P95_LATENCY_MS, ERROR_RATIO,
            CPU_PERCENT, MEMORY_BYTES, DESIRED_REPLICAS, READY_REPLICAS, AVAILABLE_REPLICAS, POD_RESTARTS,
            ROLLOUT_FAILED, EXTERNAL_ERROR_RATIO, DB_SATURATED);
    private static final int STEP = 60;
    private final InfrastructureSnapshots infrastructure;
    private final HistoricalMetrics metrics;
    private final DatabaseIncidents incidents;

    ReleaseIntelligence(InfrastructureSnapshots infrastructure, HistoricalMetrics metrics, DatabaseIncidents incidents) {
        this.infrastructure = infrastructure;
        this.metrics = metrics;
        this.incidents = incidents;
    }

    Assessment inspect(String organization, WorkloadEntity workload, int windowMinutes, int minimumPoints) {
        if (windowMinutes < 10 || windowMinutes > 120 || minimumPoints < 5 || minimumPoints > windowMinutes) {
            throw new IllegalArgumentException("Use a 10 to 120 minute baseline with at least five samples");
        }
        var cluster = infrastructure.cluster(organization, workload.getClusterId());
        var snapshot = infrastructure.read(cluster, workload.getNamespace());
        var release = snapshot == null ? null : snapshot.releases().stream().filter(item ->
                item != null && workload.getName().equals(item.workload()) && Objects.equals(workload.getUid(), item.uid()))
                .findFirst().orElse(null);
        var current = release == null ? null : release.revisions().stream().filter(InfrastructureSnapshot.Revision::current)
                .findFirst().orElse(null);
        Instant now = Instant.now();
        if (current == null || current.createdAt() == null || snapshot.observedAt().isBefore(now.minusSeconds(180))) {
            return empty(snapshot, release, "Current revision or a fresh Kubernetes snapshot is unavailable.");
        }
        Instant boundary = current.createdAt();
        if (boundary.isAfter(now) || boundary.isBefore(now.minusSeconds(28 * 86400L))) {
            return empty(snapshot, release, "The current ReplicaSet creation time is outside the evaluation range.");
        }
        var overlapping = incidents.overlapping(organization, workload.getClusterId(), boundary, now);
        // Align only the Prometheus samples. Incident overlap starts at the exact ReplicaSet creation time.
        var sampleMinute = boundary.truncatedTo(ChronoUnit.MINUTES);
        var start = sampleMinute.minusSeconds(windowMinutes * 60L);
        var end = now.isBefore(sampleMinute.plusSeconds(windowMinutes * 60L))
                ? now.truncatedTo(ChronoUnit.MINUTES) : sampleMinute.plusSeconds(windowMinutes * 60L);
        try {
            var points = metrics.read(workload, new HistoricalMetrics.Window(start, end, STEP), SIGNALS);
            return compare(snapshot.observedAt(), release, current, points, overlapping, windowMinutes, minimumPoints);
        } catch (RestClientException ex) {
            return empty(snapshot, release, "Historical release telemetry is unavailable.");
        }
    }

    static Assessment compare(Instant observedAt, InfrastructureSnapshot.Release release, InfrastructureSnapshot.Revision current,
                              List<Sample> timeline, List<DatabaseIncidents.Incident> incidents, int minutes, int minimum) {
        Instant boundary = current.createdAt();
        var pre = timeline.stream().filter(point -> point.timestamp().isBefore(boundary)).toList();
        var post = timeline.stream().filter(point -> !point.timestamp().isBefore(boundary)).toList();
        var report = List.of(comparison(ERROR_RATIO, pre, post, minimum, 0.02),
                comparison(P95_LATENCY_MS, pre, post, minimum, 100),
                comparison(CPU_PERCENT, pre, post, minimum, 15),
                comparison(MEMORY_BYTES, pre, post, minimum, 50 * 1024 * 1024),
                comparison(POD_RESTARTS, pre, post, minimum, 1));
        boolean readiness = post.stream().filter(sample -> sample.value(AVAILABLE_REPLICAS) != null
                        && sample.value(DESIRED_REPLICAS) != null && sample.value(AVAILABLE_REPLICAS) < sample.value(DESIRED_REPLICAS))
                .count() >= minimum;
        boolean regression = release.rolloutFailed() || readiness || report.stream().anyMatch(Comparison::regression);
        var demand = comparison(REQUESTS_PER_SECOND, pre, post, minimum, 1);
        boolean hasConfounders = !incidents.isEmpty() || demand.regression() || demand.before() == null || demand.after() == null
                || demand.after() < demand.before() * 0.65 || post.stream().anyMatch(sample ->
                Objects.equals(1.0, sample.value(DB_SATURATED))
                        || sample.value(EXTERNAL_ERROR_RATIO) != null && sample.value(EXTERNAL_ERROR_RATIO) >= 0.05);
        var candidate = release.revisions().stream()
                .filter(revision -> revision.revision() < current.revision() && revision.createdAt() != null
                        && revision.createdAt().isBefore(boundary.minusSeconds(minutes * 60L)))
                .findFirst().orElse(null);
        boolean baselineReady = pre.stream().filter(point -> point.value(DESIRED_REPLICAS) != null && point.value(DESIRED_REPLICAS) > 0
                        && point.value(AVAILABLE_REPLICAS) != null && point.value(AVAILABLE_REPLICAS) >= point.value(DESIRED_REPLICAS)
                        && point.value(ERROR_RATIO) != null && point.value(ERROR_RATIO) < 0.02)
                .count() >= minimum;
        var healthy = baselineReady && candidate != null && candidate.revision() == current.revision() - 1 ? candidate.revision() : null;
        String eligibility = release.externallyManaged() ? "EXTERNAL_CONTROLLER"
                : hasConfounders ? "REVIEW_OTHER_CAUSES"
                : healthy == null ? "BASELINE_OR_REVISION_UNVERIFIED"
                : regression ? "REVIEW_SCHEMA_AND_OWNERSHIP" : "NO_REGRESSION";
        return new Assessment(observedAt, release, regression ? "REGRESSION_SIGNAL"
                : post.size() < minimum || report.getFirst().after() == null ? "INSUFFICIENT_DATA" : "NO_REGRESSION",
                healthy, eligibility, report, timeline, incidents,
                "The current ReplicaSet creation time anchors the comparison. Readiness and metric changes are evidence to review alongside other incidents.");
    }

    private static Assessment empty(InfrastructureSnapshot snapshot, InfrastructureSnapshot.Release release, String reason) {
        return new Assessment(snapshot == null ? null : snapshot.observedAt(), release, "UNAVAILABLE", null,
                "TELEMETRY_UNAVAILABLE", List.of(), List.of(), List.of(), reason);
    }

    private static Comparison comparison(Signal signal, List<Sample> pre, List<Sample> post, int minimum, double delta) {
        Double before = mean(signal, pre, minimum);
        Double after = mean(signal, post, minimum);
        return new Comparison(signal, before, after, before != null && after != null && after - before >= delta && after > before * 1.35);
    }

    private static Double mean(Signal signal, List<Sample> series, int minimum) {
        var points = series.stream().map(point -> point.value(signal)).filter(Objects::nonNull).toList();
        return points.size() < minimum ? null : points.stream().mapToDouble(Double::doubleValue).average().orElseThrow();
    }

    record Comparison(Signal signal, Double before, Double after, boolean regression) {}
    record Assessment(Instant observedAt, InfrastructureSnapshot.Release release, String status,
                      Long lastKnownHealthyRevision, String eligibility, List<Comparison> comparisons,
                      List<Sample> timeline, List<DatabaseIncidents.Incident> incidents, String explanation) {}
}
