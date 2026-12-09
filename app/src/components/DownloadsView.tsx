import { useEffect, useState } from 'react';
import { ArrowDownToLine, Pause, Play, RefreshCw } from 'lucide-react';
import type { AgentClient } from '../lib/api';
import { formatBytes, formatEta, formatSpeed } from '../lib/format';
import type { ActionResult, DownloadItem } from '../types';

interface DownloadsViewProps {
  client: AgentClient;
  liveDownloads?: DownloadItem[] | null;
  onActionResult: (res: ActionResult) => void;
}

export function DownloadsView({ client, liveDownloads, onActionResult }: DownloadsViewProps) {
  const [items, setItems] = useState<DownloadItem[]>([]);
  const [loading, setLoading] = useState(true);

  const fetchDownloads = async () => {
    setLoading(true);
    try {
      setItems(await client.downloads());
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchDownloads();
  }, [client]);

  useEffect(() => {
    if (liveDownloads) {
      setItems(liveDownloads);
    }
  }, [liveDownloads]);

  const handleToggle = async (item: DownloadItem, action: 'pause' | 'resume') => {
    const res = await client.dispatchAction('downloads', action, { id: item.id, hashes: item.id });
    onActionResult(res);
    await fetchDownloads();
  };

  const totalDown = items.reduce((acc, i) => acc + i.download_speed_bps, 0);

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-xl font-bold tracking-tight text-ng-primary">Active Downloads</h2>
          <p className="text-xs text-ng-secondary">
            {items.length} item(s) · Total speed{' '}
            <span className="font-mono font-semibold text-[#8B5CF6] dark:text-[#00F0FF]">
              {formatSpeed(totalDown)}
            </span>
          </p>
        </div>
        <button
          onClick={fetchDownloads}
          disabled={loading}
          className="btn-glass inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold"
        >
          <RefreshCw className={`h-3.5 w-3.5 text-[#8B5CF6] dark:text-[#00F0FF] ${loading ? 'animate-spin' : ''}`} />
          Refresh
        </button>
      </div>

      {items.length === 0 ? (
        <div className="glass-panel rounded-2xl p-10 text-center text-sm text-ng-secondary">
          No active downloads in qBittorrent, Sonarr, or Radarr.
        </div>
      ) : (
        <div className="space-y-3">
          {items.map((item) => {
            const isPaused = item.status.toLowerCase().includes('paused');
            return (
              <div
                key={`${item.source}-${item.id}`}
                className="glass-panel glass-panel-hover overflow-hidden rounded-2xl p-5"
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2.5">
                      <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-[#8B5CF6]/15 text-[#8B5CF6] dark:text-[#00F0FF]">
                        <ArrowDownToLine className="h-4 w-4" />
                      </div>
                      <h3 className="truncate text-sm font-semibold text-ng-primary">{item.title}</h3>
                    </div>
                    <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-ng-secondary">
                      <span className="rounded-lg bg-[#8B5CF6]/15 px-2 py-0.5 font-mono text-[10px] font-semibold uppercase text-[#8B5CF6] dark:text-violet-300">
                        {item.source}
                      </span>
                      <span className="capitalize">{item.status}</span>
                      <span className="text-ng-muted">·</span>
                      <span className="font-mono text-[11px]">
                        {formatBytes(item.downloaded_bytes)} / {formatBytes(item.size_bytes)}
                      </span>
                    </div>
                  </div>

                  {item.source === 'qbittorrent' && (
                    <button
                      onClick={() => handleToggle(item, isPaused ? 'resume' : 'pause')}
                      className="btn-glass inline-flex shrink-0 items-center gap-1.5 rounded-xl px-3 py-2 text-xs font-semibold"
                    >
                      {isPaused ? (
                        <Play className="h-3.5 w-3.5 text-emerald-500 dark:text-emerald-400" />
                      ) : (
                        <Pause className="h-3.5 w-3.5 text-[#FF2A85]" />
                      )}
                      {isPaused ? 'Resume' : 'Pause'}
                    </button>
                  )}
                </div>

                <div className="neon-track mt-3.5 h-2 overflow-hidden rounded-full">
                  <div
                    className={`h-full rounded-full transition-all duration-500 ${
                      isPaused
                        ? 'bg-amber-400/80'
                        : 'bg-gradient-to-r from-[#8B5CF6] via-[#00F0FF] to-[#FF2A85] shadow-[0_0_10px_rgba(0,240,255,0.4)]'
                    }`}
                    style={{ width: `${Math.min(100, item.progress)}%` }}
                  />
                </div>

                <div className="mt-2 flex justify-between font-mono text-xs text-ng-muted">
                  <span className="font-semibold text-ng-primary">{item.progress}%</span>
                  <span>
                    {formatSpeed(item.download_speed_bps)} · ETA {formatEta(item.eta_seconds)}
                  </span>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
