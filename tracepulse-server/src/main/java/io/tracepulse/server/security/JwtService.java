package io.tracepulse.server.security;

import io.jsonwebtoken.Claims;
import io.jsonwebtoken.Jwts;
import io.jsonwebtoken.security.Keys;
import org.springframework.stereotype.Service;

import javax.crypto.SecretKey;
import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.util.Date;
import java.util.UUID;
import org.springframework.jdbc.core.JdbcTemplate;

/**
 * Issues and verifies HMAC-SHA256 JWT access tokens.
 */
@Service
public class JwtService {

    private final SecurityProperties properties;
    private final SecretKey signingKey;

    private final JdbcTemplate db;

    public JwtService(SecurityProperties properties, JdbcTemplate db) {
        this.db = db;
        this.properties = properties;
        String secret = properties.getJwtSecret();
        if (secret == null || secret.strip().getBytes(StandardCharsets.UTF_8).length < 32
                || secret.strip().equals("tracepulse-dev-secret-key-change-in-production-2026-min-32-bytes")) {
            throw new IllegalStateException("Set TRACEPULSE_JWT_SECRET to a private random key of at least 32 bytes");
        }
        byte[] keyBytes = secret.getBytes(StandardCharsets.UTF_8);
        this.signingKey = Keys.hmacShaKeyFor(keyBytes);
    }

    public String generateToken(AuthenticatedUser user) {
        Instant now = Instant.now();
        Instant expiresAt = now.plusMillis(properties.getJwtExpirationMs());

        String id = UUID.randomUUID().toString();
        db.update("delete from login_sessions where expires_at <= current_timestamp");
        db.update("insert into login_sessions(id,user_id,expires_at) values(?,?,?)",
                id, user.userId(), java.sql.Timestamp.from(expiresAt));
        return Jwts.builder()
                .id(id)
                .subject(user.userId())
                .claim("email", user.email())
                .claim("fullName", user.fullName())
                .claim("organizationId", user.organizationId())
                .claim("role", user.role())
                .issuedAt(Date.from(now))
                .expiration(Date.from(expiresAt))
                .signWith(signingKey)
                .compact();
    }

    public Claims claims(String token) {
        return Jwts.parser()
                .verifyWith(signingKey)
                .build()
                .parseSignedClaims(token)
                .getPayload();

    }

    public AuthenticatedUser parseToken(Claims claims) {
        if (claims.getId() == null || !Boolean.TRUE.equals(db.queryForObject(
                "select exists(select 1 from login_sessions where id=? and user_id=? and expires_at>current_timestamp)",
                Boolean.class, claims.getId(), claims.getSubject()))) {
            throw new io.jsonwebtoken.JwtException("Session ended");
        }
        return new AuthenticatedUser(
                claims.getSubject(),
                claims.get("email", String.class),
                claims.get("fullName", String.class),
                claims.get("organizationId", String.class),
                claims.get("role", String.class)
        );
    }
}
