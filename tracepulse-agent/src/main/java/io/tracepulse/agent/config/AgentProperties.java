package io.tracepulse.agent.config;

import io.tracepulse.core.model.ClusterMode;
import org.springframework.boot.context.properties.ConfigurationProperties;

/**
 * Configuration properties for the TracePulse agent.
 */
@ConfigurationProperties(prefix = "tracepulse.agent")
public class AgentProperties {

    private String agentId = "local-agent-01";
    private String clusterName = "tracepulse-local";
    private String clusterId = "";
    private ClusterMode mode = ClusterMode.SIMULATED;
    private String kubeconfigPath = "";
    private String kubeContext = "";
    private String serverUrl = "";
    private String agentToken = "";
    private long heartbeatIntervalMs = 15000;

    public String getAgentId() {
        return agentId;
    }

    public void setAgentId(String agentId) {
        this.agentId = agentId;
    }

    public String getClusterName() {
        return clusterName;
    }

    public void setClusterName(String clusterName) {
        this.clusterName = clusterName;
    }

    public String getClusterId() {
        return clusterId;
    }

    public void setClusterId(String clusterId) {
        this.clusterId = clusterId;
    }

    public ClusterMode getMode() {
        return mode;
    }

    public void setMode(ClusterMode mode) {
        this.mode = mode;
    }

    public String getKubeconfigPath() {
        return kubeconfigPath;
    }

    public void setKubeconfigPath(String kubeconfigPath) {
        this.kubeconfigPath = kubeconfigPath;
    }

    public String getKubeContext() {
        return kubeContext;
    }

    public void setKubeContext(String kubeContext) {
        this.kubeContext = kubeContext;
    }

    public String getServerUrl() {
        return serverUrl;
    }

    public void setServerUrl(String serverUrl) {
        this.serverUrl = serverUrl;
    }

    public String getAgentToken() {
        return agentToken;
    }

    public void setAgentToken(String agentToken) {
        this.agentToken = agentToken;
    }

    public long getHeartbeatIntervalMs() {
        return heartbeatIntervalMs;
    }

    public void setHeartbeatIntervalMs(long heartbeatIntervalMs) {
        this.heartbeatIntervalMs = heartbeatIntervalMs;
    }
}
