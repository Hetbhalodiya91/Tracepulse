package io.tracepulse.core.model;

/**
 * Defines how TracePulse connects to a Kubernetes cluster.
 */
public enum ClusterMode {
    KUBERNETES,
    SIMULATED,
    AGENT
}
