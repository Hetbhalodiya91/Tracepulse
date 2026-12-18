package io.tracepulse.core.model;

/**
 * Connection diagnostics returned when testing a cluster endpoint or kubeconfig context.
 */
public record ClusterConnectionInfo(
        boolean connected,
        ClusterMode mode,
        String kubernetesVersion,
        int namespaceCount,
        String message
) {
}
