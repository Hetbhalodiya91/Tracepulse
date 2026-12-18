package io.tracepulse.core.model;

import jakarta.validation.constraints.Max;
import jakarta.validation.constraints.Min;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Size;

/**
 * Request payload to change a workload's desired replica count.
 */
public record ScaleRequest(
        @NotNull @Min(0) @Max(200) Integer desiredReplicas,
        @Size(max = 500) String reason
) {
}
