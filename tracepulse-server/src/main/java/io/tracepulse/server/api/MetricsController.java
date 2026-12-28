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
import org.springframework.web.servlet.mvc.method.annotation.ResponseBodyEmitter;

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
    private final ConcurrentHashMap<String, Integer> counts = new ConcurrentHashMap<>();
    private final Map<ResponseBodyEmitter, String> streams = new ConcurrentHashMap<>();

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
            if (!active.contains(id)) stream.complete();
        });
    }

    @GetMapping(path = "/api/v1/events/stream", produces = {MediaType.TEXT_EVENT_STREAM_VALUE, MediaType.APPLICATION_OCTET_STREAM_VALUE})
    public ResponseBodyEmitter stream(@AuthenticationPrincipal AuthenticatedUser user,
                             @org.springframework.web.bind.annotation.RequestAttribute("sessionId") String sessionId,
                             @RequestParam(required = false) String clusterId,
                             @RequestParam(defaultValue = "false") boolean delta, HttpServletResponse response,
                             @org.springframework.web.bind.annotation.RequestHeader(value = "Accept", defaultValue = "") String accept) {
        boolean binary = MediaType.APPLICATION_OCTET_STREAM_VALUE.equals(accept);
        response.setContentType(binary ? MediaType.APPLICATION_OCTET_STREAM_VALUE : MediaType.TEXT_EVENT_STREAM_VALUE);
        response.setHeader("Cache-Control", "no-cache, no-transform");
        response.setHeader("X-Accel-Buffering", "no");
        counts.compute(sessionId, (id, count) -> {
            if (count != null && count >= 8) {
                throw new org.springframework.web.server.ResponseStatusException(
                        org.springframework.http.HttpStatus.TOO_MANY_REQUESTS, "Too many live streams");
            }
            return count == null ? 1 : count + 1;
        });
        Runnable release = () -> counts.computeIfPresent(sessionId, (id, n) -> n == 1 ? null : n - 1);
        ResponseBodyEmitter stream;
        try {
            stream = metrics.subscribe(user.organizationId(), clusterId, delta, binary);
        } catch (RuntimeException | Error failure) {
            release.run();
            throw failure;
        }
        streams.put(stream, sessionId);
        Runnable cleanup = () -> {
            if (streams.remove(stream, sessionId)) release.run();
        };
        stream.onCompletion(cleanup);
        stream.onError(error -> cleanup.run());
        stream.onTimeout(cleanup);
        return stream;
    }

    @GetMapping("/api/v1/workloads/{id}/metrics")
    public List<WorkloadMetrics> history(@AuthenticationPrincipal AuthenticatedUser user, @PathVariable String id) {
        return metrics.history(user.organizationId(), id);
    }
}
