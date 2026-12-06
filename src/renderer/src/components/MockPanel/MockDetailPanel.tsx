// Copyright (c) 2024-2026 Testsmith.io
// SPDX-License-Identifier: MIT

import React, { useState, useMemo, useEffect } from 'react';
import CodeMirror from '@uiw/react-codemirror';
import { json } from '@codemirror/lang-json';
import { javascript } from '@codemirror/lang-javascript';
import { oneDark } from '@codemirror/theme-one-dark';
import { useStore } from '../../store';
import type { MockRoute, MockServer, MockHit, MockFieldMatcher, MockBodyMatcher } from '../../../../shared/types';
import { v4 as uuidv4 } from 'uuid';
import { getMethodColor, getStatusColor } from '../../../../shared/colors';
import { cloudEnabled } from '../../lib/cloud-push';
import { PushToCloudModal } from './PushToCloudModal';
import { useT } from '../../i18n';
import { useConfirm } from '../common/useConfirm';
import {
  mockBodyCompletionExtension,
  mockScriptCompletionExtension,
} from '../RequestBuilder/atCompletions';

const { electron } = window;

const METHODS_PLUS_ANY = ['ANY', 'GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS', 'QUERY'] as const;

const MOCK_FAULTS = [
  'EMPTY_RESPONSE', 'MALFORMED_RESPONSE_CHUNK', 'RANDOM_DATA_THEN_CLOSE', 'CONNECTION_RESET_BY_PEER',
] as const;

const FIELD_OPS = ['equals', 'contains', 'matches', 'present', 'absent'] as const;
const BODY_OPS  = ['equals', 'contains', 'matches', 'jsonpath'] as const;

// Match condition editors

const inputCls = 'bg-surface-800 border border-surface-700 rounded px-2 py-1 text-sm font-mono focus:outline-none focus:border-blue-500 placeholder-surface-700';
const opCls    = 'bg-surface-800 border border-surface-700 rounded px-1.5 py-1 text-xs focus:outline-none focus:border-blue-500';

/** Editable list of header or query matchers. */
function FieldMatchers({
  label, keyPlaceholder, matchers, onChange,
}: {
  readonly label: string
  readonly keyPlaceholder: string
  readonly matchers: MockFieldMatcher[]
  readonly onChange: (next: MockFieldMatcher[] | undefined) => void
}) {
  const t = useT();
  const list = matchers ?? [];
  const set = (next: MockFieldMatcher[]) => onChange(next.length ? next : undefined);
  return (
    <div>
      <p className="text-[10px] text-surface-500 mb-1">{label}</p>
      {list.map((m, i) => (
        <div key={i} className="flex gap-2 mb-1.5 items-center">
          <input
            value={m.key}
            onChange={e => set(list.map((x, j) => j === i ? { ...x, key: e.target.value } : x))}
            placeholder={keyPlaceholder}
            className={`flex-1 ${inputCls}`}
          />
          <select
            value={m.op}
            onChange={e => set(list.map((x, j) => j === i ? { ...x, op: e.target.value as MockFieldMatcher['op'] } : x))}
            className={opCls}
          >
            {FIELD_OPS.map(o => <option key={o} value={o}>{o}</option>)}
          </select>
          {m.op !== 'present' && m.op !== 'absent' && (
            <input
              value={m.value ?? ''}
              onChange={e => set(list.map((x, j) => j === i ? { ...x, value: e.target.value } : x))}
              placeholder={t('value')}
              className={`flex-1 ${inputCls}`}
            />
          )}
          <button
            onClick={() => set(list.filter((_, j) => j !== i))}
            className="text-surface-600 hover:text-red-400 px-1 text-sm"
          >✕</button>
        </div>
      ))}
      <button
        onClick={() => set([...list, { key: '', op: 'equals', value: '' }])}
        className="text-xs text-blue-400 hover:text-blue-300"
      >{t('+ Add condition')}</button>
    </div>
  );
}

/** Editable list of body matchers. */
function BodyMatchers({
  matchers, onChange,
}: {
  readonly matchers: MockBodyMatcher[]
  readonly onChange: (next: MockBodyMatcher[] | undefined) => void
}) {
  const t = useT();
  const list = matchers ?? [];
  const set = (next: MockBodyMatcher[]) => onChange(next.length ? next : undefined);
  return (
    <div>
      <p className="text-[10px] text-surface-500 mb-1">{t('Body')}</p>
      {list.map((m, i) => (
        <div key={i} className="flex gap-2 mb-1.5 items-center">
          <select
            value={m.op}
            onChange={e => set(list.map((x, j) => j === i ? { ...x, op: e.target.value as MockBodyMatcher['op'] } : x))}
            className={opCls}
          >
            {BODY_OPS.map(o => <option key={o} value={o}>{o}</option>)}
          </select>
          {m.op === 'jsonpath' && (
            <input
              value={m.path ?? ''}
              onChange={e => set(list.map((x, j) => j === i ? { ...x, path: e.target.value } : x))}
              placeholder={t('path e.g. user.id')}
              className={`flex-1 ${inputCls}`}
            />
          )}
          <input
            value={m.value ?? ''}
            onChange={e => set(list.map((x, j) => j === i ? { ...x, value: e.target.value } : x))}
            placeholder={m.op === 'jsonpath' ? t('expected (optional)') : t('value')}
            className={`flex-1 ${inputCls}`}
          />
          <button
            onClick={() => set(list.filter((_, j) => j !== i))}
            className="text-surface-600 hover:text-red-400 px-1 text-sm"
          >✕</button>
        </div>
      ))}
      <button
        onClick={() => set([...list, { op: 'contains', value: '' }])}
        className="text-xs text-blue-400 hover:text-blue-300"
      >{t('+ Add condition')}</button>
    </div>
  );
}

// Route row

// A route row. Controlled by the panel: `editing`/`draft`/`setDraft` are lifted
// so the Save/Cancel/Delete action bar can live in the panel footer (outside the
// scroll). When not editing, `draft` equals `route` (only used for display).
function RouteRow({
  route,
  editing,
  draft,
  setDraft,
  onEdit,
  onDelete,
  onDuplicate,
}: {
  readonly route: MockRoute
  readonly editing: boolean
  readonly draft: MockRoute
  readonly setDraft: (fn: (d: MockRoute) => MockRoute) => void
  readonly onEdit: () => void
  readonly onDelete: () => void
  readonly onDuplicate: () => void
}) {
  const t = useT();
  const [scriptOpen,   setScriptOpen]   = useState(!!(route.script?.trim()));
  const [scenarioOpen, setScenarioOpen] = useState(!!(route.scenario?.trim()));
  const condCount = (draft.matchQuery?.length ?? 0) + (draft.matchHeaders?.length ?? 0) + (draft.matchBody?.length ?? 0);
  const [condOpen,     setCondOpen]     = useState(condCount > 0);

  // Derive path param names (e.g. /users/:id -> ['id'])
  const pathParamNames = useMemo(
    () => draft.path.split('/').filter(p => p.startsWith(':')).map(p => p.slice(1)),
    [draft.path],
  );

  const bodyExt = useMemo(
    () => [json(), mockBodyCompletionExtension(pathParamNames)],
    [pathParamNames],
  );

  const scriptExt = useMemo(
    () => [javascript(), mockScriptCompletionExtension()],
    [],
  );

  if (!editing) {
    return (
      <div className="flex items-center gap-3 px-4 py-2.5 border-b border-surface-800 hover:bg-surface-800/40 group text-sm">
        <span className={`font-bold w-16 shrink-0 text-xs ${getMethodColor(draft.method)}`}>
          {draft.method}
        </span>
        <span className="font-mono text-surface-200 flex-1 truncate">{draft.path}</span>
        {draft.description && (
          <span className="text-surface-600 text-xs truncate max-w-[200px]">{draft.description}</span>
        )}
        {draft.script?.trim() && (
          <span className="text-[10px] text-purple-400/70 shrink-0">⚡ {t('script')}</span>
        )}
        {draft.fault && (
          <span className="text-[10px] text-red-400/80 shrink-0" title={draft.fault}>⚠ {t('fault')}</span>
        )}
        {draft.scenario?.trim() && (
          <span className="text-[10px] text-blue-400/80 shrink-0 truncate max-w-[120px]" title={draft.scenario}>◆ {draft.scenario}</span>
        )}
        {condCount > 0 && (
          <span className="text-[10px] text-cyan-400/80 shrink-0" title={t('Match conditions')}>⧓ {condCount}</span>
        )}
        {draft.priority != null && (
          <span className="text-[10px] text-surface-500 shrink-0" title={t('Priority (1 is highest)')}>P{draft.priority}</span>
        )}
        <span className={`text-xs font-mono w-10 text-right shrink-0 ${getStatusColor(draft.statusCode)}`}>{draft.statusCode}</span>
        {draft.delay ? (
          <span className="text-[11px] text-surface-600 shrink-0">{draft.delay}ms</span>
        ) : null}
        <button
          onClick={onEdit}
          className="opacity-0 group-hover:opacity-100 h-6 px-1.5 inline-flex items-center rounded text-xs text-surface-600 hover:text-surface-200 transition-opacity"
        >
          {t('Edit')}
        </button>
        <button
          onClick={onDuplicate}
          className="opacity-0 group-hover:opacity-100 h-6 w-6 inline-flex items-center justify-center leading-none rounded text-sm text-surface-600 hover:text-blue-400 transition-opacity"
          title={t('Duplicate route')}
          aria-label={t('Duplicate route')}
        >
          ⧉
        </button>
        <button
          onClick={onDelete}
          className="opacity-0 group-hover:opacity-100 h-6 w-6 inline-flex items-center justify-center leading-none rounded text-sm text-surface-600 hover:text-red-400 transition-opacity"
          title={t('Delete route')}
          aria-label={t('Delete route')}
        >
          ✕
        </button>
      </div>
    );
  }

  return (
    <div className="border-b border-surface-700 bg-surface-900/60 px-4 py-4 flex flex-col gap-3">
      {/* Method + Path + Status */}
      <div className="flex gap-3 items-center">
        <select
          value={draft.method}
          onChange={e => setDraft(d => ({ ...d, method: e.target.value as MockRoute['method'] }))}
          className={`bg-surface-800 border border-surface-700 rounded px-2 py-1.5 text-xs font-bold focus:outline-none focus:border-blue-500 ${getMethodColor(draft.method)}`}
        >
          {METHODS_PLUS_ANY.map(m => <option key={m} value={m} className="text-white">{m}</option>)}
        </select>
        <input
          value={draft.path}
          onChange={e => setDraft(d => ({ ...d, path: e.target.value }))}
          placeholder="/path/:param"
          className="flex-1 bg-surface-800 border border-surface-700 rounded px-3 py-1.5 text-sm font-mono focus:outline-none focus:border-blue-500 placeholder-surface-700"
        />
        <input
          type="number"
          value={draft.statusCode}
          onChange={e => setDraft(d => ({ ...d, statusCode: Number(e.target.value) }))}
          className="w-20 bg-surface-800 border border-surface-700 rounded px-2 py-1.5 text-sm font-mono text-center focus:outline-none focus:border-blue-500"
        />
      </div>

      {/* Description + Delay */}
      <div className="flex gap-3">
        <input
          value={draft.description ?? ''}
          onChange={e => setDraft(d => ({ ...d, description: e.target.value }))}
          placeholder={t('Description (optional)')}
          className="flex-1 bg-surface-800 border border-surface-700 rounded px-3 py-1.5 text-sm focus:outline-none focus:border-blue-500 placeholder-surface-700"
        />
        <div className="flex items-center gap-2">
          <label className="text-xs text-surface-400 shrink-0">{t('Delay ms')}</label>
          <input
            type="number"
            value={draft.delay ?? ''}
            onChange={e => setDraft(d => ({ ...d, delay: e.target.value ? Number(e.target.value) : undefined }))}
            placeholder="0"
            className="w-24 bg-surface-800 border border-surface-700 rounded px-2 py-1.5 text-sm font-mono focus:outline-none focus:border-blue-500 placeholder-surface-700"
          />
        </div>
        <div className="flex items-center gap-2">
          <label className="text-xs text-surface-400 shrink-0" title={t('When several routes match, the lowest number wins (1 is highest). Leave blank to keep list order.')}>{t('Priority')}</label>
          <input
            type="number"
            value={draft.priority ?? ''}
            onChange={e => setDraft(d => ({ ...d, priority: e.target.value ? Number(e.target.value) : undefined }))}
            placeholder="-"
            className="w-16 bg-surface-800 border border-surface-700 rounded px-2 py-1.5 text-sm font-mono text-center focus:outline-none focus:border-blue-500 placeholder-surface-700"
          />
        </div>
      </div>

      {/* Fault injection */}
      <div className="flex items-center gap-2 flex-wrap">
        <label className="text-xs text-surface-400 shrink-0">{t('Fault')}</label>
        <select
          value={draft.fault ?? ''}
          onChange={e => setDraft(d => ({ ...d, fault: (e.target.value || undefined) as MockRoute['fault'] }))}
          className="bg-surface-800 border border-surface-700 rounded px-2 py-1.5 text-xs font-mono focus:outline-none focus:border-blue-500"
        >
          <option value="">{t('None (normal response)')}</option>
          {MOCK_FAULTS.map(f => <option key={f} value={f}>{f}</option>)}
        </select>
        {draft.fault && (
          <span className="text-[11px] text-amber-400/80">{t('Replaces the response; status/body/headers ignored. Delay still applies.')}</span>
        )}
      </div>

      {/* Stateful (scenario) */}
      <div>
        <button
          onClick={() => setScenarioOpen(o => !o)}
          className="flex items-center gap-1.5 text-[11px] text-surface-400 uppercase tracking-wider hover:text-white transition-colors"
        >
          <span className="text-[22px] leading-none">{scenarioOpen ? '▾' : '▸'}</span>
          <span>{t('Stateful (scenario)')}</span>
          {draft.scenario?.trim() && <span className="text-blue-400 normal-case font-normal tracking-normal ml-1">◆ {draft.scenario}</span>}
        </button>

        {scenarioOpen && (
          <div className="mt-2 flex flex-col gap-1.5">
            <div className="grid grid-cols-3 gap-2">
              <div>
                <label className="block text-[10px] text-surface-500 mb-1">{t('Scenario')}</label>
                <input
                  value={draft.scenario ?? ''}
                  onChange={e => setDraft(d => ({ ...d, scenario: e.target.value || undefined }))}
                  placeholder={t('e.g. checkout')}
                  className="w-full bg-surface-800 border border-surface-700 rounded px-2 py-1 text-sm focus:outline-none focus:border-blue-500 placeholder-surface-700"
                />
              </div>
              <div>
                <label className="block text-[10px] text-surface-500 mb-1">{t('Required state')}</label>
                <input
                  value={draft.requiredState ?? ''}
                  onChange={e => setDraft(d => ({ ...d, requiredState: e.target.value || undefined }))}
                  placeholder="Started"
                  className="w-full bg-surface-800 border border-surface-700 rounded px-2 py-1 text-sm font-mono focus:outline-none focus:border-blue-500 placeholder-surface-700"
                />
              </div>
              <div>
                <label className="block text-[10px] text-surface-500 mb-1">{t('Then set state')}</label>
                <input
                  value={draft.newState ?? ''}
                  onChange={e => setDraft(d => ({ ...d, newState: e.target.value || undefined }))}
                  placeholder={t('(no change)')}
                  className="w-full bg-surface-800 border border-surface-700 rounded px-2 py-1 text-sm font-mono focus:outline-none focus:border-blue-500 placeholder-surface-700"
                />
              </div>
            </div>
            <p className="text-[10px] text-surface-600">
              {t('This route serves only while the scenario is in the required state (default Started); after it serves, the scenario moves to the new state. Lets one path answer differently in sequence.')}
            </p>
          </div>
        )}
      </div>

      {/* Match conditions (query / header / body) */}
      <div>
        <button
          onClick={() => setCondOpen(o => !o)}
          className="flex items-center gap-1.5 text-[11px] text-surface-400 uppercase tracking-wider hover:text-white transition-colors"
        >
          <span className="text-[22px] leading-none">{condOpen ? '▾' : '▸'}</span>
          <span>{t('Match conditions')}</span>
          {condCount > 0 && <span className="text-cyan-400 normal-case font-normal tracking-normal ml-1">⧓ {condCount}</span>}
        </button>

        {condOpen && (
          <div className="mt-2 flex flex-col gap-3">
            <p className="text-[10px] text-surface-600">
              {t('All conditions must pass for this route to match, on top of the method and path. Use these so several routes can share one method and path and answer by query, header, or body.')}
            </p>
            <FieldMatchers
              label={t('Query parameters')}
              keyPlaceholder={t('param name')}
              matchers={draft.matchQuery ?? []}
              onChange={next => setDraft(d => ({ ...d, matchQuery: next }))}
            />
            <FieldMatchers
              label={t('Headers')}
              keyPlaceholder={t('Header-Name')}
              matchers={draft.matchHeaders ?? []}
              onChange={next => setDraft(d => ({ ...d, matchHeaders: next }))}
            />
            <BodyMatchers
              matchers={draft.matchBody ?? []}
              onChange={next => setDraft(d => ({ ...d, matchBody: next }))}
            />
          </div>
        )}
      </div>

      {/* Response body */}
      <div>
        <div className="flex items-center justify-between mb-1">
          <label className="text-[11px] text-surface-400 uppercase tracking-wider">{t('Response body')}</label>
          <span className="text-[10px] text-surface-600">
            {t('Use')} <code className="text-surface-400">{'{{faker.person.firstName()}}'}</code>
            {pathParamNames.map(p => (
              <span key={p}>, <code className="text-blue-400/80">{`{{request.params.${p}}}`}</code></span>
            ))}
            {pathParamNames.length === 0 && (
              <span>, <code className="text-surface-400">{'{{request.params.id}}'}</code> <span className="text-surface-700">{t('(add :id to path)')}</span></span>
            )}
            , <code className="text-surface-400">{'{{request.query.search}}'}</code>
          </span>
        </div>
        <div className="rounded overflow-hidden border border-surface-700">
          <CodeMirror
            value={draft.body}
            height="140px"
            theme={oneDark}
            extensions={bodyExt}
            onChange={v => setDraft(d => ({ ...d, body: v }))}
            basicSetup={{ lineNumbers: true, foldGutter: false, autocompletion: false }}
          />
        </div>
      </div>

      {/* Response headers */}
      <div>
        <p className="text-[11px] text-surface-400 uppercase tracking-wider mb-2">{t('Response headers')}</p>
        {Object.entries(draft.headers).map(([k, v]) => (
          <div key={k} className="flex gap-2 mb-2">
            <input
              value={k}
              onChange={e => {
                const h = { ...draft.headers }; delete h[k]; h[e.target.value] = v;
                setDraft(d => ({ ...d, headers: h }));
              }}
              placeholder={t('Header-Name')}
              className="flex-1 bg-surface-800 border border-surface-700 rounded px-2 py-1 text-sm font-mono focus:outline-none focus:border-blue-500 placeholder-surface-700"
            />
            <input
              value={v}
              onChange={e => setDraft(d => ({ ...d, headers: { ...d.headers, [k]: e.target.value } }))}
              placeholder={t('value')}
              className="flex-1 bg-surface-800 border border-surface-700 rounded px-2 py-1 text-sm font-mono focus:outline-none focus:border-blue-500 placeholder-surface-700"
            />
            <button
              onClick={() => { const h = { ...draft.headers }; delete h[k]; setDraft(d => ({ ...d, headers: h })); }}
              className="text-surface-600 hover:text-red-400 px-1 text-sm"
            >✕</button>
          </div>
        ))}
        <button
          onClick={() => setDraft(d => ({ ...d, headers: { ...d.headers, '': '' } }))}
          className="text-xs text-blue-400 hover:text-blue-300"
        >{t('+ Add header')}</button>
      </div>

      {/* Pre-response script */}
      <div>
        <button
          onClick={() => setScriptOpen(o => !o)}
          className="flex items-center gap-1.5 text-[11px] text-surface-400 uppercase tracking-wider hover:text-white transition-colors"
        >
          <span className="text-[22px] leading-none">{scriptOpen ? '▾' : '▸'}</span>
          <span>{t('Pre-response script')}</span>
          {draft.script?.trim() && <span className="text-purple-400 normal-case font-normal tracking-normal ml-1">⚡ {t('active')}</span>}
        </button>

        {scriptOpen && (
          <div className="mt-2 flex flex-col gap-1.5">
            <p className="text-[10px] text-surface-600">
              {t('Runs before the response is sent. Mutate')} <code className="text-surface-400">response.statusCode</code>,{' '}
              <code className="text-surface-400">response.body</code>,{' '}
              <code className="text-surface-400">response.headers</code>.
              {' '}{t('Access')} <code className="text-surface-400">request.params</code>,{' '}
              <code className="text-surface-400">request.query</code>,{' '}
              <code className="text-surface-400">request.body</code>,{' '}
              <code className="text-surface-400">faker</code>, <code className="text-surface-400">dayjs</code>.
            </p>
            <div className="rounded overflow-hidden border border-surface-700">
              <CodeMirror
                value={draft.script ?? ''}
                height="140px"
                theme={oneDark}
                extensions={scriptExt}
                onChange={v => setDraft(d => ({ ...d, script: v }))}
                basicSetup={{ lineNumbers: true, foldGutter: false, autocompletion: false }}
                placeholder={`// Example:\n// if (request.params.id === '0') {\n//   response.statusCode = 404;\n//   response.body = JSON.stringify({ error: 'Not found' });\n// }`}
              />
            </div>
          </div>
        )}
      </div>

    </div>
  );
}

// Request log

function timeAgo(ts: number, t: ReturnType<typeof useT>): string {
  const s = Math.floor((Date.now() - ts) / 1000);
  if (s < 60)   return t(':v ago', { v: `${s}s` });
  if (s < 3600) return t(':v ago', { v: `${Math.floor(s / 60)}m` });
  return t(':v ago', { v: `${Math.floor(s / 3600)}h` });
}

function HitRow({ hit, matched }: { readonly hit: MockHit; readonly matched: MockRoute | undefined | null }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const proxied   = !!hit.proxied;
  const unmatched = !hit.matchedRouteId && !proxied;

  // Pretty-print JSON response body if possible
  const prettyBody = useMemo(() => {
    if (!hit.responseBody) return null;
    try { return JSON.stringify(JSON.parse(hit.responseBody), null, 2); }
    catch { return hit.responseBody; }
  }, [hit.responseBody]);

  return (
    <div className={`border-b border-surface-800/40 ${unmatched ? 'bg-red-950/20' : proxied ? 'bg-amber-950/10' : ''}`}>
      {/* Summary row */}
      <button
        onClick={() => setOpen(o => !o)}
        className={`w-full flex items-center gap-3 px-4 py-2 text-sm font-mono text-left ${
          unmatched ? '' : 'hover:bg-surface-800/20'
        } transition-colors`}
      >
        <span className="text-surface-600 text-[22px] leading-none w-3 shrink-0">{open ? '▾' : '▸'}</span>
        <span className={`font-bold w-16 shrink-0 text-xs ${getMethodColor(hit.method)}`}>
          {hit.method}
        </span>
        <span className="flex-1 truncate text-surface-200" title={hit.path}>
          {hit.path}
        </span>
        <span className="w-32 shrink-0 truncate text-surface-600 text-xs font-sans" title={matched?.description ?? matched?.path ?? ''}>
          {unmatched
            ? <span className="text-red-400">{t('no match')}</span>
            : hit.fault
              ? <span className="text-red-400" title={hit.fault}>⚠ {hit.fault}</span>
              : proxied
                ? <span className="text-amber-400">⇄ {t('proxied')}</span>
                : (matched?.description || matched?.path || '-')}
        </span>
        <span className={`w-12 text-right shrink-0 text-xs ${getStatusColor(hit.status)}`}>{hit.status}</span>
        <span className="w-14 text-right shrink-0 text-surface-600 text-xs">{hit.durationMs}ms</span>
        <span className="w-20 text-right shrink-0 text-surface-400 text-xs">
          {timeAgo(hit.timestamp, t)}
        </span>
      </button>

      {/* Expanded response detail */}
      {open && (
        <div className="px-4 pb-3 bg-surface-900/60 border-t border-surface-800/40">
          {/* Response headers */}
          {hit.responseHeaders && Object.keys(hit.responseHeaders).length > 0 && (
            <div className="mt-2">
              <p className="text-[10px] uppercase tracking-wider text-surface-600 mb-1">{t('Response headers')}</p>
              <div className="font-mono text-xs space-y-0.5">
                {Object.entries(hit.responseHeaders).map(([k, v]) => (
                  <div key={k} className="flex gap-2">
                    <span className="text-surface-400 shrink-0">{k}:</span>
                    <span className="text-surface-300 break-all">{v}</span>
                  </div>
                ))}
              </div>
            </div>
          )}
          {/* Response body */}
          <div className="mt-2">
            <p className="text-[10px] uppercase tracking-wider text-surface-600 mb-1">{t('Response body')}</p>
            {prettyBody
              ? <pre className="font-mono text-xs text-surface-300 bg-surface-950 rounded p-2 overflow-x-auto max-h-60 overflow-y-auto whitespace-pre-wrap break-all">{prettyBody}</pre>
              : <span className="text-xs text-surface-600 italic">{t('empty')}</span>
            }
          </div>
        </div>
      )}
    </div>
  );
}

function RequestLog({ serverId, routes, running }: { readonly serverId: string; readonly routes: MockRoute[]; readonly running: boolean }) {
  const t         = useT();
  const hits      = useStore(s => s.mockLogs[serverId]) ?? [];
  const clearLogs = useStore(s => s.clearMockLogs);
  const routeMap  = useMemo(() => new Map((routes ?? []).map(r => [r.id, r])), [routes]);

  return (
    <div className="flex flex-col h-full min-h-0">
      <div className="flex items-center justify-between px-4 py-2 border-b border-surface-800 flex-shrink-0">
        <span className="text-xs text-surface-600 font-semibold uppercase tracking-wider">
          {t('Requests')} {hits.length > 0 && <span className="text-surface-400 normal-case font-normal tracking-normal">({hits.length})</span>}
        </span>
        {hits.length > 0 && (
          <button
            onClick={() => clearLogs(serverId)}
            className="text-xs text-surface-400 hover:text-red-400 transition-colors"
          >
            {t('Clear')}
          </button>
        )}
      </div>

      {hits.length === 0 ? (
        <div className="flex-1 flex items-center justify-center">
          {!running ? (
            <div className="text-center">
              <p className="text-sm text-surface-400">{t('Server is not running.')}</p>
              <p className="text-xs text-surface-600 mt-1">{t('Start the server to begin capturing requests.')}</p>
            </div>
          ) : (
            <div className="text-center">
              <p className="text-sm text-surface-400">{t('No requests yet.')}</p>
              <p className="text-xs text-surface-600 mt-1">{t('Waiting for incoming requests…')}</p>
            </div>
          )}
        </div>
      ) : (
        <div className="flex-1 overflow-y-auto">
          {/* Column headers */}
          <div className="flex items-center gap-3 px-4 py-1.5 border-b border-surface-800 text-[10px] uppercase tracking-wider text-surface-400 sticky top-0 bg-surface-950">
            <span className="w-3 shrink-0" />
            <span className="w-16 shrink-0">{t('Method')}</span>
            <span className="flex-1">{t('Path')}</span>
            <span className="w-32 shrink-0">{t('Matched route')}</span>
            <span className="w-12 text-right shrink-0">{t('Status')}</span>
            <span className="w-14 text-right shrink-0">{t('Duration')}</span>
            <span className="w-20 text-right shrink-0">{t('Time')}</span>
          </div>

          {hits.map(hit => (
            <HitRow
              key={hit.id}
              hit={hit}
              matched={hit.matchedRouteId ? routeMap.get(hit.matchedRouteId) : null}
            />
          ))}
        </div>
      )}
    </div>
  );
}

// MockDetailPanel

export function MockDetailPanel({ mockId }: { readonly mockId: string }) {
  const t          = useT();
  const { confirm, dialog: confirmDialog } = useConfirm();
  const entry      = useStore(s => s.mocks[mockId]);
  const updateMock = useStore(s => s.updateMock);
  const deleteMock = useStore(s => s.deleteMock);
  const setRunning = useStore(s => s.setMockRunning);
  const setActive  = useStore(s => s.setActiveMockId);
  const openWorkspaceSettings = useStore(s => s.openWorkspaceSettings);
  const workspace  = useStore(s => s.workspace);

  const [editMeta,   setEditMeta]   = useState(false);
  const [nameDraft,  setNameDraft]  = useState(entry?.data.name ?? '');
  const [portDraft,  setPortDraft]  = useState(String(entry?.data.port ?? ''));
  const [proxyDraft, setProxyDraft] = useState(entry?.data.proxyBaseUrl ?? '');
  const [caCert,     setCaCert]     = useState(entry?.data.tls?.caCertPath ?? '');
  const [clientCert, setClientCert] = useState(entry?.data.tls?.clientCertPath ?? '');
  const [clientKey,  setClientKey]  = useState(entry?.data.tls?.clientKeyPath ?? '');
  const [rejectUnauthorized, setRejectUnauthorized] = useState(entry?.data.tls?.rejectUnauthorized !== false);
  const [fwdOpen,    setFwdOpen]    = useState<boolean>(!!entry?.data.proxyBaseUrl);
  const [error,      setError]      = useState<string | null>(null);
  // Route editing is lifted here so the Save/Cancel/Delete action bar renders in
  // the panel footer (outside the scrollable route list).
  const [editingRouteId, setEditingRouteId] = useState<string | null>(null);
  const [routeDraft, setRouteDraft] = useState<MockRoute | null>(null);
  const updateDraft = (fn: (d: MockRoute) => MockRoute) => setRouteDraft(d => (d ? fn(d) : d));
  const [activeTab,  setActiveTab]  = useState<'routes' | 'requests'>('routes');
  const [showPush,   setShowPush]   = useState(false);
  // One-time, dismissible nudge toward the hosted-mock feature. Dismissal is a
  // per-viewer convenience, so localStorage is fine (and guarded).
  const [nudgeDismissed, setNudgeDismissed] = useState(() => {
    try { return localStorage.getItem('apispector.pushMockNudge.dismissed') === '1'; } catch { return false; }
  });
  function dismissNudge() {
    setNudgeDismissed(true);
    try { localStorage.setItem('apispector.pushMockNudge.dismissed', '1'); } catch { /* ignore */ }
  }

  // Resync the forwarding/TLS drafts when switching to a different mock.
  useEffect(() => {
    const d = entry?.data;
    setProxyDraft(d?.proxyBaseUrl ?? '');
    setCaCert(d?.tls?.caCertPath ?? '');
    setClientCert(d?.tls?.clientCertPath ?? '');
    setClientKey(d?.tls?.clientKeyPath ?? '');
    setRejectUnauthorized(d?.tls?.rejectUnauthorized !== false);
    setFwdOpen(!!d?.proxyBaseUrl);
    setEditingRouteId(null);
    setRouteDraft(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [entry?.data.id]);

  if (!entry) return null;
  const { data: mock, running } = entry;
  const routes = mock.routes ?? [];
  const hasScenarios = routes.some(r => r.scenario?.trim());

  async function save(updated: MockServer) {
    updateMock(mock.id, updated);
    await electron.saveMock(entry.relPath, updated);
    if (running) {
      await electron.mockUpdateRoutes(mock.id, updated.routes ?? []);
      await electron.mockUpdateProxy(mock.id, updated.proxyBaseUrl ?? null);
      await electron.mockUpdateTls(mock.id, updated.tls ?? null);
    }
    if (workspace) await electron.saveWorkspace(workspace);
  }

  async function toggleRunning() {
    setError(null);
    try {
      if (running) {
        await electron.mockStop(mock.id);
        setRunning(mock.id, false);
      } else {
        const latest = useStore.getState().mocks[mock.id].data;
        await electron.saveMock(entry.relPath, latest);
        await electron.mockStart(latest);
        setRunning(mock.id, true);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }

  function addRoute() {
    const route: MockRoute = {
      id: uuidv4(),
      method: 'GET',
      path: '/endpoint',
      statusCode: 200,
      headers: {},
      body: '{\n  "message": "ok"\n}',
    };
    setActiveTab('routes');
    save({ ...mock, routes: [...routes, route] });
    startEditRoute(route);
  }

  // Route editing actions (the action bar lives in the footer).
  function startEditRoute(route: MockRoute) {
    setEditingRouteId(route.id);
    setRouteDraft(JSON.parse(JSON.stringify(route)) as MockRoute);
  }
  function cancelEditRoute() {
    setEditingRouteId(null);
    setRouteDraft(null);
  }
  function saveEditRoute() {
    if (!routeDraft || !editingRouteId) return;
    save({ ...mock, routes: routes.map(r => r.id === editingRouteId ? routeDraft : r) });
    cancelEditRoute();
  }
  function deleteEditingRoute() {
    if (!editingRouteId) return;
    const id = editingRouteId;
    const r = routes.find(x => x.id === id);
    confirm(t('Delete route ":method :path"?', { method: r?.method ?? '', path: r?.path ?? '' }), () => {
      save({ ...mock, routes: routes.filter(x => x.id !== id) });
      cancelEditRoute();
    });
  }
  // The route being edited, and whether its draft can be saved.
  const savedEditingRoute = routes.find(r => r.id === editingRouteId);
  const routeDirty = !!routeDraft && JSON.stringify(routeDraft) !== JSON.stringify(savedEditingRoute);
  const routeValid = !!routeDraft && routeDraft.path.trim() !== '' && routeDraft.statusCode >= 100 && routeDraft.statusCode <= 599;

  function saveMeta() {
    const port = Number(portDraft);
    if (!port || port < 1 || port > 65535) return;
    save({ ...mock, name: nameDraft, port });
    setEditMeta(false);
  }

  // Forwarding (proxy + optional TLS to the upstream). Its own always-visible
  // section, so it is discoverable without entering the name/port editor.
  function saveForwarding() {
    const proxy = proxyDraft.trim() || undefined;
    // TLS only applies to a forward; keep it only when there is a proxy and at
    // least one meaningful field, so a plain forward stores no tls block.
    const tlsMeaningful = !!proxy && (caCert.trim() || clientCert.trim() || clientKey.trim() || !rejectUnauthorized);
    const tls = tlsMeaningful
      ? {
          caCertPath:     caCert.trim()     || undefined,
          clientCertPath: clientCert.trim() || undefined,
          clientKeyPath:  clientKey.trim()  || undefined,
          rejectUnauthorized,
        }
      : undefined;
    save({ ...mock, proxyBaseUrl: proxy, tls });
  }

  return (
    <div className="flex flex-col h-full min-h-0">
      {confirmDialog}
      {/* Header */}
      <div className="flex items-center gap-3 px-5 py-3 border-b border-surface-800 flex-shrink-0 bg-surface-950">
        {editMeta ? (
          <div className="flex flex-col gap-2 flex-1">
            <div className="flex items-center gap-2">
              <input
                autoFocus
                value={nameDraft}
                onChange={e => setNameDraft(e.target.value)}
                onKeyDown={e => { if (e.key === 'Enter') saveMeta(); if (e.key === 'Escape') setEditMeta(false); }}
                className="flex-1 max-w-xs bg-surface-800 border border-surface-700 rounded px-2 py-1 text-sm focus:outline-none focus:border-blue-500"
              />
              <span className="text-surface-400">:</span>
              <input
                value={portDraft}
                onChange={e => setPortDraft(e.target.value)}
                onKeyDown={e => { if (e.key === 'Enter') saveMeta(); if (e.key === 'Escape') setEditMeta(false); }}
                className="w-20 bg-surface-800 border border-surface-700 rounded px-2 py-1 text-sm font-mono focus:outline-none focus:border-blue-500"
              />
              <button onClick={saveMeta} className="px-3 py-1 bg-blue-600 hover:bg-blue-500 rounded text-sm transition-colors">{t('Save')}</button>
              <button onClick={() => setEditMeta(false)} className="px-3 py-1 bg-surface-800 hover:bg-surface-700 rounded text-sm transition-colors">{t('Cancel')}</button>
            </div>
          </div>
        ) : (
          <button
            onClick={() => { setNameDraft(mock.name); setPortDraft(String(mock.port)); setEditMeta(true); }}
            className="flex items-center gap-2 hover:text-blue-400 transition-colors group"
            title={t('Click to edit name and port')}
          >
            <span className="text-sm font-semibold">{mock.name}</span>
            <span className="text-surface-600 text-sm font-mono">:{mock.port}</span>
            {mock.proxyBaseUrl && (
              <span className="text-[10px] font-mono text-amber-400/80 border border-amber-800/40 rounded px-1.5 py-0.5" title={t('Unmatched requests are proxied to :url', { url: mock.proxyBaseUrl })}>
                ⇄ {t('proxy')}
              </span>
            )}
            {mock.proxyBaseUrl && (mock.tls?.clientCertPath || mock.tls?.caCertPath) && (
              <span className="text-[10px] font-mono text-emerald-400/80 border border-emerald-800/40 rounded px-1.5 py-0.5" title={t('Forward uses a certificate (mutual TLS or custom CA)')}>
                🔒 {mock.tls?.clientCertPath ? t('mTLS') : t('CA')}
              </span>
            )}
            <span className="text-[10px] text-surface-400 opacity-0 group-hover:opacity-100 transition-opacity">✎</span>
          </button>
        )}

        {running && (
          <a
            href={`http://127.0.0.1:${mock.port}`}
            target="_blank"
            rel="noreferrer"
            className="text-xs font-mono text-emerald-400/80 hover:text-emerald-400 transition-colors"
          >
            http://127.0.0.1:{mock.port}
          </a>
        )}

        <div className="ml-auto flex items-center gap-2">
          {showPush && <PushToCloudModal mock={mock} onClose={() => setShowPush(false)} />}
          {error && (
            <span className="text-xs text-red-400 max-w-xs truncate" title={error}>⚠ {error}</span>
          )}
          {hasScenarios && running && (
            <button
              onClick={() => electron.mockResetScenarios(mock.id)}
              className="px-3 py-1.5 rounded text-sm font-medium bg-surface-800 hover:bg-surface-700 text-surface-300 border border-surface-700"
              title={t('Reset every scenario on this mock back to the Started state')}
            >
              ↺ {t('Reset state')}
            </button>
          )}
          {cloudEnabled() && (
            <button
              onClick={() => setShowPush(true)}
              className="px-3 py-1.5 rounded text-sm font-medium bg-surface-800 hover:bg-surface-700 text-surface-300 border border-surface-700"
              title={t('Push this mock to API Spector Cloud (choose routes)')}
            >
              ☁ {t('Push to cloud')}
            </button>
          )}
          <div className="relative group/cli flex items-center">
            <button
              onClick={toggleRunning}
              className={`px-3 py-1.5 rounded text-sm font-medium transition-colors ${
                running
                  ? 'bg-emerald-900/40 text-emerald-400 hover:bg-red-900/40 hover:text-red-400 border border-emerald-800/50'
                  : 'bg-surface-800 hover:bg-surface-700 text-surface-300 border border-surface-700'
              }`}
            >
              {running ? `● ${t('Running')}` : `▶ ${t('Start')}`}
            </button>
            {!running && (
              <div className="pointer-events-none absolute bottom-full right-0 mb-2 hidden group-hover/cli:block z-50">
                <div className="bg-[#1e1b2e] border border-white/10 rounded px-2.5 py-1.5 shadow-xl text-[11px] text-surface-300 whitespace-nowrap">
                  <span className="text-surface-500 mr-1">{t('or run from CLI:')}</span>
                  <code className="text-blue-300">npx api-spector mock --workspace &lt;path&gt;</code>
                </div>
              </div>
            )}
          </div>
          <button
            onClick={() => confirm(t('Delete mock ":name"?', { name: mock.name }), () => {
              if (running) electron.mockStop(mock.id);
              deleteMock(mock.id);
              setActive(null);
            })}
            className="px-2 py-1.5 text-sm text-surface-600 hover:text-red-400 transition-colors"
            title={t('Delete server')}
          >
            {t('Delete')}
          </button>
        </div>
      </div>

      {/* Forwarding: send unmatched requests to a real upstream. Always visible
          so it is discoverable without opening the name/port editor. */}
      <div className="px-5 py-2 border-b border-surface-800 flex-shrink-0 bg-surface-950">
        <button
          onClick={() => setFwdOpen(o => !o)}
          className="flex items-center gap-1.5 text-[11px] text-surface-400 uppercase tracking-wider hover:text-white transition-colors"
        >
          <span className="text-[22px] leading-none">{fwdOpen ? '▾' : '▸'}</span>
          <span>⇄ {t('Forward unmatched requests')}</span>
          {mock.proxyBaseUrl
            ? <span className="normal-case tracking-normal font-normal text-amber-400/90 ml-1 font-mono truncate max-w-[280px]">{mock.proxyBaseUrl}</span>
            : <span className="normal-case tracking-normal font-normal text-surface-600 ml-1">{t('off')}</span>}
        </button>
        {fwdOpen && (
          <div className="mt-2 flex flex-col gap-2">
            <div className="flex items-center gap-2">
              <input
                value={proxyDraft}
                onChange={e => setProxyDraft(e.target.value)}
                onKeyDown={e => { if (e.key === 'Enter') saveForwarding(); }}
                placeholder="https://api.example.com"
                className="flex-1 max-w-md bg-surface-800 border border-surface-700 rounded px-2 py-1 text-sm font-mono focus:outline-none focus:border-blue-500 placeholder-surface-700"
              />
              <button onClick={saveForwarding} className="px-3 py-1 bg-blue-600 hover:bg-blue-500 rounded text-xs font-medium transition-colors">{t('Save')}</button>
            </div>
            <span className="text-[11px] text-surface-600">{t('Requests that match no route are forwarded here (path and query preserved). Leave blank to return 404.')}</span>
            {proxyDraft.trim() && (
              <div className="flex flex-col gap-1.5 pl-1 border-l-2 border-surface-800 ml-1">
                <span className="text-[10px] text-surface-500 uppercase tracking-wider">{t('Certificate for the forwarded endpoint (optional)')}</span>
                <div className="grid grid-cols-3 gap-2 max-w-md">
                  <input value={caCert} onChange={e => setCaCert(e.target.value)} placeholder={t('CA cert path')} className="bg-surface-800 border border-surface-700 rounded px-2 py-1 text-xs font-mono focus:outline-none focus:border-blue-500 placeholder-surface-700" />
                  <input value={clientCert} onChange={e => setClientCert(e.target.value)} placeholder={t('Client cert path')} className="bg-surface-800 border border-surface-700 rounded px-2 py-1 text-xs font-mono focus:outline-none focus:border-blue-500 placeholder-surface-700" />
                  <input value={clientKey} onChange={e => setClientKey(e.target.value)} placeholder={t('Client key path')} className="bg-surface-800 border border-surface-700 rounded px-2 py-1 text-xs font-mono focus:outline-none focus:border-blue-500 placeholder-surface-700" />
                </div>
                <label className="flex items-center gap-2 cursor-pointer text-[11px] text-surface-400">
                  <input type="checkbox" checked={!rejectUnauthorized} onChange={e => setRejectUnauthorized(!e.target.checked)} className="accent-blue-500" />
                  <span>{t('Skip TLS verify (dev / self-signed upstream)')}</span>
                </label>
                <span className="text-[11px] text-surface-600">{t('Client cert and key enable mutual TLS to the upstream. Leave all blank for a plain forward.')}</span>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Activation nudge: only for workspaces not yet connected to the cloud.
          Once connected, the header "Push to cloud" button is the single entry
          point, so there is no duplicate CTA here. Dismissible (per viewer). */}
      {!nudgeDismissed && !cloudEnabled() && (
        <div className="flex items-center gap-2 px-5 py-2 text-xs bg-blue-950/40 border-b border-blue-900/40 text-surface-300 flex-shrink-0">
          <span className="text-blue-300" aria-hidden="true">☁</span>
          <span className="flex-1">
            {t('This mock only runs on your machine. Connect to API Spector Cloud to host it at an always-on URL your team and CI can reach.')}
          </span>
          <button
            onClick={() => openWorkspaceSettings('cloud')}
            className="px-2.5 py-1 rounded bg-blue-700 hover:bg-blue-600 text-white font-medium transition-colors"
          >
            {t('Connect to cloud')}
          </button>
          <button
            onClick={dismissNudge}
            className="text-surface-500 hover:text-surface-300 px-1 transition-colors"
            title={t('Dismiss')}
            aria-label={t('Dismiss')}
          >
            ✕
          </button>
        </div>
      )}

      {/* Tabs */}
      <div className="flex border-b border-surface-800 px-5 gap-0 flex-shrink-0 bg-surface-950">
        {(['routes', 'requests'] as const).map(tab => (
          <button
            key={tab}
            onClick={() => setActiveTab(tab)}
            className={`px-4 py-2 text-xs border-b-2 -mb-px capitalize transition-colors ${
              activeTab === tab
                ? 'border-blue-500 text-white'
                : 'border-transparent text-surface-400 hover:text-white'
            }`}
          >
            {t(tab)}
            {tab === 'routes' && routes.length > 0 && (
              <span className="ml-1.5 bg-blue-600 text-white rounded px-1.5 py-0.5 text-[10px]">
                {routes.length}
              </span>
            )}
          </button>
        ))}
      </div>

      {/* Content */}
      <div className="flex-1 min-h-0 overflow-hidden">
        {activeTab === 'routes' && (
          <div className="flex flex-col h-full min-h-0">
            {/* Only the route list scrolls; the action bar + "Add route" stay pinned below. */}
            <div className="flex-1 min-h-0 overflow-y-auto">
              {routes.length === 0 ? (
                <div className="flex flex-col items-center justify-center h-full gap-3">
                  <p className="text-surface-400 text-sm">{t('No routes defined.')}</p>
                  <button
                    onClick={addRoute}
                    className="px-4 py-2 bg-blue-600 hover:bg-blue-500 rounded text-sm font-medium transition-colors"
                  >
                    {t('+ Add first route')}
                  </button>
                </div>
              ) : (
                routes.map(route => {
                  const isEditing = editingRouteId === route.id;
                  return (
                    <RouteRow
                      key={route.id}
                      route={route}
                      editing={isEditing}
                      draft={isEditing && routeDraft ? routeDraft : route}
                      setDraft={updateDraft}
                      onEdit={() => startEditRoute(route)}
                      onDelete={() => confirm(t('Delete route ":method :path"?', { method: route.method, path: route.path }), () => {
                        save({ ...mock, routes: routes.filter(r => r.id !== route.id) });
                        if (editingRouteId === route.id) cancelEditRoute();
                      })}
                      onDuplicate={() => {
                        const copy = { ...route, id: uuidv4() };
                        const idx = routes.indexOf(route);
                        const next = [...routes.slice(0, idx + 1), copy, ...routes.slice(idx + 1)];
                        save({ ...mock, routes: next });
                      }}
                    />
                  );
                })
              )}
            </div>
            {/* Route action bar: only while editing, directly above "Add route". */}
            {editingRouteId && (
              <div className="flex items-center gap-2 px-4 py-2 border-t border-surface-800 flex-shrink-0 bg-surface-950">
                <button
                  onClick={saveEditRoute}
                  disabled={!routeDirty || !routeValid}
                  className="px-4 py-1.5 bg-blue-600 hover:bg-blue-500 disabled:bg-surface-800 disabled:text-surface-600 rounded text-sm font-medium transition-colors"
                >
                  {t('Save route')}
                </button>
                <button
                  onClick={cancelEditRoute}
                  className="px-4 py-1.5 bg-surface-800 hover:bg-surface-700 rounded text-sm transition-colors"
                >
                  {t('Cancel')}
                </button>
                <button onClick={deleteEditingRoute} className="ml-auto px-4 py-1.5 text-red-400 hover:text-red-300 text-sm">
                  {t('Delete route')}
                </button>
              </div>
            )}
            {routes.length > 0 && (
              <div className="px-4 py-3 border-t border-surface-800 flex-shrink-0">
                <button
                  onClick={addRoute}
                  className="text-sm text-blue-400 hover:text-blue-300 transition-colors"
                >
                  {t('+ Add route')}
                </button>
              </div>
            )}
          </div>
        )}

        {activeTab === 'requests' && (
          <RequestLog serverId={mock.id} routes={routes} running={running} />
        )}
      </div>
    </div>
  );
}
