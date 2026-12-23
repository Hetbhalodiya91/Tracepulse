package io.tracepulse.server.api;

import io.tracepulse.core.scaling.ScalingEngine;
import io.tracepulse.core.scaling.ScalingPolicy;
import io.tracepulse.server.security.AuthenticatedUser;
import io.tracepulse.server.service.ScalingPolicies;
import io.tracepulse.server.service.ScalingPolicyStore;
import org.springframework.http.HttpStatus;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.web.bind.annotation.*;

import java.util.List;

@RestController
@RequestMapping("/api/v1/scaling-policies")
public class ScalingPolicyController {
    private final ScalingPolicies policies;

    public ScalingPolicyController(ScalingPolicies policies) {
        this.policies = policies;
    }

    @GetMapping
    public List<ScalingPolicyStore.Stored> list(@AuthenticationPrincipal AuthenticatedUser user) {
        return policies.list(user.organizationId());
    }

    @PutMapping("/{workloadId}")
    public ScalingPolicyStore.Stored save(@AuthenticationPrincipal AuthenticatedUser user, @PathVariable String workloadId,
                                          @RequestBody ScalingPolicy policy) {
        return policies.save(user, workloadId, policy);
    }

    @PutMapping("/{workloadId}/window")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    public void schedule(@AuthenticationPrincipal AuthenticatedUser user, @PathVariable String workloadId,
                         @RequestBody ScalingPolicyStore.Window window) {
        policies.schedule(user, workloadId, window);
    }

    @DeleteMapping("/{workloadId}/window")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    public void cancel(@AuthenticationPrincipal AuthenticatedUser user, @PathVariable String workloadId) {
        policies.schedule(user, workloadId, null);
    }

    @DeleteMapping("/{workloadId}")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    public void remove(@AuthenticationPrincipal AuthenticatedUser user, @PathVariable String workloadId) {
        policies.remove(user, workloadId);
    }

    @PostMapping("/{workloadId}/preview")
    public ScalingEngine.Decision preview(@AuthenticationPrincipal AuthenticatedUser user, @PathVariable String workloadId,
                                          @RequestBody ScalingPolicy policy) {
        return policies.preview(user.organizationId(), workloadId, policy);
    }

    @GetMapping("/{workloadId}/decisions")
    public List<ScalingEngine.Decision> decisions(@AuthenticationPrincipal AuthenticatedUser user, @PathVariable String workloadId) {
        return policies.decisions(user.organizationId(), workloadId);
    }
}
