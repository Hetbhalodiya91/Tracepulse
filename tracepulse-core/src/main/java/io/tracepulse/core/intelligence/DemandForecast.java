package io.tracepulse.core.intelligence;

import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.OptionalDouble;

public final class DemandForecast {
    private static final int MINIMUM_SAMPLES = 12;
    private static final int TRAINING_SAMPLES = 24;
    private static final int MAX_BACKTEST_POINTS = 96;

    private DemandForecast() {}

    public static OptionalDouble project(List<Observation> history, Instant origin, Instant target,
                                         int stepSeconds, Provider provider) {
        int end = history.size();
        while (end > 0 && history.get(end - 1).at().isAfter(origin)) {
            end--;
        }
        int start = Math.max(0, end - TRAINING_SAMPLES);
        // Use the recent contiguous suffix when collection has resumed after a telemetry gap.
        for (int index = end - 1; index > start; index--) {
            if (Duration.between(history.get(index - 1).at(), history.get(index).at()).getSeconds() > 2L * stepSeconds) {
                start = index;
                break;
            }
        }
        List<Observation> recent = history.subList(start, end);
        if (recent.size() < MINIMUM_SAMPLES || Duration.between(recent.getLast().at(), origin).getSeconds() > stepSeconds
                || Duration.between(recent.getFirst().at(), recent.getLast().at()).getSeconds()
                > (long) stepSeconds * (recent.size() + 2)) {
            return OptionalDouble.empty();
        }
        return provider.estimate(history.subList(0, end), recent, target, stepSeconds);
    }

    public static Accuracy backtest(List<Observation> history, int stepSeconds, int horizonSeconds, Provider provider) {
        List<Double> errors = new ArrayList<>();
        List<Double> actual = new ArrayList<>();
        for (int index = Math.max(0, history.size() - MAX_BACKTEST_POINTS); index < history.size(); index++) {
            var point = history.get(index);
            Instant origin = point.at().minusSeconds(horizonSeconds);
            var forecast = project(history.subList(0, index), origin, point.at(), stepSeconds, provider);
            if (forecast.isPresent()) {
                errors.add(Math.abs(forecast.getAsDouble() - point.requestsPerSecond()));
                actual.add(point.requestsPerSecond());
            }
        }
        if (errors.size() < MINIMUM_SAMPLES) {
            return new Accuracy(errors.size(), null, null, null);
        }
        double average = mean(errors);
        double actualMean = mean(actual);
        var sorted = errors.stream().sorted().toList();
        double errorRange = sorted.get((int) Math.ceil(0.90 * sorted.size()) - 1);
        return new Accuracy(errors.size(), average, errorRange, actualMean == 0 ? null : average / actualMean);
    }

    private static double mean(List<Double> values) {
        return values.stream().mapToDouble(Double::doubleValue).average().orElseThrow();
    }

    public interface Provider {
        OptionalDouble estimate(List<Observation> history, List<Observation> recent, Instant target, int stepSeconds);
    }

    public enum Method implements Provider {
        MOVING_AVERAGE {
            @Override
            public OptionalDouble estimate(List<Observation> history, List<Observation> recent, Instant target, int step) {
                return recent.stream().mapToDouble(Observation::requestsPerSecond).average();
            }
        },
        EXPONENTIAL {
            @Override
            public OptionalDouble estimate(List<Observation> history, List<Observation> recent, Instant target, int step) {
                double level = recent.getFirst().requestsPerSecond();
                for (var point : recent.subList(1, recent.size())) {
                    level = 0.3 * point.requestsPerSecond() + 0.7 * level;
                }
                return OptionalDouble.of(level);
            }
        },
        TREND {
            @Override
            public OptionalDouble estimate(List<Observation> history, List<Observation> recent, Instant target, int step) {
                int length = recent.size();
                double meanX = (length - 1) / 2.0;
                double meanY = recent.stream().mapToDouble(Observation::requestsPerSecond).average().orElseThrow();
                double numerator = 0;
                double denominator = 0;
                for (int i = 0; i < length; i++) {
                    numerator += (i - meanX) * (recent.get(i).requestsPerSecond() - meanY);
                    denominator += (i - meanX) * (i - meanX);
                }
                double lead = Duration.between(recent.getLast().at(), target).getSeconds() / (double) step;
                return OptionalDouble.of(Math.max(0, meanY + numerator / denominator * (meanX + lead)));
            }
        },
        SEASONAL {
            @Override
            public OptionalDouble estimate(List<Observation> history, List<Observation> recent, Instant target, int step) {
                List<Double> daily = previousPeriods(history, target, 86400, 7, step);
                List<Double> weekly = previousPeriods(history, target, 7 * 86400, 3, step);
                if (daily.size() < 2 && weekly.size() < 2) {
                    return OptionalDouble.empty();
                }
                if (weekly.size() < 2) {
                    return OptionalDouble.of(mean(daily));
                }
                return OptionalDouble.of(daily.size() < 2 ? mean(weekly) : 0.7 * mean(weekly) + 0.3 * mean(daily));
            }
        }
    }

    private static List<Double> previousPeriods(List<Observation> history, Instant target, int period, int count, int step) {
        List<Double> values = new ArrayList<>();
        for (int i = 1; i <= count; i++) {
            Instant match = target.minusSeconds((long) i * period);
            var closest = history.stream().min(java.util.Comparator.comparingLong(point ->
                    Math.abs(Duration.between(match, point.at()).getSeconds())));
            closest.filter(point -> Math.abs(Duration.between(match, point.at()).getSeconds()) <= step / 2)
                    .ifPresent(point -> values.add(point.requestsPerSecond()));
        }
        return values;
    }

    public record Observation(Instant at, double requestsPerSecond) {}

    public record Accuracy(int backtestPoints, Double meanAbsoluteError, Double absoluteErrorP90, Double normalizedError) {
        public boolean reliable() {
            return normalizedError != null && normalizedError <= 0.3;
        }
    }
}
