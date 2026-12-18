package io.tracepulse.core.model;

public record DeploymentMetrics(String namespace, String workload, WorkloadMetrics sample) {}
