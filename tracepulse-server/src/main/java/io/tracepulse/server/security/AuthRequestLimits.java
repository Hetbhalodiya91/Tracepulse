package io.tracepulse.server.security;

import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import org.springframework.context.annotation.Configuration;
import org.springframework.web.servlet.HandlerInterceptor;
import org.springframework.web.servlet.config.annotation.InterceptorRegistry;
import org.springframework.web.servlet.config.annotation.WebMvcConfigurer;

import java.io.IOException;
import java.util.HashMap;
import java.util.Map;
import java.util.concurrent.TimeUnit;

@Configuration
public class AuthRequestLimits implements WebMvcConfigurer, HandlerInterceptor {
    private static final long WINDOW = TimeUnit.MINUTES.toNanos(1);
    private final Map<String, Integer> requests = new HashMap<>();
    private long started = System.nanoTime();

    @Override
    public void addInterceptors(InterceptorRegistry registry) {
        registry.addInterceptor(this).addPathPatterns("/api/v1/auth/login", "/api/v1/auth/register",
                "/api/v1/auth/mfa/**", "/api/v1/auth/team", "/api/v1/auth/password");
    }

    // Bound memory and count requests before parsing credentials or hashing passwords.
    private synchronized long retryAfter(String address) {
        long now = System.nanoTime();
        if (now - started >= WINDOW) {
            requests.clear();
            started = now;
        }
        int count = requests.getOrDefault(address, 0);
        if (count >= 60 || (count == 0 && requests.size() >= 16384)) {
            return 1 + TimeUnit.NANOSECONDS.toSeconds(WINDOW - (now - started));
        }
        requests.put(address, count + 1);
        return 0;
    }

    @Override
    public boolean preHandle(HttpServletRequest request, HttpServletResponse response, Object handler)
            throws IOException {
        if (!"POST".equals(request.getMethod())) return true;
        long delay = retryAfter(request.getRemoteAddr());
        if (delay == 0) return true;
        response.setStatus(429);
        response.setHeader("Retry-After", Long.toString(delay));
        response.setContentType("application/json");
        response.getWriter().write("{\"message\":\"Too many sign-in requests. Please retry in a minute.\"}");
        return false;
    }
}
