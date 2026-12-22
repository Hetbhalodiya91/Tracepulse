# TracePulse

## Project Overview

TracePulse is an open-source, database-aware Kubernetes autoscaling platform designed for developers and DevOps teams running self-hosted applications on Kubernetes.

It introduces a custom Kubernetes controller that evaluates application demand, resource utilization, and PostgreSQL health to determine whether to scale application replicas up, scale them down, or maintain the current replica count.

In traditional autoscaling systems, scaling decisions are often based primarily on application-level metrics such as CPU and memory utilization. However, increasing application replicas can also increase the number of database connections, potentially overloading an already saturated database and degrading overall application performance.

TracePulse addresses this challenge by incorporating PostgreSQL health and connection capacity into its scaling decisions. Before allowing additional application replicas, it evaluates database conditions to determine whether the database can safely handle the increased connection demand.

The platform also provides visibility into scaling decisions by recording relevant metrics, applied policies, and decision reasons, helping developers understand how and why scaling actions are performed.

### How Scaling Decisions Work

```mermaid
flowchart TD
    metrics["Prometheus workload metrics"] --> demand["Calculate desired replicas"]
    demand --> action{"Scaling recommendation"}
    action -->|Scale up| database{"PostgreSQL healthy and enough connections?"}
    action -->|Scale down| limits["Apply replica limits, rate limits, and stabilization windows"]
    action -->|Hold| history["Record decision and reason"]
    database -->|Yes| limits
    database -->|No| alert["Restrict scale-up and alert developers"]
    limits -->|Change allowed| mode{"Active scaling mode"}
    limits -->|Hold| history
    mode -->|Recommendation| preview["Report recommended action"]
    mode -->|Automatic| apply["Update Deployment via Kubernetes API"]
    mode -->|Paused| history
    alert --> history
    preview --> history
    apply --> history
```

## Planned Capabilities

### 1. Rule-Based Autoscaling

- Monitor CPU utilization, memory consumption, and application request rates.
- Calculate recommended application replica counts based on configurable policies.
- Support minimum and maximum replica limits.
- Implement stabilization windows to prevent frequent scaling fluctuations.
- Apply scaling rate limits to control how quickly replicas are added or removed.

### 2. PostgreSQL Bottleneck Detection

- Monitor PostgreSQL connection utilization and available connection capacity.
- Detect database performance issues, including slow queries, lock contention, and deadlocks.
- Evaluate database health before allowing application scale-up operations.
- Restrict or delay scaling when PostgreSQL is under excessive load.
- Incorporate database connection budgets into scaling decisions.

### 3. Dashboard and Alerts

- Provide a React-based dashboard for monitoring application workloads and database health.
- Display CPU, memory, request rates, and PostgreSQL metrics.
- Visualize scaling decisions, historical events, and active incidents.
- Maintain records of scaling actions, policy limits, and decision explanations.
- Support notifications through email, Slack, and webhooks.

### 4. Recommendation and Automatic Modes

- **Recommendation Mode.** Analyze workload metrics and suggest scaling actions without modifying Kubernetes resources.
- **Automatic Mode.** Apply approved scaling decisions automatically through the Kubernetes API.
- Allow developers to monitor managed workloads and pause automatic scaling when required.

## Architecture and Deployment

TracePulse follows a distributed architecture consisting of a central control plane, a Kubernetes agent, and a web-based dashboard.

### Kubernetes Agent

An agent runs inside each managed Kubernetes cluster. It collects application and database metrics from Prometheus, evaluates configured scaling policies, and interacts with the Kubernetes API to update the replica counts of managed Deployments.

The agent performs scaling decisions locally, allowing it to continue operating with its last valid configuration even if the central control plane becomes temporarily unavailable.

### Central Control Plane

A Spring Boot-based control plane manages cluster registration, scaling policies, workload configurations, and alert management. It provides APIs for communication with the dashboard and registered Kubernetes agents.

### Web Dashboard

A React and TypeScript-based dashboard provides a centralized interface for managing clusters, configuring policies, monitoring workload health, and reviewing scaling decisions.

## Deployment Models

### 1. Standalone Deployment

The control plane, dashboard, and Kubernetes agent run within a single Kubernetes cluster. This deployment model is suitable for individual developers and organizations managing a single cluster.

### 2. Centralized Multi-Cluster Deployment

A centralized control plane manages multiple Kubernetes clusters. Each cluster runs its own TracePulse agent, which monitors workloads and executes scaling decisions locally according to centrally managed policies.

## Proposed Technology Stack

| Component | Technology |
| --- | --- |
| Backend Control Plane | Java 21, Spring Boot |
| Kubernetes Agent | Java 21 |
| Frontend | React, TypeScript |
| Database | PostgreSQL |
| Metrics Collection | Prometheus |
| PostgreSQL Monitoring | PostgreSQL Exporter |
| Kubernetes Integration | Kubernetes Java Client |
| Containerization | Docker |
| Deployment and Packaging | Kubernetes, Helm |
| Testing | JUnit, Testcontainers, k6 |

## Project Status

This repository currently contains project planning and architecture documentation. The application source is being brought into this repository in feature-based increments. The capabilities described above are the intended product scope; their presence in this repository and their verification should be documented as each feature is added.

The project plan and proposed feature ownership are described in [PROJECT_PLAN.md](project-planning/PROJECT_PLAN.md).

## Imported project files

The following files are present in this repository. The application remains incomplete and has not yet been verified here.

- Maven project configuration.

- Application configuration.

- Cluster and agent models.

- Metrics and scaling models.

- Authentication and security files for the server and sign-in page have been added; this feature has not yet been tested in this repository.

- Organization, user and membership data files and the initial database migration have been added; they have not yet been tested in this repository.

- Kubernetes cluster adapter files and their tests have been added; they have not yet been tested in this repository.

- Cluster registration and workload discovery files have been added; they have not yet been tested in this repository.

- Agent enrollment and synchronization files have been added; they have not yet been tested in this repository.

- Prometheus configuration and workload metrics collection files have been added; they have not yet been tested in this repository.

- Live metrics API, stream and dashboard files have been added; they have not yet been tested in this repository.

- PostgreSQL monitoring and incident view files have been added; they have not yet been tested in this repository.

- Shared scaling rules and their test have been added; the test has not yet been run in this repository.

- Notification channel files and dashboard panel have been added; delivery has not yet been tested in this repository.
