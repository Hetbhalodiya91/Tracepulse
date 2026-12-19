package io.tracepulse.server.security;

/**
 * Principal extracted from a validated JWT token.
 */
public record AuthenticatedUser(
        String userId,
        String email,
        String fullName,
        String organizationId,
        String role
) {
}
