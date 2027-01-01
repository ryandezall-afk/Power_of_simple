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

    def test_deploy_route_via_vpn_exposes_port_on_gluetun(self) -> None:
        (self.server_dir / "docker-compose.yml").write_text(
            "services:\n  gluetun:\n    image: qmcgaw/gluetun:latest\n    ports:\n      - 127.0.0.1:8080:8080\n",
            encoding="utf-8",
        )
        client = MagicMock()
        client.api.create_host_config.return_value = {"mock": True}
        client.api.create_container.side_effect = [{"Id": "gluetun-new"}, {"Id": "shelfmark-id"}]

        gluetun_old = MagicMock()
        gluetun_old.id = "gluetun-old"
        gluetun_old.short_id = "gluetun-o"
        gluetun_old.name = "gluetun"
        gluetun_old.status = "running"
        gluetun_old.attrs = {
            "Config": {"Image": "qmcgaw/gluetun:latest", "ExposedPorts": {"8080/tcp": {}}, "Env": []},
            "HostConfig": {"PortBindings": {"8080/tcp": [{"HostIp": "127.0.0.1", "HostPort": "8080"}]}},
            "NetworkSettings": {"Networks": {}},
        }

        gluetun_new = MagicMock()
        gluetun_new.id = "gluetun-new"
        gluetun_new.short_id = "gluetun-n"
        gluetun_new.name = "gluetun"
        gluetun_new.status = "running"

        shelfmark_c = MagicMock()
        shelfmark_c.id = "shelfmark-id"
        shelfmark_c.short_id = "shelfmark"
        shelfmark_c.status = "running"

        def get_container(cid: str) -> MagicMock:
            if cid == "gluetun":
                return gluetun_old
            if cid == "gluetun-new":
                return gluetun_new
            if cid == "shelfmark-id":
                return shelfmark_c
            raise docker_mod.NotFound("not found")

        client.containers.get.side_effect = get_container
        client.containers.list.return_value = [gluetun_old]

        with (
            patch.object(self.mod, "_client", return_value=client),
            patch.object(docker_mod, "HOST_SERVER_DIR", self.server_dir),
        ):
            res = self.mod._create_container_sync(
                {
                    "name": "shelfmark",
                    "image": "ghcr.io/calibrain/shelfmark:latest",
                    "ports": [{"host_port": "8084", "container_port": "8084", "protocol": "tcp"}],
                    "bind_localhost": True,
                    "route_via_vpn": True,
                    "save_to_compose": True,
                }
            )

        self.assertTrue(res.ok, res.message)
        self.assertIn("8084/tcp", res.message)
        gluetun_create = client.api.create_container.call_args_list[0].kwargs
        self.assertIn("8084/tcp", gluetun_create["ports"])
        self.assertIn("8084/tcp", gluetun_create["host_config"]["PortBindings"])

        shelfmark_hc = client.api.create_host_config.call_args.kwargs
        self.assertEqual(shelfmark_hc["network_mode"], "container:gluetun-new")

        compose = yaml.safe_load((self.server_dir / "docker-compose.yml").read_text(encoding="utf-8"))
        self.assertIn("127.0.0.1:8084:8084", compose["services"]["gluetun"]["ports"])
        self.assertEqual(compose["services"]["shelfmark"]["network_mode"], "service:gluetun")

    def test_update_config_toggle_route_via_vpn_moves_ports_to_gluetun(self) -> None:
        import asyncio

        (self.server_dir / "docker-compose.yml").write_text(
            "services:\n"
            "  gluetun:\n"
            "    image: qmcgaw/gluetun:latest\n"
            "    ports:\n"
            "      - 8080:8080\n"
            "  slskd:\n"
            "    image: slskd/slskd:latest\n"
            "    ports:\n"
            "      - 5030:5030\n",
            encoding="utf-8",
        )

        client = MagicMock()
        client.api.create_container.side_effect = [{"Id": "gluetun-new"}, {"Id": "slskd-new"}]

        gluetun_old = MagicMock()
        gluetun_old.id = "gluetun-old"
        gluetun_old.short_id = "gluetun-old"
        gluetun_old.name = "gluetun"
        gluetun_old.status = "running"
        gluetun_old.attrs = {
            "Config": {"Image": "qmcgaw/gluetun:latest", "Env": [], "ExposedPorts": {"8080/tcp": {}}},
            "HostConfig": {
                "PortBindings": {"8080/tcp": [{"HostIp": "0.0.0.0", "HostPort": "8080"}]},
                "NetworkMode": "server_default",
            },
            "NetworkSettings": {"Networks": {"server_default": {}}},
        }
        gluetun_new = MagicMock()
        gluetun_new.id = "gluetun-new"
        gluetun_new.short_id = "gluetun-new"
        gluetun_new.name = "gluetun"
        gluetun_new.status = "running"

        slskd_old = MagicMock()
        slskd_old.id = "slskd-old"
        slskd_old.short_id = "slskd-old"
        slskd_old.name = "slskd"
        slskd_old.status = "running"
        slskd_old.attrs = {
            "Config": {"Image": "slskd/slskd:latest", "Env": ["SLSKD_USERNAME=admin"], "ExposedPorts": {"5030/tcp": {}}},
            "HostConfig": {
                "PortBindings": {"5030/tcp": [{"HostIp": "0.0.0.0", "HostPort": "5030"}]},
                "NetworkMode": "server_default",
            },
            "NetworkSettings": {"Networks": {"server_default": {}}},
        }
        slskd_new = MagicMock()
        slskd_new.id = "slskd-new"
        slskd_new.short_id = "slskd-new"
        slskd_new.name = "slskd"
        slskd_new.status = "running"

        def get_container(cid: str) -> MagicMock:
            if cid == "gluetun":
                return gluetun_old
            if cid == "gluetun-new":
                return gluetun_new
            if cid == "slskd-old":
                return slskd_old
            if cid == "slskd-new":
                return slskd_new
            raise docker_mod.NotFound("not found")

        client.containers.get.side_effect = get_container
        client.containers.list.return_value = [gluetun_old, slskd_old]

        with (
            patch.object(self.mod, "_client", return_value=client),
            patch.object(docker_mod, "HOST_SERVER_DIR", self.server_dir),
        ):
            res = asyncio.run(
                self.mod.perform_action("update_config", {"container_id": "slskd-old", "route_via_vpn": True})
            )

        self.assertTrue(res.ok, res.message)
        self.assertIn("5030/tcp", res.message)
        self.assertGreaterEqual(slskd_old.stop.call_count, 1)
        slskd_new.start.assert_called_once()
        gluetun_create = client.api.create_container.call_args_list[0].kwargs
        self.assertIn("5030/tcp", gluetun_create["ports"])
        self.assertIn("5030/tcp", gluetun_create["host_config"]["PortBindings"])

        slskd_create = client.api.create_container.call_args_list[1].kwargs
        self.assertEqual(slskd_create["host_config"]["NetworkMode"], "container:gluetun-new")
        self.assertNotIn("PortBindings", slskd_create["host_config"])
        self.assertIsNone(slskd_create["ports"])

        compose = yaml.safe_load((self.server_dir / "docker-compose.yml").read_text(encoding="utf-8"))
        self.assertIn("5030:5030", compose["services"]["gluetun"]["ports"])
        self.assertEqual(compose["services"]["slskd"]["network_mode"], "service:gluetun")
        self.assertNotIn("ports", compose["services"]["slskd"])

    def test_parse_port_mappings_ignores_bare_exposed_and_zero_entries_and_preserves_host_ip(self) -> None:
        pb, ep, compose_ports = docker_mod.parse_port_mappings(
            [
                "443/tcp",
                "80/tcp",
                "67/udp",
                "853/tcp",
                "53/0",
                "5380/0",
                "0:53/tcp",
                "53:0/tcp",
                {"container_port": "443", "protocol": "tcp"},
                {"host_port": "0", "container_port": "53", "protocol": "tcp"},
                {"host_port": "53", "container_port": "53", "protocol": "0"},
                "100.79.127.92:53:53/tcp",
                "100.79.127.92:53:53/udp",
                {"host_ip": "127.0.0.1", "host_port": "5380", "container_port": "5380", "protocol": "tcp"},
            ]
        )

        self.assertEqual(
            pb,
            {
                "53/tcp": [{"HostIp": "100.79.127.92", "HostPort": "53"}],
                "53/udp": [{"HostIp": "100.79.127.92", "HostPort": "53"}],
                "5380/tcp": [{"HostIp": "127.0.0.1", "HostPort": "5380"}],
            },
        )
        self.assertEqual(ep, ["53/tcp", "53/udp", "5380/tcp"])
        self.assertEqual(
            compose_ports,
            [
                "100.79.127.92:53:53",
                "100.79.127.92:53:53/udp",
                "127.0.0.1:5380:5380",
            ],
        )

    def test_update_config_replaces_port_bindings_drops_deleted_ports_and_preserves_host_ip(self) -> None:
        import asyncio

        (self.server_dir / "docker-compose.yml").write_text(
            "services:\n"
            "  technitium:\n"
            "    image: technitium/dns-server:latest\n"
            "    ports:\n"
            "      - 443:443\n"
            "      - 100.79.127.92:53:53\n"
            "      - 100.79.127.92:53:53/udp\n",
            encoding="utf-8",
        )

        client = MagicMock()
        client.api.create_container.return_value = {"Id": "tech-new"}

        tech_old = MagicMock()
        tech_old.id = "tech-old"
        tech_old.short_id = "tech-old"
        tech_old.name = "technitium"
        tech_old.status = "running"
        tech_old.attrs = {
            "Config": {
                "Image": "technitium/dns-server:latest",
                "Env": ["TZ=America/Edmonton"],
                "ExposedPorts": {
                    "443/tcp": {},
                    "80/tcp": {},
                    "53/0": {},
                    "53/tcp": {},
                    "53/udp": {},
                    "5380/tcp": {},
                },
            },
            "HostConfig": {
                "PortBindings": {
                    "443/tcp": [{"HostIp": "0.0.0.0", "HostPort": "443"}],
                    "53/tcp": [{"HostIp": "100.79.127.92", "HostPort": "53"}],
                    "53/udp": [{"HostIp": "100.79.127.92", "HostPort": "53"}],
                },
                "NetworkMode": "server_default",
            },
            "NetworkSettings": {"Networks": {"server_default": {}}},
        }

        tech_new = MagicMock()
        tech_new.id = "tech-new"
        tech_new.short_id = "tech-new"
        tech_new.name = "technitium"
        tech_new.status = "running"

        def get_container(cid: str) -> MagicMock:
            if cid == "tech-old":
                return tech_old
            if cid == "tech-new":
                return tech_new
            raise docker_mod.NotFound("not found")

        client.containers.get.side_effect = get_container
        client.containers.list.return_value = [tech_old]

        with (
            patch.object(self.mod, "_client", return_value=client),
            patch.object(docker_mod, "HOST_SERVER_DIR", self.server_dir),
        ):
            res = asyncio.run(
                self.mod.perform_action(
                    "update_config",
                    {
                        "container_id": "tech-old",
                        "ports": [
                            "443/tcp",
                            "80/tcp",
                            "53/0",
                            {"host_ip": "100.79.127.92", "host_port": "53", "container_port": "53", "protocol": "tcp"},
                            {"host_ip": "100.79.127.92", "host_port": "53", "container_port": "53", "protocol": "udp"},
                            {"host_ip": "127.0.0.1", "host_port": "5380", "container_port": "5380", "protocol": "tcp"},
                        ],
                    },
                )
            )

        self.assertTrue(res.ok, res.message)
        create_kwargs = client.api.create_container.call_args.kwargs
        self.assertEqual(
            create_kwargs["host_config"]["PortBindings"],
            {
                "53/tcp": [{"HostIp": "100.79.127.92", "HostPort": "53"}],
                "53/udp": [{"HostIp": "100.79.127.92", "HostPort": "53"}],
                "5380/tcp": [{"HostIp": "127.0.0.1", "HostPort": "5380"}],
            },
        )
        self.assertNotIn("443/tcp", create_kwargs["host_config"]["PortBindings"])
        self.assertEqual(create_kwargs["ports"], ["53/tcp", "53/udp", "5380/tcp"])

        compose = yaml.safe_load((self.server_dir / "docker-compose.yml").read_text(encoding="utf-8"))
        self.assertEqual(
            compose["services"]["technitium"]["ports"],
            [
                "100.79.127.92:53:53",
                "100.79.127.92:53:53/udp",
                "127.0.0.1:5380:5380",
            ],
        )

    def test_update_config_empty_ports_clears_all_port_bindings(self) -> None:
        import asyncio

        (self.server_dir / "docker-compose.yml").write_text(
            "services:\n"
            "  technitium:\n"
            "    image: technitium/dns-server:latest\n"
            "    ports:\n"
            "      - 443:443\n",
            encoding="utf-8",
        )

        client = MagicMock()
        client.api.create_container.return_value = {"Id": "tech-new"}

        tech_old = MagicMock()
        tech_old.id = "tech-old"
        tech_old.short_id = "tech-old"
        tech_old.name = "technitium"
        tech_old.status = "running"
        tech_old.attrs = {
            "Config": {"Image": "technitium/dns-server:latest", "Env": [], "ExposedPorts": {"443/tcp": {}}},
            "HostConfig": {
                "PortBindings": {"443/tcp": [{"HostIp": "0.0.0.0", "HostPort": "443"}]},
                "NetworkMode": "server_default",
            },
            "NetworkSettings": {"Networks": {"server_default": {}}},
        }
        tech_new = MagicMock()
        tech_new.id = "tech-new"
        tech_new.short_id = "tech-new"
        tech_new.name = "technitium"
        tech_new.status = "running"

        client.containers.get.side_effect = lambda cid: tech_old if cid == "tech-old" else (
            tech_new if cid == "tech-new" else (_ for _ in ()).throw(docker_mod.NotFound("not found"))
        )
        client.containers.list.return_value = [tech_old]

        with (
            patch.object(self.mod, "_client", return_value=client),
            patch.object(docker_mod, "HOST_SERVER_DIR", self.server_dir),
        ):
            res = asyncio.run(
                self.mod.perform_action("update_config", {"container_id": "tech-old", "ports": []})
            )

        self.assertTrue(res.ok, res.message)
        create_kwargs = client.api.create_container.call_args.kwargs
        self.assertEqual(create_kwargs["host_config"]["PortBindings"], {})
        self.assertIsNone(create_kwargs["ports"])

        compose = yaml.safe_load((self.server_dir / "docker-compose.yml").read_text(encoding="utf-8"))
        self.assertNotIn("ports", compose["services"]["technitium"])

    def test_fetch_containers_preserves_host_ip_and_drops_invalid_zero_ports(self) -> None:
        client = MagicMock()
        c = MagicMock()
        c.id = "tech-id"
        c.short_id = "tech-id"
        c.name = "technitium"
        c.status = "running"
        c.attrs = {
            "State": {"Status": "running"},
            "Config": {"Image": "technitium/dns-server:latest", "Env": []},
            "HostConfig": {"NetworkMode": "server_default"},
            "NetworkSettings": {
                "Ports": {
                    "443/tcp": None,
                    "53/0": None,
                    "53/tcp": [{"HostIp": "100.79.127.92", "HostPort": "53"}],
                    "53/udp": [{"HostIp": "100.79.127.92", "HostPort": "53"}],
                    "5380/tcp": [{"HostIp": "127.0.0.1", "HostPort": "5380"}],
                    "8096/tcp": [
                        {"HostIp": "0.0.0.0", "HostPort": "8096"},
                        {"HostIp": "::", "HostPort": "8096"},
                    ],
                }
            },
            "Mounts": [],
        }
        client.containers.list.return_value = [c]

        with patch.object(self.mod, "_client", return_value=client):
            containers = self.mod._fetch_containers_uncached(include_stats=False)

        self.assertEqual(len(containers), 1)
        self.assertEqual(
            containers[0].ports,
            [
                "100.79.127.92:53->53/tcp",
                "100.79.127.92:53->53/udp",
                "127.0.0.1:5380->5380/tcp",
                "8096->8096/tcp",
                "443/tcp",
            ],
        )


if __name__ == "__main__":
    unittest.main()
