# Manage websites on Kubernetes

Open **Websites** and select a live cluster. In a new workspace, choose **Connect a live cluster**, give it a name and select **Outbound Agent**. With a private server, use its HTTPS address. A loopback URL works only when the agent runs on the same computer.

## Connect a namespace

Install the TracePulseScaler CRD from `deploy/kubernetes/tracepulsescaler-crd.yaml` on the intended cluster. Use a namespace-scoped account with the permissions in the agent chart. From a project checkout with Java 21, Maven and kubectl, run the dashboard command for PowerShell or Bash. Verify the kubectl context and namespace. Issue the token in the dashboard, then follow the prompt. The command excludes the token. Rotation invalidates the old credential.

Keep the launcher running for a local session. For a persistent installation, use the [Helm deployment guide](production.md). The outbound agent reports deployment counts and route metadata. It does not send application logs or execute managed restarts or rollbacks.

## Interpret the list

TracePulse groups matching Services and Ingress rules by Deployment. It matches Service selectors against pod template labels. Named HTTP ports, ports 80, 443 and 8080, and HTTP application protocols are discovery hints. An Ingress hostname is a configured route. TracePulse does not test DNS, TLS certificates or public reachability. Internal services can appear too. NodePorts are cluster ports and may differ from host mappings.

Discovery initially scans up to eight workload namespaces. Choose another namespace to inspect it directly. A snapshot is limited to 250 resources per kind and 250 routes. The page refreshes deployment counts every 20 seconds and checks routes every minute while open. Older agents need an upgrade to report web routes.

## Investigate a failure

- **Metrics** opens the selected workload's charts. Request rate and latency require application instrumentation and Prometheus.
- **Live logs** requires an administrator and a direct Kubernetes connection. Grant read access to pods, ReplicaSets and the pods/log subresource only in the intended namespaces. The panel polls the first container of the selected pod every five seconds and requests at most 100 lines and 32 KiB. Treat output as sensitive. Application logs may contain credentials or personal data.
- **Restart** and **Rollback** appear for administrators on direct connections with deployment actions enabled. Review the reason and approve the request. A rollback requires a measured regression, an eligible earlier revision and schema compatibility. See the [rollback safeguards](advanced-features/deployment-rollback.md).
- **Alerts** shows database incident destinations. Recipients are organization-wide. Slack and webhook credentials stay in the server configuration. A configured destination does not establish successful delivery.

## Browser validation

Build the Java packages and install dashboard dependencies first. Run `npm --prefix tracepulse-web run test:e2e`. Set `CAMPUS_TEST=1` to include the read-only browser check against the sibling CampusEventRegistration demo. It uses the dedicated kubeconfig and expects the campus-events Service on NodePort 30080. The test opens the latest logs, so keep Playwright screenshots private.
