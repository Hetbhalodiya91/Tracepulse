package io.tracepulse.server.intelligence;

import io.tracepulse.server.intelligence.HistoricalMetrics.Sample;
import io.tracepulse.server.intelligence.HistoricalMetrics.Signal;

import java.time.Instant;
import java.util.EnumSet;
import java.util.List;
import java.util.Set;

import static io.tracepulse.server.intelligence.HistoricalMetrics.Signal.*;

final class ResourceOptimization {
    static final Set<Signal> SIGNALS = EnumSet.of(CPU_USAGE_CORES, CPU_REQUEST_CORES, MEMORY_BYTES,
            MEMORY_REQUEST_BYTES, CPU_THROTTLE_RATIO, OOM_EVENTS, PENDING_PODS, DESIRED_REPLICAS, READY_REPLICAS,
            REQUESTS_PER_SECOND);

    private ResourceOptimization() {}

    static Result evaluate(List<Sample> samples, Options options) {
        Sample latest = samples.getLast();
        double headroom = Math.max(options.headroomPercent(), options.critical() ? 35 : 0) / 100.0;
        boolean oom = observed(samples, OOM_EVENTS, value -> value > 0);
        boolean throttled = observed(samples, CPU_THROTTLE_RATIO, value -> value >= 0.1);
        boolean pending = observed(samples, PENDING_PODS, value -> value > 0);
        boolean fullyAvailable = observedAvailability(samples, options.minimumAvailable());
        var cpu = recommend(samples, latest, CPU_USAGE_CORES, CPU_REQUEST_CORES, headroom,
                throttled || pending || !fullyAvailable || !complete(samples, CPU_THROTTLE_RATIO));
        var memory = recommend(samples, latest, MEMORY_BYTES, MEMORY_REQUEST_BYTES, headroom,
                oom || pending || !fullyAvailable || !complete(samples, OOM_EVENTS));
        var history = samples.stream().map(sample -> new Usage(sample.timestamp(),
                perReplica(sample, CPU_USAGE_CORES, READY_REPLICAS), perReplica(sample, CPU_REQUEST_CORES, DESIRED_REPLICAS),
                perReplica(sample, MEMORY_BYTES, READY_REPLICAS), perReplica(sample, MEMORY_REQUEST_BYTES, DESIRED_REPLICAS)))
                .toList();
        return new Result(cpu, memory, history, oom, throttled, pending, fullyAvailable,
                options.cost() == null ? null : options.cost().estimate());
    }

    private static boolean observed(List<Sample> samples, Signal signal, java.util.function.DoublePredicate test) {
        return samples.stream().map(sample -> sample.value(signal)).anyMatch(value -> value != null && test.test(value));
    }

    private static boolean complete(List<Sample> samples, Signal signal) {
        return samples.stream().allMatch(sample -> sample.value(signal) != null);
    }

    private static boolean observedAvailability(List<Sample> samples, int minimum) {
        return samples.stream().allMatch(sample -> {
            var ready = sample.value(READY_REPLICAS);
            var desired = sample.value(DESIRED_REPLICAS);
            return ready != null && desired != null && ready >= minimum && ready >= desired;
        });
    }

    private static Recommendation recommend(List<Sample> samples, Sample latest, Signal usage, Signal requests,
                                            double headroom, boolean holdDecrease) {
        List<Double> values = samples.stream().map(sample -> perReplica(sample, usage, READY_REPLICAS))
                .filter(java.util.Objects::nonNull).sorted().toList();
        Double requested = perReplica(latest, requests, DESIRED_REPLICAS);
        if (requested == null || values.size() < 12 || values.size() < samples.size() * 0.75) {
            return new Recommendation(requested, null, null, null, null, null, values.size(), "INSUFFICIENT_DATA");
        }
        double p95 = percentile(values, 0.95);
        double p99 = percentile(values, 0.99);
        double peak = values.getLast();
        double minimum = Math.max(p95 * (1 + headroom), peak);
        double maximum = Math.max(p99 * (1 + headroom), minimum);
        if (holdDecrease || peak == 0) {
            minimum = Math.max(requested, minimum);
            maximum = Math.max(requested, maximum);
        }
        String status = requested < minimum ? "UNDERPROVISIONED" : requested > maximum ? "OVERPROVISIONED"
                : holdDecrease ? "DOWNSIZING_HELD" : "WITHIN_RANGE";
        return new Recommendation(requested, minimum, maximum, p95, peak, Math.max(0, requested - maximum),
                values.size(), status);
    }

    private static double percentile(List<Double> sorted, double percentile) {
        return sorted.get((int) Math.ceil(sorted.size() * percentile) - 1);
    }

    private static Double perReplica(Sample sample, Signal metric, Signal replicas) {
        Double value = sample.value(metric);
        Double count = sample.value(replicas);
        return value != null && count != null && count > 0 ? value / count : null;
    }

    public record Options(double headroomPercent, boolean critical, int minimumAvailable, Cost cost) {
        void validate() {
            if (!Double.isFinite(headroomPercent) || headroomPercent < 5 || headroomPercent > 200
                    || minimumAvailable < 1 || minimumAvailable > 10000) {
                throw new IllegalArgumentException("Set headroom from 5 to 200 percent and a positive availability minimum");
            }
            if (cost != null) {
                cost.validate();
            }
        }
    }

    public record Cost(String currency, Double averageWatts, Double electricityPerKwh, Double hardwarePrice,
                       Integer depreciationMonths, Double monthlyOperatingCost,
                       Integer servers, Integer serversRetired) {
        void validate() {
            try {
                java.util.Currency.getInstance(currency);
            } catch (IllegalArgumentException | NullPointerException ex) {
                throw new IllegalArgumentException("Provide an ISO 4217 currency code");
            }
            if (servers == null || servers < 1 || servers > 10000
                    || (serversRetired != null && (serversRetired < 0 || serversRetired > servers))
                    || (averageWatts == null) != (electricityPerKwh == null)
                    || (hardwarePrice == null) != (depreciationMonths == null)
                    || (depreciationMonths != null && (depreciationMonths < 1 || depreciationMonths > 600))
                    || !bounded(averageWatts) || !bounded(electricityPerKwh)
                    || !bounded(hardwarePrice) || !bounded(monthlyOperatingCost)
                    || averageWatts == null && hardwarePrice == null && monthlyOperatingCost == null) {
                throw new IllegalArgumentException("Provide valid per-server electricity, depreciation or operating cost assumptions");
            }
        }

        Estimate estimate() {
            double electricity = averageWatts == null ? 0 : averageWatts / 1000 * 730 * electricityPerKwh;
            double depreciation = hardwarePrice == null ? 0 : hardwarePrice / depreciationMonths;
            double operations = monthlyOperatingCost == null ? 0 : monthlyOperatingCost;
            Double avoidable = serversRetired == null ? null : (electricity + operations) * serversRetired;
            return new Estimate(currency, electricity * servers, depreciation * servers, operations * servers, avoidable,
                    "Monthly estimate from supplied inputs. Avoidable cost assumes the specified servers are retired.");
        }

        private static boolean bounded(Double value) {
            return value == null || Double.isFinite(value) && value >= 0 && value <= 100_000_000;
        }
    }

    public record Estimate(String currency, double monthlyElectricity, double monthlyDepreciation,
                           double monthlyOperatingCost, Double avoidableMonthlyCost, String explanation) {}
    public record Recommendation(Double requested, Double recommendedMinimum, Double recommendedMaximum,
                                 Double p95, Double peak, Double recoverablePerPod, int samples, String status) {}
    public record Usage(Instant timestamp, Double cpuUsed, Double cpuRequested, Double memoryUsed, Double memoryRequested) {}
    public record Result(Recommendation cpu, Recommendation memory, List<Usage> history, boolean oomObserved,
                         boolean throttlingObserved, boolean pendingObserved, boolean availabilityMet, Estimate cost) {}
}
