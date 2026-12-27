package io.tracepulse.server.security;

import org.junit.jupiter.api.Test;
import org.springframework.mock.web.MockHttpServletRequest;
import org.springframework.mock.web.MockHttpServletResponse;

import static org.assertj.core.api.Assertions.assertThat;

class AuthRequestLimitsTest {
    @Test
    void limitsPostRequestsPerPeerAndProvidesRetryDelay() throws Exception {
        var limits = new AuthRequestLimits();
        var request = new MockHttpServletRequest("POST", "/api/v1/auth/login");
        var response = new MockHttpServletResponse();
        for (int i = 0; i < 60; i++) {
            assertThat(limits.preHandle(request, response, this)).isTrue();
        }
        assertThat(limits.preHandle(request, response, this)).isFalse();
        assertThat(response.getStatus()).isEqualTo(429);
        assertThat(Integer.parseInt(response.getHeader("Retry-After"))).isBetween(1, 60);
        request.setMethod("OPTIONS");
        assertThat(limits.preHandle(request, new MockHttpServletResponse(), this)).isTrue();
        request.setMethod("POST");
        request.setRemoteAddr("192.0.2.1");
        assertThat(limits.preHandle(request, new MockHttpServletResponse(), this)).isTrue();
    }
}
