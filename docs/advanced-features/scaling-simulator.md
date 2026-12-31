# Scaling Time Machine

Select a Deployment, historical window and resolution. The first timestamp needs actual desired and ready replicas. Use Automatic within the replay to model applied replica changes and Recommend to inspect proposed actions. Compare up to two scenarios using the same telemetry. A scenario can include a scheduled replica floor and a 15, 30 or 60 minute exponential forecast tied to its per-pod traffic target.

Replay calls the production scaling evaluator at each historical timestamp, including database caps, rolling change allowance and stabilization. The virtual deployment tracks new pods through the configured startup delay. CPU assumes total observed compute is distributed across ready pods. Memory assumes 60% per-ready-pod overhead. Modeled database clients change with simulated ready replicas and configured connections per pod. Missing database samples hold scale-up when the policy configures a connection budget. Forecast input ends before the simulated decision instant. The model estimates throughput and resource usage. It cannot measure counterfactual request latency or physical scheduling capacity.

Inspect decision inputs and status in the timeline. The summary uses comparable observed intervals for estimated savings. Export the full result as JSON. The session draft opens in the existing scaling policy editor in Recommend mode, where an explicit save activates it.

Use `POST /api/v1/simulations`, `GET /api/v1/simulations/{id}` and `GET /api/v1/simulations/{id}/results`. [Historical telemetry setup](testing-and-validation.md)
