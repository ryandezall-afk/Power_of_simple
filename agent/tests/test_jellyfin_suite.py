from __future__ import annotations

import json
import sys
import unittest
from pathlib import Path
from unittest.mock import patch

import httpx

AGENT_ROOT = Path(__file__).resolve().parent.parent
if str(AGENT_ROOT) not in sys.path:
    sys.path.insert(0, str(AGENT_ROOT))

from app.modules import tool_suite  # noqa: E402


class TestJellyfinSuite(unittest.IsolatedAsyncioTestCase):
    def _patch_client(self, handler):
        transport = httpx.MockTransport(handler)
        real_async_client = httpx.AsyncClient

        def _factory(*args, **kwargs):
            kwargs["transport"] = transport
            return real_async_client(*args, **kwargs)

        return patch.object(tool_suite.httpx, "AsyncClient", side_effect=_factory)

    async def test_jellyfin_settings_exposes_libraries_plugins_catalog_and_repos(self) -> None:
        def handler(request: httpx.Request) -> httpx.Response:
            path = request.url.path
            if path == "/System/Configuration":
                return httpx.Response(200, json={"ServerName": "HomeJF", "UICulture": "en-US"})
            if path == "/System/Configuration/Encoding":
                return httpx.Response(200, json={"HardwareAccelerationType": "none"})
            if path == "/Library/VirtualFolders":
                return httpx.Response(
                    200,
                    json=[
                        {
                            "ItemId": "lib-1",
                            "Name": "Audiobooks",
                            "CollectionType": "books",
                            "Locations": ["/media/audiobooks"],
                        }
                    ],
                )
            if path == "/Users":
                return httpx.Response(200, json=[])
            if path == "/Plugins":
                return httpx.Response(
                    200,
                    json=[
                        {
                            "Id": "2c6a0219-1111-2222-3333-444444444444",
                            "Name": "Bookshelf",
                            "Version": "11.0.0.0",
                            "Status": "Active",
                        }
                    ],
                )
            if path == "/Packages":
                return httpx.Response(
                    200,
                    json=[
                        {
                            "name": "AniList",
                            "guid": "aaaa1111-2222-3333-4444-555555555555",
                            "category": "Metadata",
                            "owner": "jellyfin",
                            "overview": "AniList metadata provider",
                            "versions": [{"version": "10.0.0.0", "repositoryUrl": "https://repo.example/manifest.json"}],
                        },
                        {
                            "name": "Bookshelf",
                            "guid": "2c6a0219-1111-2222-3333-444444444444",
                            "category": "Metadata",
                            "owner": "jellyfin",
                            "overview": "Books metadata provider",
                            "versions": [{"version": "11.0.0.0"}],
                        },
                    ],
                )
            if path == "/Repositories":
                return httpx.Response(
                    200,
                    json=[
                        {
                            "Name": "Jellyfin Official",
                            "Url": "https://repo.jellyfin.org/files/plugin/manifest.json",
                            "Enabled": True,
                        }
                    ],
                )
            return httpx.Response(404)

        with self._patch_client(handler):
            res = await tool_suite._jellyfin_settings("http://jellyfin:8096", "secret-key")

        sections = {s["id"]: s for s in res["sections"]}
        self.assertIn("jf_libraries", sections)
        self.assertTrue(sections["jf_libraries"]["canCreate"])
        self.assertTrue(sections["jf_libraries"]["canDelete"])
        self.assertEqual(len(sections["jf_libraries"]["items"]), 1)

        self.assertIn("jf_plugins", sections)
        self.assertTrue(sections["jf_plugins"]["canCreate"])
        self.assertTrue(sections["jf_plugins"]["canDelete"])
        self.assertTrue(sections["jf_plugins"]["canToggle"])
        templates = sections["jf_plugins"]["createTemplates"]
        self.assertEqual([t["title"] for t in templates], ["AniList", "Bookshelf"])
        self.assertIn("Installed", templates[1]["subtitle"])

        self.assertIn("jf_plugin_repos", sections)
        self.assertTrue(sections["jf_plugin_repos"]["canCreate"])
        self.assertTrue(sections["jf_plugin_repos"]["canDelete"])
        self.assertTrue(sections["jf_plugin_repos"]["canToggle"])

    async def test_create_update_delete_jellyfin_library(self) -> None:
        calls: list[tuple[str, str, str, dict | None]] = []

        def handler(request: httpx.Request) -> httpx.Response:
            body = json.loads(request.content.decode()) if request.content else None
            calls.append((request.method, request.url.path, request.url.query.decode(), body))
            if request.method == "GET" and request.url.path == "/Library/VirtualFolders":
                return httpx.Response(
                    200,
                    json=[
                        {
                            "ItemId": "lib-manga",
                            "Name": "Manga",
                            "CollectionType": "books",
                            "Locations": ["/media/manga"],
                        }
                    ],
                )
            return httpx.Response(204)

        with self._patch_client(handler):
            create_res = await tool_suite._jellyfin_mutate_item(
                "http://jellyfin:8096",
                "secret-key",
                "jf_libraries",
                "create",
                None,
                {
                    "name": "Manga",
                    "collectionType": "books",
                    "paths": "/media/manga, /media/comics",
                    "refreshLibrary": True,
                },
            )
            self.assertTrue(create_res["ok"], create_res["message"])

            update_res = await tool_suite._jellyfin_mutate_item(
                "http://jellyfin:8096",
                "secret-key",
                "jf_libraries",
                "update",
                "lib-manga",
                {
                    "name": "Manga & Comics",
                    "paths": "/media/manga, /media/comics",
                    "refreshLibrary": True,
                },
            )
            self.assertTrue(update_res["ok"], update_res["message"])

            del_res = await tool_suite._jellyfin_mutate_item(
                "http://jellyfin:8096",
                "secret-key",
                "jf_libraries",
                "delete",
                "lib-manga",
                {},
            )
            self.assertTrue(del_res["ok"], del_res["message"])

        # Verify POST /Library/VirtualFolders included both paths and collectionType=books
        post_create = calls[0]
        self.assertEqual(post_create[0], "POST")
        self.assertEqual(post_create[1], "/Library/VirtualFolders")
        self.assertIn("collectionType=books", post_create[2])
        self.assertIn("paths=%2Fmedia%2Fmanga", post_create[2])
        self.assertIn("paths=%2Fmedia%2Fcomics", post_create[2])
        self.assertEqual(
            post_create[3],
            {"LibraryOptions": {"PathInfos": [{"Path": "/media/manga"}, {"Path": "/media/comics"}]}},
        )

        # Verify rename + add path happened
        methods_paths = [(m, p) for m, p, _, _ in calls]
        self.assertIn(("POST", "/Library/VirtualFolders/Name"), methods_paths)
        self.assertIn(("POST", "/Library/VirtualFolders/Paths"), methods_paths)
        self.assertIn(("DELETE", "/Library/VirtualFolders"), methods_paths)

    async def test_install_toggle_uninstall_jellyfin_plugin(self) -> None:
        calls: list[tuple[str, str, str]] = []

        def handler(request: httpx.Request) -> httpx.Response:
            calls.append((request.method, request.url.path, request.url.query.decode()))
            if request.method == "GET" and request.url.path == "/Plugins":
                return httpx.Response(
                    200,
                    json=[
                        {
                            "Id": "plug-123",
                            "Name": "Bookshelf",
                            "Version": "11.0.0.0",
                            "Status": "Active",
                        }
                    ],
                )
            return httpx.Response(204)

        with self._patch_client(handler):
            inst_res = await tool_suite._jellyfin_mutate_item(
                "http://jellyfin:8096",
                "secret-key",
                "jf_plugins",
                "create",
                None,
                {
                    "name": "Bookshelf",
                    "version": "latest",
                    "assemblyGuid": "plug-123",
                    "__base__": {"name": "Bookshelf", "assemblyGuid": "plug-123"},
                },
            )
            self.assertTrue(inst_res["ok"], inst_res["message"])
            self.assertIn("Restart Jellyfin", inst_res["message"])

            dis_res = await tool_suite._jellyfin_mutate_item(
                "http://jellyfin:8096",
                "secret-key",
                "jf_plugins",
                "update",
                "plug-123",
                {"enabled": False},
            )
            self.assertTrue(dis_res["ok"], dis_res["message"])

            uninst_res = await tool_suite._jellyfin_mutate_item(
                "http://jellyfin:8096",
                "secret-key",
                "jf_plugins",
                "delete",
                "plug-123",
                {},
            )
            self.assertTrue(uninst_res["ok"], uninst_res["message"])

        self.assertEqual(calls[0][0], "POST")
        self.assertEqual(calls[0][1], "/Packages/Installed/Bookshelf")
        self.assertIn("assemblyGuid=plug-123", calls[0][2])
        self.assertNotIn("version=latest", calls[0][2])
        self.assertIn(("POST", "/Plugins/plug-123/11.0.0.0/Disable", ""), calls)
        self.assertIn(("DELETE", "/Plugins/plug-123/11.0.0.0", ""), calls)

    async def test_manage_jellyfin_plugin_repositories(self) -> None:
        stored_repos = [
            {
                "Name": "Jellyfin Official",
                "Url": "https://repo.jellyfin.org/files/plugin/manifest.json",
                "Enabled": True,
            }
        ]

        def handler(request: httpx.Request) -> httpx.Response:
            nonlocal stored_repos
            if request.method == "GET" and request.url.path == "/Repositories":
                return httpx.Response(200, json=stored_repos)
            if request.method == "POST" and request.url.path == "/Repositories":
                stored_repos = json.loads(request.content.decode())
                return httpx.Response(204)
            return httpx.Response(404)

        with self._patch_client(handler):
            add_res = await tool_suite._jellyfin_mutate_item(
                "http://jellyfin:8096",
                "secret-key",
                "jf_plugin_repos",
                "create",
                None,
                {"Name": "Custom Repo", "Url": "https://example.com/manifest.json", "Enabled": True},
            )
            self.assertTrue(add_res["ok"], add_res["message"])
            self.assertEqual(len(stored_repos), 2)

            repo_id = tool_suite._jf_repo_id(stored_repos[1])
            tog_res = await tool_suite._jellyfin_mutate_item(
                "http://jellyfin:8096",
                "secret-key",
                "jf_plugin_repos",
                "update",
                repo_id,
                {"Enabled": False},
            )
            self.assertTrue(tog_res["ok"], tog_res["message"])
            self.assertFalse(stored_repos[1]["Enabled"])

            del_res = await tool_suite._jellyfin_mutate_item(
                "http://jellyfin:8096",
                "secret-key",
                "jf_plugin_repos",
                "delete",
                repo_id,
                {},
            )
            self.assertTrue(del_res["ok"], del_res["message"])
            self.assertEqual(len(stored_repos), 1)


if __name__ == "__main__":
    unittest.main()
