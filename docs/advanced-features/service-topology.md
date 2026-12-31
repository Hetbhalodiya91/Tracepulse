# Service Topology

Select a cluster and namespace. The graph displays declared Ingress-to-Service routes and Service-to-Deployment selectors. A declared selector can point to a pod template even while no endpoints are ready. OpenTelemetry service graphs supply separately identified runtime edges, with observed traffic, error ratio and latency when instrumented.

Direct clusters use namespace-scoped Kubernetes discovery. An enrolled outbound agent collects optional inventory in the background and attaches its latest snapshot to the authenticated sync. Update the agent Role to grant Service, Ingress and ReplicaSet reads. The last snapshot is retained through disconnection and is marked stale after three minutes. A simulator has no Kubernetes infrastructure snapshot.

Use the graph controls to zoom and the viewport to pan. Use the dependency table to inspect edges by keyboard. Selecting a Deployment shows available workload metrics and recent scaling decisions. Potential upstream impact follows the recorded edge direction. Kubernetes service identities and OpenTelemetry service names remain distinct until a trusted mapping is available. Gateway API, individual pod nodes and topology spanning multiple agent namespaces are pending.

Deploy the [optional Collector example](../../monitoring/otel/collector-service-graph.yaml) with the contrib distribution on a private interface. Set the `k8s.namespace.name` resource attribute on both span sides. Merge the [scrape and relabel example](../../monitoring/prometheus/intelligence-scrape-example.yml) and assign the enrolled cluster ID on the trusted Prometheus scrape job. For database and external dependencies, configure a bounded peer name. Avoid copying SQL statements, URLs containing secrets or unbounded request attributes into metric dimensions.

The query endpoint is `GET /api/v1/clusters/{id}/topology?namespace=demo`. [OpenTelemetry service graph connector](https://raw.githubusercontent.com/open-telemetry/opentelemetry-collector-contrib/main/connector/servicegraphconnector/README.md)
