package io.tracepulse.server.api;

import io.tracepulse.server.domain.NotificationChannelEntity;
import io.tracepulse.server.security.AuthenticatedUser;
import io.tracepulse.server.service.NotificationService;
import jakarta.validation.Valid;
import jakarta.validation.constraints.Email;
import jakarta.validation.constraints.Max;
import jakarta.validation.constraints.Min;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Size;
import org.springframework.http.ResponseEntity;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

import java.util.List;
import java.util.Map;

@RestController
@RequestMapping("/api/v1/notification-channels")
public class NotificationController {

    private final NotificationService notificationService;

    public NotificationController(NotificationService notificationService) {
        this.notificationService = notificationService;
    }

    @GetMapping
    public List<NotificationChannelEntity> list(@AuthenticationPrincipal AuthenticatedUser user) {
        return notificationService.listChannels(user.organizationId());
    }

    @PostMapping
    public ResponseEntity<NotificationChannelEntity> create(
            @AuthenticationPrincipal AuthenticatedUser user,
            @Valid @RequestBody CreateEmailChannelRequest request
    ) {
        return ResponseEntity.ok(notificationService.createEmailChannel(
                user,
                request.name(),
                request.smtpHost(),
                request.smtpPort(),
                request.smtpUsername(),
                request.fromAddress(),
                request.recipients(),
                request.enabled()
        ));
    }

    @PostMapping("/{id}/test")
    public ResponseEntity<Map<String, String>> test(
            @AuthenticationPrincipal AuthenticatedUser user,
            @PathVariable String id,
            @RequestBody(required = false) TestEmailRequest request
    ) {
        notificationService.sendTestEmail(user, id, request != null ? request.smtpPassword() : null);
        return ResponseEntity.ok(Map.of("message", "Test email sent successfully"));
    }

    public record CreateEmailChannelRequest(
            @NotBlank @Size(max = 120) String name,
            @NotBlank @Size(max = 255) String smtpHost,
            @Min(1) @Max(65535) int smtpPort,
            @Size(max = 255) String smtpUsername,
            @NotBlank @Email @Size(max = 255) String fromAddress,
            @NotBlank @Size(max = 1000) String recipients,
            boolean enabled
    ) {
    }

    public record TestEmailRequest(String smtpPassword) {
    }
}
