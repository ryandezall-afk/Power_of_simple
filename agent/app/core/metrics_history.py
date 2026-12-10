from __future__ import annotations

import time
from collections import deque
from typing import Any, Literal

from app.core.db import AgentDB

WindowType = Literal["live", "1h", "24h"]

WINDOW_SECONDS: dict[WindowType, int] = {
    "live": 0,
    "1h": 3600,
    "24h": 86400,
}


class MetricsHistory:
    def __init__(self, db: AgentDB | None = None, max_samples: int = 1500) -> None:
        # 1500 samples @ 60s interval = 25 hours of history
        self._db = db
        self._samples: deque[dict[str, Any]] = deque(maxlen=max_samples)
        if self._db:
            since = time.time() - 90000
            for sample in self._db.load_metric_samples(since):
                self._samples.append(sample)

    def record(
        self,
        cpu_percent: float,
        memory_percent: float,
        containers: list[dict[str, Any]],
    ) -> None:
        ts = time.time()
        c_map = {
            c["id"]: {
                "id": c["id"],
                "name": c["name"],
                "image": c["image"],
                "state": c["state"],
                "cpu_percent": c.get("cpu_percent") or 0.0,
                "memory_mb": c.get("memory_mb") or 0.0,
                "memory_limit_mb": c.get("memory_limit_mb") or 0.0,
                "memory_percent": c.get("memory_percent") or 0.0,
            }
            for c in containers
        }
        self._samples.append(
            {
                "ts": ts,
                "cpu_percent": cpu_percent,
                "memory_percent": memory_percent,
                "containers": c_map,
            }
        )
        if self._db:
            self._db.insert_metric_sample(ts, cpu_percent, memory_percent, c_map)

    def summarize(self, window: WindowType) -> dict[str, Any]:
        if not self._samples:
            return {"sample_count": 0, "cpu_percent": 0.0, "memory_percent": 0.0, "containers": []}

        if window == "live":
            latest = self._samples[-1]
            return {
                "sample_count": 1,
                "cpu_percent": latest["cpu_percent"],
                "memory_percent": latest["memory_percent"],
                "containers": list(latest["containers"].values()),
            }

        cutoff = time.time() - WINDOW_SECONDS[window]
        bucket = [s for s in self._samples if s["ts"] >= cutoff] or [self._samples[-1]]

        avg_cpu = round(sum(s["cpu_percent"] for s in bucket) / len(bucket), 1)
        avg_mem = round(sum(s["memory_percent"] for s in bucket) / len(bucket), 1)

        agg: dict[str, dict[str, Any]] = {}
        counts: dict[str, int] = {}
        for s in bucket:
            for cid, cdata in s["containers"].items():
                counts[cid] = counts.get(cid, 0) + 1
                if cid not in agg:
                    agg[cid] = dict(cdata)
                else:
                    agg[cid]["cpu_percent"] += cdata["cpu_percent"]
                    agg[cid]["memory_percent"] += cdata["memory_percent"]
                    agg[cid]["memory_mb"] += cdata["memory_mb"]
                    agg[cid]["state"] = cdata["state"]

        containers_out: list[dict[str, Any]] = []
        for cid, item in agg.items():
            n = counts[cid]
            item["cpu_percent"] = round(item["cpu_percent"] / n, 2)
            item["memory_percent"] = round(item["memory_percent"] / n, 2)
            item["memory_mb"] = round(item["memory_mb"] / n, 1)
            containers_out.append(item)

        return {
            "sample_count": len(bucket),
            "cpu_percent": avg_cpu,
            "memory_percent": avg_mem,
            "containers": containers_out,
        }
