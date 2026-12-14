import { useEffect, useMemo, useState } from 'react';
import {
  CheckCircle2,
  Code2,
  Eye,
  EyeOff,
  KeyRound,
  Pencil,
  Plus,
  RefreshCw,
  Save,
  Search,
  Settings2,
  Sliders,
  Trash2,
  X,
  Zap,
} from 'lucide-react';
import type { AgentClient } from '../../lib/api';
import { useEscapeKey } from '../../lib/useEscapeKey';
import { ConfirmModal } from '../ui/ConfirmModal';
import type {
  ActionResult,
  ToolCollectionItem,
  ToolSettingField,
  ToolSettingsResponse,
  ToolSettingsSection,
} from '../../types';

interface ToolSettingsSuiteProps {
  client: AgentClient;
  serviceId: string;
  serviceName: string;
  onActionResult: (res: ActionResult) => void;
}

export function ToolSettingsSuite({
  client,
  serviceId,
  serviceName,
  onActionResult,
}: ToolSettingsSuiteProps) {
  const [suite, setSuite] = useState<ToolSettingsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [activeSectionId, setActiveSectionId] = useState<string>('');
  const [search, setSearch] = useState('');
  const [formValues, setFormValues] = useState<Record<string, string | number | boolean>>({});
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [rawMode, setRawMode] = useState(false);
  const [rawText, setRawText] = useState('');
  const [rawError, setRawError] = useState<string | null>(null);
  const [revealedKeys, setRevealedKeys] = useState<Record<string, boolean>>({});
  const [busyItem, setBusyItem] = useState<string | null>(null);
  const [confirmDeleteItem, setConfirmDeleteItem] = useState<ToolCollectionItem | null>(null);
  const [apiKeyInput, setApiKeyInput] = useState('');
  const [savingApiKey, setSavingApiKey] = useState(false);

  // Item Editor Modal state
  const [editingItem, setEditingItem] = useState<{
    isNew: boolean;
    item: ToolCollectionItem;
    templateIndex?: number;
  } | null>(null);
  const [itemForm, setItemForm] = useState<Record<string, string | number | boolean>>({});
  const [itemRawMode, setItemRawMode] = useState(false);
  const [itemRawText, setItemRawText] = useState('');
  const [itemRawError, setItemRawError] = useState<string | null>(null);
  const [templateSearch, setTemplateSearch] = useState('');

  useEscapeKey(Boolean(editingItem), () => setEditingItem(null));

  const loadSettings = async (preserveSection = true) => {
    setLoading(true);
    setError(null);
    try {
      const raw = await client.toolSettings(serviceId);
      // Docker runtime/env/volumes live in the Container tab (merged duplicates).
      const dup = ['docker_runtime', 'docker_env', 'docker_mounts'];
      const kept = raw.sections.filter((s) => !dup.includes(s.id));
      const res = kept.length > 0 ? { ...raw, sections: kept } : raw;
      setSuite(res);
      if (res.sections.length > 0) {
        const nextId =
          preserveSection && res.sections.some((s) => s.id === activeSectionId)
            ? activeSectionId
            : res.sections[0].id;
        setActiveSectionId(nextId);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load settings suite');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadSettings(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [serviceId]);

  const activeSection: ToolSettingsSection | undefined = useMemo(
    () => suite?.sections.find((s) => s.id === activeSectionId) ?? suite?.sections[0],
    [suite, activeSectionId]
  );

  // Sync formValues when activeSection changes
  useEffect(() => {
    if (!activeSection) return;
    if (activeSection.kind === 'form') {
      const next: Record<string, string | number | boolean> = {};
      for (const f of activeSection.fields ?? []) {
        next[f.key] = f.value;
      }
      setFormValues(next);
      setRawText(JSON.stringify(activeSection.raw ?? next, null, 2));
      setRawError(null);
      setDirty(false);
      setRawMode(false);
    }
  }, [activeSection]);

  const validateJsonObject = (text: string): { ok: true; value: Record<string, unknown> } | { ok: false; error: string } => {
    try {
      const parsed: unknown = JSON.parse(text);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return { ok: false, error: 'Raw JSON must be a JSON object ({ ... }).' };
      }
      return { ok: true, value: parsed as Record<string, unknown> };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : 'Invalid JSON syntax.' };
    }
  };

  const toggleSectionRawMode = () => {
    if (!activeSection) return;
    if (!rawMode) {
      const merged = { ...(activeSection.raw ?? {}), ...formValues };
      setRawText(JSON.stringify(merged, null, 2));
      setRawError(null);
      setRawMode(true);
    } else {
      const check = validateJsonObject(rawText);
      if (!check.ok) {
        setRawError(check.error);
        return;
      }
      const next: Record<string, string | number | boolean> = { ...formValues };
      for (const f of activeSection.fields ?? []) {
        if (f.key in check.value) {
          const v = check.value[f.key];
          if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') {
            next[f.key] = v;
          }
        }
      }
      setFormValues(next);
      setRawError(null);
      setRawMode(false);
    }
  };

  const toggleItemRawMode = () => {
    if (!editingItem) return;
    if (!itemRawMode) {
      const merged = { ...(editingItem.item.raw ?? {}), ...itemForm };
      setItemRawText(JSON.stringify(merged, null, 2));
      setItemRawError(null);
      setItemRawMode(true);
    } else {
      const check = validateJsonObject(itemRawText);
      if (!check.ok) {
        setItemRawError(check.error);
        return;
      }
      const next: Record<string, string | number | boolean> = { ...itemForm };
      for (const f of editingItem.item.fields) {
        if (f.key in check.value) {
          const v = check.value[f.key];
          if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') {
            next[f.key] = v;
          }
        }
      }
      setItemForm(next);
      setItemRawError(null);
      setItemRawMode(false);
    }
  };

  const notify = (ok: boolean, action: string, message: string) => {
    onActionResult({ ok, module: 'settings', action, message, data: {} });
  };

  const handleSaveForm = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeSection) return;
    let payload: Record<string, unknown> = formValues;
    if (rawMode) {
      const check = validateJsonObject(rawText);
      if (!check.ok) {
        setRawError(check.error);
        notify(false, 'save_settings', `Invalid JSON: ${check.error}`);
        return;
      }
      setRawError(null);
      payload = check.value;
    }
    setSaving(true);
    try {
      const res = await client.saveToolSettings(serviceId, activeSection.id, payload);
      notify(res.ok, 'save_settings', res.message);
      if (res.ok) {
        setDirty(false);
        await loadSettings(true);
      }
    } catch (err) {
      notify(false, 'save_settings', err instanceof Error ? err.message : 'Save error');
    } finally {
      setSaving(false);
    }
  };

  const initItemForm = (item: ToolCollectionItem, isNew: boolean, templateIndex?: number) => {
    const next: Record<string, string | number | boolean> = {};
    for (const f of item.fields) {
      next[f.key] = f.value;
    }
    setItemForm(next);
    setItemRawText(JSON.stringify(item.raw, null, 2));
    setItemRawError(null);
    setItemRawMode(false);
    setEditingItem({ isNew, item, templateIndex });
  };

  const openEditItem = (item: ToolCollectionItem) => {
    initItemForm(item, false);
  };

  const openCreateItem = () => {
    if (!activeSection) return;
    setTemplateSearch('');
    if (activeSection.createTemplates && activeSection.createTemplates.length > 0) {
      const tpl = activeSection.createTemplates[0];
      initItemForm(tpl, true, 0);
      return;
    }
    const isTag = activeSection.id === 'tag';
    const isRoot = activeSection.id === 'rootfolder';
    const isQbitCat = activeSection.id === 'qbit_categories';
    const isDockerEnv = activeSection.id === 'docker_env';
    const fields: ToolSettingField[] =
      activeSection.createFields && activeSection.createFields.length > 0
        ? activeSection.createFields
        : isTag
          ? [{ key: 'label', label: 'Tag Name', type: 'text', value: '' }]
          : isRoot
            ? [{ key: 'path', label: 'Folder Path', type: 'text', value: '' }]
            : isQbitCat
              ? [
                  { key: 'category', label: 'Category Name', type: 'text', value: '' },
                  { key: 'savePath', label: 'Save Path', type: 'text', value: '' },
                ]
              : isDockerEnv
                ? [
                    { key: 'key', label: 'Variable Name', type: 'text', value: '' },
                    { key: 'value', label: 'Value', type: 'text', value: '' },
                  ]
                : [{ key: 'name', label: 'Name', type: 'text', value: '' }];
    const blank: ToolCollectionItem = {
      id: '',
      title: `New ${activeSection.label}`,
      subtitle: '',
      fields,
      raw: {},
    };
    initItemForm(blank, true);
  };

  const handleSelectCreateTemplate = (idx: number) => {
    const templates = activeSection?.createTemplates;
    if (!templates || !templates[idx]) return;
    initItemForm(templates[idx], true, idx);
  };

  const handleSaveItem = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeSection || !editingItem) return;
    let payload: Record<string, unknown>;
    if (itemRawMode) {
      const check = validateJsonObject(itemRawText);
      if (!check.ok) {
        setItemRawError(check.error);
        notify(false, 'save_item', `Invalid JSON: ${check.error}`);
        return;
      }
      setItemRawError(null);
      payload = { raw: check.value };
    } else {
      payload =
        editingItem.isNew && Object.keys(editingItem.item.raw).length > 0
          ? { ...itemForm, __base__: editingItem.item.raw }
          : itemForm;
    }
    setSaving(true);
    try {
      const res = editingItem.isNew
        ? await client.createToolSettingItem(serviceId, activeSection.id, payload)
        : await client.updateToolSettingItem(serviceId, activeSection.id, editingItem.item.id, payload);

      notify(res.ok, editingItem.isNew ? 'create_item' : 'update_item', res.message);
      if (res.ok) {
        setEditingItem(null);
        await loadSettings(true);
      }
    } catch (err) {
      notify(false, 'save_item', err instanceof Error ? err.message : 'Failed to save item');
    } finally {
      setSaving(false);
    }
  };

  const handleToggleItem = async (item: ToolCollectionItem) => {
    if (!activeSection) return;
    setBusyItem(`toggle:${item.id}`);
    try {
      const nextEnabled = !item.enabled;
      const key =
        'Enabled' in item.raw
          ? 'Enabled'
          : 'enable' in item.raw
            ? 'enable'
            : 'enabled' in item.raw
              ? 'enabled'
              : 'enableRss' in item.raw
                ? 'enableRss'
                : 'enabled';
      const res = await client.updateToolSettingItem(serviceId, activeSection.id, item.id, {
        [key]: nextEnabled,
      });
      notify(res.ok, 'toggle_item', res.message);
      if (res.ok) await loadSettings(true);
    } catch (err) {
      notify(false, 'toggle_item', err instanceof Error ? err.message : 'Failed to toggle item.');
    } finally {
      setBusyItem(null);
    }
  };

  const handleTestItem = async (item: ToolCollectionItem) => {
    if (!activeSection) return;
    setBusyItem(`test:${item.id}`);
    try {
      const res = await client.testToolSettingItem(serviceId, activeSection.id, item.id);
      notify(res.ok, 'test_item', res.message);
    } catch (err) {
      notify(false, 'test_item', err instanceof Error ? err.message : 'Connection test failed.');
    } finally {
      setBusyItem(null);
    }
  };

  const handleDeleteItem = async (item: ToolCollectionItem) => {
    if (!activeSection) return;
    setBusyItem(`delete:${item.id}`);
    try {
      const res = await client.deleteToolSettingItem(serviceId, activeSection.id, item.id);
      notify(res.ok, 'delete_item', res.message);
      if (res.ok) await loadSettings(true);
      setConfirmDeleteItem(null);
    } catch (err) {
      notify(false, 'delete_item', err instanceof Error ? err.message : 'Failed to delete item.');
    } finally {
      setBusyItem(null);
    }
  };

  const renderField = (
    field: ToolSettingField,
    values: Record<string, string | number | boolean>,
    onChange: (key: string, val: string | number | boolean) => void
  ) => {
    const val = values[field.key] ?? field.value;
    if (field.type === 'boolean') {
      const checked = Boolean(val);
      return (
        <button
          key={field.key}
          type="button"
          onClick={() => onChange(field.key, !checked)}
          className="glass-well flex w-full items-center justify-between gap-3 rounded-xl px-3.5 py-3 text-left text-xs transition hover:border-[#8B5CF6]/40"
        >
          <div className="min-w-0 flex-1">
            <span className="block font-medium text-ng-primary">{field.label}</span>
            {field.help && <span className="mt-0.5 block text-[10px] text-ng-muted">{field.help}</span>}
          </div>
          <span className="neon-switch shrink-0" data-checked={checked}>
            <span className="neon-switch-thumb" />
          </span>
        </button>
      );
    }
    if (field.type === 'select' && field.options) {
      return (
        <div key={field.key} className="glass-well rounded-xl p-3">
          <label className="mb-1 block text-[11px] font-medium text-ng-muted">{field.label}</label>
          <select
            value={String(val)}
            onChange={(e) => onChange(field.key, e.target.value)}
            className="glass-input w-full rounded-lg px-2.5 py-1.5 text-xs"
          >
            {field.options.map((opt) => (
              <option key={opt} value={opt}>
                {opt}
              </option>
            ))}
          </select>
          {field.help && <p className="mt-1 text-[10px] text-ng-muted">{field.help}</p>}
        </div>
      );
    }
    const isPassword = field.type === 'password';
    const revealed = Boolean(revealedKeys[field.key]);
    return (
      <div key={field.key} className="glass-well rounded-xl p-3">
        <label className="mb-1 block text-[11px] font-medium text-ng-muted">{field.label}</label>
        <div className="flex items-center gap-1.5">
          <input
            type={isPassword && !revealed ? 'password' : field.type === 'number' ? 'number' : 'text'}
            step={field.type === 'number' ? 'any' : undefined}
            value={String(val ?? '')}
            required={field.key === 'name' && Boolean(editingItem)}
            onChange={(e) =>
              onChange(
                field.key,
                field.type === 'number' ? (e.target.value === '' ? 0 : Number(e.target.value)) : e.target.value
              )
            }
            className="glass-input w-full rounded-lg px-2.5 py-1.5 font-mono text-xs"
          />
          {isPassword && (
            <button
              type="button"
              onClick={() => setRevealedKeys((p) => ({ ...p, [field.key]: !revealed }))}
              className="btn-glass shrink-0 rounded-lg p-1.5 text-ng-muted hover:text-ng-primary"
              title={revealed ? 'Hide' : 'Reveal'}
            >
              {revealed ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
            </button>
          )}
        </div>
        {field.help && <p className="mt-1 text-[10px] text-ng-muted">{field.help}</p>}
      </div>
    );
  };

  if (loading && !suite) {
    return (
      <div className="glass-panel rounded-2xl p-8 text-center text-sm text-ng-secondary">
        Loading {serviceName} settings suite...
      </div>
    );
  }

  if (error) {
    return (
      <div className="glass-panel flex flex-wrap items-center justify-between gap-3 rounded-2xl border-[#FF2A85]/40 p-5 text-xs text-[#FF2A85]">
        <span>{error}</span>
        <button onClick={() => loadSettings(false)} className="btn-glass rounded-xl px-3 py-1.5 text-xs font-semibold">
          Retry
        </button>
      </div>
    );
  }

  if (!suite || (suite.sections.length === 0 && !suite.api_prompt)) {
    return (
      <div className="glass-panel rounded-2xl p-6 text-center text-xs text-ng-secondary">
        {suite?.message || `No native settings suite available for ${serviceName}. Use Service Config or Env & Volumes to manage this container.`}
      </div>
    );
  }

  const q = search.trim().toLowerCase();
  const filteredFields = (activeSection?.fields ?? []).filter(
    (f) => !q || f.label.toLowerCase().includes(q) || f.key.toLowerCase().includes(q)
  );
  const filteredItems = (activeSection?.items ?? []).filter(
    (it) => !q || it.title.toLowerCase().includes(q) || it.subtitle.toLowerCase().includes(q)
  );

  const handleSaveApiPrompt = async (e: React.FormEvent) => {
    e.preventDefault();
    const key = apiKeyInput.trim();
    if (!key) return;
    setSavingApiKey(true);
    try {
      const res = await client.dispatchAction('custom', 'set_service_api_key', {
        service_id: serviceId,
        api_key: key,
      });
      onActionResult(res);
      if (res.ok) {
        setApiKeyInput('');
        await loadSettings(false);
      }
    } catch (err) {
      notify(false, 'set_service_api_key', err instanceof Error ? err.message : 'Failed to save API key.');
    } finally {
      setSavingApiKey(false);
    }
  };

  return (
    <div className="space-y-4">
      {suite.api_prompt && (
        <form
          onSubmit={handleSaveApiPrompt}
          className="glass-panel rounded-2xl border-amber-500/40 p-4"
        >
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex items-start gap-2.5">
              <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-amber-500/15 text-amber-500">
                <KeyRound className="h-4 w-4" />
              </div>
              <div>
                <h4 className="text-xs font-bold text-ng-primary">
                  Connect {suite.api_prompt.label} for Full Settings
                </h4>
                <p className="mt-0.5 text-[11px] text-ng-secondary">{suite.api_prompt.hint}</p>
              </div>
            </div>
            <div className="flex w-full shrink-0 items-center gap-2 sm:w-auto">
              <input
                type="password"
                value={apiKeyInput}
                onChange={(e) => setApiKeyInput(e.target.value)}
                placeholder={suite.api_prompt.placeholder || 'Paste API key or token...'}
                className="glass-input w-full min-w-[210px] rounded-xl px-3 py-1.5 font-mono text-xs sm:w-56"
              />
              <button
                type="submit"
                disabled={savingApiKey || !apiKeyInput.trim()}
                className="btn-neon shrink-0 rounded-xl px-3.5 py-1.5 text-xs font-semibold disabled:opacity-50"
              >
                {savingApiKey ? 'Connecting...' : 'Connect'}
              </button>
            </div>
          </div>
        </form>
      )}
      {suite.message && (
        <div className="glass-panel rounded-2xl border-amber-500/35 px-4 py-3 text-xs text-amber-700 dark:text-amber-200">
          {suite.message}
        </div>
      )}
    {suite.sections.length > 0 && (
    <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
      {/* Left Section Navigator */}
      <div className="glass-panel rounded-2xl p-3 lg:col-span-3">
        <div className="mb-2.5 flex items-center justify-between px-1">
          <span className="inline-flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-ng-muted">
            <Settings2 className="h-3.5 w-3.5 text-[#8B5CF6] dark:text-[#00F0FF]" />
            Settings Suite
          </span>
          <button
            type="button"
            onClick={() => loadSettings(true)}
            disabled={loading}
            className="rounded-lg p-1 text-ng-muted hover:text-ng-primary"
            title="Refresh Settings"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
          </button>
        </div>

        <div className="flex gap-1.5 overflow-x-auto pb-1 lg:flex-col lg:overflow-x-visible lg:pb-0">
          {suite.sections.map((sec) => {
            const active = sec.id === activeSection?.id;
            const count = sec.kind === 'collection' ? sec.items?.length ?? 0 : sec.fields?.length ?? 0;
            return (
              <button
                key={sec.id}
                type="button"
                onClick={() => {
                  setActiveSectionId(sec.id);
                  setSearch('');
                }}
                className={`flex shrink-0 items-center justify-between gap-2 rounded-xl px-3 py-2 text-left text-xs font-semibold transition ${
                  active
                    ? 'btn-neon'
                    : 'text-ng-secondary hover:bg-[#8B5CF6]/10 hover:text-ng-primary'
                }`}
              >
                <span className="truncate">{sec.label}</span>
                <span
                  className={`rounded-md px-1.5 py-0.5 font-mono text-[10px] ${
                    active ? 'bg-white/20 text-white' : 'glass-well text-ng-muted'
                  }`}
                >
                  {count}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Right Active Section Editor */}
      {activeSection && (
        <div className="glass-panel rounded-2xl p-5 lg:col-span-9">
          <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="flex items-center gap-2 text-sm font-bold text-ng-primary">
                <Sliders className="h-4 w-4 text-[#8B5CF6] dark:text-[#00F0FF]" />
                {activeSection.label}
              </h3>
              {activeSection.description && (
                <p className="mt-0.5 text-xs text-ng-muted">{activeSection.description}</p>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <div className="relative">
                <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-ng-muted" />
                <input
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Filter settings..."
                  className="glass-input w-44 rounded-xl py-1.5 pl-8 pr-2.5 text-xs"
                />
              </div>

              {activeSection.kind === 'form' && (
                <button
                  type="button"
                  onClick={toggleSectionRawMode}
                  className={`btn-glass inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-semibold ${
                    rawMode ? 'border-[#8B5CF6]/60 text-[#8B5CF6] dark:text-[#00F0FF]' : ''
                  }`}
                >
                  <Code2 className="h-3.5 w-3.5" />
                  {rawMode ? 'Form View' : 'Raw JSON'}
                </button>
              )}

              {activeSection.kind === 'collection' && activeSection.canCreate && (
                <button
                  type="button"
                  onClick={openCreateItem}
                  className="btn-neon inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-semibold"
                >
                  <Plus className="h-3.5 w-3.5" />
                  {activeSection.id === 'jf_plugins'
                    ? 'Install Plugin'
                    : activeSection.id === 'jf_libraries'
                      ? 'Add Library'
                      : 'Add New'}
                </button>
              )}
            </div>
          </div>

          {activeSection.kind === 'form' ? (
            <form onSubmit={handleSaveForm} className="space-y-4">
              {rawMode ? (
                <div className="space-y-2">
                  <textarea
                    value={rawText}
                    onChange={(e) => {
                      const val = e.target.value;
                      setRawText(val);
                      setDirty(true);
                      const check = validateJsonObject(val);
                      setRawError(check.ok ? null : check.error);
                    }}
                    rows={18}
                    spellCheck={false}
                    className="glass-input w-full rounded-xl p-3 font-mono text-xs leading-relaxed"
                  />
                  {rawError && (
                    <p className="rounded-lg border border-[#FF2A85]/40 bg-[#FF2A85]/12 px-3 py-1.5 text-xs text-[#FF2A85]">
                      JSON Error: {rawError}
                    </p>
                  )}
                </div>
              ) : (
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  {filteredFields.map((field) =>
                    renderField(field, formValues, (key, val) => {
                      setFormValues((prev) => ({ ...prev, [key]: val }));
                      setDirty(true);
                    })
                  )}
                  {filteredFields.length === 0 && (
                    <p className="col-span-full py-6 text-center text-xs text-ng-muted">
                      No matching fields found.
                    </p>
                  )}
                </div>
              )}

              <div className="flex items-center justify-between border-t border-ng-subtle pt-3">
                <span className="text-[11px] text-ng-muted">
                  {dirty ? 'Unsaved changes' : 'In sync with container'}
                </span>
                <button
                  type="submit"
                  disabled={saving || (rawMode && Boolean(rawError))}
                  className="btn-neon inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-semibold disabled:opacity-50"
                >
                  <Save className="h-3.5 w-3.5" />
                  {saving ? 'Saving...' : `Save ${activeSection.label}`}
                </button>
              </div>
            </form>
          ) : (
            <div className="space-y-2.5">
              {filteredItems.map((item) => (
                <div
                  key={item.id}
                  className="glass-well flex flex-wrap items-center justify-between gap-3 rounded-xl px-4 py-3"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="truncate text-xs font-bold text-ng-primary">{item.title}</span>
                      {item.enabled !== undefined && item.enabled !== null && (
                        <span
                          className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                            item.enabled
                              ? 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-300'
                              : 'bg-slate-500/15 text-ng-muted'
                          }`}
                        >
                          {item.enabled ? 'Enabled' : 'Disabled'}
                        </span>
                      )}
                      {(item.badges ?? []).map((b) => (
                        <span
                          key={b}
                          className="rounded-md bg-[#8B5CF6]/15 px-1.5 py-0.5 font-mono text-[10px] text-[#8B5CF6] dark:text-violet-300"
                        >
                          {b}
                        </span>
                      ))}
                    </div>
                    {item.subtitle && (
                      <p className="mt-0.5 truncate font-mono text-[11px] text-ng-muted">{item.subtitle}</p>
                    )}
                  </div>

                  <div className="flex shrink-0 items-center gap-1.5">
                    {activeSection.canToggle && item.enabled !== undefined && item.enabled !== null && (
                      <button
                        type="button"
                        disabled={busyItem !== null}
                        onClick={() => handleToggleItem(item)}
                        className="mr-1 flex items-center"
                        title={item.enabled ? 'Disable' : 'Enable'}
                      >
                        <span className="neon-switch" data-checked={Boolean(item.enabled)}>
                          <span className="neon-switch-thumb" />
                        </span>
                      </button>
                    )}
                    {activeSection.canTest && (
                      <button
                        type="button"
                        disabled={busyItem !== null}
                        onClick={() => handleTestItem(item)}
                        className="btn-glass inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-[11px] font-semibold"
                        title="Test connection"
                      >
                        <Zap className="h-3 w-3 text-[#8B5CF6] dark:text-[#00F0FF]" />
                        {busyItem === `test:${item.id}` ? 'Testing...' : 'Test'}
                      </button>
                    )}
                    {(item.fields.length > 0 || Object.keys(item.raw).length > 0) && (
                      <button
                        type="button"
                        onClick={() => openEditItem(item)}
                        className="btn-glass inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-[11px] font-semibold"
                      >
                        <Pencil className="h-3 w-3" />
                        Edit
                      </button>
                    )}
                    {activeSection.canDelete && (
                      <button
                        type="button"
                        disabled={busyItem !== null}
                        onClick={() => setConfirmDeleteItem(item)}
                        className="rounded-lg border border-[#FF2A85]/35 bg-[#FF2A85]/10 p-1.5 text-[#FF2A85] transition hover:bg-[#FF2A85]/20 disabled:opacity-50"
                        title="Delete"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>
                </div>
              ))}
              {filteredItems.length === 0 && (
                <div className="py-8 text-center text-xs text-ng-muted">
                  No items in {activeSection.label}.
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* Item Edit / Create Modal */}
      {editingItem && (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/60 p-2 pb-[max(0.5rem,env(safe-area-inset-bottom))] pt-[max(0.5rem,env(safe-area-inset-top))] backdrop-blur-sm sm:items-center sm:p-4">
          <div className="glass-panel flex max-h-[92vh] max-h-[92dvh] w-full min-w-0 max-w-2xl flex-col overflow-hidden rounded-2xl p-4 sm:p-5">
            <div className="mb-4 flex flex-wrap items-start justify-between gap-2 border-b border-ng-subtle pb-3">
              <div className="min-w-0 flex-1">
                <h4 className="break-words text-sm font-bold text-ng-primary">
                  {editingItem.isNew ? `Add ${activeSection?.label}` : `Edit: ${editingItem.item.title}`}
                </h4>
                <p className="text-[11px] text-ng-muted">
                  Changes are written directly to {serviceName}&apos;s live API.
                </p>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={toggleItemRawMode}
                  className="btn-glass inline-flex items-center gap-1 rounded-xl px-2.5 py-1.5 text-xs font-semibold"
                >
                  <Code2 className="h-3.5 w-3.5" />
                  {itemRawMode ? 'Form' : 'Raw JSON'}
                </button>
                <button
                  type="button"
                  onClick={() => setEditingItem(null)}
                  className="btn-glass rounded-xl p-1.5 text-ng-muted hover:text-ng-primary"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>

            <form onSubmit={handleSaveItem} className="flex min-h-0 flex-1 flex-col gap-4">
              {editingItem.isNew && activeSection?.createTemplates && activeSection.createTemplates.length > 1 && !itemRawMode && (() => {
                const tq = templateSearch.trim().toLowerCase();
                const indexed = activeSection.createTemplates.map((tpl, idx) => ({ tpl, idx }));
                const filteredTemplates = tq
                  ? indexed.filter(
                      ({ tpl }) =>
                        tpl.title.toLowerCase().includes(tq) ||
                        tpl.subtitle.toLowerCase().includes(tq)
                    )
                  : indexed;
                return (
                  <div className="glass-well space-y-2 rounded-xl p-3">
                    <div className="flex items-center justify-between gap-2">
                      <label className="block text-[11px] font-medium text-ng-muted">
                        {activeSection.id === 'jf_plugins' ? 'Plugin Catalog' : 'Type / Implementation'}
                      </label>
                      {activeSection.createTemplates.length > 5 && (
                        <span className="font-mono text-[10px] text-ng-muted">
                          {filteredTemplates.length} / {activeSection.createTemplates.length}
                        </span>
                      )}
                    </div>
                    {activeSection.createTemplates.length > 5 && (
                      <div className="relative">
                        <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-ng-muted" />
                        <input
                          type="text"
                          value={templateSearch}
                          onChange={(e) => {
                            const nextQ = e.target.value;
                            setTemplateSearch(nextQ);
                            const nq = nextQ.trim().toLowerCase();
                            const firstMatch = activeSection.createTemplates?.findIndex(
                              (tpl) =>
                                !nq ||
                                tpl.title.toLowerCase().includes(nq) ||
                                tpl.subtitle.toLowerCase().includes(nq)
                            );
                            if (firstMatch !== undefined && firstMatch >= 0 && firstMatch !== editingItem.templateIndex) {
                              handleSelectCreateTemplate(firstMatch);
                            }
                          }}
                          placeholder="Search catalog (e.g. Bookshelf, AniList)..."
                          className="glass-input w-full rounded-lg py-1.5 pl-8 pr-2.5 text-xs"
                        />
                      </div>
                    )}
                    <select
                      value={editingItem.templateIndex ?? 0}
                      onChange={(e) => handleSelectCreateTemplate(Number(e.target.value))}
                      className="glass-input w-full rounded-lg px-2.5 py-1.5 text-xs"
                    >
                      {filteredTemplates.length > 0 ? (
                        filteredTemplates.map(({ tpl, idx }) => (
                          <option key={`${tpl.title}-${idx}`} value={idx}>
                            {tpl.title}{tpl.subtitle ? ` (${tpl.subtitle})` : ''}
                          </option>
                        ))
                      ) : (
                        <option value={editingItem.templateIndex ?? 0} disabled>
                          No matching items in catalog
                        </option>
                      )}
                    </select>
                  </div>
                );
              })()}
              <div className="min-h-0 min-w-0 flex-1 overflow-y-auto overflow-x-hidden pr-1">
                {itemRawMode ? (
                  <div className="space-y-2">
                    <textarea
                      value={itemRawText}
                      onChange={(e) => {
                        const val = e.target.value;
                        setItemRawText(val);
                        const check = validateJsonObject(val);
                        setItemRawError(check.ok ? null : check.error);
                      }}
                      rows={18}
                      spellCheck={false}
                      className="glass-input w-full rounded-xl p-3 font-mono text-xs leading-relaxed"
                    />
                    {itemRawError && (
                      <p className="rounded-lg border border-[#FF2A85]/40 bg-[#FF2A85]/12 px-3 py-1.5 text-xs text-[#FF2A85]">
                        JSON Error: {itemRawError}
                      </p>
                    )}
                  </div>
                ) : (
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 [&>*]:min-w-0">
                    {editingItem.item.fields.map((f) =>
                      renderField(f, itemForm, (k, v) =>
                        setItemForm((prev) => ({ ...prev, [k]: v }))
                      )
                    )}
                  </div>
                )}
              </div>

              <div className="flex items-center justify-end gap-2 border-t border-ng-subtle pt-3">
                <button
                  type="button"
                  onClick={() => setEditingItem(null)}
                  className="btn-glass rounded-xl px-3.5 py-2 text-xs font-semibold"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={saving || (itemRawMode && Boolean(itemRawError))}
                  className="btn-neon inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-semibold disabled:opacity-50"
                >
                  <CheckCircle2 className="h-3.5 w-3.5" />
                  {saving
                    ? activeSection?.id === 'jf_plugins' && editingItem.isNew
                      ? 'Installing...'
                      : 'Saving...'
                    : editingItem.isNew
                      ? activeSection?.id === 'jf_plugins'
                        ? 'Install'
                        : 'Create'
                      : 'Save Changes'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
      <ConfirmModal
        open={Boolean(confirmDeleteItem)}
        title={`Delete ${activeSection?.label ?? 'Item'}`}
        description={
          <>
            Are you sure you want to delete{' '}
            <strong className="text-ng-primary">{confirmDeleteItem?.title}</strong> from{' '}
            <strong className="text-ng-primary">{activeSection?.label}</strong>?
          </>
        }
        target={confirmDeleteItem?.title}
        confirmLabel="Delete"
        busyLabel="Deleting..."
        busy={Boolean(confirmDeleteItem && busyItem === `delete:${confirmDeleteItem.id}`)}
        onCancel={() => setConfirmDeleteItem(null)}
        onConfirm={() => {
          if (confirmDeleteItem) void handleDeleteItem(confirmDeleteItem);
        }}
      />
    </div>
    )}
    </div>
  );
}
