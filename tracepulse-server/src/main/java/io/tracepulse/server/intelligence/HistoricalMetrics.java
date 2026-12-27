package io.tracepulse.server.intelligence;

import io.tracepulse.agent.service.PrometheusMetrics;
import io.tracepulse.server.domain.WorkloadEntity;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;

import java.time.Duration;
import java.time.Instant;
import java.util.EnumMap;
import java.util.EnumSet;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.stream.Collectors;
import java.util.stream.IntStream;

@Component
public class HistoricalMetrics {
    private final PrometheusMetrics prometheus;

    public HistoricalMetrics(@Value("${tracepulse.intelligence.prometheus-url:${tracepulse.prometheus.url:http://localhost:9090}}") String url) {
        this.prometheus = new PrometheusMetrics(url);
    }

    public List<Sample> read(WorkloadEntity workload, Window window, Set<Signal> signals) {
        String scope = "{cluster=" + PrometheusMetrics.label(workload.getClusterId())
                + ",namespace=" + PrometheusMetrics.label(workload.getNamespace())
                + ",workload=" + PrometheusMetrics.label(workload.getName()) + "}";
        // Prometheus returns evaluation timestamps, so check the underlying sample time in PromQL.
        String expression = signals.stream().sorted().map(signal -> {
            String selector = signal.metric() + scope;
            return "(" + selector + " and (timestamp(" + selector + ") >= time() - 90))";
        }).collect(Collectors.joining(" or on(__name__,cluster,namespace,workload) "));
        var series = prometheus.range(expression,
                window.start(), window.end(), window.stepSeconds(), 64);
        Map<Signal, Map<Instant, Double>> data = new EnumMap<>(Signal.class);
        Set<Signal> ambiguous = EnumSet.noneOf(Signal.class);
        for (var result : series) {
            var labels = result.labels();
            if (!workload.getClusterId().equals(labels.get("cluster"))
                    || !workload.getNamespace().equals(labels.get("namespace"))
                    || !workload.getName().equals(labels.get("workload"))) {
                continue;
            }
            signals.stream().filter(signal -> signal.metric().equals(labels.get("__name__"))).findFirst()
                    .ifPresent(signal -> {
                        if (data.containsKey(signal)) {
                            ambiguous.add(signal);
                            return;
                        }
                        Map<Instant, Double> points = new HashMap<>();
                        result.points().stream().filter(point -> signal.valid(point.value()))
                                .forEach(point -> points.put(point.timestamp(), point.value()));
                        data.put(signal, points);
                    });
        }
        ambiguous.forEach(data::remove);
        return IntStream.range(0, window.pointCount()).mapToObj(index -> {
            Instant at = window.start().plusSeconds((long) index * window.stepSeconds());
            Map<Signal, Double> values = new EnumMap<>(Signal.class);
            data.forEach((signal, points) -> {
                Double value = points.get(at);
                if (value != null) {
                    values.put(signal, value);
                }
            });
            return new Sample(at, Map.copyOf(values));
        }).toList();
    }

    public enum Signal {
        CPU_PERCENT, MEMORY_BYTES, REQUESTS_PER_SECOND, P95_LATENCY_MS, ERROR_RATIO,
        DESIRED_REPLICAS, READY_REPLICAS, AVAILABLE_REPLICAS, USABLE_CONNECTIONS, CONNECTED_CLIENTS, DB_SATURATED,
        CPU_USAGE_CORES, CPU_REQUEST_CORES, MEMORY_REQUEST_BYTES, CPU_THROTTLE_RATIO, OOM_EVENTS,
        POD_RESTARTS, PENDING_PODS, CONTROLLER_CONFLICT, STARTUP_SECONDS, ROLLOUT_FAILED, EXTERNAL_ERROR_RATIO,
        DB_LOCKS, DB_SLOW_QUERIES, DB_LONG_TRANSACTIONS, DB_IO_PRESSURE_RATIO, NETWORK_ERROR_RATIO, CRASH_LOOP_PODS;

        public String metric() {
            return "tracepulse:workload_" + name().toLowerCase(java.util.Locale.ROOT);
        }

        boolean valid(double value) {
            if (!Double.isFinite(value) || value < 0) {
                return false;
            }
            return switch (this) {
                case ERROR_RATIO, CPU_THROTTLE_RATIO, EXTERNAL_ERROR_RATIO, DB_IO_PRESSURE_RATIO, NETWORK_ERROR_RATIO -> value <= 1;
                case DB_SATURATED, CONTROLLER_CONFLICT, ROLLOUT_FAILED -> value == 0 || value == 1;
                case DESIRED_REPLICAS, READY_REPLICAS, AVAILABLE_REPLICAS, PENDING_PODS, CRASH_LOOP_PODS ->
                        value == Math.rint(value) && value <= 10000;
                case USABLE_CONNECTIONS, CONNECTED_CLIENTS -> value == Math.rint(value) && value <= Integer.MAX_VALUE;
                default -> true;
            };
        }
    }

    public record Sample(Instant timestamp, Map<Signal, Double> values) {
        public Double value(Signal signal) {
            return values.get(signal);
        }
    }

    public record Window(Instant start, Instant end, int stepSeconds) {
        public void validate(Instant now) {
            if (start == null || end == null || start.getNano() != 0 || end.getNano() != 0
                    || !end.isAfter(start) || end.isAfter(now) || start.isBefore(now.minus(Duration.ofDays(31)))
                    || stepSeconds < 15 || stepSeconds > 3600 || pointCount() < 2 || pointCount() > 2017
                    || Duration.between(start, end).getSeconds() % stepSeconds != 0) {
                throw new IllegalArgumentException("Choose 2 to 2017 aligned samples from the last 31 days, at 15 to 3600 second resolution");
            }
        }

        int pointCount() {
            return (int) (Duration.between(start, end).getSeconds() / stepSeconds) + 1;
        }
    }
}
