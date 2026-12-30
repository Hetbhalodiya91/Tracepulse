import json
import subprocess
import unittest
import uuid
from unittest.mock import patch

import tracepulse_host as host


class CollectorTest(unittest.TestCase):
    @patch.object(host, "run")
    def test_systemd_states_and_missing_unit(self, run):
        for active, sub, expected in [
            ("active", "running", "RUNNING"), ("failed", "failed", "FAILED"),
            ("inactive", "dead", "STOPPED"), ("activating", "start", "STARTING"),
            ("deactivating", "stop", "UNKNOWN"), ("active", "exited", "UNKNOWN"),
        ]:
            with self.subTest(active=active, sub=sub):
                run.return_value = f"LoadState=loaded\nActiveState={active}\nSubState={sub}\nNRestarts=4"
                row, = host.systemd("site.service")
                self.assertEqual((row["state"], row["restarts"]), (expected, 4))
        run.return_value = "LoadState=not-found"
        self.assertEqual(host.systemd("missing.service"), [])

    @patch.object(host, "run")
    def test_compose_exit_codes_and_transitional_states(self, run):
        for status, code, expected in [
            ("exited", 0, "STOPPED"), ("exited", 1, "FAILED"), ("dead", 0, "FAILED"),
            ("paused", 0, "STOPPED"), ("created", 0, "STOPPED"), ("restarting", 1, "STARTING"),
            ("removing", 0, "UNKNOWN"), ("running", 0, "RUNNING"),
        ]:
            with self.subTest(status=status, code=code):
                item = {"Config": {"Labels": {"com.docker.compose.project": "demo"}},
                        "Name": "/demo-site-1", "RestartCount": 0, "NetworkSettings": {"Ports": None},
                        "State": {"Status": status, "ExitCode": code}}
                run.side_effect = ["abc", json.dumps([item])]
                row, = host.compose("demo")
                self.assertEqual((row["state"], row["health"], row["ports"]), (expected, "UNCHECKED", []))
        run.side_effect = [""]
        self.assertEqual(host.compose("missing"), [])

    @patch("sys.stderr")
    @patch("getpass.getpass")
    def test_rejects_insecure_remote_before_prompt(self, prompt, stderr):
        args = ["agent", "--server", "http://example.org", "--host-id", str(uuid.uuid4()), "--compose", "app"]
        with patch("sys.argv", args), self.assertRaises(SystemExit) as error:
            host.main()
        self.assertEqual(error.exception.code, 2)
        prompt.assert_not_called()

    def test_redirects_cannot_forward_credentials(self):
        self.assertIsNone(host.NoRedirect().redirect_request(None, None, 307, "", {}, "https://example.org"))

    @patch.object(host, "run")
    def test_compose_limits_inventory_to_selected_project_and_public_fields(self, run):
        item = {"Config": {"Labels": {"com.docker.compose.project": "campus"}, "Env": ["SECRET=hidden"]},
                "Name": "/campus-web-1", "RestartCount": 2,
                "NetworkSettings": {"Ports": {"3000/tcp": [{"HostPort": "18181"}, {"HostPort": "18181"}]}},
                "State": {"Status": "running", "Health": {"Status": "unhealthy", "Log": ["hidden"]}}}
        run.side_effect = ["abc", json.dumps([item, {"Config": {"Labels": {"com.docker.compose.project": "other"}}}])]
        self.assertEqual(host.compose("campus"), [dict(source="COMPOSE", name="campus-web-1", restarts=2,
                         state="RUNNING", health="UNHEALTHY", ports=[18181])])

    @patch.object(host, "run")
    def test_collector_failure_preserves_other_sources(self, run):
        run.side_effect = [subprocess.TimeoutExpired("docker", 8),
                           "LoadState=loaded\nActiveState=failed\nSubState=failed\nNRestarts=3"]
        rows = host.collect(["campus"], ["site.service"])["services"]
        self.assertEqual([r["state"] for r in rows], ["UNKNOWN", "FAILED"])
        self.assertEqual(rows[1]["restarts"], 3)

    @patch.object(host, "run", return_value="LoadState=loaded\nActiveState=active\nSubState=exited\nNRestarts=0")
    def test_completed_oneshot_is_not_running(self, run):
        self.assertEqual(host.systemd("setup.service")[0]["state"], "UNKNOWN")


if __name__ == "__main__":
    unittest.main()
