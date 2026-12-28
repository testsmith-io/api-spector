// Copyright (c) 2024-2026 Testsmith.io
// SPDX-License-Identifier: MIT

import React, { useState, useRef, useEffect } from 'react';
import { v4 as uuidv4 } from 'uuid';
import { useStore } from '../../store';
import { STORAGE_KEYS } from '../../lib/storage-keys';
import type { EnvVariable, Environment } from '../../../../shared/types';
import { MasterKeyModal } from './MasterKeyModal';
import { Modal } from '../common/Modal';
import { MoveVariableMenu } from '../common/MoveVariableMenu';
import { useConfirm } from '../common/useConfirm';
import { envRelPath, uniqueName } from '../../../../shared/naming-utils';
import { resolveEnvironmentChain } from '../../../../shared/environments';
import { useT } from '../../i18n';

const { electron } = window;

// Crypto helpers (Web Crypto API)

/** First 8 hex chars of SHA-256(value) - fingerprint only, not reversible. */
async function shortHash(value: string): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return Array.from(new Uint8Array(buf)).map(b => b.toString(16).padStart(2, '0')).join('').slice(0, 8);
}

function b64(buf: ArrayBuffer | Uint8Array): string {
  return btoa(String.fromCharCode(...new Uint8Array(buf instanceof ArrayBuffer ? buf : buf.buffer)));
}

/** Read-only display of a variable's value: encrypted secrets show dots, OS-env
 *  references show $NAME, everything else shows the plain value. */
function envVarDisplay(v: EnvVariable): string {
  if (v.secret && v.secretEncrypted) return '••••••••';
  if (v.envRef) return `$${v.envRef}`;
  return v.value ?? '';
}

/** Encrypt plaintext with AES-256-GCM (PBKDF2-derived key), returning base64
 *  fields for the env file. */
async function encryptSecret(plaintext: string, password: string): Promise<{
  secretEncrypted: string
  secretSalt: string
  secretIv: string
  secretHash: string
}> {
  const enc  = new TextEncoder();
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv   = crypto.getRandomValues(new Uint8Array(12));

  const keyMaterial = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveKey']);
  const key = await crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt, iterations: 100_000, hash: 'SHA-256' },
    keyMaterial,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt'],
  );
  const encrypted = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, enc.encode(plaintext));

  return {
    secretEncrypted: b64(encrypted),
    secretSalt: b64(salt),
    secretIv: b64(iv),
    secretHash: await shortHash(plaintext),
  };
}

// Source mode

type SourceMode = 'plain' | 'encrypted' | 'env'

function getSourceMode(v: EnvVariable): SourceMode {
  if (v.envRef  !== undefined) return 'env';
  if (v.secret)               return 'encrypted';
  return 'plain';
}

function clone(env: Environment): Environment {
  return JSON.parse(JSON.stringify(env));
}

// Component

export function EnvironmentEditor({ onClose }: { readonly onClose: () => void }) {
  const t = useT();
  const storeEnvs            = useStore(s => s.environments);
  const activeEnvironmentId  = useStore(s => s.activeEnvironmentId);
  const setActiveEnvironment = useStore(s => s.setActiveEnvironment);

  // All editing happens on this local draft (ordered). The store and disk are
  // only touched by Save, so Cancel/Escape/✕ discard every change cleanly.
  const [draft, setDraft] = useState<Environment[]>(() => Object.values(storeEnvs).map(e => clone(e.data)));

  // What existed on disk when the modal opened (id -> data + relPath), so Save
  // can tell new/changed/deleted apart and only rewrite files that changed.
  const original = useRef({
    order: Object.values(storeEnvs).map(e => e.data.id),
    data:  Object.fromEntries(Object.values(storeEnvs).map(e => [e.data.id, clone(e.data)])) as Record<string, Environment>,
    rel:   Object.fromEntries(Object.values(storeEnvs).map(e => [e.data.id, e.relPath])) as Record<string, string>,
  });

  const [selectedId, setSelectedId] = useState<string>(
    (activeEnvironmentId && storeEnvs[activeEnvironmentId]) ? activeEnvironmentId : (draft[0]?.id ?? '')
  );
  // Pending plaintext input per row (cleared after encrypting)
  const [secretInputs, setSecretInputs] = useState<Record<number, string>>({});
  // Row that just got saved
  const [savedIdx,     setSavedIdx]     = useState<number | null>(null);
  // Show master key setup modal for a pending row
  const [pendingEncryptIdx, setPendingEncryptIdx] = useState<number | null>(null);
  const [nameError, setNameError] = useState<string | null>(null);
  // Environment id being dragged to reorder the list.
  const [dragId, setDragId] = useState<string | null>(null);
  // Width of the environments list panel (resizable so long names stay readable).
  const [listWidth, setListWidth] = useState(() => {
    const n = Number(localStorage.getItem(STORAGE_KEYS.envListWidth));
    return n >= 150 && n <= 420 ? n : 176;
  });
  const resizing = useRef(false);
  const resizeStart = useRef({ x: 0, w: 0 });

  const { confirm, dialog: confirmDialog } = useConfirm();

  // Drag the divider to resize the list panel; clamp 150-420.
  useEffect(() => {
    function onMove(e: MouseEvent) {
      if (!resizing.current) return;
      setListWidth(Math.max(150, Math.min(420, resizeStart.current.w + (e.clientX - resizeStart.current.x))));
    }
    function onUp() {
      if (!resizing.current) return;
      resizing.current = false;
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
    }
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    return () => { window.removeEventListener('mousemove', onMove); window.removeEventListener('mouseup', onUp); };
  }, []);

  // Persist the panel width (per-machine), debounced so a drag doesn't thrash.
  useEffect(() => {
    const id = setTimeout(() => {
      try { localStorage.setItem(STORAGE_KEYS.envListWidth, String(listWidth)); } catch { /* ignore */ }
    }, 300);
    return () => clearTimeout(id);
  }, [listWidth]);

  const env = selectedId ? draft.find(e => e.id === selectedId) ?? null : null;

  // Inheritance summary for the selected environment: which parents its
  // extends chain resolves through, and how many variables come from them.
  const allEnvDatas = draft;
  let inheritSummary: string | null = null;
  if (env?.extends) {
    const parentNames: string[] = [];
    const seen = new Set<string>([env.name]);
    let parentName: string | undefined = env.extends;
    while (parentName && !seen.has(parentName)) {
      const parent = allEnvDatas.find(e => e.name === parentName);
      if (!parent) break;
      parentNames.push(parent.name);
      seen.add(parent.name);
      parentName = parent.extends;
    }
    if (parentNames.length > 0) {
      const ownKeys = new Set(env.variables.map(v => v.key));
      const resolved = resolveEnvironmentChain(env, allEnvDatas);
      const inheritedCount = resolved.variables.filter(v => !ownKeys.has(v.key)).length;
      inheritSummary = t('Inherits :count variable from :names|Inherits :count variables from :names', { count: inheritedCount, names: parentNames.join(', ') });
    }
  }

  // Variables inherited from the extends chain, each tagged with the nearest
  // parent providing it. `ancestorSource` maps every inherited key to its parent
  // so an own variable with the same key can be badged as an override.
  const ancestorSource = new Map<string, string>();
  const inheritedVars: { v: EnvVariable; from: string }[] = [];
  if (env) {
    const chain: typeof allEnvDatas = [];
    const seenNames = new Set<string>([env.name]);
    let parentName: string | undefined = env.extends;
    while (parentName && !seenNames.has(parentName)) {
      const parent = allEnvDatas.find(e => e.name === parentName);
      if (!parent) break;
      chain.push(parent);
      seenNames.add(parent.name);
      parentName = parent.extends;
    }
    for (const anc of chain) {
      for (const v of anc.variables) {
        if (!v.enabled || !v.key || ancestorSource.has(v.key)) continue;
        ancestorSource.set(v.key, anc.name);  // nearest parent wins
      }
    }
    const ownKeys = new Set(env.variables.map(v => v.key));
    for (const [key, from] of ancestorSource) {
      if (ownKeys.has(key)) continue;
      const v = chain.find(a => a.name === from)?.variables.find(x => x.key === key);
      if (v) inheritedVars.push({ v, from });
    }
  }

  // Draft mutators - everything edits local state only.

  function setEnv(id: string, data: Environment) {
    setDraft(d => d.map(e => e.id === id ? data : e));
  }

  function handleAdd() {
    const envName = uniqueName('New Environment', draft.map(e => e.name));
    const newEnv: Environment = { version: '1.0', id: uuidv4(), name: envName, variables: [] };
    setDraft(d => [...d, newEnv]);
    setSelectedId(newEnv.id);
    setSecretInputs({});
    setNameError(null);
  }

  function handleDuplicate(id: string) {
    const src = draft.find(e => e.id === id);
    if (!src) return;
    const dup: Environment = { ...clone(src), id: uuidv4(), name: uniqueName(src.name + ' (copy)', draft.map(e => e.name)) };
    setDraft(d => {
      const i = d.findIndex(e => e.id === id);
      const next = [...d];
      next.splice(i < 0 ? d.length : i + 1, 0, dup);
      return next;
    });
    setSelectedId(dup.id);
  }

  function handleDelete(id: string) {
    const name = draft.find(e => e.id === id)?.name ?? '';
    confirm(t('Delete environment ":name"?', { name }), () => {
      setDraft(d => {
        const next = d.filter(e => e.id !== id);
        if (selectedId === id) {
          const i = d.findIndex(e => e.id === id);
          setSelectedId(next[i]?.id ?? next[i - 1]?.id ?? next[0]?.id ?? '');
        }
        return next;
      });
    });
  }

  // Import a Postman environment export (.json) into the draft as a new
  // environment; nothing is written until Save.
  async function importFromPostman() {
    const imported = await electron.importPostmanEnvironment();
    if (!imported) return;
    const finalEnv: Environment = {
      ...imported,
      id: imported.id || uuidv4(),
      name: uniqueName(imported.name || t('Imported Environment'), draft.map(e => e.name)),
    };
    setDraft(d => [...d, finalEnv]);
    setSelectedId(finalEnv.id);
  }

  function updateVar(idx: number, patch: Partial<EnvVariable>) {
    if (!env) return;
    const vars = env.variables.map((v, i) => i === idx ? { ...v, ...patch } : v);
    setEnv(env.id, { ...env, variables: vars });
  }

  function addVar() {
    if (!env) return;
    const newVar: EnvVariable = { key: '', value: '', enabled: true };
    setEnv(env.id, { ...env, variables: [...env.variables, newVar] });
  }

  function removeVar(idx: number) {
    if (!env) return;
    setEnv(env.id, { ...env, variables: env.variables.filter((_, i) => i !== idx) });
  }

  function cycleSource(idx: number) {
    if (!env) return;
    const v = env.variables[idx];
    const current = getSourceMode(v);
    const next: SourceMode = current === 'plain' ? 'encrypted' : current === 'encrypted' ? 'env' : 'plain';

    if (next === 'plain') {
      updateVar(idx, { secret: false, secretEncrypted: undefined, secretSalt: undefined, secretIv: undefined, secretHash: undefined, envRef: undefined, value: '' });
    } else if (next === 'encrypted') {
      updateVar(idx, { secret: true, secretEncrypted: undefined, secretSalt: undefined, secretIv: undefined, secretHash: undefined, envRef: undefined, value: '' });
    } else {
      updateVar(idx, { secret: false, secretEncrypted: undefined, secretSalt: undefined, secretIv: undefined, secretHash: undefined, envRef: '', value: '' });
    }
    setSecretInputs(s => { const n = { ...s }; delete n[idx]; return n; });
  }

  // Store the encrypted fields on the row and clear the transient plaintext.
  function applyEncrypted(idx: number, fields: {
    secretEncrypted: string; secretSalt: string; secretIv: string; secretHash: string
  }) {
    updateVar(idx, { ...fields, value: '' });
    setSecretInputs(s => { const n = { ...s }; delete n[idx]; return n; });
    setSavedIdx(idx);
    setTimeout(() => setSavedIdx(null), 2500);
  }

  // Path used after the password prompt (no master key in the process): encrypt
  // in the renderer with the password the user just typed.
  async function doEncrypt(idx: number, password: string) {
    const plaintext = secretInputs[idx] ?? '';
    if (!plaintext) return;
    applyEncrypted(idx, await encryptSecret(plaintext, password));
  }

  async function saveEncrypted(idx: number) {
    const plaintext = secretInputs[idx] ?? '';
    if (!plaintext) return;

    const { set } = await electron.checkMasterKey();
    if (set) {
      // Master key already in the main process: encrypt there, no prompt.
      applyEncrypted(idx, await electron.encryptWithMasterKey(plaintext));
      return;
    }
    // No master key set - ask for a password, then encrypt in the renderer.
    setPendingEncryptIdx(idx);
  }

  function selectEnv(id: string) {
    setSelectedId(id);
    setSecretInputs({});
    setNameError(null);
  }

  // Reorder (drag to drop, or the up/down buttons). Order only lives in the
  // draft until Save writes it to the workspace manifest.
  function reorder(srcId: string, dstId: string) {
    if (srcId === dstId) return;
    setDraft(d => {
      const from = d.findIndex(e => e.id === srcId);
      const to   = d.findIndex(e => e.id === dstId);
      if (from < 0 || to < 0) return d;
      const next = [...d];
      const [moved] = next.splice(from, 1);
      next.splice(to, 0, moved);
      return next;
    });
  }

  function moveBy(idx: number, dir: -1 | 1) {
    setDraft(d => {
      const to = idx + dir;
      if (to < 0 || to >= d.length) return d;
      const next = [...d];
      [next[idx], next[to]] = [next[to], next[idx]];
      return next;
    });
  }

  // Path an environment is written to: keep its existing file when the name is
  // unchanged (no churn/orphan), otherwise derive a fresh name-based path.
  function relFor(e: Environment): string {
    const origData = original.current.data[e.id];
    const origRel  = original.current.rel[e.id];
    if (origRel && origData && origData.name === e.name) return origRel;
    return envRelPath(e.name, e.id);
  }

  // Commit the whole draft to the store + disk. Returns false if a name clash
  // blocks the save, so the caller keeps the modal open.
  async function saveAll(): Promise<boolean> {
    // Environment names must be unique (the file name and `extends` references
    // key off the name). Block the save and point at the first clash.
    const byName = new Map<string, number>();
    for (const e of draft) {
      const key = e.name.trim().toLowerCase();
      byName.set(key, (byName.get(key) ?? 0) + 1);
    }
    const clash = draft.find(e => (byName.get(e.name.trim().toLowerCase()) ?? 0) > 1);
    if (clash) {
      setSelectedId(clash.id);
      setNameError(t('":name" already exists', { name: clash.name.trim() }));
      return false;
    }
    setNameError(null);

    const draftIds = new Set(draft.map(e => e.id));

    // Delete files for environments that existed on open but are gone now.
    for (const id of original.current.order) {
      if (!draftIds.has(id)) {
        const rel = original.current.rel[id];
        if (rel) await electron.deleteWorkspaceFile(rel);
      }
    }

    // Write only new or changed environment files.
    for (const e of draft) {
      const origData = original.current.data[e.id];
      if (!origData || JSON.stringify(origData) !== JSON.stringify(e)) {
        await electron.saveEnvironment(relFor(e), e);
      }
    }

    // Rebuild the store record in draft order and sync the workspace manifest.
    const orderedRel = draft.map(relFor);
    useStore.setState(s => {
      const rec: typeof s.environments = {};
      draft.forEach((e, i) => { rec[e.id] = { relPath: orderedRel[i], data: clone(e) }; });
      s.environments = rec;
      if (s.workspace) s.workspace.environments = orderedRel;
      if (s.activeEnvironmentId && !rec[s.activeEnvironmentId]) s.activeEnvironmentId = null;
      return s;
    });

    // The selected environment becomes active (committed here, not on select).
    if (selectedId && draftIds.has(selectedId)) setActiveEnvironment(selectedId);

    const ws = useStore.getState().workspace;
    if (ws) await electron.saveWorkspace(ws);

    // Fold the just-saved state into the baseline so a second Save is a no-op.
    original.current = {
      order: draft.map(e => e.id),
      data:  Object.fromEntries(draft.map(e => [e.id, clone(e)])),
      rel:   Object.fromEntries(draft.map((e, i) => [e.id, orderedRel[i]])),
    };
    return true;
  }

  return (
    <>
      {confirmDialog}
      {pendingEncryptIdx !== null && (
        <MasterKeyModal
          onSuccess={async (password) => {
            setPendingEncryptIdx(null);
            await doEncrypt(pendingEncryptIdx, password);
          }}
          onCancel={() => setPendingEncryptIdx(null)}
        />
      )}

      <Modal
        onClose={onClose}
        closeOnEscape={pendingEncryptIdx === null}
        overlayClassName="bg-black/50 z-50 flex items-center justify-center"
        panelClassName="bg-surface-900 border border-surface-800 rounded-lg shadow-2xl flex w-[900px] max-w-[90vw] h-[600px] max-h-[85vh]"
      >
          {/* Sidebar */}
          <div style={{ width: listWidth }} className="flex flex-col flex-shrink-0 overflow-hidden">
            <div className="px-3 py-2 text-xs font-semibold text-surface-400 uppercase tracking-wider border-b border-surface-800">
              {t('Environments')}
            </div>
            <div className="flex-1 overflow-y-auto py-1">
              {draft.map((e, i) => (
                <div
                  key={e.id}
                  draggable
                  onDragStart={() => setDragId(e.id)}
                  onDragOver={ev => { if (dragId && dragId !== e.id) ev.preventDefault(); }}
                  onDrop={() => { if (dragId) reorder(dragId, e.id); setDragId(null); }}
                  onDragEnd={() => setDragId(null)}
                  className={`group flex items-center pr-1 transition-colors cursor-grab ${
                    selectedId === e.id ? 'bg-surface-800' : 'hover:bg-surface-800'
                  } ${dragId === e.id ? 'opacity-50' : ''}`}
                >
                  <button
                    onClick={() => selectEnv(e.id)}
                    className={`flex-1 text-left px-3 py-1.5 text-xs truncate ${
                      selectedId === e.id ? 'text-white' : 'text-surface-200'
                    }`}
                  >
                    {e.name}
                  </button>
                  <button
                    onClick={() => moveBy(i, -1)}
                    disabled={i === 0}
                    className="opacity-0 group-hover:opacity-100 disabled:opacity-20 text-surface-400 hover:text-white transition-all px-0.5 text-[10px] leading-none shrink-0"
                    title={t('Move up')}
                    aria-label={t('Move up')}
                  >▲</button>
                  <button
                    onClick={() => moveBy(i, 1)}
                    disabled={i === draft.length - 1}
                    className="opacity-0 group-hover:opacity-100 disabled:opacity-20 text-surface-400 hover:text-white transition-all px-0.5 text-[10px] leading-none shrink-0"
                    title={t('Move down')}
                    aria-label={t('Move down')}
                  >▼</button>
                  <button
                    onClick={() => handleDuplicate(e.id)}
                    className="opacity-0 group-hover:opacity-100 text-surface-400 hover:text-white transition-all px-1 text-xs leading-none shrink-0"
                    title={t('Duplicate environment')}
                  >⧉</button>
                  <button
                    onClick={() => handleDelete(e.id)}
                    className="opacity-0 group-hover:opacity-100 text-surface-400 hover:text-red-400 transition-all px-1 text-sm leading-none shrink-0"
                    title={t('Delete environment')}
                  >×</button>
                </div>
              ))}
            </div>
            <button
              onClick={handleAdd}
              className="px-3 py-2 text-xs text-surface-400 hover:text-white border-t border-surface-800 transition-colors text-left"
            >
              {t('+ Add environment')}
            </button>
            <button
              onClick={importFromPostman}
              className="px-3 py-2 text-xs text-surface-400 hover:text-white border-t border-surface-800 transition-colors text-left"
            >
              {t('Import from Postman')}
            </button>
          </div>

          {/* Resize divider for the list panel */}
          <div
            role="separator"
            aria-orientation="vertical"
            aria-label={t('Resize environment list')}
            tabIndex={0}
            onMouseDown={e => {
              resizing.current = true;
              resizeStart.current = { x: e.clientX, w: listWidth };
              document.body.style.cursor = 'col-resize';
              document.body.style.userSelect = 'none';
            }}
            onKeyDown={e => {
              const step = e.shiftKey ? 24 : 8;
              if (e.key === 'ArrowLeft')  { e.preventDefault(); setListWidth(w => Math.max(150, w - step)); }
              if (e.key === 'ArrowRight') { e.preventDefault(); setListWidth(w => Math.min(420, w + step)); }
            }}
            className="w-1 cursor-col-resize flex-shrink-0 border-r border-surface-800 hover:bg-blue-500/50 focus:bg-blue-500/60 focus:outline-none transition-colors"
          />

          {/* Main editor */}
          {env ? (
            <div className="flex-1 flex flex-col min-w-0">
              {/* Name bar */}
              <div className="px-4 py-2 border-b border-surface-800">
                <div className="flex items-center gap-3">
                  <input
                    value={env.name}
                    onChange={e => { setEnv(env.id, { ...env, name: e.target.value }); setNameError(null); }}
                    className={`flex-1 bg-surface-800 rounded px-2 py-1 text-sm font-semibold focus:outline-none focus:ring-1 ${
                      nameError ? 'ring-1 ring-red-500 focus:ring-red-500' : 'focus:ring-blue-500'
                    }`}
                    placeholder={t('Environment name')}
                  />
                  <button onClick={onClose} aria-label="Close" title="Close" className="text-surface-400 hover:text-white text-lg leading-none">×</button>
                </div>
                {nameError && <p className="text-[10px] text-red-400 mt-1">{nameError}</p>}

                {/* Extends: inherit variables from another environment */}
                <div className="flex items-center gap-2 mt-2">
                  <label className="text-[10px] uppercase tracking-wider text-surface-400 font-medium shrink-0">
                    {t('Extends')}
                  </label>
                  <select
                    value={env.extends ?? ''}
                    onChange={e => setEnv(env.id, { ...env, extends: e.target.value || undefined })}
                    className="bg-surface-800 border border-surface-700 rounded px-2 py-1 text-xs focus:outline-none focus:border-blue-500"
                  >
                    <option value="">{t('(none)')}</option>
                    {draft
                      .filter(other => other.id !== env.id)
                      .map(other => (
                        <option key={other.id} value={other.name}>{other.name}</option>
                      ))}
                  </select>
                </div>
                {inheritSummary && (
                  <p className="text-[10px] text-surface-400 mt-1">{inheritSummary}</p>
                )}
              </div>

              {/* Variables table */}
              <div className="flex-1 overflow-y-auto">
                <table className="w-full text-xs">
                  <thead>
                    <tr className="text-surface-400 text-left border-b border-surface-800">
                      <th className="px-3 py-2 w-8">{t('On')}</th>
                      {/* 224px fits ~25 chars; 144px truncated names like OAUTH2_CLIENT_SECRET. */}
                      <th className="px-2 py-2 w-56">{t('Variable')}</th>
                      <th className="px-2 py-2">{t('Value / Encrypted / Env var')}</th>
                      <th className="px-2 py-2 w-6"></th>
                    </tr>
                  </thead>
                  {env.variables.map((v, idx) => {
                    const mode = getSourceMode(v);
                    // Each variable gets its own <tbody> so its two rows hover
                    // and group together.
                    return (
                      <tbody key={idx} className="group border-b border-surface-800/50 hover:bg-surface-800/30">
                        <tr>
                          {/* Enabled */}
                          <td className="px-3 py-1.5">
                            <input
                              type="checkbox"
                              checked={v.enabled}
                              onChange={e => updateVar(idx, { enabled: e.target.checked })}
                              className="accent-blue-500"
                            />
                          </td>

                          {/* Key */}
                          <td className="px-2 py-1.5">
                            <input
                              value={v.key}
                              onChange={e => updateVar(idx, { key: e.target.value })}
                              placeholder={t('variable_name')}
                              className="w-full bg-surface-800 rounded px-2 py-1 font-mono focus:outline-none focus:ring-1 focus:ring-blue-500"
                            />
                            {v.key && ancestorSource.has(v.key) && (
                              <span
                                className="mt-1 inline-block text-[9px] uppercase tracking-wider text-amber-400/90"
                                title={t('This replaces the value inherited from :name.', { name: ancestorSource.get(v.key) })}
                              >
                                {t('overrides :name', { name: ancestorSource.get(v.key) })}
                              </span>
                            )}
                          </td>

                          {/* Value cell */}
                          <td className="px-2 py-1.5">
                            {mode === 'plain' && (
                              <input
                                value={v.value}
                                onChange={e => updateVar(idx, { value: e.target.value })}
                                placeholder={t('value')}
                                className="w-full bg-surface-800 rounded px-2 py-1 font-mono focus:outline-none focus:ring-1 focus:ring-blue-500"
                              />
                            )}

                            {mode === 'encrypted' && (
                              <div className="flex items-center gap-1.5">
                                <input
                                  type="password"
                                  value={secretInputs[idx] ?? ''}
                                  onChange={e => setSecretInputs(s => ({ ...s, [idx]: e.target.value }))}
                                  placeholder={
                                    v.secretHash
                                      ? t('Encrypted  ·  sha256: :hash…', { hash: v.secretHash })
                                      : t('Enter secret value to encrypt…')
                                  }
                                  className="flex-1 bg-surface-800 rounded px-2 py-1 font-mono focus:outline-none focus:ring-1 focus:ring-blue-500"
                                />
                                <button
                                  onClick={() => saveEncrypted(idx)}
                                  disabled={!secretInputs[idx]}
                                  className="px-2 py-1 bg-blue-700 hover:bg-blue-600 disabled:opacity-40 rounded whitespace-nowrap transition-colors"
                                >
                                  {savedIdx === idx ? t('✓ Saved') : t('Encrypt')}
                                </button>
                                {v.secretHash && savedIdx !== idx && (
                                  <span
                                    className="text-[10px] text-emerald-400 font-mono shrink-0"
                                    title={t('SHA-256 fingerprint of encrypted value: :hash…', { hash: v.secretHash })}
                                  >
                                    ●&nbsp;{v.secretHash}…
                                  </span>
                                )}
                              </div>
                            )}

                            {mode === 'env' && (
                              <div className="flex items-center gap-1 font-mono">
                                <span className="text-surface-400 select-none">$</span>
                                <input
                                  value={v.envRef ?? ''}
                                  onChange={e => updateVar(idx, { envRef: e.target.value })}
                                  placeholder={t('OS_ENV_VAR_NAME')}
                                  className="flex-1 bg-surface-800 rounded px-2 py-1 focus:outline-none focus:ring-1 focus:ring-blue-500"
                                />
                                <span
                                  className="text-[10px] text-surface-400 shrink-0"
                                  title={t('Value read from OS env at send-time. Never stored in project.')}
                                >
                                  process.env
                                </span>
                              </div>
                            )}
                          </td>

                          {/* Move + Delete */}
                          <td className="px-2 py-1.5">
                            <div className="flex items-center gap-1 justify-end">
                              {v.key.trim() && env && (
                                <MoveVariableMenu
                                  from={{ kind: 'environment', environmentId: env.id }}
                                  name={v.key.trim()}
                                  onMoved={() => removeVar(idx)}
                                  buttonClassName="text-[9px] uppercase tracking-wider text-surface-500 hover:text-blue-400 border border-surface-700 hover:border-blue-500/40 rounded px-1 py-px opacity-0 group-hover:opacity-100 transition-all"
                                />
                              )}
                              <button
                                onClick={() => removeVar(idx)}
                                className="text-surface-400 hover:text-red-400 opacity-0 group-hover:opacity-100 transition-all"
                              >×</button>
                            </div>
                          </td>
                        </tr>

                        {/* Row 2: description + source-mode toggle, under the
                            Value cell. */}
                        <tr>
                          <td></td>
                          <td colSpan={2} className="px-2 pb-2">
                            <div className="flex items-center gap-2">
                              <input
                                value={v.description ?? ''}
                                onChange={e => updateVar(idx, { description: e.target.value })}
                                placeholder={t('Optional description…')}
                                className="flex-1 bg-surface-800/50 rounded px-2 py-1 text-[10px] text-surface-300 placeholder-surface-600 focus:outline-none focus:ring-1 focus:ring-blue-500/50"
                              />
                              <button
                                onClick={() => cycleSource(idx)}
                                title={
                                  mode === 'plain'     ? t('Plain text - click to switch to encrypted secret')  :
                                  mode === 'encrypted' ? t('Encrypted secret - click to switch to env var ref') :
                                                         t('OS env var reference - click to switch to plain text')
                                }
                                className="flex items-center justify-center gap-1 px-1.5 py-0.5 rounded border transition-colors text-[10px] font-medium w-16 shrink-0 border-surface-700 hover:border-surface-500"
                              >
                                {mode === 'plain'     && <span>{t('abc')}</span>}
                                {mode === 'encrypted' && <><span className="text-amber-400">🔒</span><span className="text-amber-400">{t('enc')}</span></>}
                                {mode === 'env'       && <><span className="text-blue-400">$</span><span className="text-blue-400">{t('env')}</span></>}
                              </button>
                            </div>
                          </td>
                          <td></td>
                        </tr>
                      </tbody>
                    );
                  })}
                </table>

                <button
                  onClick={addVar}
                  className="mx-3 my-2 text-xs text-surface-400 hover:text-white transition-colors"
                >
                  {t('+ Add variable')}
                </button>

                {/* Inherited variables, read-only, from the extends chain. Add a
                    variable with the same name above to override one. */}
                {inheritedVars.length > 0 && (
                  <div className="px-3 pb-3">
                    <div className="text-[10px] uppercase tracking-wider text-surface-500 font-medium mt-1 mb-1.5 flex items-center gap-1.5">
                      <span>{t('Inherited from parents')}</span>
                      <span className="text-surface-600 normal-case tracking-normal">({inheritedVars.length})</span>
                    </div>
                    <table className="w-full text-xs">
                      <tbody>
                        {inheritedVars.map(({ v, from }) => (
                          <tr key={'inh:' + v.key} className="border-b border-surface-800/40">
                            <td className="px-2 py-1 w-56 font-mono text-surface-400 align-top">{v.key}</td>
                            <td className="px-2 py-1 font-mono text-surface-500 break-all align-top">{envVarDisplay(v)}</td>
                            <td className="px-2 py-1 w-36 text-right align-top">
                              <span
                                className="text-[9px] uppercase tracking-wider text-sky-300/90 border border-sky-500/30 rounded px-1 py-px whitespace-nowrap"
                                title={t('Defined in the parent environment :name', { name: from })}
                              >
                                {t('from :name', { name: from })}
                              </span>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                    <p className="text-[10px] text-surface-600 mt-1.5">
                      {t('These come from the parent environment. Add a variable with the same name above to override it here.')}
                    </p>
                  </div>
                )}
              </div>

              {/* Usage hint */}
              <div className="px-4 py-2 border-t border-surface-800 bg-surface-950/50 flex flex-col gap-0.5">
                <p className="text-[10px] text-surface-400">
                  {t('Use')} <code className="text-surface-200">{'{{variable_name}}'}</code> {t('in URLs, headers, and body.')}
                </p>
                <p className="text-[10px] text-surface-400">
                  <span className="text-amber-400">{t('🔒 Encrypted')}</span>{t(': AES-256-GCM, key from')}{' '}
                  <code className="text-surface-200">API_SPECTOR_MASTER_KEY</code>.
                </p>
                <p className="text-[10px] text-surface-400">
                  <span className="text-blue-400">{t('$ Env var')}</span>{t(': read from')}{' '}
                  <code className="text-surface-200">process.env</code> {t('at send-time. Ideal for CI/CD.')}
                </p>
              </div>

              {/* Footer */}
              <div className="px-4 py-2 border-t border-surface-800 flex justify-end gap-2">
                <button onClick={onClose} className="px-3 py-1.5 text-xs text-surface-400 hover:text-white">
                  {t('Cancel')}
                </button>
                <button
                  onClick={async () => { if (await saveAll()) onClose(); }}
                  className="px-3 py-1.5 text-xs bg-blue-600 hover:bg-blue-500 rounded transition-colors"
                >
                  {t('Save')}
                </button>
              </div>
            </div>
          ) : (
            <div className="flex-1 flex flex-col items-center justify-center gap-3 text-surface-400 text-xs">
              <p>{t('No environment selected.')}</p>
              <button
                onClick={handleAdd}
                className="text-blue-400 hover:text-blue-300"
              >
                {t('+ Create environment')}
              </button>
            </div>
          )}
      </Modal>
    </>
  );
}
