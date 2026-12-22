package io.tracepulse.core.scaling;

public record ConnectionBudget(int usableConnections, int connectedClients, boolean saturated) {
    public int replicaCap(int currentReplicas, int connectionsPerPod) {
        return replicaCap(currentReplicas, currentReplicas, connectionsPerPod);
    }

    public int replicaCap(int currentReplicas, int readyReplicas, int connectionsPerPod) {
        if (connectionsPerPod <= 0) {
            throw new IllegalArgumentException("Connections per pod must be positive");
        }
        if (saturated) {
            return currentReplicas;
        }
        int free = Math.max(0, usableConnections - connectedClients);
        long pending = (long) Math.max(0, currentReplicas - readyReplicas) * connectionsPerPod;
        int remaining = free - (int) Math.min(pending, free);
        int byHeadroom = currentReplicas + remaining / connectionsPerPod;
        int byPoolSize = usableConnections / connectionsPerPod;
        return Math.max(currentReplicas, Math.min(byHeadroom, byPoolSize));
    }
}
