package io.tracepulse.server.api;

import io.tracepulse.server.security.AuthenticatedUser;
import io.tracepulse.server.service.MetricArchive;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.server.ResponseStatusException;

import java.sql.Timestamp;
import java.time.Instant;
import java.util.*;

@RestController
@RequestMapping("/api/v1")
public class StorageController {
    private static final Set<String> KEYS = Set.of("tracepulse-theme", "tracepulse-sidebar-collapsed",
            "tracepulse-nav-collapsed-groups", "tracepulse-chart-layout", "tracepulse-chart-thresholds",
            "tracepulse-overview-collapsed", "tracepulse.overview.presets.v1", "tracepulse.topology.presets.v1",
            "tracepulse-topo-layout");
    private final JdbcTemplate db;
    private final MetricArchive archive;

    public StorageController(JdbcTemplate db, MetricArchive archive) {
        this.db = db;
        this.archive = archive;
    }

    @GetMapping("/auth/preferences")
    Map<String,String> read(@AuthenticationPrincipal AuthenticatedUser user) {
        Map<String,String> prefs = new HashMap<>();
        db.query("SELECT pref_key,pref_value FROM dashboard_preferences WHERE user_id=? AND organization_id=?",
                rs -> { prefs.put(rs.getString(1),rs.getString(2)); }, user.userId(), user.organizationId());
        return prefs;
    }

    @PutMapping("/auth/preferences/{key}")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    @Transactional
    public void save(@AuthenticationPrincipal AuthenticatedUser user, @PathVariable String key,
                     @RequestBody Map<String,String> data) {
        String value = data.get("value");
        if (!KEYS.contains(key) || value == null || value.length() > 65536 || value.indexOf(0) >= 0)
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST);
        db.queryForObject("SELECT id FROM users WHERE id=? FOR UPDATE", String.class, user.userId());
        int changed = db.update("UPDATE dashboard_preferences SET pref_value=? WHERE user_id=? AND organization_id=? AND pref_key=?",
                value, user.userId(), user.organizationId(), key);
        if (changed == 0) db.update("INSERT INTO dashboard_preferences(user_id,organization_id,pref_key,pref_value) VALUES (?,?,?,?)",
                user.userId(), user.organizationId(), key, value);
    }

    @GetMapping("/storage/health")
    Map<String,Object> health(@AuthenticationPrincipal AuthenticatedUser user) {
        if (!"ADMIN".equals(user.role())) throw new ResponseStatusException(HttpStatus.FORBIDDEN);
        String org = user.organizationId();
        Map<String,Object> result = new LinkedHashMap<>();
        String engine = db.execute((org.springframework.jdbc.core.ConnectionCallback<String>) c ->
                c.getMetaData().getDatabaseProductName());
        result.put("engine",engine);
        if ("PostgreSQL".equals(engine)) {
            result.put("bytes",db.queryForObject("SELECT pg_database_size(current_database())",Long.class));
            result.put("connections",db.queryForObject("SELECT count(*) FROM pg_stat_activity WHERE datname=current_database()",Long.class));
        }
        result.put("backup",time("SELECT max(completed_at) FROM storage_backups"));
        result.put("sample",time("""
                SELECT max(m.captured_at) FROM metric_samples m JOIN workloads w ON m.workload_id=w.id
                JOIN clusters c ON c.id=w.cluster_id WHERE c.organization_id=?
                """,org));
        result.put("host",time("SELECT max(reported_at) FROM host_inventory WHERE organization_id=?",org));
        result.put("missing",db.queryForObject("SELECT count(*) FROM host_inventory WHERE organization_id=? AND reported_at IS NULL",Long.class,org));
        result.put("stale",db.queryForObject("SELECT count(*) FROM host_inventory WHERE organization_id=? AND reported_at<?",
                Long.class,org,Timestamp.from(Instant.now().minusSeconds(300))));
        result.put("unreachable",db.queryForObject("""
                SELECT count(*) FROM database_incidents i JOIN clusters c ON i.cluster_id=c.id
                WHERE c.organization_id=? AND i.rule_code='DB-011' AND i.resolved_at IS NULL
                """,Long.class,org));
        result.put("failures",archive.failures.get());
        result.put("inconsistent",db.queryForObject("""
                SELECT count(*) FROM scaling_events e JOIN workloads w ON w.id=e.workload_id
                JOIN clusters c ON w.cluster_id=c.id WHERE c.organization_id=? AND e.cluster_id<>w.cluster_id
                """,Long.class,org));
        return result;
    }

    private Instant time(String sql, Object... args) {
        Timestamp ts = db.queryForObject(sql, Timestamp.class, args);
        return ts == null ? null : ts.toInstant();
    }
}
