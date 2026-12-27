package io.tracepulse.server.intelligence;

import io.tracepulse.core.intelligence.DemandForecast;
import io.tracepulse.server.intelligence.HistoricalMetrics.Sample;
import io.tracepulse.server.intelligence.HistoricalMetrics.Signal;

import java.time.Instant;
import java.util.ArrayList;
import java.util.EnumSet;
import java.util.List;
import java.util.Set;

import static io.tracepulse.server.intelligence.HistoricalMetrics.Signal.*;

final class ForecastAnalysis {
    static final Set<Signal> SIGNALS = EnumSet.of(REQUESTS_PER_SECOND, CPU_PERCENT, MEMORY_BYTES,
            DESIRED_REPLICAS, P95_LATENCY_MS, ERROR_RATIO, STARTUP_SECONDS);

    private ForecastAnalysis() {}

    static Result evaluate(List<Sample> samples, int step, Options options, Instant now) {
        List<DemandForecast.Observation> traffic = observations(samples);
        int horizon = options.horizonMinutes() * 60;
        var accuracy = DemandForecast.backtest(traffic, step, horizon, options.method());
        var latest = samples.getLast();
        if (traffic.isEmpty() || traffic.getLast().at().isBefore(now.minusSeconds(300))
                || latest.timestamp().isBefore(now.minusSeconds(300)) || latest.value(DESIRED_REPLICAS) == null) {
            return new Result("UNAVAILABLE", options.method(), accuracy, samples, List.of(), null,
                    "Recent request rate and desired replica telemetry are required.");
        }
        Instant origin = latest.timestamp();
        List<Prediction> points = new ArrayList<>();
        Proposal proposal = null;
        int startup = options.startupSeconds() == null
                ? latest.value(STARTUP_SECONDS) == null ? -1 : latest.value(STARTUP_SECONDS).intValue()
                : options.startupSeconds();
        for (int lead = step; lead <= horizon; lead += step) {
            Instant target = origin.plusSeconds(lead);
            var forecast = DemandForecast.project(traffic, origin, target, step, options.method());
            if (forecast.isEmpty()) {
                continue;
            }
            double demand = forecast.getAsDouble();
            Double error = accuracy.absoluteErrorP90();
            Double lower = error == null ? null : Math.max(0, demand - error);
            Double upper = error == null ? null : demand + error;
            int replicas = (int) Math.ceil(demand / options.perPodCapacity());
            points.add(new Prediction(target, demand, lower, upper, replicas));
            if (proposal == null && accuracy.reliable() && lower != null && target.isAfter(now) && startup >= 0
                    && lower > latest.value(DESIRED_REPLICAS) * options.perPodCapacity()) {
                Instant scaleAt = target.minusSeconds(startup);
                proposal = new Proposal(target, scaleAt.isBefore(now) ? now : scaleAt, replicas, origin.plusSeconds(300));
            }
        }
        String explanation = points.isEmpty() ? "The selected model requires more continuous or seasonal history."
                : !accuracy.reliable() ? "Backtest error or sample coverage makes this forecast unsuitable for a scaling recommendation."
                : startup < 0 ? "Set a pod startup delay or supply readiness-duration telemetry."
                : proposal == null ? "The uncertainty range does not indicate demand above current configured capacity."
                : "The lower forecast bound exceeds the current desired replicas' configured capacity.";
        return new Result(points.isEmpty() ? "UNAVAILABLE" : accuracy.reliable() ? "READY" : "LOW_CONFIDENCE",
                options.method(), accuracy, samples, List.copyOf(points), proposal, explanation);
    }

    static List<DemandForecast.Observation> observations(List<Sample> samples) {
        return samples.stream().filter(sample -> sample.value(REQUESTS_PER_SECOND) != null)
                .map(sample -> new DemandForecast.Observation(sample.timestamp(), sample.value(REQUESTS_PER_SECOND)))
                .toList();
    }

    public record Options(DemandForecast.Method method, int horizonMinutes, double perPodCapacity, Integer startupSeconds) {
        void validate(int step) {
            if (method == null || !List.of(15, 30, 60).contains(horizonMinutes)
                    || !Double.isFinite(perPodCapacity) || perPodCapacity <= 0
                    || horizonMinutes * 60 % step != 0 || startupSeconds != null && (startupSeconds < 0 || startupSeconds > 3600)) {
                throw new IllegalArgumentException("Select a model, an aligned 15, 30 or 60 minute horizon and positive per-pod capacity");
            }
        }
    }

    public record Prediction(Instant timestamp, double requestsPerSecond, Double lower, Double upper, int estimatedReplicas) {}
    public record Proposal(Instant predictedSpikeAt, Instant recommendedScaleAt, int requestedReplicas, Instant validUntil) {}
    public record Result(String status, DemandForecast.Method method, DemandForecast.Accuracy accuracy,
                         List<Sample> history, List<Prediction> forecast, Proposal proposal, String explanation) {}
}
