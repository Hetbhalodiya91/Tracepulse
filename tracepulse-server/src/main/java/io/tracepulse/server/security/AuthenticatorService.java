package io.tracepulse.server.security;

import org.apache.commons.codec.binary.Base32;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.server.ResponseStatusException;

import javax.crypto.Cipher;
import javax.crypto.Mac;
import javax.crypto.spec.GCMParameterSpec;
import javax.crypto.spec.SecretKeySpec;
import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.SecureRandom;
import java.time.Instant;
import java.util.Base64;
import java.util.Locale;
import java.util.Map;

@Service
public class AuthenticatorService {
    private final JdbcTemplate db;
    private final PasswordEncoder passwords;
    private final SecretKeySpec key;
    private final SecureRandom random = new SecureRandom();

    public AuthenticatorService(JdbcTemplate db, PasswordEncoder passwords,
            @Value("${TRACEPULSE_MFA_KEY:}") String encoded,
            @Value("${spring.datasource.url:}") String database) {
        this.db = db;
        this.passwords = passwords;
        byte[] bytes = encoded.isBlank() ? null : Base64.getDecoder().decode(encoded);
        if (bytes == null && database.startsWith("jdbc:h2:mem:")) bytes = random.generateSeed(32);
        if (bytes != null && bytes.length != 32) throw new IllegalArgumentException("MFA key must be 32 bytes");
        key = bytes == null ? null : new SecretKeySpec(bytes, "AES");
    }

    public boolean available() { return key != null; }

    public boolean enabled(String user) {
        return Boolean.TRUE.equals(db.queryForObject(
                "select exists(select 1 from authenticators where user_id=? and enabled)", Boolean.class, user));
    }

    private byte[] crypt(String user, byte[] data, boolean encrypt) {
        if (key == null) throw new ResponseStatusException(HttpStatus.SERVICE_UNAVAILABLE, "MFA key required");
        try {
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            byte[] nonce = encrypt ? random.generateSeed(12) : java.util.Arrays.copyOf(data, 12);
            cipher.init(encrypt ? Cipher.ENCRYPT_MODE : Cipher.DECRYPT_MODE, key, new GCMParameterSpec(128, nonce));
            cipher.updateAAD(user.getBytes(StandardCharsets.UTF_8));
            if (!encrypt) return cipher.doFinal(data, 12, data.length - 12);
            byte[] sealed = cipher.doFinal(data);
            return ByteBuffer.allocate(12 + sealed.length).put(nonce).put(sealed).array();
        } catch (GeneralSecurityException e) {
            throw new IllegalStateException("Authenticator storage unavailable", e);
        }
    }

    @Transactional
    public Map<String,String> start(String user) {
        if (enabled(user)) throw new ResponseStatusException(HttpStatus.CONFLICT);
        byte[] secret = random.generateSeed(20);
        String recovery = Base64.getUrlEncoder().withoutPadding().encodeToString(random.generateSeed(24));
        db.update("delete from authenticators where user_id=? and not enabled", user);
        db.update("insert into authenticators(user_id,secret,recovery_hash,enabled,last_step) values(?,?,?,false,-1)",
                user, Base64.getEncoder().encodeToString(crypt(user, secret, true)), passwords.encode(recovery));
        return Map.of("secret", new Base32().encodeToString(secret), "recovery", recovery);
    }

    private static String code(byte[] secret, long step) {
        try {
            Mac mac = Mac.getInstance("HmacSHA1");
            mac.init(new SecretKeySpec(secret, "HmacSHA1"));
            byte[] digest = mac.doFinal(ByteBuffer.allocate(8).putLong(step).array());
            int offset = digest[digest.length - 1] & 15;
            int value = ByteBuffer.wrap(digest, offset, 4).getInt() & 0x7fffffff;
            return String.format(Locale.ROOT, "%06d", value % 1_000_000);
        } catch (GeneralSecurityException e) {
            throw new IllegalStateException(e);
        }
    }

    @Transactional
    public void verify(String user, String input, boolean enrolling) {
        var rows = db.queryForList("select secret,recovery_hash from authenticators where user_id=? and enabled=? for update",
                user, !enrolling);
        if (rows.isEmpty() && !enrolling) return;
        if (!rows.isEmpty() && input != null) {
            var row = rows.get(0);
            if (!enrolling && input.length() == 32 && passwords.matches(input, (String) row.get("recovery_hash"))) {
                db.update("delete from authenticators where user_id=?", user);
                db.update("delete from login_sessions where user_id=?", user);
                return;
            }
            if (input.matches("[0-9]{6}")) {
                byte[] secret = crypt(user, Base64.getDecoder().decode((String) row.get("secret")), false);
                long now = Instant.now().getEpochSecond() / 30;
                for (long step = now - 1; step <= now + 1; step++) {
                    if (code(secret, step).equals(input) && db.update(
                            "update authenticators set enabled=true,last_step=? where user_id=? and last_step<?",
                            step, user, step) == 1) return;
                }
            }
        }
        throw new ResponseStatusException(HttpStatus.FORBIDDEN, "Enter a fresh authenticator code.");
    }
}
