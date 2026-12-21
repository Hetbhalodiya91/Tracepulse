package io.tracepulse.agent.service;

import com.fasterxml.jackson.databind.JsonNode;
import org.springframework.http.client.JdkClientHttpRequestFactory;
import org.springframework.http.MediaType;
import org.springframework.util.LinkedMultiValueMap;
import org.springframework.web.client.RestClient;
import org.springframework.web.client.RestClientException;

import java.net.http.HttpClient;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

public final class PrometheusMetrics {
    private final RestClient client;

    public PrometheusMetrics(String url) {
        var factory = new JdkClientHttpRequestFactory(HttpClient.newBuilder()
                .connectTimeout(Duration.ofSeconds(2)).build());
        factory.setReadTimeout(Duration.ofSeconds(4));
        client = RestClient.builder().baseUrl(url).requestFactory(factory).build();
    }

    public Map<Map<String, String>, Double> query(String expression, Instant time) {
        Map<Map<String, String>, Double> samples = new LinkedHashMap<>();
        JsonNode response = client.get()
                .uri(builder -> builder.path("/api/v1/query")
                        .queryParam("query", "{query}").queryParam("time", "{time}")
                        .build(expression, time.toEpochMilli() / 1000.0))
                .retrieve().body(JsonNode.class);
        if (response == null || !"success".equals(response.path("status").asText())) {
            throw new RestClientException("Prometheus query failed");
        }
        for (JsonNode item : response.path("data").path("result")) {
            JsonNode value = item.path("value").path(1);
            try {
                double number = Double.parseDouble(value.asText());
                if (Double.isFinite(number)) {
                    Map<String, String> labels = new LinkedHashMap<>();
                    item.path("metric").properties().forEach(label -> labels.put(label.getKey(), label.getValue().asText()));
                    samples.put(Map.copyOf(labels), number);
                }
            } catch (NumberFormatException ignored) {
                // Unsupported sample (for example, a native histogram before projection).
            }
        }
        return samples;
    }

    public List<Series> range(String expression, Instant start, Instant end, int stepSeconds, int seriesLimit) {
        var parameters = new LinkedMultiValueMap<String, String>();
        parameters.add("query", expression);
        parameters.add("start", start.toString());
        parameters.add("end", end.toString());
        parameters.add("step", Integer.toString(stepSeconds));
        parameters.add("limit", Integer.toString(seriesLimit));
        parameters.add("timeout", "3s");
        JsonNode response = client.post().uri("/api/v1/query_range")
                .contentType(MediaType.APPLICATION_FORM_URLENCODED).body(parameters)
                .retrieve().body(JsonNode.class);
        if (response == null || !"success".equals(response.path("status").asText())
                || !"matrix".equals(response.path("data").path("resultType").asText())
                || !response.path("warnings").isEmpty()
                || !response.path("data").path("result").isArray()
                || response.path("data").path("result").size() >= seriesLimit) {
            throw new RestClientException("Prometheus range query failed or exceeded its series limit");
        }
        List<Series> series = new ArrayList<>();
        for (JsonNode item : response.path("data").path("result")) {
            Map<String, String> labels = new LinkedHashMap<>();
            item.path("metric").properties().forEach(label -> labels.put(label.getKey(), label.getValue().asText()));
            List<Point> points = new ArrayList<>();
            for (JsonNode value : item.path("values")) {
                double epoch = value.path(0).asDouble(Double.NaN);
                double number = value.path(1).asDouble(Double.NaN);
                if (Double.isFinite(epoch) && Double.isFinite(number)) {
                    Instant timestamp = Instant.ofEpochMilli(Math.round(epoch * 1000));
                    if (!timestamp.isBefore(start) && !timestamp.isAfter(end)) {
                        points.add(new Point(timestamp, number));
                    }
                }
            }
            series.add(new Series(Map.copyOf(labels), List.copyOf(points)));
        }
        return List.copyOf(series);
    }

    public record Point(Instant timestamp, double value) {}
    public record Series(Map<String, String> labels, List<Point> points) {}

    public static String label(String value) {
        return "\"" + value.replace("\\", "\\\\").replace("\"", "\\\"").replace("\n", "\\n") + "\"";
    }
}
