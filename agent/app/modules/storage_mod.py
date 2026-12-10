from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
import hashlib
import mimetypes
import os
import shutil
import subprocess
import time
from pathlib import Path
from typing import Any

import httpx
import psutil

from app.models import ActionResult, CapabilityItem, DriveInfo, FileEntry, FolderBreakdown
from app.modules.base import AgentModule
from app.modules.docker_mod import DockerModule


def _quick_fingerprint(path: Path, chunk_size: int = 65536) -> str | None:
    """Fast 128 KB head+tail SHA-256 fingerprint to verify renamed exact-size duplicates safely."""
    try:
        size = path.stat().st_size
        h = hashlib.sha256()
        with path.open("rb") as f:
            h.update(f.read(chunk_size))
            if size > chunk_size * 2:
                f.seek(size - chunk_size)
                h.update(f.read(chunk_size))
        return h.hexdigest()
    except OSError:
        return None


def _dir_size_fast(path: Path) -> int:
    try:
        res = subprocess.run(
            ["du", "-sbx", str(path)],
            capture_output=True,
            text=True,
            timeout=8,
        )
        if res.returncode == 0 and res.stdout:
            return int(res.stdout.split()[0])
    except Exception:
        pass

    total = 0
    stack = [path]
    while stack:
        current = stack.pop()
        try:
            with os.scandir(current) as it:
                for entry in it:
                    try:
                        if entry.is_symlink():
                            continue
                        if entry.is_file(follow_symlinks=False):
                            total += entry.stat(follow_symlinks=False).st_size
                        elif entry.is_dir(follow_symlinks=False):
                            stack.append(Path(entry.path))
                    except OSError:
                        continue
        except OSError:
            continue
    return total


class StorageModule(AgentModule):
    id = "storage"
    name = "Storage & File Map"
    description = "Drive capacity, folder breakdown, file explorer, and container mounts."

    def _allowed_roots(self) -> list[Path]:
        roots: list[Path] = []
        for raw in self.settings.storage_roots:
            p = Path(raw).resolve()
            if p.exists() and p not in roots:
                roots.append(p)
        if not roots:
            roots.append(Path("/").resolve())
        return roots

    def _is_within_roots(self, target: Path) -> bool:
        resolved = target.resolve()
        for root in self._allowed_roots():
            if resolved == root or root in resolved.parents:
                return True
        return False

    async def capability(self) -> CapabilityItem:
        roots = [str(r) for r in self._allowed_roots()]
        return CapabilityItem(
            id=self.id,
            name=self.name,
            description=self.description,
            enabled=True,
            configured=len(roots) > 0,
            details={"roots": roots},
        )

    def get_drives(self) -> list[DriveInfo]:
        seen_devices: set[str] = set()
        drives: list[DriveInfo] = []
        for part in psutil.disk_partitions(all=False):
            if part.device in seen_devices:
                continue
            try:
                usage = psutil.disk_usage(part.mountpoint)
            except OSError:
                continue
            seen_devices.add(part.device)
            drives.append(
                DriveInfo(
                    path=part.mountpoint,
                    device=part.device,
                    fstype=part.fstype,
                    total_bytes=usage.total,
                    used_bytes=usage.used,
                    free_bytes=usage.free,
                    percent=round(usage.percent, 1),
                )
            )
        return drives

    def get_folder_breakdown(self, docker_mod: DockerModule | None = None) -> list[FolderBreakdown]:
        mount_map: dict[str, list[str]] = {}
        if docker_mod:
            for c in docker_mod.list_containers(include_stats=False):
                for m in c.mounts:
                    src = m.get("source", "")
                    if src:
                        mount_map.setdefault(src, []).append(c.name)

        items: list[FolderBreakdown] = []
        seen: set[str] = set()
        for root in self._allowed_roots():
            if str(root) == "/":
                continue
            try:
                with os.scandir(root) as it:
                    for entry in it:
                        if not entry.is_dir(follow_symlinks=False):
                            continue
                        p = str(Path(entry.path).resolve())
                        if p in seen:
                            continue
                        seen.add(p)
                        matched_containers = sorted(
                            {
                                cname
                                for src, cnames in mount_map.items()
                                if src == p or src.startswith(p + os.sep) or p.startswith(src + os.sep)
                                for cname in cnames
                            }
                        )
                        items.append(
                            FolderBreakdown(
                                name=entry.name,
                                path=p,
                                size_bytes=_dir_size_fast(Path(p)),
                                containers=matched_containers,
                            )
                        )
            except OSError:
                continue
        items.sort(key=lambda x: x.size_bytes, reverse=True)
        return items

    def list_directory(self, path_str: str | None = None) -> dict[str, Any]:
        roots = self._allowed_roots()
        target = Path(path_str).resolve() if path_str else roots[0]
        if not self._is_within_roots(target):
            raise PermissionError(f"Path '{target}' is outside configured storage roots.")
        if not target.exists() or not target.is_dir():
            raise FileNotFoundError(f"Directory '{target}' does not exist.")

        raw_entries: list[tuple[str, str, bool, float, int]] = []
        dir_paths: list[tuple[int, str]] = []
        skip_virtual = {"/proc", "/sys", "/dev", "/run"}
        with os.scandir(target) as it:
            for entry in it:
                try:
                    stat = entry.stat(follow_symlinks=False)
                    is_dir = entry.is_dir(follow_symlinks=False)
                    resolved_str = str(Path(entry.path).resolve())
                    idx = len(raw_entries)
                    if is_dir:
                        raw_entries.append((entry.name, resolved_str, True, stat.st_mtime, 0))
                        if resolved_str not in skip_virtual:
                            dir_paths.append((idx, resolved_str))
                    else:
                        raw_entries.append((entry.name, resolved_str, False, stat.st_mtime, stat.st_size))
                except OSError:
                    continue

        if dir_paths:
            with ThreadPoolExecutor(max_workers=min(8, len(dir_paths))) as pool:
                sizes = list(pool.map(lambda item: _dir_size_fast(Path(item[1])), dir_paths))
            for (idx, _), sz in zip(dir_paths, sizes):
                name, resolved_str, is_dir, mtime, _ = raw_entries[idx]
                raw_entries[idx] = (name, resolved_str, is_dir, mtime, sz)

        entries = [
            FileEntry(
                name=name,
                path=resolved_str,
                is_dir=is_dir,
                size_bytes=size_bytes,
                modified_at=mtime,
            )
            for name, resolved_str, is_dir, mtime, size_bytes in raw_entries
        ]
        entries.sort(key=lambda e: (not e.is_dir, -e.size_bytes, e.name.lower()))
        parent = str(target.parent) if target not in roots and self._is_within_roots(target.parent) else None
        return {
            "path": str(target),
            "parent": parent,
            "roots": [str(r) for r in roots],
            "entries": [e.model_dump() for e in entries],
        }

    def find_duplicates(self, target: Path, target_size: int, max_entries: int = 20_000) -> list[str]:
        duplicates: list[str] = []
        scanned = 0
        target_name = target.name
        for root in self._allowed_roots():
            if str(root) == "/":
                continue
            stack = [root]
            while stack and scanned < max_entries:
                current = stack.pop()
                try:
                    with os.scandir(current) as it:
                        for entry in it:
                            scanned += 1
                            try:
                                if entry.is_symlink():
                                    continue
                                if entry.is_dir(follow_symlinks=False):
                                    stack.append(Path(entry.path))
                                elif entry.is_file(follow_symlinks=False) and entry.name == target_name:
                                    resolved = Path(entry.path).resolve()
                                    if resolved != target and entry.stat(follow_symlinks=False).st_size == target_size:
                                        duplicates.append(str(resolved))
                            except OSError:
                                continue
                            if scanned >= max_entries:
                                break
                except OSError:
                    continue
        return duplicates

    def preview_file(self, path_str: str, max_bytes: int = 262_144) -> dict[str, Any]:
        target = Path(path_str).resolve()
        if not self._is_within_roots(target):
            raise PermissionError(f"Path '{target}' is outside configured storage roots.")
        if not target.exists() or not target.is_file():
            raise FileNotFoundError(f"File '{target}' does not exist.")

        size = target.stat().st_size
        mime, _ = mimetypes.guess_type(target.name)
        mime = mime or "application/octet-stream"

        if mime.startswith("image/"):
            kind = "image"
            content = None
            truncated = False
        elif mime.startswith("video/"):
            kind = "video"
            content = None
            truncated = False
        elif mime.startswith("audio/"):
            kind = "audio"
            content = None
            truncated = False
        else:
            with target.open("rb") as f:
                raw = f.read(max_bytes + 1)
            truncated = len(raw) > max_bytes
            chunk = raw[:max_bytes]
            if b"\x00" in chunk:
                kind = "binary"
                content = None
            else:
                try:
                    content = chunk.decode("utf-8")
                    kind = "text"
                except UnicodeDecodeError:
                    kind = "binary"
                    content = None

        duplicates = self.find_duplicates(target, size)

        return {
            "name": target.name,
            "path": str(target),
            "size_bytes": size,
            "mime_type": mime,
            "kind": kind,
            "content": content,
            "truncated": truncated,
            "duplicates": duplicates,
        }

    def resolve_file_path(self, path_str: str) -> Path:
        target = Path(path_str).resolve()
        if not self._is_within_roots(target):
            raise PermissionError(f"Path '{target}' is outside configured storage roots.")
        if not target.exists() or not target.is_file():
            raise FileNotFoundError(f"File '{target}' does not exist.")
        return target

    def _find_downloads_dir(self, requested: str | None = None) -> Path | None:
        if requested:
            p = Path(requested).resolve()
            if p.exists() and p.is_dir() and self._is_within_roots(p):
                return p
        candidates = [
            Path("/mnt/media/Media/Downloads"),
            Path("/mnt/media/Downloads"),
            Path("/downloads"),
        ]
        for c in candidates:
            if c.exists() and c.is_dir():
                return c.resolve()
        return None

    def scan_downloads_cleanup(self, downloads_path: str | None = None) -> dict[str, Any]:
        dl_dir = self._find_downloads_dir(downloads_path)
        if not dl_dir:
            return {
                "downloads_path": None,
                "safe_items": [],
                "total_reclaimable_bytes": 0,
                "total_matched_bytes": 0,
                "skipped_count": 0,
                "message": "Downloads folder not found.",
            }

        # Index all library files outside Downloads (under parent media root)
        media_root = dl_dir.parent
        by_inode: dict[tuple[int, int], str] = {}
        by_name_size: dict[tuple[str, int], str] = {}
        by_large_size: dict[int, list[str]] = {}
        fp_cache: dict[str, str | None] = {}

        def _get_fp(p_str: str) -> str | None:
            if p_str not in fp_cache:
                fp_cache[p_str] = _quick_fingerprint(Path(p_str))
            return fp_cache[p_str]

        stack = [media_root]
        while stack:
            cur = stack.pop()
            if cur == dl_dir:
                continue
            try:
                with os.scandir(cur) as it:
                    for entry in it:
                        try:
                            if entry.is_symlink():
                                continue
                            p = Path(entry.path).resolve()
                            if p == dl_dir:
                                continue
                            if entry.is_dir(follow_symlinks=False):
                                stack.append(p)
                            elif entry.is_file(follow_symlinks=False):
                                st = entry.stat(follow_symlinks=False)
                                if st.st_size > 0:
                                    p_str = str(p)
                                    by_inode[(st.st_dev, st.st_ino)] = p_str
                                    by_name_size[(entry.name.lower(), st.st_size)] = p_str
                                    if st.st_size >= 10 * 1024 * 1024:
                                        by_large_size.setdefault(st.st_size, []).append(p_str)
                        except OSError:
                            continue
            except OSError:
                continue

        safe_items: list[dict[str, Any]] = []
        unmatched_items: list[dict[str, Any]] = []
        skipped_count = 0
        total_reclaimable = 0
        total_matched = 0

        dl_stack = [dl_dir]
        while dl_stack:
            cur = dl_stack.pop()
            try:
                with os.scandir(cur) as it:
                    for entry in it:
                        try:
                            if entry.is_symlink():
                                continue
                            p = Path(entry.path).resolve()
                            if entry.is_dir(follow_symlinks=False):
                                dl_stack.append(p)
                            elif entry.is_file(follow_symlinks=False):
                                st = entry.stat(follow_symlinks=False)
                                inode_match = by_inode.get((st.st_dev, st.st_ino))
                                copy_match = by_name_size.get((entry.name.lower(), st.st_size))
                                renamed_match = None
                                if not inode_match and not copy_match and st.st_size >= 10 * 1024 * 1024:
                                    candidates = by_large_size.get(st.st_size)
                                    if candidates:
                                        dl_fp = _get_fp(str(p))
                                        if dl_fp:
                                            for cand in candidates:
                                                if _get_fp(cand) == dl_fp:
                                                    renamed_match = cand
                                                    break
                                matched = inode_match or copy_match or renamed_match
                                if matched:
                                    is_hardlink = bool(inode_match)
                                    total_matched += st.st_size
                                    if not is_hardlink:
                                        total_reclaimable += st.st_size
                                    safe_items.append(
                                        {
                                            "name": entry.name,
                                            "path": str(p),
                                            "matched_path": matched,
                                            "size_bytes": st.st_size,
                                            "is_hardlink": is_hardlink,
                                        }
                                    )
                                else:
                                    skipped_count += 1
                                    if st.st_size >= 1024 * 1024 or entry.name.lower().endswith((".!qb", ".part", ".tmp")):
                                        lname = entry.name.lower()
                                        if lname.endswith((".!qb", ".part", ".tmp")):
                                            why = "Incomplete download (still downloading or stalled in qBittorrent)."
                                        elif "sample" in lname:
                                            why = "Sample clip from torrent — not imported into library."
                                        elif lname.endswith((".mkv", ".mp4", ".avi", ".mov", ".m4v", ".flac", ".mp3")):
                                            why = "Not in library yet — either still seeding/waiting, unmatched title, or import blocked in Radarr/Sonarr."
                                        else:
                                            why = "Supporting torrent file — not matched in library."
                                        unmatched_items.append(
                                            {
                                                "name": entry.name,
                                                "path": str(p),
                                                "size_bytes": st.st_size,
                                                "reason": why,
                                            }
                                        )
                        except OSError:
                            continue
            except OSError:
                continue

        safe_items.sort(key=lambda x: x["size_bytes"], reverse=True)
        unmatched_items.sort(key=lambda x: x["size_bytes"], reverse=True)
        return {
            "downloads_path": str(dl_dir),
            "safe_items": safe_items,
            "unmatched_items": unmatched_items[:100],
            "total_reclaimable_bytes": total_reclaimable,
            "total_matched_bytes": total_matched,
            "skipped_count": skipped_count,
        }

    def scan_duplicate_files(self, scan_path: str | None = None, max_files: int = 35_000) -> dict[str, Any]:
        if scan_path:
            roots = [self.resolve_file_path(scan_path)]
        else:
            all_roots = self._allowed_roots()
            non_root = [r for r in all_roots if str(r) != "/"]
            roots = non_root or all_roots
        root_label = str(roots[0]) if roots else ""
        _skip_sys_dirs = {"proc", "sys", "dev", "run", "usr", "lib", "lib64", "bin", "sbin", "etc", "boot", "var", "snap", "tmp"}

        by_size: dict[int, list[tuple[Path, int, tuple[int, int]]]] = {}
        junk_files: list[dict[str, Any]] = []
        scanned = 0

        for root in roots:
            if not root.exists():
                continue
            stack = [root]
            while stack and scanned < max_files:
                cur = stack.pop()
                try:
                    with os.scandir(cur) as it:
                        for entry in it:
                            if scanned >= max_files:
                                break
                            try:
                                if entry.is_symlink():
                                    continue
                                p = Path(entry.path).resolve()
                                if entry.is_dir(follow_symlinks=False):
                                    if entry.name.startswith(".") or (str(cur) == "/" and entry.name in _skip_sys_dirs):
                                        continue
                                    stack.append(p)
                                elif entry.is_file(follow_symlinks=False):
                                    scanned += 1
                                    st = entry.stat(follow_symlinks=False)
                                    lname = entry.name.lower()
                                    if lname.endswith((".!qb", ".part", ".tmp")) or (
                                        "sample" in lname and lname.endswith((".mkv", ".mp4", ".avi")) and st.st_size < 150 * 1024 * 1024
                                    ):
                                        junk_files.append(
                                            {
                                                "path": str(p),
                                                "name": entry.name,
                                                "folder": str(p.parent),
                                                "size_bytes": st.st_size,
                                                "recommended_keep": False,
                                            }
                                        )
                                    if st.st_size >= 1 * 1024 * 1024:
                                        by_size.setdefault(st.st_size, []).append((p, st.st_size, (st.st_dev, st.st_ino)))
                            except OSError:
                                continue
                except OSError:
                    continue

        groups: list[dict[str, Any]] = []
        total_reclaimable = 0

        for size_bytes, entries in by_size.items():
            if len(entries) < 2:
                continue
            # Only group true duplicates (distinct inodes) — hardlinks share 0 extra bytes
            unique_inodes = {ino for _, _, ino in entries}
            if len(unique_inodes) < 2:
                continue
            fp_buckets: dict[str, list[Path]] = {}
            seen_inodes: set[tuple[int, int]] = set()
            for p, _, ino in entries:
                if ino in seen_inodes:
                    continue
                seen_inodes.add(ino)
                fp = _quick_fingerprint(p)
                if fp:
                    fp_buckets.setdefault(fp, []).append(p)
            for fp, paths in fp_buckets.items():
                if len(paths) < 2:
                    continue
                # Prefer keeping library copy over Downloads copy, or shortest clean path
                paths_sorted = sorted(
                    paths,
                    key=lambda x: (1 if "download" in str(x).lower() else 0, len(str(x))),
                )
                reclaim = size_bytes * (len(paths_sorted) - 1)
                total_reclaimable += reclaim
                groups.append(
                    {
                        "id": f"dup-{fp[:12]}",
                        "title": paths_sorted[0].name,
                        "kind": "exact_duplicate",
                        "reclaimable_bytes": reclaim,
                        "files": [
                            {
                                "path": str(p),
                                "name": p.name,
                                "folder": str(p.parent),
                                "size_bytes": size_bytes,
                                "recommended_keep": idx == 0,
                            }
                            for idx, p in enumerate(paths_sorted)
                        ],
                    }
                )

        if junk_files:
            junk_bytes = sum(j["size_bytes"] for j in junk_files)
            total_reclaimable += junk_bytes
            groups.append(
                {
                    "id": "junk-samples",
                    "title": f"Sample & Incomplete Files ({len(junk_files)})",
                    "kind": "sample_junk",
                    "reclaimable_bytes": junk_bytes,
                    "files": junk_files[:100],
                }
            )

        groups.sort(key=lambda g: g["reclaimable_bytes"], reverse=True)
        return {
            "scan_root": root_label,
            "scanned_files": scanned,
            "groups": groups,
            "duplicate_count": sum(max(0, len(g["files"]) - (0 if g["kind"] == "sample_junk" else 1)) for g in groups),
            "total_reclaimable_bytes": total_reclaimable,
        }

    def execute_downloads_cleanup(self, downloads_path: str | None = None) -> dict[str, Any]:
        scan = self.scan_downloads_cleanup(downloads_path)
        dl_root_str = scan.get("downloads_path")
        if not dl_root_str:
            return {"deleted_count": 0, "freed_bytes": 0, "errors": 0}
        dl_root = Path(dl_root_str).resolve()
        deleted_count = 0
        freed_bytes = 0
        errors = 0

        resolved_targets = [Path(item["path"]).resolve() for item in scan["safe_items"]]
        self._release_qbit_torrents_for_paths(resolved_targets)

        had_fuse_hidden = False
        for item, p in zip(scan["safe_items"], resolved_targets):
            try:
                if p.name.startswith(".fuse_hidden"):
                    had_fuse_hidden = True
                    continue
                if dl_root in p.parents and p.exists() and p.is_file():
                    p.unlink()
                    deleted_count += 1
                    if not item["is_hardlink"]:
                        freed_bytes += int(item["size_bytes"])
            except OSError:
                errors += 1

        # Check if any .fuse_hidden* files remain in Downloads (held open by qBittorrent)
        if not had_fuse_hidden:
            for dirpath, _dirnames, filenames in os.walk(dl_root):
                if any(fn.startswith(".fuse_hidden") for fn in filenames):
                    had_fuse_hidden = True
                    break

        # If .fuse_hidden* files are held open, restart qbittorrent to release dead file handles
        if had_fuse_hidden:
            try:
                import docker
                sock = self.settings.docker_socket
                base_url = sock if sock.startswith(("unix://", "tcp://")) else f"unix://{sock}"
                dclient = docker.DockerClient(base_url=base_url, timeout=10)
                try:
                    qb = dclient.containers.get("qbittorrent")
                    qb.restart(timeout=15)
                    time.sleep(1.0)
                finally:
                    dclient.close()
            except Exception:
                pass

        # Prune empty subdirectories inside Downloads
        for dirpath, dirnames, filenames in os.walk(dl_root, topdown=False):
            dp = Path(dirpath).resolve()
            if dp == dl_root:
                continue
            try:
                if not any(dp.iterdir()):
                    dp.rmdir()
            except OSError:
                pass

        return {
            "deleted_count": deleted_count,
            "freed_bytes": freed_bytes,
            "errors": errors,
            "released_fuse_handles": had_fuse_hidden,
        }

    def _release_qbit_torrents_for_paths(self, targets: list[Path]) -> int:
        """Batch-remove matching torrents from qBittorrent (without deleting files) so NTFS-3G releases .fuse_hidden handles."""
        if not self.settings.qbittorrent_url or not targets:
            return 0
        base = self.settings.qbittorrent_url.rstrip("/")
        target_names = {t.name.lower() for t in targets if t.name}
        target_strs = [str(t).lower() for t in targets]
        removed = 0
        try:
            with httpx.Client(timeout=6.0) as client:
                if self.settings.qbittorrent_username and self.settings.qbittorrent_password:
                    client.post(
                        f"{base}/api/v2/auth/login",
                        data={
                            "username": self.settings.qbittorrent_username,
                            "password": self.settings.qbittorrent_password,
                        },
                    )
                r = client.get(f"{base}/api/v2/torrents/info")
                if r.status_code != 200:
                    return 0
                hashes: list[str] = []
                for t in r.json():
                    content_path = str(t.get("content_path") or "").lower()
                    t_name = str(t.get("name") or "").lower()
                    c_leaf = Path(content_path).name if content_path else ""
                    matched = (
                        (t_name and t_name in target_names)
                        or (c_leaf and c_leaf in target_names)
                        or any(
                            (tn in content_path) or (t_name and t_name in ts)
                            for tn, ts in zip(target_names, target_strs)
                        )
                    )
                    if matched:
                        h = t.get("hash")
                        if h:
                            hashes.append(h)
                if hashes:
                    dr = client.post(
                        f"{base}/api/v2/torrents/delete",
                        data={"hashes": "|".join(set(hashes)), "deleteFiles": "false"},
                    )
                    if dr.status_code == 200:
                        removed = len(set(hashes))
                        time.sleep(0.5)
        except Exception:
            pass
        return removed

    def _release_qbit_torrents_for_path(self, target: Path) -> int:
        return self._release_qbit_torrents_for_paths([target])

    def delete_entry(self, path_str: str) -> str:
        roots = self._allowed_roots()
        target = Path(path_str).resolve()
        if not self._is_within_roots(target):
            raise PermissionError(f"Path '{target}' is outside configured storage roots.")
        if target in roots or str(target) == "/":
            raise PermissionError("Cannot delete a configured storage root directory.")
        if not target.exists():
            raise FileNotFoundError(f"Path '{target}' does not exist.")

        if "downloads" in str(target).lower():
            self._release_qbit_torrents_for_path(target)

        if target.is_dir() and not target.is_symlink():
            try:
                shutil.rmtree(target)
            except OSError as exc:
                if exc.errno == 39:
                    # Check if only .fuse_hidden* files remain (open handle by another process)
                    leftover = [p.name for p in target.iterdir()]
                    if any(name.startswith(".fuse_hidden") for name in leftover):
                        raise OSError(
                            f"Files inside '{target.name}' were removed, but another app (qBittorrent/Jellyfin) still holds an open file handle. Pause/stop it and retry."
                        ) from exc
                raise
        else:
            target.unlink()
        return str(target)

    def create_directory(self, parent_path: str, name: str) -> str:
        clean_name = name.strip()
        if not clean_name or clean_name in (".", "..") or "/" in clean_name or "\\" in clean_name:
            raise ValueError("Invalid folder name.")
        parent = Path(parent_path).resolve()
        if not self._is_within_roots(parent) or not parent.is_dir():
            raise PermissionError("Parent directory is outside allowed storage roots.")
        target = (parent / clean_name).resolve()
        if not self._is_within_roots(target):
            raise PermissionError("Target path is outside allowed storage roots.")
        if target.exists():
            raise FileExistsError(f"'{clean_name}' already exists.")
        target.mkdir(parents=False, exist_ok=False)
        return str(target)

    def rename_entry(self, path_str: str, new_name: str) -> str:
        clean_name = new_name.strip()
        if not clean_name or clean_name in (".", "..") or "/" in clean_name or "\\" in clean_name:
            raise ValueError("Invalid new name.")
        target = Path(path_str).resolve()
        if not self._is_within_roots(target):
            raise PermissionError("Path is outside allowed storage roots.")
        roots = [r.resolve() for r in self._allowed_roots()]
        if target in roots:
            raise PermissionError("Refusing to rename a top-level storage root.")
        if not target.exists():
            raise FileNotFoundError(f"Path not found: {path_str}")
        dest = (target.parent / clean_name).resolve()
        if not self._is_within_roots(dest):
            raise PermissionError("Destination path is outside allowed storage roots.")
        if dest.exists():
            raise FileExistsError(f"'{clean_name}' already exists.")
        target.rename(dest)
        return str(dest)

    async def perform_action(self, action: str, payload: dict[str, Any]) -> ActionResult:
        if action == "list":
            data = self.list_directory(payload.get("path"))
            return ActionResult(
                ok=True,
                module=self.id,
                action=action,
                message=f"Listed {len(data['entries'])} items in {data['path']}",
                data=data,
            )
        if action == "delete_files":
            raw_paths = payload.get("paths") or []
            if not isinstance(raw_paths, list) or not raw_paths:
                return ActionResult(ok=False, module=self.id, action=action, message="No files selected to delete.")
            deleted = 0
            freed = 0
            resolved_targets: list[Path] = []
            for rp in raw_paths:
                try:
                    resolved_targets.append(self.resolve_file_path(str(rp)))
                except Exception:
                    continue
            self._release_qbit_torrents_for_paths(resolved_targets)
            for t in resolved_targets:
                try:
                    if t.is_file():
                        sz = t.stat(follow_symlinks=False).st_size
                        t.unlink()
                        deleted += 1
                        freed += sz
                except OSError:
                    continue
            return ActionResult(
                ok=deleted > 0,
                module=self.id,
                action=action,
                message=f"Deleted {deleted} file(s), freed {round(freed / (1024**2), 1)} MB.",
                data={"deleted_count": deleted, "freed_bytes": freed},
            )
        if action == "mkdir":
            parent_path = str(payload.get("parent_path") or payload.get("path") or "")
            name = str(payload.get("name") or "")
            if not parent_path or not name:
                return ActionResult(ok=False, module=self.id, action=action, message="Missing parent_path or folder name.")
            try:
                created = self.create_directory(parent_path, name)
                return ActionResult(
                    ok=True,
                    module=self.id,
                    action=action,
                    message=f"Created folder '{Path(created).name}'.",
                    data={"path": created},
                )
            except (ValueError, PermissionError, FileExistsError, OSError) as exc:
                return ActionResult(ok=False, module=self.id, action=action, message=str(exc))
        if action == "rename":
            target_path = str(payload.get("path") or "")
            new_name = str(payload.get("new_name") or "")
            if not target_path or not new_name:
                return ActionResult(ok=False, module=self.id, action=action, message="Missing path or new_name.")
            try:
                renamed = self.rename_entry(target_path, new_name)
                return ActionResult(
                    ok=True,
                    module=self.id,
                    action=action,
                    message=f"Renamed to '{Path(renamed).name}'.",
                    data={"path": renamed},
                )
            except (ValueError, PermissionError, FileNotFoundError, FileExistsError, OSError) as exc:
                return ActionResult(ok=False, module=self.id, action=action, message=str(exc))
        if action == "delete":
            target_path = payload.get("path")
            if not target_path:
                return ActionResult(
                    ok=False,
                    module=self.id,
                    action=action,
                    message="Missing path in payload.",
                )
            try:
                deleted = self.delete_entry(str(target_path))
                return ActionResult(
                    ok=True,
                    module=self.id,
                    action=action,
                    message=f"Deleted '{Path(deleted).name}'.",
                    data={"path": deleted},
                )
            except PermissionError as exc:
                return ActionResult(ok=False, module=self.id, action=action, message=str(exc))
            except FileNotFoundError as exc:
                return ActionResult(ok=False, module=self.id, action=action, message=str(exc))
            except OSError as exc:
                return ActionResult(
                    ok=False,
                    module=self.id,
                    action=action,
                    message=f"Delete failed: {exc}",
                )
        if action == "cleanup_downloads":
            res = self.execute_downloads_cleanup(payload.get("path"))
            freed_gb = round(res["freed_bytes"] / (1024 ** 3), 2)
            return ActionResult(
                ok=res["errors"] == 0,
                module=self.id,
                action=action,
                message=f"Cleaned {res['deleted_count']} duplicate file(s) from Downloads ({freed_gb} GB freed).",
                data=res,
            )
        return ActionResult(
            ok=False,
            module=self.id,
            action=action,
            message=f"Unsupported storage action: {action}",
        )
