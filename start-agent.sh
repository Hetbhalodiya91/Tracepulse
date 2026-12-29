#!/usr/bin/env bash
# Run with Bash from a TracePulse checkout. Never put the token in command-line arguments.
set -euo pipefail
cd "$(dirname "$0")"
server=${1:?Provide a server URL}
cluster=${2:?Provide the enrollment ID}
[[ $cluster =~ ^[a-fA-F0-9-]{36}$ ]] || { echo 'Invalid enrollment ID' >&2; exit 1; }
[[ $server =~ ^https://[^/]+$ || $server =~ ^http://(localhost|127\.0\.0\.1)(:[0-9]+)?$ ]] ||
  { echo 'Use an HTTPS server origin or a loopback URL.' >&2; exit 1; }
context=$(kubectl config current-context)
read -rp "Namespace on $context [default]: " ns
ns=${ns:-default}
kubectl --context "$context" -n "$ns" --request-timeout=10s get deployments -o name
kubectl --context "$context" -n "$ns" --request-timeout=10s get tracepulsescalers -o name >/dev/null ||
  { echo 'Install the TracePulseScaler CRD and check permissions first.' >&2; exit 1; }
jar=tracepulse-agent/target/tracepulse-agent-0.1.0-SNAPSHOT-exec.jar
if [[ ! -f $jar ]]; then
  mvn -B -pl tracepulse-agent -am package -DskipTests
fi
read -rsp 'Paste the agent token: ' TRACEPULSE_AGENT_TOKEN
printf '\n'
[[ -n $TRACEPULSE_AGENT_TOKEN ]] || exit 1
export TRACEPULSE_AGENT_TOKEN
exec java -jar "$jar" --server.address=127.0.0.1 --tracepulse.agent.http-api-enabled=false \
  --tracepulse.agent.mode=KUBERNETES --tracepulse.agent.operator-enabled=true \
  "--tracepulse.agent.operator-namespace=$ns" "--tracepulse.agent.kube-context=$context" \
  "--tracepulse.agent.cluster-name=$context" "--tracepulse.agent.cluster-id=$cluster" \
  "--tracepulse.agent.server-url=$server"
