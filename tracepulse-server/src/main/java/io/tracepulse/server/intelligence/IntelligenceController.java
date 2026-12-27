package io.tracepulse.server.intelligence;

import com.fasterxml.jackson.databind.JsonNode;
import io.swagger.v3.oas.annotations.Operation;
import io.tracepulse.core.scaling.ScalingEngine;
import io.tracepulse.core.scaling.ScalingPolicy;
import io.tracepulse.server.security.AuthenticatedUser;
import io.tracepulse.server.service.ScalingPolicies;
import org.springframework.http.HttpStatus;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.server.ResponseStatusException;

import java.util.List;
import java.time.Instant;

import static io.tracepulse.server.intelligence.AnalysisJobStore.*;

@RestController
@RequestMapping("/api/v1")
public class IntelligenceController {
    private final AnalysisJobs jobs;
    private final ScalingPolicies policies;
    private final RecoveryAdvisor recovery;

    public IntelligenceController(AnalysisJobs jobs, ScalingPolicies policies, RecoveryAdvisor recovery) {
        this.jobs = jobs;
        this.policies = policies;
        this.recovery = recovery;
    }

    @PostMapping("/simulations")
    @ResponseStatus(HttpStatus.ACCEPTED)
    @Operation(summary = "Queue a historical scaling policy replay")
    public Info simulate(@AuthenticationPrincipal AuthenticatedUser user,
                         @RequestBody AnalysisJobs.SimulationRequest request) {
        return jobs.enqueue(user, request.workloadId(), Kind.SIMULATION, request);
    }

    @GetMapping("/simulations")
    public List<Info> simulations(@AuthenticationPrincipal AuthenticatedUser user, @RequestParam String workloadId,
                                  @RequestParam(defaultValue = "20") int limit, @RequestParam(defaultValue = "0") int offset) {
        return jobs.list(user.organizationId(), workloadId, Kind.SIMULATION, limit, offset);
    }

    @GetMapping("/simulations/{id}")
    public Info simulation(@AuthenticationPrincipal AuthenticatedUser user, @PathVariable String id) {
        return jobs.get(user.organizationId(), id, Kind.SIMULATION).info();
    }

    @GetMapping("/simulations/{id}/results")
    public JsonNode simulationResults(@AuthenticationPrincipal AuthenticatedUser user, @PathVariable String id) {
        return results(jobs.get(user.organizationId(), id, Kind.SIMULATION));
    }

    @PostMapping("/optimization/recommendations")
    @ResponseStatus(HttpStatus.ACCEPTED)
    @Operation(summary = "Queue a historical resource optimization analysis")
    public Info optimize(@AuthenticationPrincipal AuthenticatedUser user,
                         @RequestBody AnalysisJobs.OptimizationRequest request) {
        return jobs.enqueue(user, request.workloadId(), Kind.OPTIMIZATION, request);
    }

    @GetMapping("/optimization/recommendations")
    public List<Info> optimizations(@AuthenticationPrincipal AuthenticatedUser user, @RequestParam String workloadId,
                                    @RequestParam(defaultValue = "20") int limit, @RequestParam(defaultValue = "0") int offset) {
        return jobs.list(user.organizationId(), workloadId, Kind.OPTIMIZATION, limit, offset);
    }

    @GetMapping("/optimization/recommendations/{id}")
    public Info optimization(@AuthenticationPrincipal AuthenticatedUser user, @PathVariable String id) {
        return jobs.get(user.organizationId(), id, Kind.OPTIMIZATION).info();
    }

    @GetMapping("/optimization/recommendations/{id}/results")
    public JsonNode optimizationResults(@AuthenticationPrincipal AuthenticatedUser user, @PathVariable String id) {
        return results(jobs.get(user.organizationId(), id, Kind.OPTIMIZATION));
    }

    @PostMapping("/forecasts")
    @ResponseStatus(HttpStatus.ACCEPTED)
    @Operation(summary = "Evaluate a statistical demand forecast")
    public Info forecast(@AuthenticationPrincipal AuthenticatedUser user, @RequestBody AnalysisJobs.ForecastRequest body) {
        return jobs.enqueue(user, body.workloadId(), Kind.FORECAST, body);
    }

    @GetMapping("/forecasts")
    public List<Info> forecasts(@AuthenticationPrincipal AuthenticatedUser user, @RequestParam String workloadId,
                                @RequestParam(defaultValue = "20") int limit, @RequestParam(defaultValue = "0") int offset) {
        return jobs.list(user.organizationId(), workloadId, Kind.FORECAST, limit, offset);
    }

    @GetMapping("/forecasts/{id}")
    public Info forecastJob(@AuthenticationPrincipal AuthenticatedUser user, @PathVariable String id) {
        return jobs.get(user.organizationId(), id, Kind.FORECAST).info();
    }

    @GetMapping("/forecasts/{id}/results")
    public JsonNode forecastResult(@AuthenticationPrincipal AuthenticatedUser user, @PathVariable String id) {
        return results(jobs.get(user.organizationId(), id, Kind.FORECAST));
    }

    @PostMapping("/forecasts/{id}/preview")
    public ScalingEngine.Decision forecastPreview(@AuthenticationPrincipal AuthenticatedUser user, @PathVariable String id,
                                                  @RequestBody ScalingPolicy policy) {
        Job job = jobs.get(user.organizationId(), id, Kind.FORECAST);
        var proposal = results(job).path("proposal");
        Instant now = Instant.now();
        Integer desired = null;
        if (!proposal.isMissingNode() && !proposal.isNull()
                && Instant.parse(proposal.path("validUntil").asText()).isAfter(now)) {
            desired = proposal.path("requestedReplicas").asInt();
        }
        return policies.previewForecast(user.organizationId(), job.workloadId(), policy, desired);
    }

    @PostMapping("/investigations")
    @ResponseStatus(HttpStatus.ACCEPTED)
    @Operation(summary = "Correlate workload evidence into ranked hypotheses")
    public Info investigate(@AuthenticationPrincipal AuthenticatedUser user, @RequestBody AnalysisJobs.InvestigationRequest body) {
        return jobs.enqueue(user, body.workloadId(), Kind.INVESTIGATION, body);
    }

    @GetMapping("/investigations")
    public List<Info> investigations(@AuthenticationPrincipal AuthenticatedUser user, @RequestParam String workloadId,
                                     @RequestParam(defaultValue = "20") int limit, @RequestParam(defaultValue = "0") int offset) {
        return jobs.list(user.organizationId(), workloadId, Kind.INVESTIGATION, limit, offset);
    }

    @GetMapping("/investigations/{id}")
    public Info investigation(@AuthenticationPrincipal AuthenticatedUser user, @PathVariable String id) {
        return jobs.get(user.organizationId(), id, Kind.INVESTIGATION).info();
    }

    @GetMapping("/investigations/{id}/results")
    public JsonNode investigationResult(@AuthenticationPrincipal AuthenticatedUser user, @PathVariable String id) {
        return results(jobs.get(user.organizationId(), id, Kind.INVESTIGATION));
    }

    @GetMapping("/recovery-policies/{workloadId}")
    public RecoveryAdvisor.Stored recoveryPolicy(@AuthenticationPrincipal AuthenticatedUser user, @PathVariable String workloadId) {
        return recovery.policy(jobs.ownedWorkload(user.organizationId(), workloadId));
    }

    @PutMapping("/recovery-policies/{workloadId}")
    public RecoveryAdvisor.Stored updateRecoveryPolicy(@AuthenticationPrincipal AuthenticatedUser user, @PathVariable String workloadId,
                                                        @RequestBody RecoveryAdvisor.Policy body) {
        return recovery.save(user, jobs.ownedWorkload(user.organizationId(), workloadId), body);
    }

    @PostMapping("/recovery-evaluations")
    @ResponseStatus(HttpStatus.ACCEPTED)
    public Info evaluateRecovery(@AuthenticationPrincipal AuthenticatedUser user, @RequestBody AnalysisJobs.RecoveryRequest body) {
        return jobs.enqueue(user, body.workloadId(), Kind.RECOVERY, body);
    }

    @GetMapping("/recovery-evaluations")
    public List<Info> recoveries(@AuthenticationPrincipal AuthenticatedUser user, @RequestParam String workloadId,
                                 @RequestParam(defaultValue = "20") int limit, @RequestParam(defaultValue = "0") int offset) {
        return jobs.list(user.organizationId(), workloadId, Kind.RECOVERY, limit, offset);
    }

    @GetMapping("/recovery-evaluations/{id}")
    public Info recoveryEvaluation(@AuthenticationPrincipal AuthenticatedUser user, @PathVariable String id) {
        return jobs.get(user.organizationId(), id, Kind.RECOVERY).info();
    }

    @GetMapping("/recovery-evaluations/{id}/results")
    public JsonNode recoveryResult(@AuthenticationPrincipal AuthenticatedUser user, @PathVariable String id) {
        return results(jobs.get(user.organizationId(), id, Kind.RECOVERY));
    }

    private static JsonNode results(Job job) {
        if (job.status() != Status.COMPLETE) {
            throw new ResponseStatusException(HttpStatus.CONFLICT,
                    job.failure() == null ? "Analysis is still in progress" : job.failure());
        }
        return job.result();
    }
}
