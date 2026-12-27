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
import io.tracepulse.server.security.JwtService;
import org.springframework.http.ResponseCookie;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.beans.factory.annotation.Autowired;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.HttpStatus;
import org.springframework.web.server.ResponseStatusException;

@RestController
@RequestMapping("/api/v1/auth")
public class AuthController {

    @Autowired private JwtService jwt;
    @Value("${tracepulse.security.secure-cookie:true}") private boolean secureCookie;

    private ResponseEntity<?> session(AuthService.AuthResult auth, String browser) {
        if (!"new".equals(browser)) return ResponseEntity.ok(auth);
        var claims = jwt.claims(auth.token());
        var cookie = ResponseCookie.from("tp_session", auth.token()).httpOnly(true)
                .secure(secureCookie).sameSite("Strict").path("/api/v1").build();
        return ResponseEntity.ok().header("Set-Cookie", cookie.toString()).body(Map.of(
                "user", auth.user(), "organizationName", auth.organizationName(),
                "sessionId", claims.getId(), "expiresAt", claims.getExpiration().getTime()));
    }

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
    public ResponseEntity<?> register(@Valid @RequestBody RegisterRequest request,
            @RequestHeader(value="X-TracePulse-Session", required=false) String browser) {
        if (code.isBlank() ? !open : request.registrationCode() == null || !MessageDigest.isEqual(
                code.getBytes(StandardCharsets.UTF_8), request.registrationCode().getBytes(StandardCharsets.UTF_8))) {
            throw new ResponseStatusException(HttpStatus.FORBIDDEN, "Registration is closed or the registration code is invalid");
        }
        return session(authService.register(
                request.fullName(),
                request.email(),
                request.password(),
                request.organizationName()
        ), browser);
    }

    @PostMapping("/login")
    public ResponseEntity<?> login(@Valid @RequestBody LoginRequest request,
            @RequestHeader(value="X-TracePulse-Session", required=false) String browser) {
        return session(authService.login(request.email(), request.password(), request.code()), browser);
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
            @NotBlank @Email @Size(max = 255) String email,
            @NotBlank @Size(max = 128) String password,
            @Size(max = 32) String code
    ) {
    }
}
