package io.tracepulse.server.api;

import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.ObjectMapper;
import io.tracepulse.server.security.AuthenticatedUser;
import io.tracepulse.server.service.AuditService;
import io.tracepulse.server.service.WebsiteAlerts;
import jakarta.validation.Valid;
import jakarta.validation.constraints.*;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.server.ResponseStatusException;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.security.SecureRandom;
import java.time.Instant;
import java.util.*;

@RestController
@RequestMapping("/api/v1")
public class HostController {
    private final JdbcTemplate db;
    private final ObjectMapper mapper;
    private final AuditService audit;
    private final WebsiteAlerts alerts;
    private final SecureRandom random = new SecureRandom();

    public HostController(JdbcTemplate db, ObjectMapper mapper, AuditService audit, WebsiteAlerts alerts) {
        this.alerts = alerts;
        this.db = db;
        this.mapper = mapper;
        this.audit = audit;
    }

    public record Registration(@NotBlank @Size(max = 80) String name) {}
    public record Credential(String id, String token) {}
    public enum Source { COMPOSE, SYSTEMD }
    public enum State { RUNNING, STOPPED, STARTING, FAILED, UNKNOWN }
    public enum Health { HEALTHY, UNHEALTHY, STARTING, UNCHECKED }
    public record Service(@NotNull Source source, @NotBlank @Size(max = 160) String name,
                          @NotNull State state, @NotNull Health health,
                          @NotNull @PositiveOrZero Long restarts,
                          @NotNull @Size(max = 32) List<@NotNull @Min(1) @Max(65535) Integer> ports) {}
    public record Check(@NotNull @Pattern(regexp = "[A-Za-z0-9_.-]{1,64}") String name,
                        @NotNull @Min(0) @Max(599) Integer status,
                        @NotNull @PositiveOrZero Integer failures,
                        @Size(max = 160) String target, boolean external) {
        public boolean consistent() {
            return (!external || target == null) && status != null && failures != null && (status == 0 || status >= 100)
                    && ((status >= 200 && status < 300) == (failures == 0));
        }
    }
    public record Snapshot(@NotNull @Size(max = 200) List<@Valid @NotNull Service> services,
                           @Size(max = 8) List<@Valid @NotNull Check> checks) {
        public Snapshot {
            if (checks == null) checks = List.of();
        }
        @AssertTrue
        @com.fasterxml.jackson.annotation.JsonIgnore
        public boolean isPopulated() {
            return services != null && (!services.isEmpty() || !checks.isEmpty());
        }
    }
    public record Host(String id, String name, Instant reportedAt, boolean stale, Snapshot snapshot) {}

    @GetMapping("/hosts")
    public List<Host> list(@AuthenticationPrincipal AuthenticatedUser user) {
        return db.query("SELECT id,name,reported_at,snapshot FROM host_inventory WHERE organization_id=? ORDER BY name",
                (rs, i) -> {
                    var time = rs.getTimestamp("reported_at");
                    try {
                        return new Host(rs.getString("id"), rs.getString("name"),
                                time == null ? null : time.toInstant(),
                                time == null || time.toInstant().isBefore(Instant.now().minusSeconds(60)),
                                time == null ? null : mapper.readValue(rs.getString("snapshot"), Snapshot.class));
                    } catch (JsonProcessingException e) {
                        throw new IllegalStateException("Invalid stored inventory", e);
                    }
                }, user.organizationId());
    }

    @PostMapping("/hosts")
    @Transactional
    public Credential register(@AuthenticationPrincipal AuthenticatedUser user, @Valid @RequestBody Registration body) {
        requireAdmin(user);
        var key = generate(UUID.randomUUID().toString());
        try {
            db.update("INSERT INTO host_inventory(id,organization_id,name,token_hash) VALUES(?,?,?,?)",
                    key.id(), user.organizationId(), body.name().strip(), hash(key.token()));
        } catch (DuplicateKeyException e) {
            throw new ResponseStatusException(HttpStatus.CONFLICT, "Server name already in use");
        }
        audit.record(user.organizationId(), user.email(), "HOST_CREATED", "HOST", key.id(), body.name());
        return key;
    }

    @PostMapping("/hosts/{id}/token")
    @Transactional
    public Credential rotate(@AuthenticationPrincipal AuthenticatedUser user, @PathVariable String id) {
        requireAdmin(user);
        var key = generate(id);
        if (db.update("UPDATE host_inventory SET token_hash=?,snapshot=NULL,reported_at=NULL WHERE id=? AND organization_id=?",
                hash(key.token()), id, user.organizationId()) != 1) throw new ResponseStatusException(HttpStatus.NOT_FOUND);
        audit.record(user.organizationId(), user.email(), "HOST_TOKEN_ROTATED", "HOST", id, "Inventory cleared");
        return key;
    }

    @DeleteMapping("/hosts/{id}")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    @Transactional
    public void remove(@AuthenticationPrincipal AuthenticatedUser user, @PathVariable String id) {
        requireAdmin(user);
        if (db.update("DELETE FROM host_inventory WHERE id=? AND organization_id=?", id, user.organizationId()) != 1)
            throw new ResponseStatusException(HttpStatus.NOT_FOUND);
        audit.record(user.organizationId(), user.email(), "HOST_REMOVED", "HOST", id, "Token revoked");
    }

    @PostMapping("/internal/agents/hosts/{id}/report")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    @Transactional(rollbackFor = Exception.class)
    public void report(@PathVariable String id, @RequestHeader("X-TracePulse-Agent-Token") String token,
                       @RequestBody @Valid Snapshot body) throws JsonProcessingException {
        var host = db.query("SELECT organization_id,name,snapshot FROM host_inventory WHERE id=? AND token_hash=? FOR UPDATE",
                (rs, i) -> new Previous(rs.getString(1), rs.getString(2), rs.getString(3)), id, hash(token))
                .stream().findFirst().orElseThrow(() -> new ResponseStatusException(HttpStatus.UNAUTHORIZED));
        var down = new HashSet<String>();
        if (host.snapshot() != null) {
            for (Check prior : mapper.readValue(host.snapshot(), Snapshot.class).checks()) {
                if (prior.failures() >= 3) down.add(prior.external() + "/" + prior.name());
            }
        }
        var names = new HashSet<String>();
        var checks = new ArrayList<Check>();
        for (Check check : body.checks()) {
            if (!names.add(check.name()) || !check.consistent()) throw new ResponseStatusException(HttpStatus.BAD_REQUEST);
            boolean wasDown = down.contains(check.external() + "/" + check.name());
            checks.add(wasDown && check.failures() > 0 && check.failures() < 3
                    ? new Check(check.name(), check.status(), 3, check.target(), check.external()) : check);
            if ((!wasDown && check.failures() >= 3) || (wasDown && check.failures() == 0)) {
                alerts.enqueue(id, check.name(), check.external(), check.status(), wasDown);
                audit.record(host.organization(), "host-agent", wasDown ? "WEBSITE_RECOVERED" : "WEBSITE_DOWN",
                        "HOST", id, host.name() + " / " + check.name() + " / HTTP " + check.status());
            }
        }
        db.update("UPDATE host_inventory SET snapshot=?, reported_at=CURRENT_TIMESTAMP WHERE id=?",
                mapper.writeValueAsString(new Snapshot(body.services(), checks)), id);
    }

    private record Previous(String organization, String name, String snapshot) {}

    private Credential generate(String id) {
        byte[] bytes = new byte[32];
        random.nextBytes(bytes);
        return new Credential(id, Base64.getUrlEncoder().withoutPadding().encodeToString(bytes));
    }

    private static String hash(String token) {
        try {
            return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(token.getBytes(StandardCharsets.UTF_8)));
        } catch (NoSuchAlgorithmException e) {
            throw new IllegalStateException(e);
        }
    }

    private static void requireAdmin(AuthenticatedUser user) {
        if (!"ADMIN".equals(user.role())) throw new ResponseStatusException(HttpStatus.FORBIDDEN);
    }
}
