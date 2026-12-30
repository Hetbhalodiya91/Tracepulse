"""Outbound inventory with optional local HTTP checks and crash recovery."""
import argparse
import getpass
import http.client
import json
import os
import re
import subprocess
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
from pathlib import Path

from uptime import parse_checks


def run(*args):
    return subprocess.check_output(args, timeout=8, stderr=subprocess.DEVNULL, text=True)


def service(source, name, state="UNKNOWN", restarts=0, health="UNCHECKED", ports=()):
    return dict(source=source, name=name, state=state, restarts=restarts, health=health, ports=sorted(ports))


def compose(project):
    ids = run("docker", "ps", "-aq", "--filter", "label=com.docker.compose.project=" + project).split()
    if not ids:
        return []
    rows = []
    for item in json.loads(run("docker", "inspect", "--type", "container", *ids)):
        labels = item["Config"]["Labels"]
        if labels.get("com.docker.compose.project") != project:
            continue
        state = item["State"]
        status = {"running": "RUNNING", "restarting": "STARTING", "dead": "FAILED",
                  "paused": "STOPPED", "created": "STOPPED", "exited": "STOPPED"}.get(state["Status"], "UNKNOWN")
        if state["Status"] == "exited" and state.get("ExitCode"):
            status = "FAILED"
        health = "UNCHECKED"
        if status == "RUNNING":
            health = state.get("Health", {}).get("Status", "unchecked").upper()
        ports = {int(binding["HostPort"]) for bindings in (item["NetworkSettings"]["Ports"] or {}).values()
                 for binding in bindings or [] if binding["HostPort"].isdigit()}
        rows.append(service("COMPOSE", item["Name"].lstrip("/"), status, item["RestartCount"], health, ports))
    return rows


def systemd(unit):
    output = run("systemctl", "show", "--property=LoadState,ActiveState,SubState,NRestarts", "--", unit)
    values = dict(line.split("=", 1) for line in output.splitlines())
    if values["LoadState"] != "loaded":
        return []
    state = {"inactive": "STOPPED", "failed": "FAILED", "activating": "STARTING"}.get(values["ActiveState"], "UNKNOWN")
    if values["ActiveState"] == "active" and values["SubState"] == "running":
        state = "RUNNING"
    return [service("SYSTEMD", unit, state, int(values["NRestarts"]))]


def collect(projects, units):
    rows = []
    for source, names, reader in [("COMPOSE", projects, compose), ("SYSTEMD", units, systemd)]:
        for name in names:
            try:
                found = reader(name)
            except (OSError, subprocess.SubprocessError, ValueError, KeyError, TypeError):
                found = []
            if not found:
                print("Unable to discover", source, name, file=sys.stderr)
                found = [service(source, name)]
            rows.extend(found)
    return {"services": rows}


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--server", required=True)
    parser.add_argument("--host-id", required=True, type=uuid.UUID)
    parser.add_argument("--compose", action="append", default=[])
    parser.add_argument("--unit", action="append", default=[])
    parser.add_argument("--once", action="store_true")
    parser.add_argument("--check", action="append", default=[], metavar="NAME=URL")
    parser.add_argument("--external", action="append", default=[], metavar="NAME=HTTPS_URL")
    parser.add_argument("--recover", action="append", default=[], metavar="NAME=compose:CONTAINER|NAME=systemd:UNIT")
    args = parser.parse_args()
    if not (args.compose or args.unit or args.check or args.external):
        parser.error("Select a project, unit or website check")
    if any(not re.fullmatch(r"[a-z0-9][a-z0-9_-]{0,159}", p) for p in args.compose):
        parser.error("Invalid project name")
    if any(not re.fullmatch(r"[a-zA-Z0-9_@.:-]{1,152}\.service", u) for u in args.unit):
        parser.error("Use a concrete systemd .service name")
    if args.once and args.recover:
        parser.error("Recovery requires continuous monitoring")
    try:
        monitors = parse_checks(args.check, args.recover, args.unit, args.compose, args.external)
    except ValueError as error:
        parser.error(str(error))
    origin = urllib.parse.urlsplit(args.server)
    local = origin.scheme == "http" and origin.hostname in ("localhost", "127.0.0.1", "::1")
    if (not origin.hostname or origin.username is not None or origin.query or origin.fragment
            or origin.path not in ("", "/") or (origin.scheme != "https" and not local)):
        parser.error("Use an HTTPS origin or loopback HTTP")
    endpoint = args.server.rstrip("/") + "/api/v1/internal/agents/hosts/" + str(args.host_id) + "/report"
    token = os.environ.pop("TRACEPULSE_AGENT_TOKEN", "") or getpass.getpass("Server token: ")
    if not re.fullmatch(r"[A-Za-z0-9_-]{43}", token):
        parser.error("Invalid server token")
    client = urllib.request.build_opener(NoRedirect())
    while True:
        snapshot = collect(args.compose, args.unit)
        if monitors:
            snapshot["checks"] = [monitor.sample(snapshot["services"]) for monitor in monitors]
        data = json.dumps(snapshot).encode()
        request = urllib.request.Request(endpoint, data, {"Content-Type": "application/json",
                                                        "X-TracePulse-Agent-Token": token})
        try:
            with client.open(request, timeout=10) as response:
                if response.status != 204:
                    raise OSError("Unexpected response")
            for monitor in monitors:
                monitor.recover(args.compose, run, Path.home() / ".tracepulse-recovery.sqlite3")
        except urllib.error.HTTPError as error:
            print("Report rejected, HTTP", error.code, file=sys.stderr)
            if args.once or error.code in (400, 401, 403, 404):
                return 1
        except (OSError, http.client.HTTPException):
            print("Report failed, check connectivity and TLS", file=sys.stderr)
            if args.once:
                return 1
        if args.once:
            return 0
        time.sleep(15)


if __name__ == "__main__":
    sys.exit(main())
