package io.tracepulse.server.security;

import io.jsonwebtoken.JwtException;
import io.tracepulse.server.repository.MembershipRepository;
import jakarta.servlet.FilterChain;
import jakarta.servlet.ServletException;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import org.springframework.http.HttpHeaders;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.security.core.authority.SimpleGrantedAuthority;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.stereotype.Component;
import org.springframework.web.filter.OncePerRequestFilter;

import java.io.IOException;
import java.util.List;

/**
 * Extracts and validates Bearer JWT tokens from incoming requests.
 */
@Component
public class JwtAuthenticationFilter extends OncePerRequestFilter {

    private final JwtService jwtService;
    private final MembershipRepository membershipRepository;

    public JwtAuthenticationFilter(JwtService jwtService, MembershipRepository membershipRepository) {
        this.jwtService = jwtService;
        this.membershipRepository = membershipRepository;
    }

    @Override
    protected boolean shouldNotFilterAsyncDispatch() {
        // SSE completion and client disconnects dispatch again on another thread.
        return false;
    }

    @Override
    protected void doFilterInternal(
            HttpServletRequest request,
            HttpServletResponse response,
            FilterChain filterChain
    ) throws ServletException, IOException {
        String header = request.getHeader(HttpHeaders.AUTHORIZATION);
        String token = header != null && header.startsWith("Bearer ") ? header.substring(7).trim() : null;
        boolean browser = header == null;
        if (browser && request.getCookies() != null) {
            for (var cookie : request.getCookies()) {
                if ("tp_session".equals(cookie.getName())) token = cookie.getValue();
            }
        }
        if (token != null) {
            try {
                var claims = jwtService.claims(token);
                // Browser requests must present a matching non-cookie session ID.
                if (browser && !java.util.Objects.equals(claims.getId(), request.getHeader("X-TracePulse-Session"))) {
                    throw new JwtException("Session mismatch");
                }
                AuthenticatedUser user = jwtService.parseToken(claims);
                request.setAttribute("sessionId", claims.getId());
                var membership = membershipRepository.findByUserIdAndOrganizationId(user.userId(), user.organizationId());
                if (membership.isPresent() && membership.get().getRole().equals(user.role())) {
                    var auth = new UsernamePasswordAuthenticationToken(
                            user,
                            null,
                            List.of(new SimpleGrantedAuthority("ROLE_" + user.role()))
                    );
                    SecurityContextHolder.getContext().setAuthentication(auth);
                } else {
                    SecurityContextHolder.clearContext();
                }
            } catch (JwtException | IllegalArgumentException ignored) {
                SecurityContextHolder.clearContext();
            }
        }
        filterChain.doFilter(request, response);
    }
}
