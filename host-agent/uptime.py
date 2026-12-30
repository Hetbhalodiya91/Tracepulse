"""HTTP and HTTPS checks with optional local failure recovery."""
import http.client
import json
import re
import sqlite3
import subprocess
import sys
import time
import urllib.parse


def parse_checks(checks, recoveries, units, projects, external=()):
    urls, targets = {}, {}
    for entry in checks:
        name, _, url = entry.partition("=")
        if not re.fullmatch(r"[A-Za-z0-9_.-]{1,64}", name) or name in urls:
            raise ValueError("Use unique check names with up to 64 letters, digits, dots, dashes or underscores")
        if not re.fullmatch(r"http://(?:127\.0\.0\.1|\[::1\]):[0-9]{1,5}/[a-zA-Z0-9_./~-]*", url):
            raise ValueError("Use a local HTTP URL like http://127.0.0.1:3000/readyz")
        if not urllib.parse.urlsplit(url).port:
            raise ValueError("Specify a valid local port")
        urls[name] = url
    for entry in external:
        name, _, url = entry.partition("=")
        if not re.fullmatch(r"[A-Za-z0-9_.-]{1,64}", name) or name in urls:
            raise ValueError("Each external check needs a unique name")
        if not re.fullmatch(r"https://[a-zA-Z0-9.-]{1,253}(?::[0-9]{1,5})?(?:/[a-zA-Z0-9_./~-]*)?", url):
            raise ValueError("Use an HTTPS hostname and simple path without credentials or query parameters")
        parsed = urllib.parse.urlsplit(url)
        if parsed.port == 0 or not all(re.fullmatch(r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?", label)
                                       for label in parsed.hostname.split(".")):
            raise ValueError("Invalid HTTPS hostname or port")
        urls[name] = url
    if len(urls) > 8:
        raise ValueError("At most eight checks are supported")
    for entry in recoveries:
        name, _, target = entry.partition("=")
        if name not in urls or name in targets or target in targets.values():
            raise ValueError("Map a distinct check to each recovery target")
        if urls[name].startswith("https://"):
            raise ValueError("External checks cannot trigger recovery")
        kind, _, value = target.partition(":")
        valid = ((kind == "systemd" and value in units) or
                 (kind == "compose" and projects and re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9_.-]{0,149}", value)))
        if not valid or len(target) > 160:
            raise ValueError("Select a monitored systemd:UNIT or compose:CONTAINER")
        targets[name] = target
    return [Monitor(name, url, targets.get(name)) for name, url in urls.items()]


def probe(url):
    # Direct connections without redirects, response bodies or agent credentials.
    parsed = urllib.parse.urlsplit(url)
    connection = http.client.HTTPSConnection if parsed.scheme == "https" else http.client.HTTPConnection
    client = connection(parsed.hostname, parsed.port, timeout=3)
    try:
        client.request("GET", parsed.path or "/")
        with client.getresponse() as response:
            return response.status if 100 <= response.status <= 599 else 0
    except (OSError, http.client.HTTPException):
        return 0
    finally:
        client.close()


def failed_command(target, projects, run):
    kind, value = target.split(":", 1)
    if kind == "systemd":
        if run("systemctl", "show", "--property=ActiveState", "--value", "--", value).strip() == "failed":
            return ["systemctl", "--no-ask-password", "start", "--", value]
    elif kind == "compose":
        item, = json.loads(run("docker", "inspect", "--type", "container", value))
        state = item["State"]
        if (item["Name"] == "/" + value and item["Config"]["Labels"].get("com.docker.compose.project") in projects
                and state["Status"] == "exited" and state["ExitCode"] != 0
                and item["HostConfig"]["RestartPolicy"]["Name"] in ("", "no")):
            return ["docker", "start", item["Id"]]
    return None


def reserve(path, target):
    # Serialize competing collectors and persist the cooldown before attempting a start.
    db = sqlite3.connect(path, timeout=3)
    try:
        with db:
            db.execute("CREATE TABLE IF NOT EXISTS attempts (target TEXT PRIMARY KEY, attempted INTEGER NOT NULL)")
            return db.execute("""INSERT INTO attempts VALUES (?, ?)
                ON CONFLICT(target) DO UPDATE SET attempted=excluded.attempted
                WHERE attempts.attempted <= excluded.attempted - 600""", (target, int(time.time()))).rowcount == 1
    finally:
        db.close()


class Monitor:
    def __init__(self, name, url, target):
        self.name, self.url, self.target = name, url, target
        self.failures = 0
        self.armed = False
        self.last = None
        self.pending = False
        self.awaiting_health = False

    def sample(self, services):
        now = time.monotonic()
        if self.last is not None and now - self.last > 60:
            self.failures, self.armed = 0, False
        self.last = now
        status = probe(self.url)
        healthy = 200 <= status < 300
        if healthy and self.awaiting_health:
            print("HTTP recovery confirmed after start attempt", self.target, file=sys.stderr)
            self.awaiting_health = False
        self.failures = 0 if healthy else self.failures + 1
        self.pending = False
        if self.target:
            kind, name = self.target.split(":", 1)
            matches = [s for s in services if s["source"] == kind.upper() and s["name"] == name]
            state = matches[0]["state"] if len(matches) == 1 else "UNKNOWN"
            if healthy or state not in ("RUNNING", "FAILED"):
                self.armed = healthy and state == "RUNNING"
            self.pending = self.armed and self.failures >= 3 and state == "FAILED"
        return dict(name=self.name, status=status, failures=self.failures, target=self.target,
                    external=self.url.startswith("https://"))

    def recover(self, projects, run, path):
        if not self.pending:
            return
        self.pending = self.armed = False
        try:
            command = failed_command(self.target, projects, run)
            if not command or time.monotonic() - self.last > 30 or not reserve(path, self.target):
                print("Recovery skipped", self.target, file=sys.stderr)
                return
            self.awaiting_health = True
            run(*command)
            print("Start requested, awaiting health check", self.target, file=sys.stderr)
        except (OSError, subprocess.SubprocessError, ValueError, TypeError, KeyError, sqlite3.Error):
            message = "Start result unknown, awaiting HTTP check" if self.awaiting_health else "Recovery precheck failed"
            print(message, self.target, file=sys.stderr)
