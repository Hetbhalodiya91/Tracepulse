package io.tracepulse.server;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ObjectNode;
import io.tracepulse.server.repository.MembershipRepository;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.http.MediaType;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;

import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.List;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.request;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

@SpringBootTest
@AutoConfigureMockMvc
@ActiveProfiles("test")
class TracePulseServerIntegrationTest {

    @Autowired
    private MockMvc mockMvc;

    @Autowired
    private ObjectMapper objectMapper;

    @Autowired
    private MembershipRepository membershipRepository;

    @Test
    void restrictsWebsiteInventoryAndPodLogsToOwnedLiveWorkloads() throws Exception {
        String owner = registerAnalysisUser("site-owner");
        String other = registerAnalysisUser("site-other");
        String cluster = response(mockMvc.perform(get("/api/v1/clusters").header("Authorization", owner))
                .andExpect(status().isOk()).andReturn()).get(0).get("id").asText();
        String id = response(mockMvc.perform(get("/api/v1/clusters/{id}/workloads", cluster)
                .header("Authorization", owner)).andReturn()).get(0).get("id").asText();
        for (String path : new String[]{"/api/v1/clusters/" + cluster + "/websites?namespace=demo",
                "/api/v1/clusters/" + cluster + "/alert-destinations", "/api/v1/workloads/" + id + "/logs?pod=test"}) {
            mockMvc.perform(get(path).header("Authorization", other)).andExpect(status().isNotFound());
        }
        mockMvc.perform(get("/api/v1/workloads/{id}/logs", id).param("pod", "test")
                .header("Authorization", owner)).andExpect(status().isConflict());
    }

    @Test
    void keepsDeploymentActionsOffByDefaultAndScopesScheduledPredictions() throws Exception {
        String owner = registerAnalysisUser("rollout-owner");
        String outsider = registerAnalysisUser("rollout-outsider");
        String cluster = response(mockMvc.perform(get("/api/v1/clusters").header("Authorization", owner))
                .andExpect(status().isOk()).andReturn()).get(0).get("id").asText();
        String workload = response(mockMvc.perform(get("/api/v1/clusters/{id}/workloads", cluster).header("Authorization", owner))
                .andExpect(status().isOk()).andReturn()).get(0).get("id").asText();
        String forecast = """
                {"enabled":true,"automatic":%b,"historyMinutes":120,"stepSeconds":60,
                 "options":{"method":"EXPONENTIAL","horizonMinutes":30,"perPodCapacity":100,"startupSeconds":30}}
                """;
        mockMvc.perform(put("/api/v1/workloads/{id}/predictive-policy", workload).header("Authorization", outsider)
                        .contentType(MediaType.APPLICATION_JSON).content(forecast.formatted(false)))
                .andExpect(status().isNotFound());
        mockMvc.perform(put("/api/v1/workloads/{id}/predictive-policy", workload).header("Authorization", owner)
                        .contentType(MediaType.APPLICATION_JSON).content(forecast.formatted(true)))
                .andExpect(status().isConflict());
        mockMvc.perform(put("/api/v1/workloads/{id}/predictive-policy", workload).header("Authorization", owner)
                        .contentType(MediaType.APPLICATION_JSON).content(forecast.formatted(false)))
                .andExpect(status().isOk()).andExpect(jsonPath("$.configuration.automatic").value(false));
        mockMvc.perform(get("/api/v1/workloads/{id}/predictive-policy", workload).header("Authorization", owner))
                .andExpect(status().isOk()).andExpect(jsonPath("$.configuration.options.horizonMinutes").value(30));
        mockMvc.perform(post("/api/v1/workloads/{id}/deployment-actions", workload).header("Authorization", owner)
                        .contentType(MediaType.APPLICATION_JSON).content("{\"reason\":\"Test restart\"}"))
                .andExpect(status().isConflict());
        mockMvc.perform(get("/api/v1/workloads/{id}/deployment-actions", workload).header("Authorization", outsider))
                .andExpect(status().isNotFound());
        mockMvc.perform(get("/api/v1/clusters/{id}/efficiency", cluster).header("Authorization", owner))
                .andExpect(status().isOk()).andExpect(jsonPath("$.status").value("UNAVAILABLE"));
    }

    @Test
    void queuesHistoricalReplayAndScopesJobAndWorkloadToOrganization() throws Exception {
        String authorization = registerAnalysisUser("historical-owner");
        String outsider = registerAnalysisUser("historical-outsider");
        var clusters = mockMvc.perform(get("/api/v1/clusters").header("Authorization", authorization))
                .andExpect(status().isOk()).andReturn();
        String cluster = response(clusters).get(0).get("id").asText();
        var workloads = mockMvc.perform(get("/api/v1/clusters/{id}/workloads", cluster).header("Authorization", authorization))
                .andExpect(status().isOk()).andReturn();
        String workload = response(workloads).get(0).get("id").asText();
        Instant end = Instant.now().truncatedTo(ChronoUnit.SECONDS);
        String body = """
                {"workloadId":"%s","window":{"start":"%s","end":"%s","stepSeconds":60},
                  "scenarios":[{"name":"Production policy","startupSeconds":30,"policy":
                    {"mode":"AUTOMATIC","minReplicas":1,"maxReplicas":8,"targetCpuPercent":70,"maxPodsPerMinute":2}}]}
                """.formatted(workload, end.minusSeconds(600), end);

        mockMvc.perform(post("/api/v1/simulations").contentType(MediaType.APPLICATION_JSON).content(body))
                .andExpect(status().isUnauthorized());
        mockMvc.perform(post("/api/v1/simulations").header("Authorization", outsider)
                        .contentType(MediaType.APPLICATION_JSON).content(body))
                .andExpect(status().isNotFound());
        var queued = mockMvc.perform(post("/api/v1/simulations").header("Authorization", authorization)
                        .contentType(MediaType.APPLICATION_JSON).content(body))
                .andExpect(status().isAccepted()).andExpect(jsonPath("$.status").value("QUEUED")).andReturn();
        String job = response(queued).get("id").asText();
        mockMvc.perform(get("/api/v1/simulations/{id}", job).header("Authorization", outsider))
                .andExpect(status().isNotFound());
        mockMvc.perform(get("/api/v1/simulations/{id}/results", job).header("Authorization", outsider))
                .andExpect(status().isNotFound());
        mockMvc.perform(get("/api/v1/simulations/{id}", job).header("Authorization", authorization))
                .andExpect(status().isOk()).andExpect(jsonPath("$.workloadId").value(workload));
        mockMvc.perform(get("/api/v1/simulations").param("workloadId", workload).header("Authorization", authorization))
                .andExpect(status().isOk()).andExpect(jsonPath("$[0].id").value(job));
    }

    private String registerAnalysisUser(String name) throws Exception {
        var result = mockMvc.perform(post("/api/v1/auth/register").contentType(MediaType.APPLICATION_JSON).content("""
                {"fullName":"Analysis tester","email":"%s@example.test","password":"analysis-test-password"}
                """.formatted(name))).andExpect(status().isOk()).andReturn();
        return "Bearer " + response(result).get("token").asText();
    }

    @Test
    void rejectsASavedSessionWhenItsOrganizationMembershipNoLongerExists() throws Exception {
        var registration = mockMvc.perform(post("/api/v1/auth/register").contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"fullName":"Session Tester","email":"stale-session@example.test","password":"session-test-password"}
                                """))
                .andExpect(status().isOk()).andReturn();
        var session = response(registration);
        String authorization = "Bearer " + session.get("token").asText();
        String userId = session.get("user").get("userId").asText();

        mockMvc.perform(get("/api/v1/clusters").header("Authorization", authorization))
                .andExpect(status().isOk());
        var membership = membershipRepository.findFirstByUserIdOrderByCreatedAtAsc(userId).orElseThrow();
        membershipRepository.delete(membership);

        mockMvc.perform(get("/api/v1/clusters").header("Authorization", authorization))
                .andExpect(status().isUnauthorized());
        mockMvc.perform(post("/api/v1/clusters").header("Authorization", authorization)
                        .contentType(MediaType.APPLICATION_JSON).content("""
                                {"name":"stale-session-cluster","mode":"SIMULATED"}
                                """))
                .andExpect(status().isUnauthorized());
    }

    @Test
    void outboundAgentReportsAndPoliciesAreScopedToTheEnrolledCluster() throws Exception {
        var registration = mockMvc.perform(post("/api/v1/auth/register").contentType(MediaType.APPLICATION_JSON).content("""
                {"fullName":"Integration Tester","email":"agent-test@example.test","password":"integration-test-password","organizationName":"Agent Integration"}
                """)).andExpect(status().isOk()).andReturn();
        String authorization = "Bearer " + response(registration).get("token").asText();
        String cluster = registerAgentCluster(authorization, "remote-east");
        String otherCluster = registerAgentCluster(authorization, "remote-west");
        var enrolled = mockMvc.perform(post("/api/v1/clusters/{id}/agent-token", cluster).header("Authorization", authorization))
                .andExpect(status().isOk()).andReturn();
        String agentToken = response(enrolled).get("token").asText();
        String report = """
                {
                  "heartbeat": {"agentId":"east","clusterName":"remote-east","mode":"KUBERNETES","status":"CONNECTED",
                    "kubernetesVersion":"v1.37.0","workloads":[{"uid":"kube-1","namespace":"demo","name":"web",
                    "kind":"Deployment","desiredReplicas":2,"readyReplicas":2,"availableReplicas":2,"image":"nginx"}]},
                  "databaseHealth":{"status":"HEALTHY","connections":{"usableConnections":80,"connectedClients":5,"saturated":false},
                    "findings":[],"unavailableRules":[]},
                  "metrics":[{"namespace":"demo","workload":"web","sample":{"timestamp":"%s","cpuPercent":140,
                    "desiredReplicas":2,"readyReplicas":2}}],"decisions":[]
                }
                """.formatted(java.time.Instant.now());
        String endpoint = "/api/v1/internal/agents/{id}/sync";
        mockMvc.perform(post(endpoint, cluster).contentType(MediaType.APPLICATION_JSON).content(report))
                .andExpect(status().isUnauthorized());
        mockMvc.perform(post(endpoint, otherCluster).header("X-TracePulse-Agent-Token", agentToken)
                        .contentType(MediaType.APPLICATION_JSON).content(report))
                .andExpect(status().isUnauthorized());
        mockMvc.perform(post(endpoint, cluster).header("X-TracePulse-Agent-Token", agentToken)
                        .contentType(MediaType.APPLICATION_JSON).content(report))
                .andExpect(status().isOk()).andExpect(jsonPath("$.length()").value(0));
        mockMvc.perform(get("/api/v1/incidents/database-health/{id}", cluster).header("Authorization", authorization))
                .andExpect(status().isOk()).andExpect(jsonPath("$.connections.connectedClients").value(5));
        var inventory = mockMvc.perform(get("/api/v1/clusters/{id}/workloads", cluster).header("Authorization", authorization))
                .andExpect(status().isOk()).andExpect(jsonPath("$[0].name").value("web")).andReturn();
        String workloadId = response(inventory).get(0).get("id").asText();
        String preview = """
                {"mode":"RECOMMEND","minReplicas":2,"maxReplicas":5,"targetCpuPercent":70,"maxPodsPerMinute":2,
                  "connectionsPerPod":%d}
                """;
        mockMvc.perform(post("/api/v1/scaling-policies/{id}/preview", workloadId).header("Authorization", authorization)
                        .contentType(MediaType.APPLICATION_JSON).content(preview.formatted(0)))
                .andExpect(status().isOk()).andExpect(jsonPath("$.desiredReplicas").value(4))
                .andExpect(jsonPath("$.action").value("RECOMMEND"));
        mockMvc.perform(post("/api/v1/scaling-policies/{id}/preview", workloadId).header("Authorization", authorization)
                        .contentType(MediaType.APPLICATION_JSON).content(preview.formatted(80)))
                .andExpect(status().isOk()).andExpect(jsonPath("$.databaseCap").value(2))
                .andExpect(jsonPath("$.action").value("DATABASE_CAP"));
        mockMvc.perform(put("/api/v1/scaling-policies/{id}", workloadId).header("Authorization", authorization)
                        .contentType(MediaType.APPLICATION_JSON).content("""
                        {"mode":"RECOMMEND","minReplicas":2,"maxReplicas":5,"targetCpuPercent":70,"maxPodsPerMinute":2}
                        """))
                .andExpect(status().isOk());
        mockMvc.perform(post(endpoint, cluster).header("X-TracePulse-Agent-Token", agentToken)
                        .contentType(MediaType.APPLICATION_JSON).content(report))
                .andExpect(status().isOk()).andExpect(jsonPath("$[0].workloadId").value(workloadId))
                .andExpect(jsonPath("$[0].configuration.mode").value("RECOMMEND"));

        var conflictingReport = (ObjectNode) objectMapper.readTree(report);
        conflictingReport.withArray("decisions").addObject().put("workloadId", workloadId).putObject("evaluation")
                .put("action", "CONTROLLER_CONFLICT").put("currentReplicas", 2).put("desiredReplicas", 2)
                .put("evaluatedAt", Instant.now().toString());
        mockMvc.perform(post(endpoint, cluster).header("X-TracePulse-Agent-Token", agentToken)
                        .contentType(MediaType.APPLICATION_JSON).content(objectMapper.writeValueAsString(conflictingReport)))
                .andExpect(status().isOk());
        mockMvc.perform(post("/api/v1/scaling-policies/{id}/preview", workloadId).header("Authorization", authorization)
                        .contentType(MediaType.APPLICATION_JSON).content(preview.formatted(0)))
                .andExpect(status().isOk()).andExpect(jsonPath("$.action").value("CONTROLLER_CONFLICT"))
                .andExpect(jsonPath("$.desiredReplicas").value(2));

        mockMvc.perform(post("/api/v1/clusters/{id}/agent-token", cluster).header("Authorization", authorization))
                .andExpect(status().isOk());
        mockMvc.perform(post(endpoint, cluster).header("X-TracePulse-Agent-Token", agentToken)
                        .contentType(MediaType.APPLICATION_JSON).content(report))
                .andExpect(status().isUnauthorized());
    }

    private String registerAgentCluster(String authorization, String name) throws Exception {
        var registration = mockMvc.perform(post("/api/v1/clusters").header("Authorization", authorization)
                        .contentType(MediaType.APPLICATION_JSON).content("{\"mode\":\"AGENT\",\"name\":\"" + name + "\"}"))
                .andExpect(status().isOk()).andExpect(jsonPath("$.agentTokenHash").doesNotExist()).andReturn();
        return response(registration).get("id").asText();
    }

    private JsonNode response(MvcResult result) throws Exception {
        return objectMapper.readTree(result.getResponse().getContentAsString());
    }

    @Test
    void registersMaximumLengthNameWithoutAnOrganizationName() throws Exception {
        String fullName = "N".repeat(120);
        mockMvc.perform(post("/api/v1/auth/register").contentType(MediaType.APPLICATION_JSON).content("""
                {"fullName":"%s","email":"long-name@example.test","password":"a-valid-password"}
                """.formatted(fullName)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.organizationName").value(fullName))
                .andExpect(jsonPath("$.user.fullName").value(fullName));
    }

    @Test
    void fullSprint1Flow_registerDiscoverWorkloadsScalePodsAndAudit() throws Exception {
        // 1. Register user & obtain JWT
        MvcResult registerResult = mockMvc.perform(post("/api/v1/auth/register")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {
                                  "fullName": "Aarav Patel",
                                  "email": "aarav@tracepulse.io",
                                  "password": "Password123!",
                                  "organizationName": "Acme Cloud"
                                }
                                """))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.token").isNotEmpty())
                .andReturn();

        JsonNode authJson = objectMapper.readTree(registerResult.getResponse().getContentAsString());
        String token = authJson.get("token").asText();

        // 2. List clusters (auto-provisioned simulated cluster)
        MvcResult clustersResult = mockMvc.perform(get("/api/v1/clusters")
                        .header("Authorization", "Bearer " + token))
                .andExpect(status().isOk())
                .andReturn();
        JsonNode clusters = objectMapper.readTree(clustersResult.getResponse().getContentAsString());
        assertThat(clusters).hasSize(1);
        String clusterId = clusters.get(0).get("id").asText();

        // 3. Discover workloads in production namespace
        MvcResult workloadsResult = mockMvc.perform(get("/api/v1/clusters/{id}/workloads", clusterId)
                        .param("namespace", "production")
                        .header("Authorization", "Bearer " + token))
                .andExpect(status().isOk())
                .andReturn();
        JsonNode workloads = objectMapper.readTree(workloadsResult.getResponse().getContentAsString());
        assertThat(workloads).hasSize(2);
        JsonNode ecommerceApi = workloads.get(1).get("name").asText().equals("ecommerce-api")
                ? workloads.get(1)
                : workloads.get(0);
        String workloadId = ecommerceApi.get("id").asText();
        assertThat(ecommerceApi.get("desiredReplicas").asInt()).isEqualTo(2);

        for (String invalid : List.of("{}", "{\"desiredReplicas\":null}", "{\"desiredReplicas\":1.5}",
                "{\"desiredReplicas\":-1}", "{\"desiredReplicas\":201}", """
                {"desiredReplicas":3,"reason":"%s"}
                """.formatted("r".repeat(501)))) {
            mockMvc.perform(post("/api/v1/workloads/{id}/scale", workloadId)
                            .header("Authorization", "Bearer " + token)
                            .contentType(MediaType.APPLICATION_JSON).content(invalid))
                    .andExpect(status().isBadRequest());
        }
        mockMvc.perform(get("/api/v1/workloads/{id}/pods", workloadId).header("Authorization", "Bearer " + token))
                .andExpect(status().isOk()).andExpect(jsonPath("$.length()").value(2));
        mockMvc.perform(get("/api/v1/workloads/{id}/scaling-events", workloadId).header("Authorization", "Bearer " + token))
                .andExpect(status().isOk()).andExpect(jsonPath("$.length()").value(0));

        // 4. Scale ecommerce-api to 5 replicas
        mockMvc.perform(post("/api/v1/workloads/{id}/scale", workloadId)
                        .header("Authorization", "Bearer " + token)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {
                                  "desiredReplicas": 5,
                                  "reason": "Sprint 1 acceptance test"
                                }
                                """))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.result.previousReplicas").value(2))
                .andExpect(jsonPath("$.result.desiredReplicas").value(5));

        // 5. Verify 5 running pods and recorded scaling event + audit log
        mockMvc.perform(get("/api/v1/workloads/{id}/pods", workloadId)
                        .header("Authorization", "Bearer " + token))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.length()").value(5));

        mockMvc.perform(get("/api/v1/workloads/{id}/scaling-events", workloadId)
                        .header("Authorization", "Bearer " + token))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$[0].desiredReplicas").value(5))
                .andExpect(jsonPath("$[0].triggerSource").value("MANUAL"));

        mockMvc.perform(get("/api/v1/audit-logs")
                        .header("Authorization", "Bearer " + token))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$[0].action").value("WORKLOAD_SCALED"));

        // 6. Configure SMTP notification channel
        mockMvc.perform(post("/api/v1/notification-channels")
                        .header("Authorization", "Bearer " + token)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {
                                  "name": "DevOps SMTP",
                                  "smtpHost": "localhost",
                                  "smtpPort": 1025,
                                  "smtpUsername": "",
                                  "fromAddress": "alerts@tracepulse.io",
                                  "recipients": "oncall@acme.io",
                                  "enabled": true
                                }
                                """))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.channelType").value("EMAIL_SMTP"));

        mockMvc.perform(get("/api/v1/events/stream").param("clusterId", clusterId))
                .andExpect(status().isUnauthorized());
        var stream = mockMvc.perform(get("/api/v1/events/stream").param("clusterId", clusterId)
                        .header("Authorization", "Bearer " + token).accept(MediaType.TEXT_EVENT_STREAM))
                .andExpect(status().isOk()).andExpect(request().asyncStarted()).andReturn();
        assertThat(stream.getResponse().getContentAsString()).contains("event:metrics", workloadId);
        stream.getRequest().getAsyncContext().complete();

        String guardedPolicy = """
                {
                  "mode": "AUTOMATIC",
                  "minReplicas": 8,
                  "maxReplicas": 12,
                  "targetCpuPercent": 70,
                  "maxPodsPerMinute": 2,
                  "connectionsPerPod": 5
                }
                """;
        mockMvc.perform(put("/api/v1/scaling-policies/{id}", workloadId)
                        .header("Authorization", "Bearer " + token)
                        .contentType(MediaType.APPLICATION_JSON).content(guardedPolicy))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.policy.connectionsPerPod").value(5));
        String path = "/api/v1/scaling-policies/{id}/window";
        mockMvc.perform(put(path, workloadId).header("Authorization", "Bearer " + token)
                        .contentType(MediaType.APPLICATION_JSON).content("""
                                {"start":"2020-01-01T00:00:00Z","end":"2099-01-01T00:00:00Z","minimum":null}
                                """))
                .andExpect(status().isNoContent());
        mockMvc.perform(post("/api/v1/scaling-policies/{id}/preview", workloadId)
                        .header("Authorization", "Bearer " + token)
                        .contentType(MediaType.APPLICATION_JSON).content(guardedPolicy))
                .andExpect(status().isOk()).andExpect(jsonPath("$.action").value("PAUSED"));
        mockMvc.perform(org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete(path, workloadId)
                        .header("Authorization", "Bearer " + token)).andExpect(status().isNoContent());
        mockMvc.perform(post("/api/v1/scaling-policies/{id}/preview", workloadId)
                        .header("Authorization", "Bearer " + token)
                        .contentType(MediaType.APPLICATION_JSON).content(guardedPolicy))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.currentReplicas").value(5))
                .andExpect(jsonPath("$.action").value("METRICS_UNAVAILABLE"));
        mockMvc.perform(post("/api/v1/workloads/{id}/scale", workloadId)
                        .header("Authorization", "Bearer " + token)
                        .contentType(MediaType.APPLICATION_JSON).content("""
                                {"desiredReplicas": 7, "reason": "Validate PostgreSQL budget"}
                                """))
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.message").value("PostgreSQL connection budget permits at most 5 replicas"));
        mockMvc.perform(get("/api/v1/incidents").header("Authorization", "Bearer " + token))
                .andExpect(status().isOk()).andExpect(jsonPath("$.length()").value(0));
    }
}
