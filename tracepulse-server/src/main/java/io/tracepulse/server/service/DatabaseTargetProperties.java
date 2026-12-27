package io.tracepulse.server.service;

import org.springframework.boot.context.properties.ConfigurationProperties;
import org.springframework.stereotype.Component;

import java.util.LinkedHashMap;
import java.util.Map;

/** Named targets are configured by the operator; credentials are never stored in TracePulse metadata. */
@Component
@ConfigurationProperties(prefix = "tracepulse.database-monitor")
public class DatabaseTargetProperties {
    private Map<String, Target> targets = new LinkedHashMap<>();

    public Map<String, Target> getTargets() { return targets; }
    public void setTargets(Map<String, Target> targets) { this.targets = targets; }

    public static class Target {
        private String clusterId = "";
        private String namespace = "";
        private String workload = "";
        private String url = "";
        private String user = "";
        private String password = "";
        private String exporterInstance = "";
        private int connectionHeadroom = 5;
        private int connectionsPerPod;

        public String getClusterId() { return clusterId; }
        public void setClusterId(String value) { clusterId = value; }
        public String getNamespace() { return namespace; }
        public void setNamespace(String value) { namespace = value; }
        public String getWorkload() { return workload; }
        public void setWorkload(String value) { workload = value; }
        public String getUrl() { return url; }
        public void setUrl(String value) { url = value; }
        public String getUser() { return user; }
        public void setUser(String value) { user = value; }
        public String getPassword() { return password; }
        public void setPassword(String value) { password = value; }
        public String getExporterInstance() { return exporterInstance; }
        public void setExporterInstance(String value) { exporterInstance = value; }
        public int getConnectionHeadroom() { return connectionHeadroom; }
        public void setConnectionHeadroom(int value) { connectionHeadroom = value; }
        public int getConnectionsPerPod() { return connectionsPerPod; }
        public void setConnectionsPerPod(int value) { connectionsPerPod = value; }
    }
}
