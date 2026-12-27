import { preferences } from '../services/preferences';
import { useEffect, useRef, useState } from 'react';
import {
  Bookmark,
  Check,
  ChevronDown,
  Copy,
  Download,
  Pencil,
  Plus,
  Star,
  Trash2,
  Upload,
} from 'lucide-react';

export interface SavedPreset<T> {
  id: string;
  name: string;
  builtIn?: boolean;
  isDefault?: boolean;
  data: T;
}

interface PresetEnvelope<T> {
  version: 1;
  presets: SavedPreset<T>[];
}

export function loadSavedPresets<T>(storageKey: string): SavedPreset<T>[] {
  try {
    const raw = preferences.getItem(storageKey);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as PresetEnvelope<T>;
    if (parsed?.version === 1 && Array.isArray(parsed.presets)) {
      return parsed.presets.filter((p) => p && typeof p.id === 'string' && typeof p.name === 'string' && p.data != null);
    }
    return [];
  } catch {
    return [];
  }
}

export function persistSavedPresets<T>(storageKey: string, presets: SavedPreset<T>[]) {
  try {
    const envelope: PresetEnvelope<T> = { version: 1, presets: presets.filter((p) => !p.builtIn) };
    preferences.setItem(storageKey, JSON.stringify(envelope));
  } catch {
    // Ignore storage errors in restricted contexts.
  }
}

/**
 * Unified Saved Presets Manager used by both Overview and Service Topology.
 * Supports built-in presets, Save As, Update, Rename, Duplicate, Set Default, Delete, Export/Import JSON.
 */
export function PresetSwitcher<T>({
  storageKey,
  builtIns,
  activeId,
  dirty = false,
  getCurrentData,
  onApply,
}: {
  storageKey: string;
  builtIns: SavedPreset<T>[];
  activeId: string;
  dirty?: boolean;
  getCurrentData: () => T;
  onApply: (preset: SavedPreset<T>) => void;
}) {
  const [open, setOpen] = useState(false);
  const [customs, setCustoms] = useState<SavedPreset<T>[]>(() => loadSavedPresets<T>(storageKey));
  const [creating, setCreating] = useState(false);
  const [newName, setNewName] = useState('');
  const [makeDefault, setMakeDefault] = useState(false);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameText, setRenameText] = useState('');
  const rootRef = useRef<HTMLDivElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const allPresets = [...builtIns, ...customs];
  const activePreset = allPresets.find((p) => p.id === activeId) ?? builtIns[0];

  useEffect(() => {
    if (!open) return;
    const onOutside = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpen(false);
        setCreating(false);
        setRenamingId(null);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpen(false);
        setCreating(false);
        setRenamingId(null);
      }
    };
    document.addEventListener('mousedown', onOutside);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onOutside);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  function commit(nextCustoms: SavedPreset<T>[]) {
    setCustoms(nextCustoms);
    persistSavedPresets(storageKey, nextCustoms);
  }

  function handleSaveNew(e: React.FormEvent) {
    e.preventDefault();
    const trimmed = newName.trim();
    if (!trimmed) return;
    const slug = `${trimmed.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 28)}-${Date.now().toString(36)}`;
    const nextItem: SavedPreset<T> = {
      id: slug,
      name: trimmed,
      isDefault: makeDefault,
      data: getCurrentData(),
    };
    const next = [...customs.map((p) => (makeDefault ? { ...p, isDefault: false } : p)), nextItem];
    commit(next);
    setNewName('');
    setMakeDefault(false);
    setCreating(false);
    onApply(nextItem);
  }

  function handleOverwrite(id: string) {
    const updated = customs.map((p) => (p.id === id ? { ...p, data: getCurrentData() } : p));
    commit(updated);
  }

  function handleDuplicate(preset: SavedPreset<T>) {
    const copy: SavedPreset<T> = {
      id: `${preset.id}-copy-${Date.now().toString(36)}`,
      name: `${preset.name} (copy)`,
      data: preset.data,
    };
    commit([...customs, copy]);
  }

  function handleRename(id: string) {
    const trimmed = renameText.trim();
    if (!trimmed) {
      setRenamingId(null);
      return;
    }
    commit(customs.map((p) => (p.id === id ? { ...p, name: trimmed } : p)));
    setRenamingId(null);
  }

  function handleSetDefault(id: string) {
    commit(customs.map((p) => ({ ...p, isDefault: p.id === id })));
  }

  function handleDelete(id: string) {
    commit(customs.filter((p) => p.id !== id));
    if (activeId === id && builtIns[0]) onApply(builtIns[0]);
  }

  function handleExportJson() {
    const payload = { version: 1, presets: customs };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${storageKey}.json`;
    a.click();
    URL.revokeObjectURL(url);
  }

  function handleImportFile(file: File | undefined) {
    if (!file) return;
    file.text().then((text) => {
      try {
        const parsed = JSON.parse(text) as PresetEnvelope<T>;
        if (parsed?.version === 1 && Array.isArray(parsed.presets)) {
          const valid = parsed.presets.filter((p) => p && p.name && p.data != null).map((p) => ({
            ...p,
            builtIn: false,
            id: `${p.id || 'imp'}-${Date.now().toString(36)}`,
          }));
          if (valid.length) commit([...customs, ...valid]);
        }
      } catch {
        // Ignore invalid JSON imports.
      }
    });
  }

  return (
    <div ref={rootRef} className="relative">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        className="tp-button min-h-9 gap-1.5 px-2.5 text-xs"
        aria-expanded={open}
        aria-haspopup="menu"
        title="Switch or save layout presets"
      >
        <Bookmark size={13} aria-hidden="true" style={{ color: 'var(--tp-accent)' }} />
        <span className="max-w-[9rem] truncate">{activePreset?.name ?? 'Presets'}</span>
        {dirty && <span className="h-1.5 w-1.5 rounded-full" style={{ background: 'var(--tp-warning)' }} title="Modified" />}
        <ChevronDown size={13} className="text-slate-400" aria-hidden="true" />
      </button>

      {open && (
        <div
          role="menu"
          className="absolute right-0 top-10 z-40 w-72 overflow-hidden rounded-xl border text-xs"
          style={{
            borderColor: 'var(--tp-border-strong)',
            background: 'var(--tp-surface)',
            boxShadow: 'var(--tp-shadow-dialog)',
          }}
        >
          <div className="max-h-72 overflow-y-auto p-2 space-y-2">
            <div>
              <p className="px-2 pb-1 text-[10px] font-semibold uppercase tracking-wider text-slate-400">Built-in presets</p>
              {builtIns.map((p) => (
                <div key={p.id} className="flex items-center justify-between gap-1 rounded-lg px-2 py-1.5 hover:bg-[var(--tp-surface-elevated)]">
                  <button
                    type="button"
                    className="flex min-w-0 flex-1 items-center gap-1.5 text-left font-medium text-white"
                    onClick={() => { onApply(p); setOpen(false); }}
                  >
                    {activeId === p.id && <Check size={12} style={{ color: 'var(--tp-signal)' }} />}
                    <span className="truncate">{p.name}</span>
                  </button>
                  <button type="button" aria-label={`Duplicate ${p.name}`} title="Duplicate preset" onClick={() => handleDuplicate(p)} className="text-slate-400 hover:text-white p-0.5">
                    <Copy size={11} aria-hidden="true" />
                  </button>
                </div>
              ))}
            </div>

            {customs.length > 0 && (
              <div className="border-t pt-2" style={{ borderColor: 'var(--tp-border)' }}>
                <p className="px-2 pb-1 text-[10px] font-semibold uppercase tracking-wider text-slate-400">Saved views</p>
                {customs.map((p) => (
                  <div key={p.id} className="flex items-center justify-between gap-1 rounded-lg px-2 py-1.5 hover:bg-[var(--tp-surface-elevated)]">
                    {renamingId === p.id ? (
                      <form
                        className="flex flex-1 gap-1"
                        onSubmit={(e) => { e.preventDefault(); handleRename(p.id); }}
                      >
                        <input
                          autoFocus
                          aria-label="Rename preset"
                          value={renameText}
                          onChange={(e) => setRenameText(e.target.value)}
                          className="tp-input min-w-0 flex-1 rounded border px-1.5 py-0.5 text-xs"
                          style={{ minBlockSize: '26px' }}
                        />
                        <button type="submit" className="tp-button min-h-6 px-2 text-[10px]">OK</button>
                      </form>
                    ) : (
                      <>
                        <button
                          type="button"
                          className="flex min-w-0 flex-1 items-center gap-1.5 text-left font-medium text-white"
                          onClick={() => { onApply(p); setOpen(false); }}
                        >
                          {activeId === p.id && <Check size={12} style={{ color: 'var(--tp-signal)' }} />}
                          <span className="truncate">{p.name}</span>
                          {p.isDefault && <Star size={10} style={{ color: 'var(--tp-warning)' }} aria-label="Default" />}
                        </button>
                        <div className="flex items-center gap-1">
                          {activeId === p.id && dirty && (
                            <button type="button" title="Update with current changes" onClick={() => handleOverwrite(p.id)} className="rounded px-1 text-[10px] font-semibold" style={{ color: 'var(--tp-accent-text)' }}>
                              Save
                            </button>
                          )}
                          <button type="button" aria-label={`Set ${p.name} as default`} title="Set as default" onClick={() => handleSetDefault(p.id)} className="text-slate-400 hover:text-white p-0.5"><Star size={11} aria-hidden="true" /></button>
                          <button type="button" aria-label={`Rename ${p.name}`} title="Rename" onClick={() => { setRenamingId(p.id); setRenameText(p.name); }} className="text-slate-400 hover:text-white p-0.5"><Pencil size={11} aria-hidden="true" /></button>
                          <button type="button" aria-label={`Delete ${p.name}`} title="Delete" onClick={() => handleDelete(p.id)} className="text-slate-400 hover:text-rose-300 p-0.5"><Trash2 size={11} aria-hidden="true" /></button>
                        </div>
                      </>
                    )}
                  </div>
                ))}
              </div>
            )}

            {creating ? (
              <form onSubmit={handleSaveNew} className="space-y-2 border-t p-2 pt-2.5" style={{ borderColor: 'var(--tp-border)' }}>
                <input
                  autoFocus
                  required
                  aria-label="Preset name"
                  placeholder="Preset name (e.g. Load Test)"
                  value={newName}
                  onChange={(e) => setNewName(e.target.value)}
                  className="tp-input w-full rounded border px-2 py-1 text-xs"
                  style={{ minBlockSize: '30px' }}
                />
                <label className="flex items-center gap-2 text-[11px] text-slate-400">
                  <input type="checkbox" checked={makeDefault} onChange={(e) => setMakeDefault(e.target.checked)} />
                  Set as my default view
                </label>
                <div className="flex justify-end gap-1.5">
                  <button type="button" className="tp-button min-h-7 px-2 text-[11px]" onClick={() => setCreating(false)}>Cancel</button>
                  <button type="submit" className="tp-button tp-button-primary min-h-7 px-2.5 text-[11px]">Save</button>
                </div>
              </form>
            ) : (
              <div className="flex flex-wrap items-center justify-between gap-1 border-t pt-2" style={{ borderColor: 'var(--tp-border)' }}>
                <button type="button" onClick={() => setCreating(true)} className="tp-button tp-button-primary min-h-7 flex-1 justify-center px-2 text-[11px]">
                  <Plus size={12} aria-hidden="true" />
                  Save as Preset
                </button>
                <button type="button" aria-label="Export custom presets JSON" title="Export custom presets JSON" onClick={handleExportJson} className="tp-icon-button h-7 w-7">
                  <Download size={12} aria-hidden="true" />
                </button>
                <button type="button" aria-label="Import presets JSON" title="Import presets JSON" onClick={() => fileRef.current?.click()} className="tp-icon-button h-7 w-7">
                  <Upload size={12} aria-hidden="true" />
                </button>
                <input ref={fileRef} type="file" accept="application/json" className="hidden" onChange={(e) => { handleImportFile(e.target.files?.[0]); e.currentTarget.value = ''; }} />
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
