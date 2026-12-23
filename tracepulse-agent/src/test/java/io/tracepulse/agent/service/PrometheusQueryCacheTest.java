package io.tracepulse.agent.service;

import com.sun.net.httpserver.HttpServer;
import org.junit.jupiter.api.Test;

import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicLong;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

class PrometheusQueryCacheTest {
    @Test
    void reusesSuccessfulQueriesButNeverServesExpiredDataOnFailure() throws Exception {
        var server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        var calls = new AtomicInteger();
        var clock = new AtomicLong();
        var fail = new AtomicBoolean();
        server.createContext("/api/v1/query", exchange -> {
            calls.incrementAndGet();
            clock.addAndGet(TimeUnit.MILLISECONDS.toNanos(100));
            byte[] body = (fail.get() ? "{\"status\":\"error\"}" : """
                    {"status":"success","data":{"resultType":"vector","result":[{"metric":{"workload":"api"},"value":[1,"7"]}]}}
                    """).getBytes(StandardCharsets.UTF_8);
            exchange.getResponseHeaders().set("Content-Type", "application/json");
            exchange.sendResponseHeaders(fail.get() ? 503 : 200, body.length);
            try (var response = exchange.getResponseBody()) { response.write(body); }
        });
        server.start();
        try {
            var cache = new PrometheusQueryCache(new PrometheusMetrics("http://127.0.0.1:" + server.getAddress().getPort()), 1000, clock::get);
            assertThat(cache.query("up{cluster=\"a\"}", Instant.EPOCH)).containsValue(7.0);
            cache.query("up{cluster=\"a\"}", Instant.EPOCH.plusSeconds(1));
            cache.query("up{cluster=\"b\"}", Instant.EPOCH);
            assertThat(calls).hasValue(2);
            clock.set(TimeUnit.SECONDS.toNanos(1));
            fail.set(true);
            assertThatThrownBy(() -> cache.query("up{cluster=\"a\"}", Instant.EPOCH)).isInstanceOf(org.springframework.web.client.RestClientException.class);
            fail.set(false);
            assertThat(cache.query("up{cluster=\"a\"}", Instant.EPOCH)).containsValue(7.0);
            assertThat(calls).hasValue(4);
        } finally {
            server.stop(0);
        }
    }
}
