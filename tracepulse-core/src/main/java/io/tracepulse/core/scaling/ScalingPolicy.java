package io.tracepulse.core.scaling;

import io.tracepulse.core.model.ScalingMode;

public record ScalingPolicy(
        ScalingMode mode, int minReplicas, int maxReplicas, Double targetCpuPercent,
        Double targetRequestsPerSecondPerPod, Long targetMemoryBytesPerPod,
        int scaleUpStabilizationSeconds, int scaleDownStabilizationSeconds, int maxPodsPerMinute,
        int connectionsPerPod
) {
    public void validate() {
        if (mode == null || minReplicas < 1 || maxReplicas < minReplicas || maxReplicas > 10000
                || scaleUpStabilizationSeconds < 0 || scaleUpStabilizationSeconds > 86400
                || scaleDownStabilizationSeconds < 0 || scaleDownStabilizationSeconds > 86400
                || maxPodsPerMinute < 1 || maxPodsPerMinute > 10000 || connectionsPerPod < 0
                || !positive(targetCpuPercent) || !positive(targetRequestsPerSecondPerPod)
                || (targetMemoryBytesPerPod != null && targetMemoryBytesPerPod < 1)) {
            throw new IllegalArgumentException("Invalid scaling mode, bounds, metric target, stabilization window, or rate limit");
        }
        if (targetCpuPercent == null && targetRequestsPerSecondPerPod == null && targetMemoryBytesPerPod == null) {
            throw new IllegalArgumentException("Configure at least one metric target");
        }
    }

    private static boolean positive(Double value) {
        return value == null || (Double.isFinite(value) && value > 0);
    }
}
