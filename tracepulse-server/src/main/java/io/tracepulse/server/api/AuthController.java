package io.tracepulse.server.api;

import io.tracepulse.server.repository.OrganizationRepository;
import io.tracepulse.server.security.AuthenticatedUser;
import io.tracepulse.server.service.AuthService;
import jakarta.validation.Valid;
import jakarta.validation.constraints.Email;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Size;
import org.springframework.http.ResponseEntity;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

import java.util.Map;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.HttpStatus;
import org.springframework.web.server.ResponseStatusException;

@RestController
@RequestMapping("/api/v1/auth")
public class AuthController {

    private final AuthService authService;
    private final OrganizationRepository organizationRepository;
    private final boolean open;
    private final boolean direct;
    private final String code;

    public AuthController(AuthService authService, OrganizationRepository organizationRepository,
                          @Value("${tracepulse.security.open-registration:false}") boolean open,
                          @Value("${tracepulse.security.allow-direct-clusters:false}") boolean direct,
                          @Value("${tracepulse.security.registration-code:}") String code) {
        if (!code.isBlank() && code.strip().length() < 24) {
            throw new IllegalStateException("TRACEPULSE_REGISTRATION_CODE requires at least 24 random characters");
        }
        this.open = open;
        this.direct = direct;
        this.code = code;
        this.authService = authService;
        this.organizationRepository = organizationRepository;
    }

    @GetMapping("/options")
    public Map<String, Boolean> options() {
        return Map.of("registration", open || !code.isBlank(), "codeRequired", !code.isBlank(), "direct", direct);
    }

    @PostMapping("/register")
    public ResponseEntity<AuthService.AuthResult> register(@Valid @RequestBody RegisterRequest request) {
        if (code.isBlank() ? !open : request.registrationCode() == null || !MessageDigest.isEqual(
                code.getBytes(StandardCharsets.UTF_8), request.registrationCode().getBytes(StandardCharsets.UTF_8))) {
            throw new ResponseStatusException(HttpStatus.FORBIDDEN, "Registration is closed or the registration code is invalid");
        }
        return ResponseEntity.ok(authService.register(
                request.fullName(),
                request.email(),
                request.password(),
                request.organizationName()
        ));
    }

    @PostMapping("/login")
    public ResponseEntity<AuthService.AuthResult> login(@Valid @RequestBody LoginRequest request) {
        return ResponseEntity.ok(authService.login(request.email(), request.password()));
    }

    @GetMapping("/me")
    public Map<String, Object> me(@AuthenticationPrincipal AuthenticatedUser user) {
        String orgName = organizationRepository.findById(user.organizationId())
                .map(org -> org.getName())
                .orElse("Workspace");
        return Map.of(
                "user", user,
                "organizationName", orgName
        );
    }

    public record RegisterRequest(
            @NotBlank @Size(min = 2, max = 120) String fullName,
            @NotBlank @Email @Size(max = 255) String email,
            @NotBlank @Size(min = 8, max = 128) String password,
            @Size(max = 120) String organizationName,
            @Size(max = 512) String registrationCode
    ) {
    }

    public record LoginRequest(
            @NotBlank @Email String email,
            @NotBlank String password
    ) {
    }
}
