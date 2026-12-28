package io.tracepulse.agent.service;

import com.sun.net.httpserver.HttpServer;
import io.tracepulse.core.model.WorkloadSummary;
import org.junit.jupiter.api.Test;

import java.net.InetSocketAddress;
import java.net.URLDecoder;
import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ConcurrentLinkedQueue;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;

import static org.assertj.core.api.Assertions.assertThat;

class WorkloadMetricsCollectorTest {
    @Test
    @org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable(named = "TP_CHECK_CAMPUS", matches = "true")
    void liveCampusReportsNewContainerSamples() throws Exception {
        var collector = new WorkloadMetricsCollector(new PrometheusMetrics("http://127.0.0.1:19097"), 200);
        var workloads = List.of("events", "tickets", "attendees", "notifications", "checkins").stream()
                .map(name -> new WorkloadSummary(name, "tracepulse-demo", "campus-" + name, "Deployment",
                        1, 1, 1, "demo", Map.of(), Instant.now())).toList();
        var first = collector.collect("kind-campus-events", workloads, true);
        Thread.sleep(600);
        var second = collector.collect("kind-campus-events", workloads, true);
        for (int i = 0; i < workloads.size(); i++) {
            var sample = second.get(i).sample();
            assertThat(sample.cpuPercent()).isNotNull();
            assertThat(sample.memoryBytes()).isPositive();
            assertThat(sample.cpuScrapedAt()).isAfter(first.get(i).sample().cpuScrapedAt());
            assertThat(sample.memoryScrapedAt()).isAfter(first.get(i).sample().memoryScrapedAt());
            assertThat(sample.requestsPerSecond()).isNotNull();
        }
    }

    @Test
    void preservesAvailableMetricsWhenOnePrometheusQueryFails() throws Exception {
        var server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        try (var executor = Executors.newVirtualThreadPerTaskExecutor()) {
            server.setExecutor(executor);
            server.createContext("/api/v1/query", exchange -> {
                String query = URLDecoder.decode(exchange.getRequestURI().getRawQuery(), StandardCharsets.UTF_8);
                boolean failed = query.contains("tracepulse:workload_cpu_percent");
                String json = failed ? "{\"status\":\"error\"}" : """
                    {"status":"success","data":{"resultType":"vector","result":[
                      {"metric":{"namespace":"production","workload":"api"},"value":[1,"42.5"]}]}}
                    """;
                byte[] body = json.getBytes(StandardCharsets.UTF_8);
                exchange.getResponseHeaders().set("Content-Type", "application/json");
                exchange.sendResponseHeaders(failed ? 503 : 200, body.length);
                try (var response = exchange.getResponseBody()) { response.write(body); }
            });
            server.start();
            try {
                var collector = new WorkloadMetricsCollector(new PrometheusMetrics("http://127.0.0.1:" + server.getAddress().getPort()));
                var workload = new WorkloadSummary("uid", "production", "api", "Deployment", 3, 2, 2,
                        "demo", Map.of(), Instant.now());
                var result = collector.collect("demo-cluster", List.of(workload), true).getFirst().sample();
                assertThat(result.cpuPercent()).isNull();
                assertThat(result.memoryBytes()).isEqualTo(42.5);
                assertThat(result.requestsPerSecond()).isEqualTo(42.5);
                assertThat(result.p95LatencyMs()).isEqualTo(42.5);
            } finally {
                server.stop(0);
            }
        }
    }

    @Test
    void startsAllFiveQueriesConcurrently() throws Exception {
        var arrived = new CountDownLatch(5);
        var allArrived = new AtomicBoolean(true);
        var server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        try (var executor = Executors.newVirtualThreadPerTaskExecutor()) {
            server.setExecutor(executor);
            server.createContext("/api/v1/query", exchange -> {
                arrived.countDown();
                try {
                    if (!arrived.await(2, TimeUnit.SECONDS)) allArrived.set(false);
                } catch (InterruptedException ex) {
                    Thread.currentThread().interrupt();
                    allArrived.set(false);
                }
                byte[] body = "{\"status\":\"success\",\"data\":{\"resultType\":\"vector\",\"result\":[]}}".getBytes(StandardCharsets.UTF_8);
                exchange.getResponseHeaders().set("Content-Type", "application/json");
                exchange.sendResponseHeaders(200, body.length);
                try (var response = exchange.getResponseBody()) { response.write(body); }
            });
            server.start();
            try {
                var collector = new WorkloadMetricsCollector(new PrometheusMetrics("http://127.0.0.1:" + server.getAddress().getPort()));
                var workload = new WorkloadSummary("uid", "production", "api", "Deployment", 3, 2, 2,
                        "demo", Map.of(), Instant.now());
                collector.collect("demo-cluster", List.of(workload), true);
                assertThat(allArrived.get()).isTrue();
                assertThat(arrived.getCount()).isZero();
            } finally {
                server.stop(0);
            }
        }
    }
    @Test
    void mapsScopedPrometheusVectorsAndKeepsMissingMetricsNull() throws Exception {
        var queries = new ConcurrentLinkedQueue<String>();
        var server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        server.createContext("/api/v1/query", exchange -> {
            String query = URLDecoder.decode(exchange.getRequestURI().getRawQuery(), StandardCharsets.UTF_8);
            queries.add(query);
            String vector = query.contains("freshness_stage") ? """
                    {"metric":{"namespace":"production","workload":"api","freshness_stage":"observed"},"value":[1,"1700000000.125"]},
                    {"metric":{"namespace":"production","workload":"api","freshness_stage":"scraped"},"value":[1,"1700000001.25"]},
                    {"metric":{"namespace":"production","workload":"api","freshness_stage":"cpu_scraped"},"value":[1,"1700000002"]},
                    {"metric":{"namespace":"production","workload":"api","freshness_stage":"memory_scraped"},"value":[1,"1700000003"]}
                    """ : query.contains("histogram_quantile") ? "" : """
                    {"metric":{"namespace":"production","workload":"api"},"value":[1,"42.5"]},
                    {"metric":{"namespace":"other","workload":"api"},"value":[1,"99"]}
                    """;
            byte[] body = ("""
                    {"status":"success","data":{"resultType":"vector","result":[%s]}}
                    """.formatted(vector)).getBytes(StandardCharsets.UTF_8);
            exchange.getResponseHeaders().set("Content-Type", "application/json");
            exchange.sendResponseHeaders(200, body.length);
            try (var response = exchange.getResponseBody()) {
                response.write(body);
            }
        });
        server.start();
        try {
            var collector = new WorkloadMetricsCollector(new PrometheusMetrics("http://127.0.0.1:" + server.getAddress().getPort()));
            var workload = new WorkloadSummary("uid", "production", "api", "Deployment", 3, 2, 2,
                    "demo", Map.of(), Instant.now());
            var result = collector.collect("demo-cluster", List.of(workload), true).getFirst().sample();
            assertThat(queries).hasSize(5).allMatch(query -> query.contains("cluster=\"demo-cluster\""));
            assertThat(result.cpuPercent()).isEqualTo(42.5);
            assertThat(result.memoryBytes()).isEqualTo(42.5);
            assertThat(result.requestsPerSecond()).isEqualTo(42.5);
            assertThat(result.p95LatencyMs()).isNull();
            assertThat(result.lastRequestCompletedAt()).isEqualTo(Instant.parse("2023-11-14T22:13:20.125Z"));
            assertThat(result.requestScrapedAt()).isEqualTo(Instant.parse("2023-11-14T22:13:21.250Z"));
            assertThat(result.cpuScrapedAt()).isEqualTo(Instant.parse("2023-11-14T22:13:22Z"));
            assertThat(result.memoryScrapedAt()).isEqualTo(Instant.parse("2023-11-14T22:13:23Z"));
            assertThat(result.desiredReplicas()).isEqualTo(3);
            assertThat(result.readyReplicas()).isEqualTo(2);
        } finally {
            server.stop(0);
        }
    }
}
