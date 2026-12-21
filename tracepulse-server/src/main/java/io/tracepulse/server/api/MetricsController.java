package io.tracepulse.server.api;

import io.tracepulse.core.model.WorkloadMetrics;
import io.tracepulse.server.security.AuthenticatedUser;
import io.tracepulse.server.service.LiveMetricsService;
import jakarta.servlet.http.HttpServletResponse;
import org.springframework.http.MediaType;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.servlet.mvc.method.annotation.SseEmitter;

import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import org.springframework.jdbc.core.namedparam.NamedParameterJdbcTemplate;
import org.springframework.scheduling.annotation.Scheduled;

@RestController
public class MetricsController {
    private final LiveMetricsService metrics;

    private final NamedParameterJdbcTemplate db;
    private final Map<SseEmitter, String> streams = new ConcurrentHashMap<>();

    public MetricsController(LiveMetricsService metrics, NamedParameterJdbcTemplate db) {
        this.db = db;
        this.metrics = metrics;
    }

    @Scheduled(fixedDelay = 5000)
    public void closeRevokedStreams() {
        if (streams.isEmpty()) return;
        var snapshot = Map.copyOf(streams);
        if (snapshot.isEmpty()) return;
        Set<String> active = Set.copyOf(db.queryForList(
                "select id from login_sessions where expires_at>current_timestamp and id in (:ids)",
                Map.of("ids", snapshot.values()), String.class));
        snapshot.forEach((stream, id) -> {
            if (!active.contains(id) && streams.remove(stream, id)) stream.complete();
        });
    }

    @GetMapping(path = "/api/v1/events/stream", produces = MediaType.TEXT_EVENT_STREAM_VALUE)
    public SseEmitter stream(@AuthenticationPrincipal AuthenticatedUser user,
                             @org.springframework.web.bind.annotation.RequestAttribute("sessionId") String sessionId,
                             @RequestParam(required = false) String clusterId, HttpServletResponse response) {
        response.setHeader("Cache-Control", "no-cache, no-transform");
        response.setHeader("X-Accel-Buffering", "no");
        var stream = metrics.subscribe(user.organizationId(), clusterId);
        streams.put(stream, sessionId);
        stream.onCompletion(() -> streams.remove(stream));
        stream.onError(error -> streams.remove(stream));
        stream.onTimeout(() -> streams.remove(stream));
        return stream;
    }

    @GetMapping("/api/v1/workloads/{id}/metrics")
    public List<WorkloadMetrics> history(@AuthenticationPrincipal AuthenticatedUser user, @PathVariable String id) {
        return metrics.history(user.organizationId(), id);
    }
}
