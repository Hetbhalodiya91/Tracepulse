import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import Mock, patch

from uptime import Monitor, failed_command, parse_checks, reserve


class UptimeTest(unittest.TestCase):
    def setUp(self):
        self.monitor = Monitor("site", "http://127.0.0.1:8080/ready", "systemd:site.service")
        self.unit = {"source": "SYSTEMD", "name": "site.service", "state": "RUNNING"}
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.path = Path(folder.name) / "state.sqlite"

    def sample(self, status, state):
        self.unit["state"] = state
        with patch("uptime.probe", return_value=status):
            return self.monitor.sample([self.unit])

    def test_local_only_and_unambiguous_mapping(self):
        for url in ["http://example.org:80/", "http://127.0.0.1:80@evil.test/", "http://127.0.0.1:80/?secret=x"]:
            with self.assertRaises(ValueError):
                parse_checks(["site=" + url], [], [], [])
        with self.assertRaises(ValueError):
            parse_checks(["site=" + self.monitor.url], ["site=systemd:other.service"], ["site.service"], [])

    def test_health_required_and_no_restart_for_running_or_stopped(self):
        for _ in range(4):
            self.sample(0, "FAILED")
        self.assertFalse(self.monitor.pending)
        for state in ["RUNNING", "STOPPED", "UNKNOWN", "STARTING"]:
            self.sample(204, "RUNNING")
            for _ in range(3):
                self.sample(503, state)
            self.assertFalse(self.monitor.pending)

    def test_once_per_outage_rechecks_state_and_waits_for_ready(self):
        self.sample(200, "RUNNING")
        for failures in range(1, 4):
            self.assertEqual(self.sample(0, "FAILED")["failures"], failures)
            self.assertEqual(self.monitor.pending, failures == 3)
        run = Mock(return_value="failed\n")
        self.monitor.recover([], run, self.path)
        run.assert_called_with("systemctl", "--no-ask-password", "start", "--", "site.service")
        self.assertEqual(self.sample(503, "FAILED")["failures"], 4)
        self.monitor.recover([], run, self.path)
        self.assertEqual(run.call_count, 2)
        self.assertEqual(self.sample(200, "RUNNING")["failures"], 0)

    def test_cooldown_survives_reopening(self):
        with patch("uptime.time.time", side_effect=[1000, 1599, 1600]):
            self.assertTrue(reserve(self.path, "systemd:a.service"))
            self.assertFalse(reserve(self.path, "systemd:a.service"))
            self.assertTrue(reserve(self.path, "systemd:a.service"))

    @patch("uptime.print")
    def test_uncertain_start_is_verified_by_next_healthy_probe(self, log):
        self.sample(200, "RUNNING")
        for _ in range(3):
            self.sample(0, "FAILED")
        self.monitor.recover([], Mock(side_effect=["failed", OSError()]), self.path)
        self.assertTrue(self.monitor.awaiting_health)
        self.sample(503, "RUNNING")
        self.assertTrue(self.monitor.awaiting_health)
        self.sample(204, "RUNNING")
        self.assertFalse(self.monitor.awaiting_health)
        self.assertIn("HTTP recovery confirmed", log.call_args.args[0])

    def test_compose_rechecks_identity_policy_and_exit(self):
        item = {"Name": "/web", "Id": "abc", "Config": {"Labels": {"com.docker.compose.project": "site"}},
                "State": {"Status": "exited", "ExitCode": 1}, "HostConfig": {"RestartPolicy": {"Name": "no"}}}

        def command():
            return failed_command("compose:web", ["site"], lambda *args: json.dumps([item]))

        self.assertEqual(command(), ["docker", "start", "abc"])
        item["State"]["ExitCode"] = 0
        self.assertIsNone(command())
        item["State"]["ExitCode"] = 1
        item["HostConfig"]["RestartPolicy"]["Name"] = "always"
        self.assertIsNone(command())
        item["HostConfig"]["RestartPolicy"]["Name"] = "no"
        item["Config"]["Labels"]["com.docker.compose.project"] = "different"
        self.assertIsNone(command())

    def test_gap_disarms_recovery(self):
        self.sample(200, "RUNNING")
        self.monitor.last -= 65
        for _ in range(3):
            self.sample(0, "FAILED")
        self.assertFalse(self.monitor.pending)
