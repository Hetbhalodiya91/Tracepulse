import http.client
import os
import shutil
import ssl
import subprocess
import tempfile
import threading
import unittest
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
from unittest.mock import patch

from uptime import parse_checks, probe


class Handler(BaseHTTPRequestHandler):
    def do_GET(self):
        if self.path == "/campus":
            if self.server.unavailable:
                self.send_error(503)
                return
            backend = http.client.HTTPConnection("127.0.0.1", 18080, timeout=2)
            try:
                backend.request("GET", "/readyz")
                response = backend.getresponse()
                self.send_response(response.status)
                self.end_headers()
            finally:
                backend.close()
            return
        self.send_response(200 if self.path == "/ready" else 302)
        self.send_header("Location", "/ready")
        self.end_headers()

    def log_message(self, *args):
        pass


class ExternalTest(unittest.TestCase):
    def test_external_check_is_observation_only(self):
        external = ["site=https://example.org/ready"]
        with self.assertRaises(ValueError):
            parse_checks([], ["site=systemd:web.service"], ["web.service"], [], external)
        with self.assertRaises(ValueError):
            parse_checks(["site=http://127.0.0.1:3000/ready"], [], [], [], external)
        for url in ["http://example.org", "https://user:secret@example.org", "https://example.org/?token=1"]:
            with self.assertRaises(ValueError):
                parse_checks([], [], [], [], ["site=" + url])

    def check_https(self, verify):
        with tempfile.TemporaryDirectory() as directory:
            cert = str(Path(directory) / "cert.pem")
            key = str(Path(directory) / "key.pem")
            subprocess.run(["openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1",
                            "-subj", "/CN=localhost", "-addext", "subjectAltName=DNS:localhost",
                            "-keyout", key, "-out", cert], check=True, capture_output=True)
            context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
            context.load_cert_chain(cert, key)
            with HTTPServer(("127.0.0.1", 0), Handler) as server:
                server.socket = context.wrap_socket(server.socket, server_side=True)
                threading.Thread(target=server.serve_forever, daemon=True).start()
                try:
                    url = "https://localhost:" + str(server.server_port)
                    self.assertEqual(probe(url + "/ready"), 0)
                    with patch.dict(os.environ, SSL_CERT_FILE=cert):
                        verify(server, url)
                finally:
                    server.shutdown()

    @unittest.skipUnless(shutil.which("openssl"), "requires OpenSSL for a disposable certificate")
    def test_tls_verification_and_redirects(self):
        def verify(server, url):
            monitor, = parse_checks([], [], [], [], ["public=" + url + "/ready"])
            result = monitor.sample([])
            self.assertTrue(result["external"])
            self.assertEqual(result["status"], 200)
            self.assertEqual(result["failures"], 0)
            self.assertEqual(probe(url), 302)
            self.assertEqual(probe(url.replace("localhost", "127.0.0.1")), 0)
        self.check_https(verify)

    @unittest.skipUnless(os.getenv("CAMPUS_TEST") == "1" and shutil.which("openssl"), "requires CampusEvent and OpenSSL")
    def test_campus_https_outage(self):
        def verify(server, url):
            monitor, = parse_checks([], [], [], [], ["campus=" + url + "/campus"])
            observations = []
            for unavailable in [False, True, True, True, False]:
                server.unavailable = unavailable
                sample = monitor.sample([])
                observations.append((sample["status"], sample["failures"]))
                self.assertFalse(monitor.pending)
            self.assertEqual(observations, [(200, 0), (503, 1), (503, 2), (503, 3), (200, 0)])
        self.check_https(verify)
