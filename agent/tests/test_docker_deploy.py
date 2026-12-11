from __future__ import annotations

import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import MagicMock, patch

import yaml

AGENT_ROOT = Path(__file__).resolve().parent.parent
if str(AGENT_ROOT) not in sys.path:
    sys.path.insert(0, str(AGENT_ROOT))

from app.core.config import Settings  # noqa: E402
from app.modules import docker_mod  # noqa: E402


class TestDockerDeploy(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        self.server_dir = Path(self.tmp.name)
        (self.server_dir / "docker-compose.yml").write_text("services:\n  existing:\n    image: alpine:latest\n", encoding="utf-8")
        self.mod = docker_mod.DockerModule(Settings(api_key="test-key"))

    def tearDown(self) -> None:
        self.tmp.cleanup()

    def _mock_docker_client(self) -> MagicMock:
        client = MagicMock()
        client.api.create_host_config.return_value = {"mock": True}
        client.api.create_container.return_value = {"Id": "abc123def456"}
        container = MagicMock()
        container.short_id = "abc123def456"
        container.status = "running"
        client.containers.get.return_value = container
        return client

    def test_deploy_gluetun_with_caps_devices_and_multi_ports(self) -> None:
        client = self._mock_docker_client()
        with (
            patch.object(self.mod, "_client", return_value=client),
            patch.object(docker_mod, "HOST_SERVER_DIR", self.server_dir),
        ):
            res = self.mod._create_container_sync(
                {
                    "name": "gluetun",
                    "image": "qmcgaw/gluetun:latest",
                    "ports": [
                        {"host_port": "8080", "container_port": "8080", "protocol": "tcp"},
                        {"host_port": "8888", "container_port": "8888", "protocol": "tcp"},
                    ],
                    "bind_localhost": True,
                    "cap_add": ["NET_ADMIN", "invalid cap!"],
                    "devices": ["/dev/net/tun:/dev/net/tun"],
                    "volumes": ["/data/configs/gluetun:/gluetun"],
                    "env": ["VPN_SERVICE_PROVIDER=protonvpn"],
                    "save_to_compose": True,
                }
            )

        self.assertTrue(res.ok, res.message)
        host_cfg_call = client.api.create_host_config.call_args.kwargs
        self.assertEqual(host_cfg_call["cap_add"], ["NET_ADMIN"])
        self.assertEqual(host_cfg_call["devices"], ["/dev/net/tun:/dev/net/tun"])
        self.assertEqual(
            host_cfg_call["port_bindings"],
            {"8080/tcp": ("127.0.0.1", 8080), "8888/tcp": ("127.0.0.1", 8888)},
        )

        compose = yaml.safe_load((self.server_dir / "docker-compose.yml").read_text(encoding="utf-8"))
        svc = compose["services"]["gluetun"]
        self.assertEqual(svc["cap_add"], ["NET_ADMIN"])
        self.assertEqual(svc["devices"], ["/dev/net/tun:/dev/net/tun"])
        self.assertEqual(svc["ports"], ["127.0.0.1:8080:8080", "127.0.0.1:8888:8888"])

    def test_deploy_host_network_skips_ports_and_supports_command_and_gpu(self) -> None:
        client = self._mock_docker_client()
        with (
            patch.object(self.mod, "_client", return_value=client),
            patch.object(docker_mod, "HOST_SERVER_DIR", self.server_dir),
        ):
            res = self.mod._create_container_sync(
                {
                    "name": "ollama",
                    "image": "ollama/ollama:latest",
                    "network_mode": "host",
                    "ports": [{"host_port": "11434", "container_port": "11434", "protocol": "tcp"}],
                    "command": "serve",
                    "use_gpu": True,
                    "save_to_compose": True,
                }
            )

        self.assertTrue(res.ok, res.message)
        host_cfg_call = client.api.create_host_config.call_args.kwargs
        self.assertEqual(host_cfg_call["network_mode"], "host")
        self.assertNotIn("port_bindings", host_cfg_call)
        self.assertEqual(len(host_cfg_call["device_requests"]), 1)

        create_call = client.api.create_container.call_args.kwargs
        self.assertEqual(create_call["command"], "serve")
        self.assertIsNone(create_call["ports"])

        compose = yaml.safe_load((self.server_dir / "docker-compose.yml").read_text(encoding="utf-8"))
        svc = compose["services"]["ollama"]
        self.assertEqual(svc["network_mode"], "host")
        self.assertNotIn("ports", svc)
        self.assertEqual(svc["command"], "serve")
        self.assertEqual(svc["deploy"]["resources"]["reservations"]["devices"][0]["driver"], "nvidia")


if __name__ == "__main__":
    unittest.main()
