package io.tracepulse.server;

import io.tracepulse.server.security.SecurityProperties;
import org.springframework.boot.SpringApplication;
import org.springframework.boot.autoconfigure.SpringBootApplication;
import org.springframework.boot.context.properties.EnableConfigurationProperties;
import org.springframework.scheduling.annotation.EnableScheduling;

@SpringBootApplication
@EnableScheduling
@EnableConfigurationProperties(SecurityProperties.class)
public class TracePulseServerApplication {

    public static void main(String[] args) throws Exception {
        if ("true".equalsIgnoreCase(System.getenv("TRACEPULSE_HA_ENABLED"))) {
            PostgresLeadership.awaitLeadership();
        }
        SpringApplication.run(TracePulseServerApplication.class, args);
    }
}
