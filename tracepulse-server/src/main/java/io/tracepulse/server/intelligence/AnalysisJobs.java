package io.tracepulse.server.intelligence;

import com.fasterxml.jackson.databind.ObjectMapper;
import io.tracepulse.server.domain.WorkloadEntity;
import io.tracepulse.server.repository.WorkloadRepository;
import io.tracepulse.server.security.AuthenticatedUser;
import io.tracepulse.server.service.AuditService;
import io.tracepulse.server.service.DatabaseIncidents;
import jakarta.annotation.PreDestroy;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.HttpStatus;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.client.RestClientException;
import org.springframework.web.server.ResponseStatusException;

import java.time.Instant;
import java.util.List;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicBoolean;

import static io.tracepulse.server.intelligence.AnalysisJobStore.*;

@Service
public class AnalysisJobs {
    private static final Logger log = LoggerFactory.getLogger(AnalysisJobs.class);
    private final AnalysisJobStore store;
    private final HistoricalMetrics history;
    private final WorkloadRepository workloads;
    private final AuditService audit;
    private final DatabaseIncidents incidents;
    private final RecoveryAdvisor recovery;
    private final ObjectMapper json;
    private final boolean enabled;
    private final AtomicBoolean active = new AtomicBoolean();
    private final ExecutorService executor = Executors.newSingleThreadExecutor(
            Thread.ofPlatform().name("tracepulse-analysis").daemon().factory());

    AnalysisJobs(AnalysisJobStore store, HistoricalMetrics history, WorkloadRepository workloads,
                 AuditService audit, ObjectMapper json, DatabaseIncidents incidents, RecoveryAdvisor recovery,
                 @Value("${tracepulse.intelligence.enabled:true}") boolean enabled) {
        this.store = store;
        this.history = history;
        this.workloads = workloads;
        this.audit = audit;
        this.incidents = incidents;
        this.recovery = recovery;
        this.json = json;
        this.enabled = enabled;
    }

    @Transactional
    public Info enqueue(AuthenticatedUser actor, String workloadId, Kind kind, Request request) {
        if (!enabled) {
            throw new ResponseStatusException(HttpStatus.SERVICE_UNAVAILABLE, "Infrastructure intelligence is disabled");
        }
        Instant now = Instant.now();
        request.validate(now);
        ownedWorkload(actor.organizationId(), workloadId);
        store.lockOrganization(actor.organizationId());
        if (store.activeLimitReached(actor.organizationId(), now.minusSeconds(60))) {
            throw new ResponseStatusException(HttpStatus.TOO_MANY_REQUESTS, "Too many recent or active analysis jobs");
        }
        var job = store.insert(actor.organizationId(), workloadId, kind, request, now);
        audit.record(actor.organizationId(), actor.email(), "INTELLIGENCE_JOB_QUEUED", "WORKLOAD", workloadId,
                kind.name() + " job " + job.id());
        return job.info();
    }

    Job get(String organization, String id, Kind kind) {
        return store.find(organization, id, kind).orElseThrow(
                () -> new ResponseStatusException(HttpStatus.NOT_FOUND, "Analysis not found"));
    }

    List<Info> list(String organization, String workload, Kind kind, int limit, int offset) {
        ownedWorkload(organization, workload);
        if (limit < 1 || limit > 100 || offset < 0 || offset > 10000) {
            throw new IllegalArgumentException("Choose a page size from 1 to 100 and an offset from 0 to 10000");
        }
        return store.list(organization, workload, kind, limit, offset).stream().map(Job::info).toList();
    }

    WorkloadEntity ownedWorkload(String organization, String workload) {
        return workloads.findOwned(workload, organization).orElseThrow(
                () -> new ResponseStatusException(HttpStatus.NOT_FOUND, "Workload not found"));
    }

    @Scheduled(fixedDelayString = "${tracepulse.intelligence.poll-ms:2000}", initialDelay = 3000)
    void schedule() {
        if (enabled && active.compareAndSet(false, true)) {
            executor.execute(() -> {
                try {
                    process();
                } catch (RuntimeException ex) {
                    log.error("Analysis queue polling failed", ex);
                } finally {
                    active.set(false);
                }
            });
        }
    }

    void process() {
        store.expire(Instant.now());
        for (Job job : store.queued(4)) {
            if (!store.claim(job.id(), Instant.now())) {
                continue;
            }
            Object result;
            try {
                result = evaluate(job);
            } catch (RestClientException ex) {
                log.warn("Historical telemetry unavailable for analysis {} ({})", job.id(), ex.getClass().getSimpleName());
                store.finish(job.id(), null, "Historical telemetry is unavailable", Instant.now());
                continue;
            } catch (RuntimeException ex) {
                log.error("Infrastructure analysis {} failed", job.id(), ex);
                store.finish(job.id(), null, "Analysis could not be completed", Instant.now());
                continue;
            }
            store.finish(job.id(), result, null, Instant.now());
        }
    }

    private Object evaluate(Job job) {
        var workload = ownedWorkload(job.organizationId(), job.workloadId());
        return switch (job.kind()) {
            case SIMULATION -> {
                var request = json.convertValue(job.configuration(), SimulationRequest.class);
                var samples = history.read(workload, request.window(), ScalingReplay.SIGNALS);
                yield request.scenarios().stream().map(scenario ->
                        ScalingReplay.run(samples, request.window().stepSeconds(), scenario)).toList();
            }
            case OPTIMIZATION -> {
                var request = json.convertValue(job.configuration(), OptimizationRequest.class);
                yield ResourceOptimization.evaluate(history.read(workload, request.window(),
                        ResourceOptimization.SIGNALS), request.options());
            }
            case FORECAST -> {
                var request = json.convertValue(job.configuration(), ForecastRequest.class);
                yield ForecastAnalysis.evaluate(history.read(workload, request.window(), ForecastAnalysis.SIGNALS),
                        request.window().stepSeconds(), request.options(), Instant.now());
            }
            case INVESTIGATION -> {
                var request = json.convertValue(job.configuration(), InvestigationRequest.class);
                var window = request.window();
                yield RootCauseAnalysis.evaluate(history.read(workload, window, RootCauseAnalysis.SIGNALS), request.options(),
                        incidents.overlapping(job.organizationId(), job.clusterId(), window.start(), window.end()));
            }
            case RECOVERY -> {
                var request = json.convertValue(job.configuration(), RecoveryRequest.class);
                yield recovery.evaluate(job.organizationId(), workload, history, request.window(), Instant.now());
            }
        };
    }

    @PreDestroy
    void close() {
        executor.shutdownNow();
    }

    interface Request {
        void validate(Instant now);
    }

    public record SimulationRequest(String workloadId, HistoricalMetrics.Window window,
                                    List<ScalingReplay.Scenario> scenarios) implements Request {
        @Override
        public void validate(Instant now) {
            if (workloadId == null || workloadId.isBlank() || window == null || scenarios == null
                    || scenarios.isEmpty() || scenarios.size() > 2 || scenarios.stream().anyMatch(java.util.Objects::isNull)) {
                throw new IllegalArgumentException("Choose a workload, historical window and one or two policies");
            }
            window.validate(now);
            scenarios.forEach(ScalingReplay.Scenario::validate);
        }
    }

    public record OptimizationRequest(String workloadId, HistoricalMetrics.Window window,
                                      ResourceOptimization.Options options) implements Request {
        @Override
        public void validate(Instant now) {
            if (workloadId == null || workloadId.isBlank() || window == null || options == null) {
                throw new IllegalArgumentException("Choose a workload, historical window and resource options");
            }
            window.validate(now);
            options.validate();
        }
    }

    public record ForecastRequest(String workloadId, HistoricalMetrics.Window window,
                                  ForecastAnalysis.Options options) implements Request {
        @Override
        public void validate(Instant now) {
            if (workloadId == null || workloadId.isBlank() || window == null || options == null) {
                throw new IllegalArgumentException("Choose a workload, historical window and forecast model");
            }
            window.validate(now);
            options.validate(window.stepSeconds());
        }
    }

    public record InvestigationRequest(String workloadId, HistoricalMetrics.Window window,
                                       RootCauseAnalysis.Options options) implements Request {
        @Override
        public void validate(Instant now) {
            if (workloadId == null || workloadId.isBlank() || window == null || options == null) {
                throw new IllegalArgumentException("Choose a workload, evidence window and investigation thresholds");
            }
            window.validate(now);
            options.validate();
        }
    }

    public record RecoveryRequest(String workloadId, HistoricalMetrics.Window window) implements Request {
        @Override
        public void validate(Instant now) {
            if (workloadId == null || workloadId.isBlank() || window == null) {
                throw new IllegalArgumentException("Choose a workload and a recent evidence window");
            }
            window.validate(now);
            if (window.end().isBefore(now.minusSeconds(90)) || window.stepSeconds() > 60) {
                throw new IllegalArgumentException("Use a window ending within 90 seconds at up to one-minute resolution");
            }
        }
    }
}
