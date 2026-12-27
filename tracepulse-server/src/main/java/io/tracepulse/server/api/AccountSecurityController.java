package io.tracepulse.server.api;

import io.tracepulse.server.domain.MembershipEntity;
import io.tracepulse.server.domain.UserEntity;
import io.tracepulse.server.repository.MembershipRepository;
import io.tracepulse.server.repository.UserRepository;
import io.tracepulse.server.security.AuthenticatedUser;
import io.tracepulse.server.security.AuthenticatorService;
import io.tracepulse.server.service.AuditService;
import io.tracepulse.server.service.AuthService;
import jakarta.validation.Valid;
import jakarta.validation.constraints.*;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.*;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.server.ResponseStatusException;

import java.util.*;

@RestController
@RequestMapping("/api/v1/auth")
public class AccountSecurityController {
    private final JdbcTemplate db;
    private final AuthService auth;
    private final AuthenticatorService mfa;
    private final AuditService audit;
    private final UserRepository users;
    private final MembershipRepository memberships;
    private final PasswordEncoder encoder;
    private final boolean secure;

    public AccountSecurityController(JdbcTemplate db, AuthService auth, AuthenticatorService mfa, AuditService audit,
            UserRepository users, MembershipRepository memberships, PasswordEncoder encoder,
            @Value("${tracepulse.security.secure-cookie:true}") boolean secure) {
        this.db = db;
        this.auth = auth;
        this.mfa = mfa;
        this.audit = audit;
        this.users = users;
        this.memberships = memberships;
        this.encoder = encoder;
        this.secure = secure;
    }

    @GetMapping("/security")
    public Map<String,Object> status(@AuthenticationPrincipal AuthenticatedUser user) {
        return Map.of("available", mfa.available(), "enabled", mfa.enabled(user.userId()),
                "sessions", db.queryForObject("select count(*) from login_sessions where user_id=? and expires_at>current_timestamp",
                        Integer.class, user.userId()));
    }

    @PostMapping("/logout")
    public ResponseEntity<Void> logout(@AuthenticationPrincipal AuthenticatedUser user, @RequestAttribute("sessionId") String id) {
        db.update("delete from login_sessions where id=? and user_id=?", id, user.userId());
        var cookie = ResponseCookie.from("tp_session", "").httpOnly(true).secure(secure)
                .sameSite("Strict").path("/api/v1").maxAge(0).build();
        return ResponseEntity.noContent().header("Set-Cookie", cookie.toString()).build();
    }

    @PostMapping("/revoke-others")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    public void revoke(@AuthenticationPrincipal AuthenticatedUser user, @RequestAttribute("sessionId") String id) {
        db.update("delete from login_sessions where user_id=? and id<>?", user.userId(), id);
        audit.record(user.organizationId(), user.email(), "SESSIONS_REVOKED", "USER", user.userId(), "Other sessions ended");
    }

    public record Proof(@NotBlank @Size(max=128) String password, @Size(max=32) String code) {}

    @PostMapping("/mfa/start")
    public Map<String,String> start(@AuthenticationPrincipal AuthenticatedUser user, @Valid @RequestBody Proof proof) {
        auth.verifyPassword(user.email(), proof.password());
        return mfa.start(user.userId());
    }

    @PostMapping("/mfa/confirm")
    @Transactional
    @ResponseStatus(HttpStatus.NO_CONTENT)
    public void confirm(@AuthenticationPrincipal AuthenticatedUser user, @RequestAttribute("sessionId") String id,
                        @Valid @RequestBody Proof proof) {
        auth.verifyPassword(user.email(), proof.password());
        mfa.verify(user.userId(), proof.code(), true);
        revoke(user, id);
        audit.record(user.organizationId(), user.email(), "MFA_ENABLED", "USER", user.userId(), "Authenticator activated");
    }

    public record PasswordChange(@NotBlank @Size(max=128) String password,
                                 @NotBlank @Size(min=15,max=72) String replacement) {}

    @PostMapping("/password")
    @Transactional
    @ResponseStatus(HttpStatus.NO_CONTENT)
    public void password(@AuthenticationPrincipal AuthenticatedUser user, @RequestAttribute("sessionId") String id,
                         @Valid @RequestBody PasswordChange change) {
        var account = auth.verifyPassword(user.email(), change.password());
        if (change.replacement().getBytes(java.nio.charset.StandardCharsets.UTF_8).length > 72
                || change.password().equals(change.replacement())) throw new ResponseStatusException(HttpStatus.BAD_REQUEST);
        if (db.update("update users set password_hash=? where id=? and password_hash=?",
                encoder.encode(change.replacement()), user.userId(), account.getPasswordHash()) != 1)
            throw new ResponseStatusException(HttpStatus.CONFLICT);
        revoke(user, id);
        audit.record(user.organizationId(), user.email(), "PASSWORD_CHANGED", "USER", user.userId(), "Password updated");
    }

    public record Member(@NotBlank @Email @Size(max=255) String email, @NotBlank @Size(max=120) String name,
                         @NotBlank @Pattern(regexp="VIEWER|OPERATOR") String role,
                         @NotBlank @Size(min=15,max=72) String password) {}

    @GetMapping("/team")
    public List<Map<String,Object>> team(@AuthenticationPrincipal AuthenticatedUser user) {
        return db.queryForList("select u.id as \"id\",u.email as \"email\",m.role as \"role\" from memberships m " +
                "join users u on u.id=m.user_id where m.organization_id=? order by u.email", user.organizationId());
    }

    @PostMapping("/team")
    @Transactional
    @ResponseStatus(HttpStatus.NO_CONTENT)
    public void create(@AuthenticationPrincipal AuthenticatedUser user, @Valid @RequestBody Member member) {
        String email = member.email().trim().toLowerCase(Locale.ROOT);
        if (users.existsByEmailIgnoreCase(email) || member.password().getBytes(java.nio.charset.StandardCharsets.UTF_8).length > 72)
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Use a new address and a password within 72 bytes.");
        var added = users.save(new UserEntity(member.name().trim(), email, encoder.encode(member.password())));
        memberships.save(new MembershipEntity(added.getId(), user.organizationId(), member.role()));
        audit.record(user.organizationId(), user.email(), "MEMBER_CREATED", "USER", added.getId(), member.role());
    }

    @PutMapping("/team/{id}/{role}")
    @Transactional
    @ResponseStatus(HttpStatus.NO_CONTENT)
    public void change(@AuthenticationPrincipal AuthenticatedUser user, @PathVariable String id, @PathVariable String role) {
        if (!Set.of("VIEWER","OPERATOR","DISABLED").contains(role)) throw new ResponseStatusException(HttpStatus.BAD_REQUEST);
        if (db.update("update memberships set role=? where user_id=? and organization_id=? and role<>'ADMIN'",
                role, id, user.organizationId()) != 1) throw new ResponseStatusException(HttpStatus.NOT_FOUND);
        db.update("delete from login_sessions where user_id=?", id);
        audit.record(user.organizationId(), user.email(), "MEMBER_ROLE_CHANGED", "USER", id, role);
    }
}
