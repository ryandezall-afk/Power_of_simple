import { useEffect, useState } from 'react';
import {
  Ban,
  CheckCircle2,
  Download,
  Globe,
  Plus,
  RefreshCw,
  Shield,
  ShieldCheck,
  ShieldOff,
  Sparkles,
  Trash2,
  Upload,
} from 'lucide-react';
import type { AgentClient } from '../../lib/api';
import type { TechnitiumRecord, TechnitiumZone } from '../../types';

interface SharedTabProps {
  client: AgentClient;
  node?: string;
  onNotify: (ok: boolean, message: string) => void;
}

function triggerDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

function formatRData(rData?: Record<string, unknown>): string {
  if (!rData) return '';
  if (typeof rData.ipAddress === 'string') return rData.ipAddress;
  if (typeof rData.cname === 'string') return rData.cname;
  if (typeof rData.ptrName === 'string') return rData.ptrName;
  if (typeof rData.text === 'string') return rData.text;
  if (typeof rData.exchange === 'string') return `${rData.preference ?? 10} ${rData.exchange}`;
  if (typeof rData.nameServer === 'string') return rData.nameServer;
  if (typeof rData.appName === 'string') return `${rData.appName} (${String(rData.classPath ?? '')})`;
  return Object.entries(rData)
    .map(([k, v]) => `${k}=${typeof v === 'object' ? JSON.stringify(v) : String(v)}`)
    .join(', ');
}

export function TechnitiumZonesTab({ client, node, onNotify }: SharedTabProps) {
  const [zones, setZones] = useState<TechnitiumZone[]>([]);
  const [loadingZones, setLoadingZones] = useState(false);
  const [selectedZone, setSelectedZone] = useState<string>('');
  const [records, setRecords] = useState<TechnitiumRecord[]>([]);
  const [loadingRecords, setLoadingRecords] = useState(false);
  const [dnssecProps, setDnssecProps] = useState<Record<string, unknown> | null>(null);
  const [zoneError, setZoneError] = useState<string | null>(null);

  // Create zone form
  const [newZoneName, setNewZoneName] = useState('');
  const [newZoneType, setNewZoneType] = useState<'Primary' | 'Secondary' | 'Stub' | 'Forwarder'>('Primary');
  const [newZoneTarget, setNewZoneTarget] = useState('');
  const [creatingZone, setCreatingZone] = useState(false);

  // Record editor form
  const [recDomain, setRecDomain] = useState('');
  const [recType, setRecType] = useState<'A' | 'AAAA' | 'CNAME' | 'PTR' | 'TXT' | 'MX' | 'NS' | 'APP'>('A');
  const [recTtl, setRecTtl] = useState('3600');
  const [recValue, setRecValue] = useState('');
  const [recExtra, setRecExtra] = useState('');
  const [recAppName, setRecAppName] = useState('');
  const [recClassPath, setRecClassPath] = useState('');
  const [recComments, setRecComments] = useState('');
  const [savingRecord, setSavingRecord] = useState(false);

  // Import modal/drawer
  const [importOpen, setImportOpen] = useState(false);
  const [importText, setImportText] = useState('');

  const loadZones = async () => {
    setLoadingZones(true);
    setZoneError(null);
    try {
      const res = await client.technitiumListZones(node);
      if (!res.ok) {
        setZoneError(res.error || 'Unable to list zones.');
        setZones([]);
        return;
      }
      const list = ((res.response?.zones as TechnitiumZone[] | undefined) ?? []);
      setZones(list);
      if (!selectedZone && list.length > 0) {
        const preferred = list.find((z) => z.name === 'home.arpa') ?? list[0];
        setSelectedZone(preferred.name);
      }
    } catch (err) {
      setZoneError(err instanceof Error ? err.message : 'Unable to load zones.');
    } finally {
      setLoadingZones(false);
    }
  };

  const loadRecordsAndDnssec = async (zoneName: string) => {
    if (!zoneName) {
      setRecords([]);
      setDnssecProps(null);
      return;
    }
    setLoadingRecords(true);
    try {
      const [recRes, secRes] = await Promise.all([
        client.technitiumGetZoneRecords(zoneName, zoneName, node),
        client.technitiumZoneDnssecProperties(zoneName, node),
      ]);
      if (recRes.ok) {
        setRecords((recRes.response?.records as TechnitiumRecord[] | undefined) ?? []);
      } else {
        setRecords([]);
      }
      if (secRes.ok) {
        setDnssecProps(secRes.response);
      } else {
        setDnssecProps(null);
      }
    } finally {
      setLoadingRecords(false);
    }
  };

  useEffect(() => {
    void loadZones();
  }, [node]);

  useEffect(() => {
    if (selectedZone) {
      void loadRecordsAndDnssec(selectedZone);
    }
  }, [selectedZone, node]);

  const currentZoneObj = zones.find((z) => z.name === selectedZone) ?? null;

  const handleCreateZone = async () => {
    const z = newZoneName.trim();
    if (!z) return;
    setCreatingZone(true);
    try {
      const payload: Record<string, unknown> = { zone: z, type: newZoneType };
      if (newZoneType === 'Forwarder' && newZoneTarget.trim()) {
        payload.forwarder = newZoneTarget.trim();
      } else if ((newZoneType === 'Secondary' || newZoneType === 'Stub') && newZoneTarget.trim()) {
        payload.primaryNameServerAddresses = newZoneTarget.trim();
      }
      const res = await client.technitiumCreateZone(payload, node);
      if (res.ok) {
        onNotify(true, `Created ${newZoneType} zone '${z}'.`);
        setNewZoneName('');
        setNewZoneTarget('');
        await loadZones();
        setSelectedZone(z);
      } else {
        onNotify(false, res.error || 'Failed to create zone.');
      }
    } finally {
      setCreatingZone(false);
    }
  };

  const handleQuickPreset = async (preset: 'home_arpa_zone' | 'wildcard_a' | 'service_a' | 'service_cname') => {
    if (preset === 'home_arpa_zone') {
      setCreatingZone(true);
      try {
        const res = await client.technitiumCreateZone({ zone: 'home.arpa', type: 'Primary' }, node);
        if (res.ok) {
          onNotify(true, "Created Primary zone 'home.arpa'.");
          await loadZones();
          setSelectedZone('home.arpa');
        } else {
          onNotify(false, res.error || "Could not create 'home.arpa'.");
        }
      } finally {
        setCreatingZone(false);
      }
      return;
    }
    const baseZone = selectedZone || 'home.arpa';
    if (preset === 'wildcard_a') {
      setRecDomain(`*.${baseZone}`);
      setRecType('A');
      setRecTtl('300');
      setRecValue('192.168.1.236');
    } else if (preset === 'service_a') {
      setRecDomain(`nighthawk.${baseZone}`);
      setRecType('A');
      setRecTtl('300');
      setRecValue('192.168.1.236');
    } else if (preset === 'service_cname') {
      setRecDomain(`jellyfin.${baseZone}`);
      setRecType('CNAME');
      setRecTtl('300');
      setRecValue(`nighthawk.${baseZone}`);
    }
  };

  const handleAddRecord = async () => {
    if (!selectedZone || !recDomain.trim()) return;
    setSavingRecord(true);
    try {
      const payload: Record<string, unknown> = {
        domain: recDomain.trim(),
        type: recType,
        ttl: Number(recTtl) || 3600,
      };
      if (recComments.trim()) payload.comments = recComments.trim();
      if (recType === 'A' || recType === 'AAAA') payload.ipAddress = recValue.trim();
      else if (recType === 'CNAME') payload.cname = recValue.trim();
      else if (recType === 'PTR') payload.ptrName = recValue.trim();
      else if (recType === 'TXT') payload.text = recValue.trim();
      else if (recType === 'NS') payload.nameServer = recValue.trim();
      else if (recType === 'MX') {
        payload.exchange = recValue.trim();
        payload.preference = Number(recExtra) || 10;
      } else if (recType === 'APP') {
        payload.appName = recAppName.trim();
        payload.classPath = recClassPath.trim();
        payload.recordData = recValue.trim();
      }
      const res = await client.technitiumAddZoneRecord(selectedZone, payload, node);
      if (res.ok) {
        onNotify(true, `Added ${recType} record for ${recDomain.trim()}.`);
        setRecDomain('');
        setRecValue('');
        setRecComments('');
        await loadRecordsAndDnssec(selectedZone);
      } else {
        onNotify(false, res.error || 'Failed to add record.');
      }
    } finally {
      setSavingRecord(false);
    }
  };

  const handleDeleteRecord = async (rec: TechnitiumRecord) => {
    if (!selectedZone) return;
    const payload: Record<string, unknown> = {
      domain: rec.name,
      type: rec.type,
      ...(rec.rData ?? {}),
    };
    const res = await client.technitiumDeleteZoneRecord(selectedZone, payload, node);
    if (res.ok) {
      onNotify(true, `Deleted ${rec.type} record for ${rec.name}.`);
      await loadRecordsAndDnssec(selectedZone);
    } else {
      onNotify(false, res.error || 'Failed to delete record.');
    }
  };

  const handleDnssecToggle = async () => {
    if (!selectedZone || !currentZoneObj) return;
    const signed = String(currentZoneObj.dnssecStatus || '').toLowerCase() !== 'unsigned' && Boolean(currentZoneObj.dnssecStatus);
    const res = signed
      ? await client.technitiumZoneDnssecUnsign(selectedZone, node)
      : await client.technitiumZoneDnssecSign(selectedZone, { algorithm: 'ECDSA', curve: 'P256', nxProof: 'NSEC3' }, node);
    if (res.ok) {
      onNotify(true, signed ? `Unsigned DNSSEC on '${selectedZone}'.` : `Signed '${selectedZone}' with DNSSEC (ECDSA P256).`);
      await loadZones();
      await loadRecordsAndDnssec(selectedZone);
    } else {
      onNotify(false, res.error || 'DNSSEC operation failed.');
    }
  };

  const handleExportZone = async () => {
    if (!selectedZone) return;
    const res = await client.technitiumDownloadBlob(
      `/api/technitium/zones/${encodeURIComponent(selectedZone)}/export${node ? `?node=${encodeURIComponent(node)}` : ''}`
    );
    if (res.ok && res.blob) {
      triggerDownload(res.blob, res.filename || `${selectedZone}.zone`);
    } else {
      onNotify(false, res.error || 'Failed to export zone.');
    }
  };

  const handleImportZone = async () => {
    if (!selectedZone || !importText.trim()) return;
    const res = await client.technitiumImportZone(selectedZone, importText, false, node);
    if (res.ok) {
      onNotify(true, `Imported records into '${selectedZone}'.`);
      setImportOpen(false);
      setImportText('');
      await loadRecordsAndDnssec(selectedZone);
    } else {
      onNotify(false, res.error || 'Zone import failed.');
    }
  };

  return (
    <div className="space-y-4">
      {zoneError && (
        <div className="rounded-xl border border-amber-500/35 bg-amber-500/10 px-3 py-2 text-xs text-amber-600 dark:text-amber-300">
          {zoneError}
        </div>
      )}

      {/* Quick-add presets + Zone Creator */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <div className="glass-panel space-y-3 rounded-2xl p-4">
          <div className="flex items-center justify-between">
            <h4 className="text-xs font-bold uppercase tracking-wider text-ng-muted">Create DNS Zone</h4>
            <button
              type="button"
              onClick={() => void handleQuickPreset('home_arpa_zone')}
              className="btn-glass inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-[11px] font-semibold"
            >
              <Sparkles className="h-3 w-3 text-[#8B5CF6] dark:text-[#00F0FF]" /> Quick: home.arpa
            </button>
          </div>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
            <input
              type="text"
              value={newZoneName}
              onChange={(e) => setNewZoneName(e.target.value)}
              placeholder="e.g. home.arpa"
              className="glass-input rounded-xl px-3 py-2 text-xs sm:col-span-2"
            />
            <select
              value={newZoneType}
              onChange={(e) => setNewZoneType(e.target.value as typeof newZoneType)}
              className="glass-input rounded-xl px-2.5 py-2 text-xs"
            >
              <option value="Primary">Primary</option>
              <option value="Secondary">Secondary</option>
              <option value="Stub">Stub</option>
              <option value="Forwarder">Forwarder</option>
            </select>
          </div>
          {newZoneType !== 'Primary' && (
            <input
              type="text"
              value={newZoneTarget}
              onChange={(e) => setNewZoneTarget(e.target.value)}
              placeholder={newZoneType === 'Forwarder' ? 'Forwarder IP / DoH URL (e.g. 1.1.1.1)' : 'Primary Name Server IP(s)'}
              className="glass-input w-full rounded-xl px-3 py-2 text-xs"
            />
          )}
          <button
            type="button"
            disabled={creatingZone || !newZoneName.trim()}
            onClick={() => void handleCreateZone()}
            className="btn-neon inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold disabled:opacity-50"
          >
            <Plus className="h-3.5 w-3.5" /> {creatingZone ? 'Creating...' : 'Create Zone'}
          </button>
        </div>

        <div className="glass-panel space-y-3 rounded-2xl p-4">
          <div className="flex items-center justify-between">
            <h4 className="text-xs font-bold uppercase tracking-wider text-ng-muted">Zones ({zones.length})</h4>
            <button
              type="button"
              onClick={() => void loadZones()}
              className="btn-glass inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] font-semibold"
            >
              <RefreshCw className={`h-3 w-3 ${loadingZones ? 'animate-spin' : ''}`} /> Refresh
            </button>
          </div>
          <div className="max-h-44 space-y-1.5 overflow-y-auto pr-1">
            {zones.length === 0 ? (
              <p className="py-4 text-center text-xs text-ng-muted">No zones returned.</p>
            ) : (
              zones.map((z) => {
                const isSelected = z.name === selectedZone;
                const dnssecSigned = z.dnssecStatus && z.dnssecStatus.toLowerCase() !== 'unsigned';
                return (
                  <div
                    key={z.name}
                    onClick={() => setSelectedZone(z.name)}
                    className={`flex cursor-pointer items-center justify-between gap-2 rounded-xl border px-3 py-2 text-xs transition ${
                      isSelected
                        ? 'border-[#8B5CF6]/50 bg-[#8B5CF6]/12 text-ng-primary'
                        : 'border-ng-subtle glass-well text-ng-secondary hover:border-[#8B5CF6]/30'
                    }`}
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <Globe className="h-3.5 w-3.5 shrink-0 text-[#8B5CF6] dark:text-[#00F0FF]" />
                        <span className="truncate font-mono font-semibold text-ng-primary">{z.name}</span>
                        <span className="rounded-md bg-white/5 px-1.5 py-0.5 text-[10px] text-ng-muted">{z.type}</span>
                        <span
                          className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                            dnssecSigned
                              ? 'bg-emerald-500/15 text-emerald-500 dark:text-emerald-400'
                              : 'bg-slate-500/15 text-ng-muted'
                          }`}
                        >
                          {dnssecSigned ? <ShieldCheck className="h-2.5 w-2.5" /> : <ShieldOff className="h-2.5 w-2.5" />}
                          {z.dnssecStatus || 'Unsigned'}
                        </span>
                      </div>
                    </div>
                    <div className="flex shrink-0 items-center gap-1" onClick={(e) => e.stopPropagation()}>
                      <button
                        type="button"
                        onClick={async () => {
                          const res = await client.technitiumSetZoneEnabled(z.name, Boolean(z.disabled), node);
                          if (res.ok) {
                            onNotify(true, `${z.disabled ? 'Enabled' : 'Disabled'} zone '${z.name}'.`);
                            await loadZones();
                          } else {
                            onNotify(false, res.error || 'Failed to toggle zone.');
                          }
                        }}
                        className="btn-glass rounded-lg px-2 py-1 text-[10px] font-semibold"
                      >
                        {z.disabled ? 'Enable' : 'Disable'}
                      </button>
                      {!z.internal && (
                        <button
                          type="button"
                          onClick={async () => {
                            const res = await client.technitiumDeleteZone(z.name, node);
                            if (res.ok) {
                              onNotify(true, `Deleted zone '${z.name}'.`);
                              if (selectedZone === z.name) setSelectedZone('');
                              await loadZones();
                            } else {
                              onNotify(false, res.error || 'Failed to delete zone.');
                            }
                          }}
                          className="rounded-lg p-1 text-rose-500 hover:bg-rose-500/15"
                          title={`Delete zone ${z.name}`}
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>
      </div>

      {/* Selected Zone Record Editor + DNSSEC + Table */}
      {selectedZone && (
        <div className="glass-panel space-y-4 rounded-2xl p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <h4 className="font-mono text-sm font-bold text-ng-primary">{selectedZone}</h4>
              <span
                className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[10px] font-semibold ${
                  currentZoneObj?.dnssecStatus && currentZoneObj.dnssecStatus.toLowerCase() !== 'unsigned'
                    ? 'bg-emerald-500/15 text-emerald-500 dark:text-emerald-400'
                    : 'bg-slate-500/15 text-ng-muted'
                }`}
              >
                <Shield className="h-3 w-3" /> DNSSEC: {currentZoneObj?.dnssecStatus || String(dnssecProps?.dnssecStatus || 'Unsigned')}
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={() => void handleDnssecToggle()}
                className="btn-glass inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-[11px] font-semibold"
              >
                <ShieldCheck className="h-3.5 w-3.5" />
                {currentZoneObj?.dnssecStatus && currentZoneObj.dnssecStatus.toLowerCase() !== 'unsigned'
                  ? 'Unsign DNSSEC'
                  : 'Sign DNSSEC'}
              </button>
              <button
                type="button"
                onClick={() => void handleExportZone()}
                className="btn-glass inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-[11px] font-semibold"
              >
                <Download className="h-3.5 w-3.5" /> Export
              </button>
              <button
                type="button"
                onClick={() => setImportOpen((v) => !v)}
                className="btn-glass inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-[11px] font-semibold"
              >
                <Upload className="h-3.5 w-3.5" /> Import
              </button>
            </div>
          </div>

          {importOpen && (
            <div className="glass-well space-y-2 rounded-xl p-3">
              <label className="block text-[11px] font-semibold text-ng-muted">Paste BIND zone file content</label>
              <textarea
                rows={4}
                value={importText}
                onChange={(e) => setImportText(e.target.value)}
                placeholder="service.home.arpa. 300 IN A 192.168.1.236"
                className="glass-input w-full rounded-xl p-2.5 font-mono text-xs"
              />
              <div className="flex justify-end gap-2">
                <button type="button" onClick={() => setImportOpen(false)} className="btn-glass rounded-lg px-3 py-1.5 text-xs">
                  Cancel
                </button>
                <button type="button" onClick={() => void handleImportZone()} className="btn-neon rounded-lg px-3 py-1.5 text-xs font-semibold">
                  Import Records
                </button>
              </div>
            </div>
          )}

          {/* Quick-add presets */}
          <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
            <span className="font-semibold text-ng-muted">Quick presets:</span>
            <button
              type="button"
              onClick={() => void handleQuickPreset('wildcard_a')}
              className="btn-glass rounded-lg px-2.5 py-1 font-mono text-[11px]"
            >
              *.{selectedZone} (A)
            </button>
            <button
              type="button"
              onClick={() => void handleQuickPreset('service_a')}
              className="btn-glass rounded-lg px-2.5 py-1 font-mono text-[11px]"
            >
              nighthawk.{selectedZone} (A)
            </button>
            <button
              type="button"
              onClick={() => void handleQuickPreset('service_cname')}
              className="btn-glass rounded-lg px-2.5 py-1 font-mono text-[11px]"
            >
              jellyfin.{selectedZone} (CNAME)
            </button>
          </div>

          {/* Add Record Form */}
          <div className="glass-well grid grid-cols-1 gap-2 rounded-xl p-3 sm:grid-cols-12">
            <input
              type="text"
              value={recDomain}
              onChange={(e) => setRecDomain(e.target.value)}
              placeholder={`Domain (e.g. *.${selectedZone})`}
              className="glass-input rounded-lg px-2.5 py-1.5 font-mono text-xs sm:col-span-3"
            />
            <select
              value={recType}
              onChange={(e) => setRecType(e.target.value as typeof recType)}
              className="glass-input rounded-lg px-2 py-1.5 text-xs sm:col-span-2"
            >
              {(['A', 'AAAA', 'CNAME', 'PTR', 'TXT', 'MX', 'NS', 'APP'] as const).map((t) => (
                <option key={t} value={t}>
                  {t}
                </option>
              ))}
            </select>
            <input
              type="text"
              value={recValue}
              onChange={(e) => setRecValue(e.target.value)}
              placeholder={
                recType === 'A'
                  ? 'IPv4 (e.g. 192.168.1.236)'
                  : recType === 'AAAA'
                    ? 'IPv6 address'
                    : recType === 'CNAME'
                      ? 'Target hostname'
                      : recType === 'APP'
                        ? 'JSON recordData'
                        : 'Record value'
              }
              className="glass-input rounded-lg px-2.5 py-1.5 font-mono text-xs sm:col-span-4"
            />
            <input
              type="number"
              value={recTtl}
              onChange={(e) => setRecTtl(e.target.value)}
              placeholder="TTL"
              className="glass-input rounded-lg px-2.5 py-1.5 font-mono text-xs sm:col-span-1"
            />
            <button
              type="button"
              disabled={savingRecord || !recDomain.trim() || !recValue.trim()}
              onClick={() => void handleAddRecord()}
              className="btn-neon-emerald inline-flex items-center justify-center gap-1 rounded-lg px-3 py-1.5 text-xs font-semibold disabled:opacity-50 sm:col-span-2"
            >
              <Plus className="h-3.5 w-3.5" /> Add
            </button>

            {recType === 'MX' && (
              <input
                type="number"
                value={recExtra}
                onChange={(e) => setRecExtra(e.target.value)}
                placeholder="Preference (default 10)"
                className="glass-input rounded-lg px-2.5 py-1.5 text-xs sm:col-span-3"
              />
            )}
            {recType === 'APP' && (
              <>
                <input
                  type="text"
                  value={recAppName}
                  onChange={(e) => setRecAppName(e.target.value)}
                  placeholder="App Name (e.g. Split Horizon)"
                  className="glass-input rounded-lg px-2.5 py-1.5 text-xs sm:col-span-4"
                />
                <input
                  type="text"
                  value={recClassPath}
                  onChange={(e) => setRecClassPath(e.target.value)}
                  placeholder="Class Path (e.g. SplitHorizon.SimpleAddress)"
                  className="glass-input rounded-lg px-2.5 py-1.5 font-mono text-xs sm:col-span-5"
                />
              </>
            )}
          </div>

          {/* Records Table */}
          <div
            tabIndex={0}
            role="region"
            aria-label={`DNS records for ${selectedZone}`}
            className="max-h-80 overflow-auto rounded-xl border border-ng-subtle"
          >
            <table className="w-full border-collapse text-left text-xs">
              <thead className="sticky top-0 z-10 bg-[var(--ng-bg-elevated)] text-[11px] uppercase tracking-wider text-ng-muted">
                <tr className="border-b border-ng-subtle">
                  <th className="px-3 py-2">Name</th>
                  <th className="px-3 py-2">Type</th>
                  <th className="px-3 py-2">TTL</th>
                  <th className="px-3 py-2">Value</th>
                  <th className="px-3 py-2 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-ng-subtle">
                {loadingRecords ? (
                  <tr>
                    <td colSpan={5} className="px-3 py-6 text-center text-ng-muted">
                      Loading records...
                    </td>
                  </tr>
                ) : records.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="px-3 py-6 text-center text-ng-muted">
                      No records found in {selectedZone}.
                    </td>
                  </tr>
                ) : (
                  records.map((rec, idx) => (
                    <tr key={`${rec.name}-${rec.type}-${idx}`} className="hover:bg-white/5">
                      <th scope="row" className="px-3 py-2 font-mono font-medium text-ng-primary">
                        {rec.name}
                      </th>
                      <td className="px-3 py-2">
                        <span className="rounded bg-[#8B5CF6]/15 px-1.5 py-0.5 font-mono text-[10px] font-bold text-[#8B5CF6] dark:text-[#00F0FF]">
                          {rec.type}
                        </span>
                      </td>
                      <td className="px-3 py-2 font-mono text-ng-muted">{rec.ttl}</td>
                      <td className="max-w-xs truncate px-3 py-2 font-mono text-ng-secondary" title={formatRData(rec.rData)}>
                        {formatRData(rec.rData)}
                      </td>
                      <td className="px-3 py-2 text-right">
                        {rec.type !== 'SOA' && (
                          <button
                            type="button"
                            onClick={() => void handleDeleteRecord(rec)}
                            className="rounded-lg p-1 text-rose-500 hover:bg-rose-500/15"
                            title="Delete record"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        )}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}

export function TechnitiumBlockingTab({ client, node, onNotify }: SharedTabProps) {
  const [blockListUrlsText, setBlockListUrlsText] = useState('');
  const [updateInterval, setUpdateInterval] = useState('24');
  const [blockingType, setBlockingType] = useState('AnyAddress');
  const [savingLists, setSavingLists] = useState(false);
  const [updatingNow, setUpdatingNow] = useState(false);

  const [listMode, setListMode] = useState<'blocked' | 'allowed'>('blocked');
  const [domains, setDomains] = useState<string[]>([]);
  const [domainInput, setDomainInput] = useState('');
  const [loadingDomains, setLoadingDomains] = useState(false);

  const loadSettings = async () => {
    const res = await client.technitiumGetSettings(node);
    if (res.ok && res.response) {
      const urls = (res.response.blockListUrls as string[] | undefined) ?? [];
      setBlockListUrlsText(urls.join('\n'));
      if (res.response.blockListUpdateIntervalHours !== undefined) {
        setUpdateInterval(String(res.response.blockListUpdateIntervalHours));
      }
      if (typeof res.response.blockingType === 'string') {
        setBlockingType(res.response.blockingType);
      }
    }
  };

  const loadDomains = async (mode: 'blocked' | 'allowed' = listMode) => {
    setLoadingDomains(true);
    try {
      const res = mode === 'blocked' ? await client.technitiumListBlocked('', node) : await client.technitiumListAllowed('', node);
      if (res.ok && res.response) {
        const rawZones = (res.response.zones as string[] | undefined) ?? [];
        const rawRecords = (res.response.records as Array<{ name?: string }> | undefined) ?? [];
        const combined = Array.from(
          new Set([
            ...rawZones,
            ...rawRecords.map((r) => r.name || '').filter(Boolean),
          ])
        );
        setDomains(combined);
      } else {
        setDomains([]);
      }
    } finally {
      setLoadingDomains(false);
    }
  };

  useEffect(() => {
    void loadSettings();
  }, [node]);

  useEffect(() => {
    void loadDomains(listMode);
  }, [listMode, node]);

  const handleSaveBlocklists = async () => {
    setSavingLists(true);
    try {
      const urls = blockListUrlsText
        .split(/\r?\n/)
        .map((s) => s.trim())
        .filter(Boolean);
      const res = await client.technitiumUpdateBlockingLists(
        {
          blockListUrls: urls,
          blockListUpdateIntervalHours: Number(updateInterval) || 24,
          blockingType,
        },
        node
      );
      if (res.ok) {
        onNotify(true, 'Saved blocklist URLs and update interval.');
      } else {
        onNotify(false, res.error || 'Failed to save blocklists.');
      }
    } finally {
      setSavingLists(false);
    }
  };

  const handleForceUpdate = async () => {
    setUpdatingNow(true);
    try {
      const res = await client.technitiumForceUpdateBlockLists(node);
      onNotify(res.ok, res.ok ? 'Blocklist update triggered.' : res.error || 'Failed to update blocklists.');
    } finally {
      setUpdatingNow(false);
    }
  };

  const handleAddDomain = async () => {
    const d = domainInput.trim();
    if (!d) return;
    const res =
      listMode === 'blocked' ? await client.technitiumAddBlocked(d, node) : await client.technitiumAddAllowed(d, node);
    if (res.ok) {
      onNotify(true, `${listMode === 'blocked' ? 'Blocked' : 'Allowed'} '${d}'.`);
      setDomainInput('');
      await loadDomains(listMode);
    } else {
      onNotify(false, res.error || 'Failed to add domain.');
    }
  };

  const handleDeleteDomain = async (domain: string) => {
    const res =
      listMode === 'blocked'
        ? await client.technitiumDeleteBlocked(domain, node)
        : await client.technitiumDeleteAllowed(domain, node);
    if (res.ok) {
      onNotify(true, `Removed '${domain}' from ${listMode} list.`);
      await loadDomains(listMode);
    } else {
      onNotify(false, res.error || 'Failed to remove domain.');
    }
  };

  const handleExportList = async () => {
    const path = `/api/technitium/${listMode}/export${node ? `?node=${encodeURIComponent(node)}` : ''}`;
    const res = await client.technitiumDownloadBlob(path);
    if (res.ok && res.blob) {
      triggerDownload(res.blob, res.filename || `technitium-${listMode}.txt`);
    } else {
      onNotify(false, res.error || 'Export failed.');
    }
  };

  return (
    <div className="space-y-4">
      {/* Blocklist URLs Manager */}
      <div className="glass-panel space-y-3 rounded-2xl p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h4 className="text-sm font-bold text-ng-primary">Blocklist URLs</h4>
            <p className="text-xs text-ng-muted">One URL per line (e.g. OISD, Hagezi, StevenBlack). Technitium auto-refreshes on interval.</p>
          </div>
          <button
            type="button"
            disabled={updatingNow}
            onClick={() => void handleForceUpdate()}
            className="btn-neon-emerald inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-semibold disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${updatingNow ? 'animate-spin' : ''}`} /> Force Update Now
          </button>
        </div>

        <textarea
          rows={5}
          value={blockListUrlsText}
          onChange={(e) => setBlockListUrlsText(e.target.value)}
          placeholder="https://big.oisd.nl/domainswild"
          className="glass-input w-full rounded-xl p-3 font-mono text-xs"
        />

        <div className="flex flex-wrap items-end justify-between gap-3">
          <div className="flex flex-wrap items-center gap-3">
            <div>
              <label className="mb-1 block text-[11px] font-semibold text-ng-muted">Update Interval (hours)</label>
              <input
                type="number"
                min={1}
                max={168}
                value={updateInterval}
                onChange={(e) => setUpdateInterval(e.target.value)}
                className="glass-input w-28 rounded-xl px-3 py-1.5 font-mono text-xs"
              />
            </div>
            <div>
              <label className="mb-1 block text-[11px] font-semibold text-ng-muted">Blocking Response</label>
              <select
                value={blockingType}
                onChange={(e) => setBlockingType(e.target.value)}
                className="glass-input rounded-xl px-3 py-1.5 text-xs"
              >
                <option value="AnyAddress">AnyAddress (0.0.0.0 / ::)</option>
                <option value="NxDomain">NXDOMAIN</option>
                <option value="CustomAddress">Custom Address</option>
              </select>
            </div>
          </div>
          <button
            type="button"
            disabled={savingLists}
            onClick={() => void handleSaveBlocklists()}
            className="btn-neon rounded-xl px-4 py-2 text-xs font-semibold disabled:opacity-50"
          >
            {savingLists ? 'Saving...' : 'Save Blocklist Settings'}
          </button>
        </div>
      </div>

      {/* Allowed / Blocked Manual Domains */}
      <div className="glass-panel space-y-3 rounded-2xl p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="inline-flex rounded-xl border border-ng-subtle p-1">
            <button
              type="button"
              onClick={() => setListMode('blocked')}
              className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
                listMode === 'blocked' ? 'bg-rose-500/20 text-rose-400' : 'text-ng-muted hover:text-ng-primary'
              }`}
            >
              <Ban className="h-3.5 w-3.5" /> Blocked Domains
            </button>
            <button
              type="button"
              onClick={() => setListMode('allowed')}
              className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
                listMode === 'allowed' ? 'bg-emerald-500/20 text-emerald-400' : 'text-ng-muted hover:text-ng-primary'
              }`}
            >
              <CheckCircle2 className="h-3.5 w-3.5" /> Allowed Domains
            </button>
          </div>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => void handleExportList()}
              className="btn-glass inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-[11px] font-semibold"
            >
              <Download className="h-3.5 w-3.5" /> Export
            </button>
            <button
              type="button"
              onClick={async () => {
                const res =
                  listMode === 'blocked'
                    ? await client.technitiumFlushBlocked(node)
                    : await client.technitiumFlushAllowed(node);
                if (res.ok) {
                  onNotify(true, `Flushed all ${listMode} domains.`);
                  await loadDomains(listMode);
                } else {
                  onNotify(false, res.error || 'Flush failed.');
                }
              }}
              className="btn-glass rounded-lg px-2.5 py-1.5 text-[11px] font-semibold text-rose-400"
            >
              Flush List
            </button>
          </div>
        </div>

        <div className="flex gap-2">
          <input
            type="text"
            value={domainInput}
            onChange={(e) => setDomainInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') void handleAddDomain();
            }}
            placeholder={listMode === 'blocked' ? 'e.g. ads.example.com' : 'e.g. analytics.goodsite.com'}
            className="glass-input flex-1 rounded-xl px-3 py-2 font-mono text-xs"
          />
          <button
            type="button"
            disabled={!domainInput.trim()}
            onClick={() => void handleAddDomain()}
            className="btn-neon inline-flex items-center gap-1 rounded-xl px-4 py-2 text-xs font-semibold disabled:opacity-50"
          >
            <Plus className="h-3.5 w-3.5" /> Add
          </button>
        </div>

        <div className="max-h-64 divide-y divide-ng-subtle overflow-y-auto rounded-xl border border-ng-subtle">
          {loadingDomains ? (
            <p className="py-6 text-center text-xs text-ng-muted">Loading {listMode} domains...</p>
          ) : domains.length === 0 ? (
            <p className="py-6 text-center text-xs text-ng-muted">No manual {listMode} domains configured.</p>
          ) : (
            domains.map((d) => (
              <div key={d} className="flex items-center justify-between px-3 py-2 text-xs">
                <span className="truncate font-mono text-ng-primary">{d}</span>
                <button
                  type="button"
                  onClick={() => void handleDeleteDomain(d)}
                  className="rounded-lg p-1 text-rose-500 hover:bg-rose-500/15"
                  title={`Remove ${d}`}
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
}
