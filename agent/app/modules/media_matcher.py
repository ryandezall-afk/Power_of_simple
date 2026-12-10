from __future__ import annotations

import hashlib
import os
import re
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import httpx

VIDEO_AUDIO_EXTS: frozenset[str] = frozenset({
    ".mkv", ".mp4", ".avi", ".mov", ".m4v", ".wmv", ".ts", ".m2ts", ".iso",
    ".flac", ".mp3", ".m4a", ".opus", ".ogg",
})

_BRACKET_TAG_RE = re.compile(r"\[[^\]]*\]")
_PAREN_QUALITY_RE = re.compile(
    r"\((?:[^)]*(?:1080p|2160p|720p|480p|4k|uhd|hdr|hevc|x264|x265|bluray|web|bdrip|dvd|aac|flac|10bit|dual)[^)]*)\)",
    re.IGNORECASE,
)
_QUALITY_TOKENS_RE = re.compile(
    r"\b(?:"
    r"2160p|1080p|1080i|720p|576p|480p|4k|uhd|fhd|hd|sd|"
    r"bluray|blu-ray|bdrip|brrip|web-dl|webdl|webrip|web|hdtv|dvdrip|remux|hdrip|cam|ts|"
    r"x264|x265|h\.?264|h\.?265|hevc|avc|av1|xvid|divx|"
    r"10bit|8bit|10-bit|8-bit|hdr10plus|hdr10|hdr|dovi|dv|dolby|vision|"
    r"atmos|truehd|dts-hd|dtshd|dts|aac|ac3|eac3|ddp5\.?1|ddp|dd5\.?1|flac|mp3|opus|"
    r"repack|proper|extended|unrated|theatrical|imax|multi|dual[\s._-]?audio|eng|jap|jpn|sub|dub|"
    r"v\d+|batch|complete"
    r")\b",
    re.IGNORECASE,
)
_RELEASE_GROUP_SUFFIX_RE = re.compile(r"-[a-z0-9]{2,12}$", re.IGNORECASE)
_NON_ALNUM_RE = re.compile(r"[^a-z0-9]+")
_SEASON_EP_RE = re.compile(r"(?:^|[\s._-])s(\d{1,2})[\s._-]*e(\d{1,3})(?:$|[\s._-])", re.IGNORECASE)
_ALT_SEASON_EP_RE = re.compile(r"(?:^|[\s._-])(\d{1,2})x(\d{1,3})(?:$|[\s._-])", re.IGNORECASE)
_ANIME_EP_RE = re.compile(r"(?:^|[\s._-])(?:e|ep|episode)?[\s._-]*(\d{2,3})(?:v\d)?(?:$|[\s._\-\[])", re.IGNORECASE)
_YEAR_RE = re.compile(r"\b(19\d{2}|20\d{2})\b")

# Simple in-memory cache for AniList lookups within a process
_ANILIST_CACHE: dict[str, list[str]] = {}


def quick_fingerprint(path: Path, chunk_size: int = 65536) -> str | None:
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


def normalize_simple(text: str) -> str:
    return _NON_ALNUM_RE.sub(" ", text.lower()).strip()


def normalize_media_title(text: str) -> str:
    """Strip release tags, quality/codec tokens, and punctuation for media title comparison."""
    s = Path(text).stem if "." in text and len(text.rsplit(".", 1)[-1]) <= 4 else text
    s = _BRACKET_TAG_RE.sub(" ", s)
    s = _PAREN_QUALITY_RE.sub(" ", s)
    s = _RELEASE_GROUP_SUFFIX_RE.sub("", s)
    s = s.replace(".", " ").replace("_", " ")
    s = _QUALITY_TOKENS_RE.sub(" ", s)
    return _NON_ALNUM_RE.sub(" ", s.lower()).strip()


def close_match_key(filename: str) -> str:
    """Build a normalized key for detecting similar media files (e.g., different video qualities)."""
    p = Path(filename)
    s = p.stem
    s = _BRACKET_TAG_RE.sub(" ", s)
    s = _PAREN_QUALITY_RE.sub(" ", s)
    s = _RELEASE_GROUP_SUFFIX_RE.sub("", s)
    s = s.replace(".", " ").replace("_", " ").replace("-", " ")
    s = _QUALITY_TOKENS_RE.sub(" ", s)
    return _NON_ALNUM_RE.sub(" ", s.lower()).strip()


def extract_quality_label(filename: str) -> str:
    """Extract resolution/codec/source tags from a filename for manual review display."""
    matches = _QUALITY_TOKENS_RE.findall(filename.replace(".", " ").replace("_", " "))
    seen: list[str] = []
    for m in matches:
        up = m.upper()
        if up not in seen:
            seen.append(up)
    return " · ".join(seen[:4]) if seen else Path(filename).suffix.lstrip(".").upper() or "Unknown"


def extract_episode_info(text: str) -> tuple[int | None, int | None]:
    """Extract (season, episode) from release or filename."""
    cleaned = _BRACKET_TAG_RE.sub(" ", text)
    m = _SEASON_EP_RE.search(cleaned)
    if m:
        return int(m.group(1)), int(m.group(2))
    m = _ALT_SEASON_EP_RE.search(cleaned)
    if m:
        return int(m.group(1)), int(m.group(2))
    # For anime filenames like "[SubGroup] Frieren - 14 [1080p].mkv", avoid matching years or resolutions
    stripped = _QUALITY_TOKENS_RE.sub(" ", cleaned)
    stripped = _YEAR_RE.sub(" ", stripped)
    m = _ANIME_EP_RE.search(stripped)
    if m:
        ep = int(m.group(1))
        if 1 <= ep <= 999:
            return None, ep
    return None, None


def extract_year(text: str) -> int | None:
    m = _YEAR_RE.search(text)
    return int(m.group(1)) if m else None


def _strip_episode_suffix(norm_title: str) -> str:
    """Remove trailing season/episode tokens from a normalized title to get the series title."""
    cleaned = re.sub(r"\bs\d{1,2}\s*e\d{1,3}\b.*$", "", norm_title).strip()
    cleaned = re.sub(r"\b\d{1,2}x\d{1,3}\b.*$", "", cleaned).strip()
    return cleaned or norm_title


@dataclass
class LibraryFile:
    path: str
    name: str
    size_bytes: int
    norm_stem: str
    norm_parent: str
    season_ep: tuple[int | None, int | None]
    category_hint: str


@dataclass
class LibraryMatch:
    matched_path: str
    match_kind: str  # exact_hardlink | exact_file | normalized_title | alternate_title
    detail: str
    is_hardlink: bool = False


class LibraryIndex:
    """Unified media library index supporting exact file, normalized title, and anime/alternate title matching."""

    def __init__(self) -> None:
        self.by_inode: dict[tuple[int, int], str] = {}
        self.by_name_size: dict[tuple[str, int], str] = {}
        self.by_large_size: dict[int, list[str]] = {}
        self.by_norm_title: dict[str, list[LibraryFile]] = {}
        self.all_files: list[LibraryFile] = []
        self.alt_title_map: dict[str, tuple[str, list[LibraryFile]]] = {}
        self.sonarr_series_by_id: dict[int, dict[str, Any]] = {}
        self.sonarr_title_map: dict[str, dict[str, Any]] = {}
        self.sonarr_episode_files: dict[tuple[int, int, int], str] = {}
        self.sonarr_loaded_series: set[int] = set()
        self.radarr_title_map: dict[str, list[dict[str, Any]]] = {}
        self._fp_cache: dict[str, str | None] = {}

    def _get_fp(self, path_str: str) -> str | None:
        if path_str not in self._fp_cache:
            self._fp_cache[path_str] = quick_fingerprint(Path(path_str))
        return self._fp_cache[path_str]

    def _infer_category(self, path_str: str) -> str:
        low = path_str.lower()
        if "/anime" in low or "\\anime" in low:
            return "anime"
        if "/movies" in low or "\\movies" in low:
            return "movies"
        if "/tv" in low or "\\tv" in low:
            return "tv"
        if "/music" in low or "\\music" in low:
            return "music"
        return "other"

    def scan_roots(
        self,
        media_dirs: list[str] | None = None,
        extra_roots: list[str] | None = None,
        exclude_dirs: list[Path] | None = None,
    ) -> None:
        roots: list[Path] = []
        seen_roots: set[Path] = set()
        for raw in list(media_dirs or []) + list(extra_roots or []):
            p = Path(raw)
            if p.exists() and p.is_dir():
                rp = p.resolve()
                if rp not in seen_roots:
                    seen_roots.add(rp)
                    roots.append(rp)

        excluded = {d.resolve() for d in (exclude_dirs or [])}
        for root in roots:
            stack = [root]
            while stack:
                cur = stack.pop()
                if cur in excluded:
                    continue
                try:
                    with os.scandir(cur) as it:
                        for entry in it:
                            try:
                                if entry.is_symlink():
                                    continue
                                p = Path(entry.path).resolve()
                                if p in excluded:
                                    continue
                                if entry.is_dir(follow_symlinks=False):
                                    if not entry.name.startswith("."):
                                        stack.append(p)
                                elif entry.is_file(follow_symlinks=False):
                                    st = entry.stat(follow_symlinks=False)
                                    if st.st_size <= 0:
                                        continue
                                    p_str = str(p)
                                    self.by_inode[(st.st_dev, st.st_ino)] = p_str
                                    self.by_name_size[(entry.name.lower(), st.st_size)] = p_str
                                    if st.st_size >= 10 * 1024 * 1024:
                                        self.by_large_size.setdefault(st.st_size, []).append(p_str)

                                    if p.suffix.lower() in VIDEO_AUDIO_EXTS or st.st_size >= 25 * 1024 * 1024:
                                        norm_stem = normalize_media_title(entry.name)
                                        norm_parent = normalize_media_title(p.parent.name)
                                        lf = LibraryFile(
                                            path=p_str,
                                            name=entry.name,
                                            size_bytes=st.st_size,
                                            norm_stem=norm_stem,
                                            norm_parent=norm_parent,
                                            season_ep=extract_episode_info(entry.name),
                                            category_hint=self._infer_category(p_str),
                                        )
                                        self.all_files.append(lf)
                                        for key in {norm_stem, norm_parent, _strip_episode_suffix(norm_stem)}:
                                            if len(key) >= 3:
                                                self.by_norm_title.setdefault(key, []).append(lf)
                            except OSError:
                                continue
                except OSError:
                    continue

    def ingest_sonarr_series(self, series_list: list[dict[str, Any]]) -> None:
        for s in series_list:
            primary = str(s.get("title") or "").strip()
            s_path = str(s.get("path") or "").strip()
            sid = s.get("id")
            if not primary:
                continue
            if sid is not None:
                self.sonarr_series_by_id[int(sid)] = s
            all_titles = [primary]
            for alt in s.get("alternateTitles") or []:
                if isinstance(alt, dict) and alt.get("title"):
                    all_titles.append(str(alt["title"]).strip())
            if s.get("sortTitle"):
                all_titles.append(str(s["sortTitle"]).strip())
            for t in all_titles:
                nt = normalize_media_title(t)
                if len(nt) >= 3:
                    self.sonarr_title_map.setdefault(nt, s)

            matched_files = [
                lf for lf in self.all_files
                if (s_path and lf.path.startswith(s_path))
                or normalize_media_title(primary) in (lf.norm_parent, _strip_episode_suffix(lf.norm_stem))
            ]
            if not matched_files:
                continue
            for alt_title in all_titles[1:]:
                norm_alt = normalize_media_title(alt_title)
                if len(norm_alt) >= 3:
                    self.alt_title_map[norm_alt] = (f"{alt_title} → {primary}", matched_files)

    def ingest_sonarr_episodes(self, series_id: int, episodes: list[dict[str, Any]]) -> None:
        self.sonarr_loaded_series.add(series_id)
        for ep in episodes:
            if not isinstance(ep, dict):
                continue
            sn = ep.get("seasonNumber")
            en = ep.get("episodeNumber")
            ep_file = ep.get("episodeFile") or {}
            ep_path = str(ep_file.get("path") or "").strip()
            if ep.get("hasFile") and ep_path and sn is not None and en is not None:
                self.sonarr_episode_files[(series_id, int(sn), int(en))] = ep_path

    def ingest_radarr_movies(self, movies_list: list[dict[str, Any]]) -> None:
        for m in movies_list:
            primary = str(m.get("title") or "").strip()
            if not primary:
                continue
            all_titles = [primary]
            if m.get("originalTitle"):
                all_titles.append(str(m["originalTitle"]).strip())
            for alt in m.get("alternateTitles") or []:
                if isinstance(alt, dict) and alt.get("title"):
                    all_titles.append(str(alt["title"]).strip())
            for t in all_titles:
                nt = normalize_media_title(t)
                if len(nt) >= 3:
                    self.radarr_title_map.setdefault(nt, []).append(m)

            movie_file = m.get("movieFile") or {}
            mf_path = str(movie_file.get("path") or "").strip()
            m_path = str(m.get("path") or "").strip()
            matched_files: list[LibraryFile] = []
            if mf_path:
                matched_files = [lf for lf in self.all_files if lf.path == mf_path]
                if not matched_files:
                    matched_files = [
                        LibraryFile(
                            path=mf_path,
                            name=Path(mf_path).name,
                            size_bytes=int(movie_file.get("size") or 0),
                            norm_stem=normalize_media_title(Path(mf_path).name),
                            norm_parent=normalize_media_title(primary),
                            season_ep=(None, None),
                            category_hint="movies",
                        )
                    ]
            elif m_path:
                matched_files = [lf for lf in self.all_files if lf.path.startswith(m_path)]

            if not matched_files:
                continue
            for alt_title in all_titles[1:]:
                norm_alt = normalize_media_title(alt_title)
                if len(norm_alt) >= 3:
                    self.alt_title_map[norm_alt] = (f"{alt_title} → {primary}", matched_files)

    def find_sonarr_series(self, title: str, media_label: str | None = None, aliases: list[str] | None = None) -> dict[str, Any] | None:
        queries = [q for q in (media_label, title, *(aliases or [])) if q]
        for q in queries:
            norm = normalize_media_title(q)
            base_norm = _strip_episode_suffix(norm)
            for key in (norm, base_norm):
                if len(key) >= 3 and key in self.sonarr_title_map:
                    return self.sonarr_title_map[key]
        return None

    async def lookup_anilist_titles(self, query_title: str) -> list[str]:
        """Lightweight cached AniList lookup for multi-language/romaji anime titles."""
        clean = _strip_episode_suffix(normalize_media_title(query_title))
        if len(clean) < 3:
            return []
        if clean in _ANILIST_CACHE:
            return _ANILIST_CACHE[clean]

        gql = (
            "query ($search: String) { Media(search: $search, type: ANIME) { "
            "title { romaji english native } synonyms } }"
        )
        aliases: list[str] = []
        try:
            async with httpx.AsyncClient(timeout=2.5) as client:
                resp = await client.post(
                    "https://graphql.anilist.co",
                    json={"query": gql, "variables": {"search": clean}},
                )
                if resp.status_code == 200:
                    media = ((resp.json().get("data") or {}).get("Media")) or {}
                    t_obj = media.get("title") or {}
                    for k in ("english", "romaji", "native"):
                        if t_obj.get(k):
                            aliases.append(str(t_obj[k]))
                    for syn in media.get("synonyms") or []:
                        if syn:
                            aliases.append(str(syn))
        except Exception:
            pass
        _ANILIST_CACHE[clean] = aliases
        return aliases

    def _match_exact_path(self, local_path: Path) -> LibraryMatch | None:
        if not local_path.exists():
            return None
        files_to_check: list[Path] = []
        if local_path.is_file():
            files_to_check = [local_path]
        elif local_path.is_dir():
            try:
                for dirpath, _dirnames, filenames in os.walk(local_path):
                    for fn in filenames:
                        fp = Path(dirpath) / fn
                        if fp.suffix.lower() in VIDEO_AUDIO_EXTS or (fp.exists() and fp.stat().st_size >= 20 * 1024 * 1024):
                            files_to_check.append(fp)
            except OSError:
                pass

        for fp in files_to_check[:15]:
            try:
                st = fp.stat(follow_symlinks=False)
            except OSError:
                continue
            ino_match = self.by_inode.get((st.st_dev, st.st_ino))
            if ino_match:
                return LibraryMatch(
                    matched_path=ino_match,
                    match_kind="exact_hardlink",
                    detail="Exact file (hardlinked inode) in media library.",
                    is_hardlink=True,
                )
            ns_match = self.by_name_size.get((fp.name.lower(), st.st_size))
            if ns_match:
                return LibraryMatch(
                    matched_path=ns_match,
                    match_kind="exact_file",
                    detail="Exact filename and byte size match in media library.",
                    is_hardlink=False,
                )
            if st.st_size >= 10 * 1024 * 1024:
                cands = self.by_large_size.get(st.st_size)
                if cands:
                    src_fp = self._get_fp(str(fp))
                    if src_fp:
                        for cand in cands:
                            if self._get_fp(cand) == src_fp:
                                return LibraryMatch(
                                    matched_path=cand,
                                    match_kind="exact_file",
                                    detail="Exact content fingerprint match (renamed copy) in media library.",
                                    is_hardlink=False,
                                )
        return None

    def _pick_best_candidate(
        self, candidates: list[LibraryFile], season_ep: tuple[int | None, int | None], year: int | None
    ) -> LibraryFile | None:
        if not candidates:
            return None
        req_s, req_e = season_ep
        if req_e is not None:
            for c in candidates:
                cs, ce = c.season_ep
                if ce == req_e and (req_s is None or cs is None or cs == req_s):
                    return c
            # Episode specified but not found among this series' files -> don't false-positive on another episode
            return None
        if year is not None:
            for c in candidates:
                if str(year) in c.path:
                    return c
        return candidates[0]

    async def match_item(
        self,
        title: str,
        local_path: str | None = None,
        media_label: str | None = None,
        is_anime_hint: bool = False,
        sonarr_series_id: int | None = None,
        sonarr_episode: dict[str, Any] | None = None,
        radarr_movie: dict[str, Any] | None = None,
    ) -> LibraryMatch | None:
        # 1. Exact file match first (only match kind eligible for safe auto-deletion)
        if local_path:
            exact = self._match_exact_path(Path(local_path))
            if exact:
                return exact

        season_ep = extract_episode_info(media_label or title)
        if season_ep == (None, None) and media_label:
            season_ep = extract_episode_info(title)
        year = extract_year(media_label or title)
        candidate_queries = [q for q in (media_label, title) if q]

        # 2. Authoritative Radarr API lookup (queue movie record or ingested /api/v3/movie)
        if radarr_movie and radarr_movie.get("hasFile"):
            mf = radarr_movie.get("movieFile") or {}
            mf_path = str(mf.get("path") or radarr_movie.get("path") or "").strip()
            if mf_path:
                return LibraryMatch(
                    matched_path=mf_path,
                    match_kind="radarr_library",
                    detail=f"Confirmed in Radarr library ({radarr_movie.get('title', 'Movie')}).",
                )

        for q in candidate_queries:
            norm = normalize_media_title(q)
            base_norm = _strip_episode_suffix(norm)
            for key in (norm, base_norm):
                if len(key) >= 3 and key in self.radarr_title_map:
                    for m in self.radarr_title_map[key]:
                        if not m.get("hasFile"):
                            continue
                        if year is not None and m.get("year") and int(m["year"]) != year:
                            continue
                        mf = m.get("movieFile") or {}
                        mf_path = str(mf.get("path") or m.get("path") or "").strip()
                        if mf_path:
                            return LibraryMatch(
                                matched_path=mf_path,
                                match_kind="radarr_library",
                                detail=f"Confirmed in Radarr library ({m.get('title', 'Movie')}).",
                            )

        # 3. Authoritative Sonarr API lookup (queue episode/series or ingested /api/v3/series + episodes)
        if sonarr_episode and sonarr_episode.get("hasFile"):
            ep_file = sonarr_episode.get("episodeFile") or {}
            ep_path = str(ep_file.get("path") or "").strip()
            if not ep_path and sonarr_series_id is not None:
                sn = sonarr_episode.get("seasonNumber")
                en = sonarr_episode.get("episodeNumber")
                if sn is not None and en is not None:
                    ep_path = self.sonarr_episode_files.get((int(sonarr_series_id), int(sn), int(en)), "")
            if ep_path:
                return LibraryMatch(
                    matched_path=ep_path,
                    match_kind="sonarr_library",
                    detail="Confirmed in Sonarr library.",
                )

        matched_series = (
            self.sonarr_series_by_id.get(int(sonarr_series_id))
            if sonarr_series_id is not None
            else self.find_sonarr_series(title, media_label=media_label)
        )
        if matched_series and matched_series.get("id") is not None:
            sid = int(matched_series["id"])
            req_s, req_e = season_ep
            if req_e is not None:
                for (esid, esn, een), ep_path in self.sonarr_episode_files.items():
                    if esid == sid and een == req_e and (req_s is None or esn == req_s):
                        return LibraryMatch(
                            matched_path=ep_path,
                            match_kind="sonarr_library",
                            detail=f"Confirmed in Sonarr library ({matched_series.get('title', 'Series')}).",
                        )

        # 4. Exact normalized title / alternate title match against scanned media_dirs (no fragile prefix slicing)
        for q in candidate_queries:
            norm = normalize_media_title(q)
            base_norm = _strip_episode_suffix(norm)
            for key in (norm, base_norm):
                if len(key) >= 3 and key in self.by_norm_title:
                    picked = self._pick_best_candidate(self.by_norm_title[key], season_ep, year)
                    if picked:
                        return LibraryMatch(
                            matched_path=picked.path,
                            match_kind="normalized_title",
                            detail=f"Normalized title match against '{picked.name}'.",
                        )

        for q in candidate_queries:
            base_norm = _strip_episode_suffix(normalize_media_title(q))
            if len(base_norm) >= 3 and base_norm in self.alt_title_map:
                label, files = self.alt_title_map[base_norm]
                picked = self._pick_best_candidate(files, season_ep, year)
                if picked:
                    return LibraryMatch(
                        matched_path=picked.path,
                        match_kind="alternate_title",
                        detail=f"Matched via alternate title ({label}).",
                    )

        # 5. AniList romaji/English/synonym lookup for anime titles against Sonarr & library
        if is_anime_hint or _BRACKET_TAG_RE.search(title):
            aliases = await self.lookup_anilist_titles(title)
            matched_series = self.find_sonarr_series(title, media_label=media_label, aliases=aliases)
            if matched_series and matched_series.get("id") is not None:
                sid = int(matched_series["id"])
                req_s, req_e = season_ep
                if req_e is not None:
                    for (esid, esn, een), ep_path in self.sonarr_episode_files.items():
                        if esid == sid and een == req_e and (req_s is None or esn == req_s):
                            return LibraryMatch(
                                matched_path=ep_path,
                                match_kind="alternate_title",
                                detail=f"Matched via anime title lookup ({matched_series.get('title', 'Series')}).",
                            )
            for alias in aliases:
                norm_alias = normalize_media_title(alias)
                if len(norm_alias) >= 3 and norm_alias in self.by_norm_title:
                    picked = self._pick_best_candidate(self.by_norm_title[norm_alias], season_ep, year)
                    if picked:
                        return LibraryMatch(
                            matched_path=picked.path,
                            match_kind="alternate_title",
                            detail=f"Matched via anime title lookup ('{alias}').",
                        )
        return None


def verify_folder_placement(
    content_path: str | None,
    save_path: str | None,
    category: str | None,
    source: str,
    downloads_dir: Path | None = None,
    media_dirs: list[str] | None = None,
) -> tuple[str, str]:
    """Verify whether an active download is in the expected folder for its category/source."""
    raw_path = (content_path or save_path or "").strip()
    if not raw_path:
        return "unknown", "No download path reported by client."

    p = Path(raw_path)
    low = raw_path.lower()
    cat = (category or "").strip().lower()

    if not p.exists():
        # Container-internal paths (like /downloads/...) may map under configured downloads_dir or media_dirs
        rel = raw_path.lstrip("/")
        base_candidates = ([downloads_dir] if downloads_dir else []) + [Path(d) for d in (media_dirs or [])]
        mapped_exists = any((base / rel).exists() or (base.parent / rel).exists() for base in base_candidates if base)
        if base_candidates and not mapped_exists and any(raw_path.startswith(str(base)) for base in base_candidates):
            return "missing", f"Path does not exist on disk: {raw_path}"

    is_in_movies = any(k in low for k in ("/movies", "\\movies", "/radarr", "\\radarr"))
    is_in_tv = any(k in low for k in ("/tv", "\\tv", "/sonarr", "\\sonarr"))
    is_in_anime = any(k in low for k in ("/anime", "\\anime"))
    is_in_downloads = "download" in low

    if cat in ("radarr", "movie", "movies") or source == "radarr":
        if is_in_tv or is_in_anime:
            return "wrong_folder", f"Movie/Radarr item is inside a TV/Anime folder: {raw_path}"
        return "ok", f"In expected movie/Radarr path ({save_path or raw_path})"

    if cat in ("sonarr", "tv", "series") or source == "sonarr":
        if is_in_movies:
            return "wrong_folder", f"TV/Sonarr item is inside a Movies folder: {raw_path}"
        return "ok", f"In expected TV/Sonarr path ({save_path or raw_path})"

    if cat == "anime":
        if is_in_movies:
            return "wrong_folder", f"Anime item is inside a Movies folder: {raw_path}"
        return "ok", f"In expected anime path ({save_path or raw_path})"

    if not is_in_downloads and not (is_in_movies or is_in_tv or is_in_anime):
        return "wrong_folder", f"Saved outside standard Downloads/Media folders: {raw_path}"

    return "ok", f"In folder: {save_path or raw_path}"
