package io.tracepulse.server.service;

import io.tracepulse.core.model.ClusterMode;
import io.tracepulse.core.model.ClusterStatus;
import io.tracepulse.server.domain.ClusterEntity;
import io.tracepulse.server.domain.MembershipEntity;
import io.tracepulse.server.domain.OrganizationEntity;
import io.tracepulse.server.domain.UserEntity;
import io.tracepulse.server.repository.ClusterRepository;
import io.tracepulse.server.repository.MembershipRepository;
import io.tracepulse.server.repository.OrganizationRepository;
import io.tracepulse.server.repository.UserRepository;
import io.tracepulse.server.security.AuthenticatedUser;
import io.tracepulse.server.security.JwtService;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.nio.charset.StandardCharsets;
import java.util.Locale;

@Service
public class AuthService {

    private final UserRepository userRepository;
    private final OrganizationRepository organizationRepository;
    private final MembershipRepository membershipRepository;
    private final ClusterRepository clusterRepository;
    private final PasswordEncoder passwordEncoder;
    private final String dummyPasswordHash;
    private final JwtService jwtService;
    private final io.tracepulse.server.security.AuthenticatorService mfa;
    private final AuditService auditService;
    private final ClusterWorkloadService clusterWorkloadService;

    public AuthService(
            UserRepository userRepository,
            OrganizationRepository organizationRepository,
            MembershipRepository membershipRepository,
            ClusterRepository clusterRepository,
            PasswordEncoder passwordEncoder,
            JwtService jwtService,
            io.tracepulse.server.security.AuthenticatorService mfa,
            AuditService auditService,
            ClusterWorkloadService clusterWorkloadService
    ) {
        this.userRepository = userRepository;
        this.organizationRepository = organizationRepository;
        this.membershipRepository = membershipRepository;
        this.clusterRepository = clusterRepository;
        this.passwordEncoder = passwordEncoder;
        this.dummyPasswordHash = passwordEncoder.encode(java.util.UUID.randomUUID().toString());
        this.jwtService = jwtService;
        this.mfa = mfa;
        this.auditService = auditService;
        this.clusterWorkloadService = clusterWorkloadService;
    }

    @Transactional
    public AuthResult register(String fullName, String email, String password, String organizationName) {
        if (password.getBytes(StandardCharsets.UTF_8).length > 72) {
            throw new IllegalArgumentException("Password must be at most 72 bytes in UTF-8.");
        }
        String normalizedEmail = email.trim().toLowerCase(Locale.ROOT);
        if (userRepository.existsByEmailIgnoreCase(normalizedEmail)) {
            throw new IllegalArgumentException("An account with this email already exists.");
        }

        String trimmedName = fullName.trim();
        String defaultWorkspace = trimmedName + " Workspace";
        String resolvedOrgName = (organizationName != null && !organizationName.isBlank())
                ? organizationName.trim()
                : defaultWorkspace.length() <= 120 ? defaultWorkspace : trimmedName;

        OrganizationEntity org = organizationRepository.save(new OrganizationEntity(resolvedOrgName));
        UserEntity user = userRepository.save(new UserEntity(
                trimmedName,
                normalizedEmail,
                passwordEncoder.encode(password)
        ));
        MembershipEntity membership = membershipRepository.save(new MembershipEntity(user.getId(), org.getId(), "ADMIN"));

        // Provision a default simulated cluster so new users can explore workload discovery & scaling right away.
        ClusterEntity defaultCluster = clusterRepository.save(new ClusterEntity(
                org.getId(),
                "local-simulated-cluster",
                ClusterMode.SIMULATED,
                ClusterStatus.CONNECTED,
                null,
                null,
                null,
                "v1.31.0-simulated"
        ));
        clusterWorkloadService.discoverAndSyncWorkloads(org.getId(), defaultCluster.getId(), null);

        auditService.record(org.getId(), user.getEmail(), "USER_REGISTERED", "USER", user.getId(),
                "Registered organization " + org.getName());

        AuthenticatedUser principal = new AuthenticatedUser(
                user.getId(), user.getEmail(), user.getFullName(), org.getId(), membership.getRole()
        );
        return new AuthResult(jwtService.generateToken(principal), principal, org.getName());
    }

    public UserEntity verifyPassword(String email, String password) {
        if (password.getBytes(StandardCharsets.UTF_8).length > 72) {
            throw new IllegalArgumentException("Invalid email or password.");
        }
        UserEntity user = userRepository.findByEmailIgnoreCase(email.trim()).orElse(null);
        // Perform the same password check even when the account does not exist.
        String hash = user == null ? dummyPasswordHash : user.getPasswordHash();
        if (!passwordEncoder.matches(password, hash) || user == null) {
            throw new IllegalArgumentException("Invalid email or password.");
        }

        return user;
    }

    @Transactional
    public AuthResult login(String email, String password, String code) {
        UserEntity user = verifyPassword(email, password);
        mfa.verify(user.getId(), code, false);
        MembershipEntity membership = membershipRepository.findFirstByUserIdOrderByCreatedAtAsc(user.getId())
                .orElseThrow(() -> new IllegalStateException("User has no organization membership."));
        if ("DISABLED".equals(membership.getRole())) throw new IllegalArgumentException("Invalid email or password.");
        OrganizationEntity org = organizationRepository.findById(membership.getOrganizationId())
                .orElseThrow(() -> new IllegalStateException("Organization not found."));

        AuthenticatedUser principal = new AuthenticatedUser(
                user.getId(), user.getEmail(), user.getFullName(), org.getId(), membership.getRole()
        );
        return new AuthResult(jwtService.generateToken(principal), principal, org.getName());
    }

    public record AuthResult(String token, AuthenticatedUser user, String organizationName) {
    }
}
