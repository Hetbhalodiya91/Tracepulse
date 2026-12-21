package io.tracepulse.agent.service;

import io.tracepulse.core.model.DeploymentMetrics;
import io.tracepulse.core.model.WorkloadMetrics;
import io.tracepulse.core.model.WorkloadSummary;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.web.client.RestClientException;

import java.time.Instant;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.Executors;

public final class WorkloadMetricsCollector {
    private static final Logger log = LoggerFactory.getLogger(WorkloadMetricsCollector.class);
    private final PrometheusQueryCache queries;

    public WorkloadMetricsCollector(PrometheusMetrics prometheus) {
        this(prometheus, 1000);
    }

    public WorkloadMetricsCollector(PrometheusMetrics prometheus, long queryCacheMs) {
        this.queries = new PrometheusQueryCache(prometheus, queryCacheMs, System::nanoTime);
    }

    public List<DeploymentMetrics> collect(String cluster, List<WorkloadSummary> workloads, boolean queryPrometheus) {
        Instant now = Instant.now();
        String selector = "{cluster=" + PrometheusMetrics.label(cluster) + "}";
        String apiSelector = "{cluster=" + PrometheusMetrics.label(cluster)
                + ",uri!~\"/actuator(/.*)?|/metrics\"}";
        Map<List<String>, Double[]> data = new HashMap<>();
        Map<List<String>, Instant[]> freshness = new HashMap<>();
        if (queryPrometheus && !workloads.isEmpty()) {
            String[] expressions = {
                    "max by (namespace, workload) (tracepulse:workload_cpu_percent" + selector + ")",
                    "max by (namespace, workload) (tracepulse:workload_memory_bytes" + selector + ")",
                    "sum by (namespace, workload) (rate(http_server_requests_seconds_count" + apiSelector + "[30s]))",
                    "1000 * histogram_quantile(0.95, sum by (namespace, workload, le) "
                            + "(rate(http_server_requests_seconds_bucket" + apiSelector + "[30s])))",
                    "max by (namespace, workload, freshness_stage) ("
                            + "label_replace(campus_http_last_request_completed_timestamp_seconds" + selector
                            + ", \"freshness_stage\", \"observed\", \"namespace\", \".+\") or "
                            + "label_replace(timestamp(http_server_requests_seconds_count" + apiSelector + "), "
                            + "\"freshness_stage\", \"scraped\", \"namespace\", \".+\") or "
                            + "label_replace(tracepulse:workload_cpu_scraped_at_seconds" + selector + ", "
                            + "\"freshness_stage\", \"cpu_scraped\", \"namespace\", \".+\") or "
                            + "label_replace(tracepulse:workload_memory_scraped_at_seconds" + selector + ", "
                            + "\"freshness_stage\", \"memory_scraped\", \"namespace\", \".+\"))"
            };
            try (var executor = Executors.newVirtualThreadPerTaskExecutor()) {
                var tasks = java.util.stream.IntStream.range(0, expressions.length).mapToObj(index ->
                        executor.submit(() -> {
                            try {
                                return queries.query(expressions[index], now);
                            } catch (RestClientException ex) {
                                log.debug("Prometheus workload metric {} unavailable for {}", index, cluster, ex);
                                return Map.<Map<String, String>, Double>of();
                            }
                        })).toList();
                for (int index = 0; index < tasks.size(); index++) {
                    int metric = index;
                    Map<Map<String, String>, Double> values;
                    try {
                        values = tasks.get(index).get();
                    } catch (InterruptedException ex) {
                        Thread.currentThread().interrupt();
                        throw new IllegalStateException("Metrics collection interrupted", ex);
                    } catch (java.util.concurrent.ExecutionException ex) {
                        throw new IllegalStateException("Metrics query failed", ex.getCause());
                    }
                    values.forEach((labels, value) -> {
                        String namespace = labels.get("namespace");
                        String workload = labels.get("workload");
                        if (namespace != null && workload != null && value >= 0) {
                            if (metric == 4) {
                                String stage = labels.get("freshness_stage");
                                int slot = switch (stage == null ? "" : stage) {
                                    case "observed" -> 0;
                                    case "scraped" -> 1;
                                    case "cpu_scraped" -> 2;
                                    case "memory_scraped" -> 3;
                                    default -> -1;
                                };
                                if (slot >= 0 && value <= 253402300799.0) {
                                    freshness.computeIfAbsent(List.of(namespace, workload), key -> new Instant[4])[slot] =
                                            Instant.ofEpochMilli((long) (value * 1000));
                                }
                            } else {
                                data.computeIfAbsent(List.of(namespace, workload), key -> new Double[4])[metric] = value;
                            }
                        }
                    });
                }
            }
        }
        return workloads.stream().map(workload -> {
            Double[] values = data.getOrDefault(List.of(workload.namespace(), workload.name()), new Double[4]);
            Instant[] times = freshness.getOrDefault(List.of(workload.namespace(), workload.name()), new Instant[4]);
            return new DeploymentMetrics(workload.namespace(), workload.name(),
                    new WorkloadMetrics(now, values[0], values[1], values[2], values[3],
                            workload.desiredReplicas(), workload.readyReplicas(), times[0], times[1], times[2], times[3]));
        }).toList();
    }
}
