package io.tracepulse.core.model;

import java.time.Instant;
import java.util.List;

public record InfrastructureSnapshot(String namespace, Instant observedAt, List<Node> nodes,
                                     List<Link> links, List<Release> releases) {
    public record Node(String kind, String name, String health) {}
    public record Link(String sourceKind, String source, String targetKind, String target) {}
    public record Release(String workload, String uid, Long currentRevision, boolean progressing,
                          boolean rolloutFailed, boolean externallyManaged, List<Revision> revisions) {}
    public record Revision(long revision, Instant createdAt, boolean current, List<String> images) {}
}
