package io.tracepulse.agent.operator;

import io.fabric8.kubernetes.api.model.Namespaced;
import io.fabric8.kubernetes.client.CustomResource;
import io.fabric8.kubernetes.model.annotation.Group;
import io.fabric8.kubernetes.model.annotation.Plural;
import io.fabric8.kubernetes.model.annotation.Version;
import io.tracepulse.core.scaling.ScalingEngine;
import io.tracepulse.core.scaling.ScalingPolicy;

@Group("autoscaling.tracepulse.io")
@Version("v1alpha1")
@Plural("tracepulsescalers")
public class TracePulseScaler extends CustomResource<TracePulseScaler.Spec, TracePulseScaler.Status> implements Namespaced {
    public record Spec(String deploymentName, ScalingPolicy policy) {}
    public record Status(Long observedGeneration, String message, ScalingEngine.Decision decision,
                         ScalingEngine.Decision lastAppliedDecision, ScalingEngine.State state) {}
}
