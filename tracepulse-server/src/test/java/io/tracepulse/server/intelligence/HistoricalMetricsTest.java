package io.tracepulse.server.intelligence;

import com.sun.net.httpserver.HttpServer;
import io.tracepulse.server.domain.WorkloadEntity;
import org.junit.jupiter.api.Test;

import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.URLDecoder;
import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.util.Set;
import java.util.concurrent.atomic.AtomicReference;

import static io.tracepulse.server.intelligence.HistoricalMetrics.Signal.CPU_PERCENT;
import static io.tracepulse.server.intelligence.HistoricalMetrics.Signal.READY_REPLICAS;
import static org.assertj.core.api.Assertions.assertThat;

class HistoricalMetricsTest {
    @Test
    void requiresExactScopeAndRetainsMissingSamples() throws Exception {
        var received = new AtomicReference<String>();
        var server = HttpServer.create(new InetSocketAddress(InetAddress.getByName("127.0.0.1"), 0), 0);
        server.createContext("/api/v1/query_range", exchange -> {
            try (exchange) {
                received.set(URLDecoder.decode(new String(exchange.getRequestBody().readAllBytes(), StandardCharsets.UTF_8),
                        StandardCharsets.UTF_8));
                byte[] body = """
                        {"status":"success","data":{"resultType":"matrix","result":[
                         {"metric":{"__name__":"tracepulse:workload_cpu_percent","cluster":"other","namespace":"test","workload":"api"},"values":[[1000,"800"]]},
                         {"metric":{"__name__":"tracepulse:workload_cpu_percent","cluster":"cluster-id","namespace":"test","workload":"api"},"values":[[1000,"80"],[1030,"NaN"]]},
                         {"metric":{"__name__":"tracepulse:workload_ready_replicas","cluster":"cluster-id","namespace":"test","workload":"api"},"values":[[1000,"2"],[1060,"3"]]}
                        ]}}
                        """.getBytes(StandardCharsets.UTF_8);
                exchange.getResponseHeaders().add("Content-Type", "application/json");
                exchange.sendResponseHeaders(200, body.length);
                exchange.getResponseBody().write(body);
            }
        });
        server.start();
        try {
            var metrics = new HistoricalMetrics("http://127.0.0.1:" + server.getAddress().getPort());
            var workload = new WorkloadEntity("cluster-id", "test", "api", "Deployment", "uid", 2, 2, 2, "test");
            var window = new HistoricalMetrics.Window(Instant.ofEpochSecond(1000), Instant.ofEpochSecond(1060), 30);
            var samples = metrics.read(workload, window, Set.of(CPU_PERCENT, READY_REPLICAS));
            assertThat(samples).hasSize(3);
            assertThat(samples.getFirst().value(CPU_PERCENT)).isEqualTo(80);
            assertThat(samples.get(1).values()).isEmpty();
            assertThat(samples.getLast().value(READY_REPLICAS)).isEqualTo(3);
            assertThat(received.get()).contains("cluster=\"cluster-id\"", "namespace=\"test\"", "workload=\"api\"",
                    "timestamp(", "step=30");
        } finally {
            server.stop(0);
        }
    }
}
