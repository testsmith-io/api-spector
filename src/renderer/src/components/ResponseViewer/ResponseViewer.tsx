// Copyright (c) 2024-2026 Testsmith.io
// SPDX-License-Identifier: MIT

import { useState, useEffect, useMemo, useRef, useId } from 'react';
import { useStore } from '../../store';
import CodeMirror, { EditorView } from '@uiw/react-codemirror';
import { cmLabel } from '../../lib/cmA11y';
import { WrapToggle } from '../common/WrapToggle';
import { json } from '@codemirror/lang-json';
import { xml } from '@codemirror/lang-xml';
import { oneDark } from '@codemirror/theme-one-dark';
import { getStatusColor, getMethodColor } from '../../../../shared/colors';
import type { HistoryEntry, DesignInteraction, KeyValuePair } from '../../../../shared/types';
import { InteractiveBody } from './InteractiveBody';
import { ResponseTable, bodyHasArray } from './ResponseTable';
import { GraphQlSubscription, isSubscriptionQuery } from '../RequestBuilder/GraphQlSubscription';
import { StreamView } from './StreamView';
import { HookResultsPanel } from './HookResultsPanel';
import { SaveAsMockModal } from './SaveAsMockModal';
import { DiffView } from './DiffView';
import { TestsPanel } from './TestsPanel';
import { RequestPanel } from './RequestPanel';
import { ConsolePanel } from './ConsolePanel';
import { prettyJson, prettyXml } from './utils/formatters';
import { appendSnippetToScript } from '../RequestBuilder/scriptAppend';
import { useToast } from '../common/Toast';
import { ContextMenu } from '../common/ContextMenu';
import { OverflowMenu } from '../common/OverflowMenu';
import { Tooltip } from '../common/Tooltip';
import { useOverflowTabs } from './useOverflowTabs';
import { labelCls } from '../../lib/ui-classes';
import { DotsHorizontalIcon } from '../common/icons';
import { Modal } from '../common/Modal';
import { validateHttpSemantics } from '../../../../shared/http-semantics';
import { validateBodyAgainstSchema } from '../../lib/schema-validate';
import { useT } from '../../i18n';

const { electron } = window;

/** XML well-formedness via the browser's native DOMParser. */
function xmlWellFormed(body: string): boolean {
  try {
    const doc = new DOMParser().parseFromString(body, 'application/xml');
    return doc.getElementsByTagName('parsererror').length === 0;
  } catch {
    return true; // cannot check: do not flag
  }
}

function requestBodyText(body: HistoryEntry['request']['body']): string {
  switch (body?.mode) {
    case 'json': return body.json ?? '';
    case 'raw': return body.raw ?? '';
    case 'graphql': return body.graphql?.query ?? '';
    case 'soap': return body.soap?.envelope ?? '';
    case 'grpc': return body.grpc?.message ?? '';
    case 'form': return (body.form ?? []).filter(p => p.enabled && p.key).map(p => `${p.key}=${p.value}`).join('\n');
    default: return '';
  }
}

function KVBlock({ label, rows }: { readonly label: string; readonly rows: [string, string][] }) {
  if (rows.length === 0) return null;
  return (
    <div className="flex flex-col gap-0.5">
      <span className="text-[9px] uppercase tracking-wider text-surface-600 font-medium">{label}</span>
      {rows.map(([k, v]) => (
        <div key={k} className="flex gap-2 font-mono text-[10px]">
          <span className="text-surface-500 shrink-0">{k}:</span>
          <span className="text-surface-300 break-all">{v}</span>
        </div>
      ))}
    </div>
  );
}

/** One history entry, expandable to show the full request and response.
 *  Loading brings the response back into the main viewer. */
function HistoryTabRow({ entry, onLoad, onResend }: { readonly entry: HistoryEntry; readonly onLoad: () => void; readonly onResend?: () => void }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const reqBody = requestBodyText(entry.request.body);
  return (
    <div className="border-b border-surface-800">
      <div className="flex items-center gap-3 px-4 py-2 hover:bg-surface-800/40">
        <button onClick={() => setOpen(o => !o)} className="text-surface-600 text-[22px] leading-none w-3 shrink-0">{open ? '▾' : '▸'}</button>
        <span className={`text-[10px] font-bold font-mono shrink-0 w-10 ${getMethodColor(entry.request.method)}`}>{entry.request.method}</span>
        <span className={`text-xs font-bold font-mono shrink-0 w-8 ${getStatusColor(entry.response.status)}`}>{entry.response.status || 'ERR'}</span>
        <span className="text-xs text-surface-400 shrink-0">{entry.response.durationMs}ms</span>
        <span className="text-[11px] text-surface-500 shrink-0">{(entry.response.bodySize / 1024).toFixed(1)} KB</span>
        {entry.environmentName && (
          <span className="text-[10px] bg-surface-800 text-surface-400 px-1.5 py-0.5 rounded shrink-0">{entry.environmentName}</span>
        )}
        <span className="text-[11px] text-surface-500 ml-auto shrink-0">
          {new Date(entry.timestamp).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit' })}
        </span>
        <button onClick={onLoad} title={t('Load this response into the viewer')} className="text-[10px] text-blue-400 hover:text-blue-300 shrink-0">{t('load')}</button>
        {onResend && (
          <button onClick={onResend} title={t('Send this request again')} className="text-[10px] text-emerald-400 hover:text-emerald-300 shrink-0">{t('resend')}</button>
        )}
      </div>
      {open && (
        <div className="px-4 pb-3 pt-1 flex flex-col gap-3 bg-surface-950/40">
          <div className="flex flex-col gap-1.5">
            <span className="text-[10px] uppercase tracking-wider text-surface-500 font-semibold">{t('Request')}</span>
            <p className="font-mono text-[10px] text-surface-300 break-all">{entry.request.method} {entry.resolvedUrl}</p>
            <KVBlock label={t('Headers')} rows={entry.request.headers.filter(h => h.enabled && h.key).map(h => [h.key, h.value])} />
            {reqBody && (
              <pre className="text-[10px] font-mono text-surface-300 bg-surface-900 border border-surface-800 rounded px-2 py-1.5 overflow-x-auto whitespace-pre-wrap break-words max-h-40 overflow-y-auto">{reqBody}</pre>
            )}
          </div>
          <div className="flex flex-col gap-1.5">
            <span className="text-[10px] uppercase tracking-wider text-surface-500 font-semibold">{t('Response')}</span>
            <p className="font-mono text-[10px]"><span className={getStatusColor(entry.response.status)}>{entry.response.status} {entry.response.statusText}</span></p>
            <KVBlock label={t('Headers')} rows={Object.entries(entry.response.headers)} />
            {entry.response.body && (
              <pre className="text-[10px] font-mono text-surface-300 bg-surface-900 border border-surface-800 rounded px-2 py-1.5 overflow-x-auto whitespace-pre-wrap break-words max-h-56 overflow-y-auto">{entry.response.body}</pre>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

type RespTab = 'body' | 'headers' | 'tests' | 'console' | 'request' | 'history' | 'http' | 'error'

// Inline tab and "More" button styling, shared by the real row and the hidden
// measurement row so their measured widths match exactly.
const TAB_CLS = 'px-3 py-1 text-xs rounded transition-colors flex items-center gap-1';
const MORE_CLS = 'px-2 py-1 text-xs rounded text-surface-400 hover:text-white hover:bg-surface-800 flex items-center gap-1';

export function ResponseViewer() {
  const t = useT();
  const activeTab = useStore(s => s.tabs.find(t => t.id === s.activeTabId));
  const activeTabId = useStore(s => s.activeTabId);
  // Stable ids tying each role="tab" to the single role="tabpanel" (WCAG 1.3.1/4.1.2).
  const panelId = useId();
  const pinnedResponse = useStore(s => s.pinnedResponse);
  const setPinned = useStore(s => s.setPinnedResponse);
  const updateRequest = useStore(s => s.updateRequest);
  const setTabRequestTab = useStore(s => s.setTabRequestTab);
  const openContractDesigner = useStore(s => s.openContractDesigner);
  const setSidebarTab = useStore(s => s.setSidebarTab);
  const setMainTool = useStore(s => s.setMainTool);
  const setTabScriptTab = useStore(s => s.setTabScriptTab);
  const setTabJqExpr = useStore(s => s.setTabJqExpr);
  const isSending = activeTab?.isSending ?? false;
  const liveStream = useStore(s => s.liveStream);
  const streamForTab = liveStream?.tabId === activeTabId ? liveStream : null;
  const response = activeTab?.lastResponse ?? null;
  const scriptResult = activeTab?.lastScriptResult ?? null;
  const sentRequest = activeTab?.lastSentRequest ?? null;
  const hookResults = activeTab?.lastHookResults ?? null;
  const requestId = activeTab?.requestId ?? null;
  const setTabResponse = useStore(s => s.setTabResponse);
  const requestSend = useStore(s => s.requestSend);
  const history = useStore(s => s.history);
  const activeEnvironmentId = useStore(s => s.activeEnvironmentId);
  const environments = useStore(s => s.environments);
  const upsertEnvVar = useStore(s => s.upsertEnvVar);
  const [tab, setTab] = useState<RespTab>('body');

  // Keyboard sub-tab navigation (Cmd/Ctrl+Alt+Up/Down). Step through the visible
  // response tabs (kept in a ref since the list depends on the response).
  const subTabCycle = useStore(s => s.subTabCycle);
  const lastSubTabCycle = useRef(subTabCycle.nonce);
  const respTabIdsRef = useRef<RespTab[]>([]);
  const respTabRef = useRef<RespTab>(tab);
  respTabRef.current = tab;
  useEffect(() => {
    if (subTabCycle.nonce === lastSubTabCycle.current) return;
    lastSubTabCycle.current = subTabCycle.nonce;
    if (subTabCycle.pane !== 'response') return;
    const ids = respTabIdsRef.current;
    if (ids.length === 0) return;
    const i = ids.indexOf(respTabRef.current);
    const next = (i + subTabCycle.dir + ids.length) % ids.length;
    setTab(ids[next]);
  }, [subTabCycle]);

  // Past responses for THIS request (Bruno-style per-request history).
  const requestHistory = useMemo(
    () => requestId ? history.filter(e => e.request.id === requestId) : [],
    [history, requestId],
  );

  // HTTP semantics: passive RFC conformance check on the current response.
  const httpFindings = useMemo(() => response && !response.error
    ? validateHttpSemantics({
        method: sentRequest?.method ?? 'GET',
        status: response.status,
        statusText: response.statusText,
        headers: response.headers,
        body: response.body,
        bodySize: response.bodySize,
      }, { checkXml: xmlWellFormed })
    : [], [response, sentRequest]);
  const httpErrors = httpFindings.filter(x => x.severity === 'error').length;

  // Body parsing is expensive on large payloads; memoize on the body so it
  // parses once per response, not once per render.
  const bodyMeta = useMemo(() => {
    if (!response || response.error) return null;
    const contentType = response.headers['content-type'] ?? '';
    const isJson = contentType.includes('json');
    const isXml = !isJson && (contentType.includes('xml') || contentType.includes('html'));
    const supportsTree = isJson || isXml;
    const showTable = supportsTree && !response.streamed && bodyHasArray(response.body, contentType);
    const bodyParseError = response.body.trim().length > 0 && (
      (isJson && (() => { try { JSON.parse(response.body); return false; } catch { return true; } })()) ||
      (isXml && contentType.includes('xml') && !xmlWellFormed(response.body))
    );
    const displayBody = isJson ? prettyJson(response.body) : isXml ? prettyXml(response.body) : response.body;
    return { contentType, isJson, isXml, supportsTree, showTable, bodyParseError, displayBody };
  }, [response]);

  // Right-click a response header to create an environment variable from it.
  const [headerMenu, setHeaderMenu] = useState<{ x: number; y: number; key: string; value: string } | null>(null);
  const [varDialog, setVarDialog] = useState<{ name: string; value: string } | null>(null);
  const activeEnvName = activeEnvironmentId ? environments[activeEnvironmentId]?.data.name : undefined;

  // Auto-switch to Console when a script error occurs
  useEffect(() => {
    if (scriptResult?.preScriptError || scriptResult?.postScriptError) {
      setTab('console');
    }
  }, [scriptResult?.preScriptError, scriptResult?.postScriptError]);

  // A transport-level failure lands on the Error tab, but Request and History
  // stay reachable. Leave the Error tab once a real response replaces the failure.
  useEffect(() => {
    if (response?.error) {
      if (tab !== 'request' && tab !== 'history') setTab('error');
    } else if (tab === 'error') {
      setTab('body');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [response]);

  const [diffMode, setDiffMode] = useState(false);
  const [showMockModal, setShowMockModal] = useState(false);
  const [bodyView, setBodyView] = useState<'tree' | 'raw' | 'table'>('raw');
  const wrap = useStore(s => s.editorWrap);
  const wrapExt = wrap ? [EditorView.lineWrapping] : [];

  // jq filter over a JSON response body, run (wasm) in main, debounced; empty
  // shows the normal views. The expression lives on the tab (store) so it
  // survives the pane remounting; result/error stay local.
  const jqExpr = activeTab?.jqExpr ?? '';
  const [jqResult, setJqResult] = useState<string | null>(null);
  const [jqError, setJqError] = useState<string | null>(null);
  useEffect(() => {
    const expr = jqExpr.trim();
    if (!expr || !response) { setJqResult(null); setJqError(null); return; }
    let cancelled = false;
    const id = setTimeout(() => {
      window.electron.jqFilter(response.body, expr)
        .then(out => { if (!cancelled) { setJqResult(out); setJqError(null); } })
        .catch((e: unknown) => { if (!cancelled) { setJqError(e instanceof Error ? e.message : String(e)); setJqResult(null); } });
    }, 250);
    return () => { cancelled = true; clearTimeout(id); };
  }, [jqExpr, response]);
  const assertToast = useToast(2500);
  const schemaToast = useToast(2500);

  // The request behind this response, so we can read/write its stored schema.
  const currentRequest = useStore(s => requestId
    ? Object.values(s.collections).find(c => c.data.requests[requestId])?.data.requests[requestId] ?? null
    : null);

  // Auto-check a stored schema against a JSON response, for the pass/fail badge.
  const schemaCheck = currentRequest?.schema?.trim() && response && !response.error
    ? validateBodyAgainstSchema(currentRequest.schema, response.body)
    : null;

  async function saveAsSchema() {
    if (!response || !requestId || !activeTabId) return;
    const schema: string | null = response.body
      ? await electron.inferContractSchema(response.body)
      : null;
    if (!schema) return;
    updateRequest(requestId, { schema });
    setTabRequestTab(activeTabId, 'schema');
    schemaToast.show(t('✓ Schema saved'), true);
  }

  // Seed a design-first contract from this request/response, open the Designer.
  function sendToDesigner() {
    if (!response) return;
    const rawUrl = sentRequest?.url ?? '';
    let path = rawUrl.split('?')[0];
    let query: KeyValuePair[] = [];
    try {
      const u = new URL(rawUrl);
      path = u.pathname;
      query = [...u.searchParams.entries()].map(([key, value]) => ({ key, value, enabled: true }));
    } catch { /* relative or templated URL - keep the path as-is */ }
    const contentType = response.headers['content-type'];
    const seed: Partial<DesignInteraction> = {
      description: sentRequest ? `${sentRequest.method} ${path}` : path,
      request: {
        method: sentRequest?.method ?? 'GET',
        path: path || '/',
        query: query.length ? query : undefined,
        headers: [],
      },
      response: {
        status: response.status,
        headers: contentType ? [{ key: 'Content-Type', value: contentType, enabled: true }] : [],
        body: response.body || undefined,
      },
    };
    // The Designer now lives in the Contracts section's main area, so switch to
    // it (otherwise seeding it would do nothing visible from here).
    setMainTool('none');
    setSidebarTab('contracts');
    openContractDesigner(seed);
  }

  function handleAssert(snippet: string) {
    if (!requestId) return;
    const state = useStore.getState();
    const req = Object.values(state.collections)
      .find(c => c.data.requests[requestId])?.data.requests[requestId];
    if (!req) return;
    const existing = req.postRequestScript ?? '';
    updateRequest(requestId, { postRequestScript: appendSnippetToScript(existing, snippet) });
    if (activeTabId) {
      setTabRequestTab(activeTabId, 'scripts');
      setTabScriptTab(activeTabId, 'post');
    }
    // The user already chose what to insert, so fold the Quick Inserts sidebar
    // (reopen with the Snippets toggle).
    state.setQuickInsertsOpen(false);
    assertToast.show(t('✓ Assertion added'), true);
  }

  // GraphQL subscription: the live stream + tests render in the Response pane.
  // Takes over the whole pane and is independent of HTTP response state.
  const gqlSub = currentRequest?.body?.mode === 'graphql' && currentRequest.body.graphql
    && isSubscriptionQuery(currentRequest.body.graphql.query)
    ? currentRequest.body.graphql
    : null;

  // Response tabs + measured overflow. Built BEFORE the early returns below so
  // the overflow hook is called on every render (rules-of-hooks); the values are
  // only read once a response exists.
  const { contentType, isJson, isXml, supportsTree, showTable, bodyParseError, displayBody } =
    bodyMeta ?? { contentType: '', isJson: false, isXml: false, supportsTree: false, showTable: false, bodyParseError: false, displayBody: response?.body ?? '' };
  const passedCount = scriptResult?.testResults.filter(x => x.passed).length ?? 0;
  const totalCount = scriptResult?.testResults.length ?? 0;
  const consoleCount = scriptResult?.consoleOutput.length ?? 0;
  const hasScriptError = !!(scriptResult?.preScriptError || scriptResult?.postScriptError);
  const historyBadge = requestHistory.length > 0 ? requestHistory.length : undefined;
  const tabList: { id: RespTab; label: string; badge?: number | string; error?: boolean }[] = response?.error
    ? [
        { id: 'error', label: t('Error'), error: true },
        { id: 'request', label: t('Request') },
        { id: 'history', label: t('History'), badge: historyBadge },
      ]
    : [
        { id: 'request', label: t('Request') },
        { id: 'body', label: t('Body'), badge: bodyParseError ? '!' : undefined, error: bodyParseError },
        { id: 'headers', label: t('Headers') },
        { id: 'tests', label: t('Tests'), badge: totalCount > 0 ? `${passedCount}/${totalCount}` : undefined },
        { id: 'console', label: t('Console'), badge: hasScriptError ? '!' : consoleCount > 0 ? consoleCount : undefined, error: hasScriptError },
        { id: 'history', label: t('History'), badge: historyBadge },
        { id: 'http', label: t('HTTP'), badge: httpFindings.length > 0 ? (httpErrors > 0 ? '!' : httpFindings.length) : undefined, error: httpErrors > 0 },
      ];
  respTabIdsRef.current = tabList.map(x => x.id);
  const tabIds = tabList.map(x => x.id);
  const tabSignature = tabList.map(x => `${x.id}:${x.label}:${x.badge ?? ''}:${x.error ? 'e' : ''}`).join('|');
  const { containerRef: tabBarRef, measureRef: tabMeasureRef, moreRef: tabMoreRef, visible: visibleTabIds, hidden: hiddenTabIds } =
    useOverflowTabs<RespTab>(tabIds, tab, tabSignature);
  const tabById = (id: RespTab) => tabList.find(x => x.id === id);

  if (currentRequest && gqlSub && requestId) {
    const body = currentRequest.body!;
    return (
      <GraphQlSubscription
        request={currentRequest}
        gql={gqlSub}
        onPatch={patch => updateRequest(requestId, { body: { ...body, graphql: { ...gqlSub, ...patch } } })}
      />
    );
  }

  if (isSending) {
    // A streaming response renders live while the request is still open; a plain
    // request just shows the spinner until it resolves.
    if (streamForTab && (streamForTab.streaming || streamForTab.events.length > 0)) {
      return (
        <StreamView
          events={streamForTab.events}
          streaming={streamForTab.streaming}
          streamId={streamForTab.streamId}
        />
      );
    }
    return (
      <div className="h-full flex items-center justify-center text-surface-400 text-sm">
        {t('Sending...')}
      </div>
    );
  }

  if (!response) {
    return (
      <div className="h-full flex items-center justify-center text-surface-400 text-sm">
        {t('Hit Send to see the response')}
      </div>
    );
  }

  // Shared by the normal History tab and the error view's History tab.
  const historyContent = requestHistory.length === 0 ? (
    <p className="text-xs text-surface-500 text-center p-8">
      {t('No past responses for this request yet. Each send is recorded here.')}
    </p>
  ) : (
    <div className="flex flex-col">
      {requestHistory.map(entry => (
        <HistoryTabRow
          key={entry.id}
          entry={entry}
          onLoad={() => { if (activeTabId) setTabResponse(activeTabId, entry.response, entry.scriptResult ?? null); }}
          onResend={requestSend}
        />
      ))}
    </div>
  );

  // A tab's badge (test counter, header count, error marker). Shared by the real
  // tab and the hidden measurement copy so widths match.
  function tabBadge(def: typeof tabList[number]) {
    if (def.badge === undefined) return null;
    return (
      <span className={`text-[10px] px-1 rounded ${
        def.error ? 'bg-red-800 text-red-200'
        : def.id === 'tests' && passedCount < totalCount ? 'bg-red-800 text-red-200'
        : 'bg-blue-600 text-white'
      }`}>{def.badge}</span>
    );
  }

  // One response tab. `inline` = the real tablist button; `menu` = a "More" menu
  // row; `measure` = an off-screen copy used only to measure the inline width.
  function renderTabButton(def: typeof tabList[number], variant: 'inline' | 'menu' | 'measure') {
    const active = tab === def.id;
    if (variant === 'menu') {
      return (
        <button
          key={def.id}
          role="menuitem"
          tabIndex={-1}
          onClick={() => setTab(def.id)}
          className="flex w-full items-center justify-between gap-3 px-3 py-1.5 text-xs text-surface-300 hover:bg-surface-800 hover:text-white"
        >
          <span>{def.label}</span>
          {tabBadge(def)}
        </button>
      );
    }
    if (variant === 'measure') {
      return (
        <span key={def.id} data-tab-id={def.id} className={TAB_CLS}>
          {def.label}
          {tabBadge(def)}
        </span>
      );
    }
    return (
      <button
        key={def.id}
        id={`${panelId}-tab-${def.id}`}
        role="tab"
        aria-selected={active}
        aria-controls={panelId}
        onClick={() => setTab(def.id)}
        className={`${TAB_CLS} ${active ? 'bg-surface-800 text-white' : 'text-surface-400 hover:text-white'}`}
      >
        {def.label}
        {tabBadge(def)}
      </button>
    );
  }

  // Left/Right arrow navigation across the visible tabs (WAI-ARIA tablist).
  function onTablistKey(e: React.KeyboardEvent<HTMLDivElement>) {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return;
    const btns = Array.from(e.currentTarget.querySelectorAll<HTMLElement>('[role="tab"]')).filter(el => el.offsetParent !== null);
    const idx = btns.indexOf(document.activeElement as HTMLElement);
    e.preventDefault();
    if (e.key === 'ArrowRight') btns[(idx + 1) % btns.length]?.focus();
    else if (e.key === 'ArrowLeft') btns[(idx - 1 + btns.length) % btns.length]?.focus();
    else if (e.key === 'Home') btns[0]?.focus();
    else btns[btns.length - 1]?.focus();
  }

  return (
    <div className="h-full flex flex-col">
      {/* Hook results */}
      {hookResults && hookResults.length > 0 && (
        <HookResultsPanel results={hookResults} />
      )}

      {/* Response toolbar. A container query on this wrapper sizes the controls
          to the PANEL width, so the bar never scrolls: tabs and actions fold
          into overflow menus. Row 1 = metadata + tabs; row 2 = label + actions. */}
      <div className="@container flex-shrink-0 border-b border-surface-800">
        {/* Row 1: response metadata + tabs (+ "More" overflow) */}
        <div className="flex items-center gap-3 px-4 py-1.5 min-w-0">
          <div className="flex items-center gap-3 shrink-0">
            <span className={`text-sm font-bold ${getStatusColor(response.status)}`}>
              {response.status}<span className="hidden @min-[440px]:inline"> {response.statusText}</span>
            </span>
            <span className="text-xs text-[var(--text-muted)]">{response.durationMs}ms</span>
            <span className="text-xs text-[var(--text-muted)]">{(response.bodySize / 1024).toFixed(1)} KB</span>
          </div>

          {/* Fills the remaining row width; its measured width is the budget the
              overflow hook splits between inline tabs and the "More" menu. The
              metadata block to the left is shrink-0, so it never gives up space. */}
          <div ref={tabBarRef} className="relative flex items-center gap-0 min-w-0 flex-1 ml-1">
            {/* Hidden measurement row: every tab + a "More" replica, laid out at
                natural width (clipped, zero-height, so it never adds scroll). */}
            <div
              ref={tabMeasureRef}
              aria-hidden="true"
              className="pointer-events-none absolute left-0 top-0 h-0 overflow-hidden"
              style={{ visibility: 'hidden' }}
            >
              <div className="flex items-center gap-0">
                {tabList.map(def => renderTabButton(def, 'measure'))}
                <span ref={tabMoreRef as React.RefObject<HTMLSpanElement>} className={MORE_CLS}>
                  {t('More')} <span aria-hidden="true" className="text-[22px] leading-none">▾</span>
                </span>
              </div>
            </div>

            {/* The overflow menu is a SIBLING of the tablist: role="tablist" may
                only contain role="tab" children (aria-required-children). */}
            <div role="tablist" tabIndex={-1} aria-label={t('Response sections')} onKeyDown={onTablistKey} className="flex items-center gap-0 min-w-0">
              {visibleTabIds.map(id => { const def = tabById(id); return def ? renderTabButton(def, 'inline') : null; })}
            </div>
            {hiddenTabIds.length > 0 && (
              <OverflowMenu
                buttonClassName={MORE_CLS}
                button={<>{t('More')} <span aria-hidden="true" className="text-[22px] leading-none">▾</span></>}
                ariaLabel={t('More response sections')}
                align="left"
              >
                {hiddenTabIds.map(id => { const def = tabById(id); return def ? renderTabButton(def, 'menu') : null; })}
              </OverflowMenu>
            )}
          </div>
        </div>

        {/* Row 2: current view label + body/view actions (+ "…" overflow) */}
        {!response.error && (
          <div className="flex items-center gap-2 px-4 py-1 border-t border-surface-800/60 min-w-0">
            <span className="text-[11px] uppercase tracking-wider text-surface-500 font-medium truncate">
              {tabList.find(x => x.id === tab)?.label ?? t('Body')}
            </span>
            {assertToast.toast && (
              <span className="text-[10px] text-emerald-400 font-medium px-1 shrink-0">{assertToast.toast.msg}</span>
            )}
            {schemaToast.toast && (
              <span className="text-[10px] text-blue-400 font-medium px-1 shrink-0">{schemaToast.toast.msg}</span>
            )}
            {schemaCheck && schemaCheck.status !== 'error' && (
              <span
                title={schemaCheck.status === 'valid'
                  ? t('Response matches the saved schema')
                  : t('Response does not match the saved schema (:count issue|Response does not match the saved schema (:count issues', { count: schemaCheck.status === 'invalid' ? schemaCheck.errors.length : 0 }) + ')'}
                className={`text-[10px] font-medium px-1.5 py-0.5 rounded shrink-0 ${
                  schemaCheck.status === 'valid'
                    ? 'text-emerald-300 bg-emerald-900/30'
                    : 'text-red-300 bg-red-900/30'
                }`}
              >
                {schemaCheck.status === 'valid' ? t('Schema ✓') : t('Schema ✗')}
              </span>
            )}

            {tab === 'body' && isJson && !response.streamed && (
              <input
                value={jqExpr}
                onChange={e => { if (activeTabId) setTabJqExpr(activeTabId, e.target.value); }}
                spellCheck={false}
                placeholder={t('jq filter, e.g. .data | map(.id)')}
                title={t('Filter this JSON response with a jq expression')}
                className={`flex-1 min-w-[110px] max-w-[460px] bg-surface-900 border rounded px-2 py-0.5 text-[11px] font-mono focus:outline-none placeholder-surface-600 ${jqError ? 'border-red-600/60 focus:border-red-500' : 'border-surface-700 focus:border-blue-500'}`}
              />
            )}

            <div className="ml-auto flex items-center gap-1 shrink-0">
              {/* Tree / Raw / Table - a segmented view-mode control (body tab) */}
              {tab === 'body' && supportsTree && !response.streamed && (
                <div role="group" aria-label={t('Body view mode')} className="flex rounded overflow-hidden border border-surface-800 mr-1">
                  <button
                    onClick={() => setBodyView('tree')}
                    aria-pressed={bodyView === 'tree'}
                    className={`px-2 py-0.5 text-[10px] transition-colors ${bodyView === 'tree' ? 'bg-surface-700 text-white' : 'text-surface-600 hover:text-white'}`}
                    title={t('Interactive tree view - click values to add assertions')}
                  >
                    {t('Tree')}
                  </button>
                  <button
                    onClick={() => setBodyView('raw')}
                    aria-pressed={bodyView === 'raw'}
                    className={`px-2 py-0.5 text-[10px] transition-colors ${bodyView === 'raw' ? 'bg-surface-700 text-white' : 'text-surface-600 hover:text-white'}`}
                    title={t('Raw body view')}
                  >
                    {t('Raw')}
                  </button>
                  {showTable && (
                    <button
                      onClick={() => setBodyView('table')}
                      aria-pressed={bodyView === 'table'}
                      className={`px-2 py-0.5 text-[10px] transition-colors ${bodyView === 'table' ? 'bg-surface-700 text-white' : 'text-surface-600 hover:text-white'}`}
                      title={t('Show an array in the response as a sortable table')}
                    >
                      {t('Table')}
                    </button>
                  )}
                </div>
              )}

              {/* Wrap toggle - only applies to the RAW CodeMirror view, so it's
                  visible only there. It stays in the layout (invisible) for
                  tree/table so switching views doesn't reflow and resize the jq input. */}
              {tab === 'body' && !response.streamed && (
                <span className={`mr-1 ${bodyView === 'raw' ? '' : 'invisible'}`} aria-hidden={bodyView !== 'raw'}>
                  <WrapToggle />
                </span>
              )}

              {/* Pin - always visible */}
              <Tooltip label={t('Pin this response to compare against later responses')} align="right" className="inline-flex shrink-0">
                <button
                  onClick={() => setPinned(response)}
                  aria-pressed={pinnedResponse === response}
                  aria-label={t('Pin this response to compare against later responses')}
                  className={`px-2 py-0.5 text-[10px] rounded transition-colors ${pinnedResponse === response ? 'bg-blue-700 text-white' : 'bg-surface-800 hover:bg-surface-700'}`}
                >
                  {t('Pin')}
                </button>
              </Tooltip>

              {/* Diff / Contract / Mock - inline while there's room, folding into
                  "…" only on a narrow panel. */}
              {pinnedResponse && (
                <Tooltip label={t('Toggle diff view against pinned response')} align="right" className="hidden @min-[640px]:inline-flex">
                  <button
                    onClick={() => setDiffMode(d => !d)}
                    aria-pressed={diffMode}
                    aria-label={t('Toggle diff view against pinned response')}
                    className={`px-2 py-0.5 text-[10px] rounded transition-colors ${diffMode ? 'bg-amber-700 text-white' : 'bg-surface-800 hover:bg-surface-700'}`}
                  >
                    {t('Diff')}
                  </button>
                </Tooltip>
              )}
              <Tooltip label={t('Save a JSON Schema from this response; it is checked automatically on every send')} align="right" className="hidden @min-[640px]:inline-flex">
                <button
                  onClick={saveAsSchema}
                  aria-label={t('Save a JSON Schema from this response')}
                  className="px-2 py-0.5 text-[10px] bg-surface-800 hover:bg-surface-700 rounded transition-colors"
                >
                  ↓ {t('Schema')}
                </button>
              </Tooltip>
              <Tooltip label={t('Save this response as a mock route')} align="right" className="hidden @min-[640px]:inline-flex">
                <button
                  onClick={() => setShowMockModal(true)}
                  aria-label={t('Save this response as a mock route')}
                  className="px-2 py-0.5 text-[10px] bg-surface-800 hover:bg-surface-700 rounded transition-colors"
                >
                  ↓ {t('Mock')}
                </button>
              </Tooltip>
              <Tooltip label={t('Create a contract from this request and response (opens the Contract Designer)')} align="right" className="hidden @min-[640px]:inline-flex">
                <button
                  onClick={sendToDesigner}
                  aria-label={t('Create a contract from this request and response')}
                  className="px-2 py-0.5 text-[10px] bg-surface-800 hover:bg-surface-700 rounded transition-colors"
                >
                  ↓ {t('Contract')}
                </button>
              </Tooltip>

              {/* "…" overflow - only appears below the width where the actions
                  stop fitting. */}
              <OverflowMenu
                wrapperClassName="flex @min-[640px]:hidden"
                buttonClassName="px-1.5 py-1 text-[10px] rounded bg-surface-800 hover:bg-surface-700 text-surface-300 flex items-center"
                button={<DotsHorizontalIcon />}
                ariaLabel={t('More actions')}
              >
                {pinnedResponse && (
                  <button
                    role="menuitem"
                    tabIndex={-1}
                    onClick={() => setDiffMode(d => !d)}
                    className="flex @min-[640px]:hidden w-full items-center gap-2 px-3 py-1.5 text-xs text-surface-300 hover:bg-surface-800 hover:text-white"
                  >
                    {t('Diff')}
                  </button>
                )}
                <button
                  role="menuitem"
                  tabIndex={-1}
                  onClick={saveAsSchema}
                  className="flex @min-[640px]:hidden w-full items-center gap-2 px-3 py-1.5 text-xs text-surface-300 hover:bg-surface-800 hover:text-white"
                >
                  ↓ {t('Schema')}
                </button>
                <button
                  role="menuitem"
                  tabIndex={-1}
                  onClick={() => setShowMockModal(true)}
                  className="flex @min-[640px]:hidden w-full items-center gap-2 px-3 py-1.5 text-xs text-surface-300 hover:bg-surface-800 hover:text-white"
                >
                  ↓ {t('Mock')}
                </button>
                <button
                  role="menuitem"
                  tabIndex={-1}
                  onClick={sendToDesigner}
                  className="flex @min-[640px]:hidden w-full items-center gap-2 px-3 py-1.5 text-xs text-surface-300 hover:bg-surface-800 hover:text-white"
                >
                  ↓ {t('Contract')}
                </button>
              </OverflowMenu>
            </div>
          </div>
        )}
      </div>

      {showMockModal && <SaveAsMockModal onClose={() => setShowMockModal(false)} />}

      {/* Content - flex-col so each panel can fill remaining height cleanly */}
      <div id={panelId} role="tabpanel" aria-labelledby={`${panelId}-tab-${tab}`} aria-label={tabList.find(x => x.id === tab)?.label} className="flex-1 min-h-0 flex flex-col overflow-y-auto">
        {response.error ? (
          tab === 'request' ? (
            <RequestPanel sentRequest={sentRequest} />
          ) : tab === 'history' ? (
            <div className="flex-1 min-h-0 overflow-y-auto">{historyContent}</div>
          ) : (
            <div className="flex flex-col p-4 gap-2">
              <div className="text-red-400 text-sm font-medium">{t('Request failed')}</div>
              <pre className="text-xs text-red-300 whitespace-pre-wrap">{response.error}</pre>
            </div>
          )
        ) : diffMode && pinnedResponse ? (
          <DiffView pinned={pinnedResponse} current={response} />
        ) : tab === 'body' && isJson && jqExpr.trim() ? (
          jqError ? (
            <div className="p-4">
              <div className="text-[11px] uppercase tracking-wider text-red-400 mb-1">{t('jq error')}</div>
              <pre className="text-xs text-red-300 whitespace-pre-wrap break-words">{jqError}</pre>
            </div>
          ) : (
            <CodeMirror
              value={jqResult ?? ''}
              theme={oneDark}
              extensions={[json(), ...wrapExt, ...cmLabel(t('Filtered response'))]}
              readOnly
              basicSetup={{ lineNumbers: true, foldGutter: true }}
            />
          )
        ) : tab === 'body' && response.streamed ? (
          <StreamView
            events={response.events ?? []}
            streaming={false}
            streamClose={response.streamClose}
            firstEventMs={response.firstEventMs}
          />
        ) : tab === 'body' && showTable && bodyView === 'table' ? (
          <ResponseTable body={response.body} contentType={contentType} />
        ) : tab === 'body' && supportsTree && bodyView === 'tree' ? (
          <InteractiveBody
            body={response.body}
            contentType={contentType}
            onAssert={handleAssert}
          />
        ) : tab === 'body' ? (
          <CodeMirror
            value={displayBody}
            theme={oneDark}
            extensions={[...(isJson ? [json()] : isXml ? [xml()] : []), ...wrapExt, ...cmLabel(t('Response body'))]}
            readOnly
            basicSetup={{ lineNumbers: true, foldGutter: true }}
          />
        ) : tab === 'headers' ? (
          <div className="flex-1 min-h-0 overflow-y-auto">
            <table className="w-full text-xs px-4 py-2">
              <tbody>
                {Object.entries(response.headers).map(([k, v]) => (
                  <tr
                    key={k}
                    className="border-b border-surface-800 hover:bg-surface-800/40"
                    onContextMenu={e => {
                      e.preventDefault();
                      setHeaderMenu({ x: e.clientX, y: e.clientY, key: k, value: v });
                    }}
                    title={t('Right-click to create an environment variable')}
                  >
                    <td className="py-1.5 px-4 text-surface-400 font-mono w-56 align-top">{k}</td>
                    <td className="py-1.5 px-4 text-white font-mono break-all">{v}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : tab === 'tests' ? (
          <TestsPanel scriptResult={scriptResult} />
        ) : tab === 'console' ? (
          <ConsolePanel scriptResult={scriptResult} />
        ) : tab === 'request' ? (
          <RequestPanel sentRequest={sentRequest} />
        ) : tab === 'http' ? (
          <div className="flex-1 min-h-0 overflow-y-auto p-4">
            {httpFindings.length === 0 ? (
              <div className="flex flex-col items-center justify-center h-full gap-2 text-center">
                <span className="text-2xl">✓</span>
                <p className="text-sm text-emerald-400">{t('Conforms to HTTP semantics')}</p>
                <p className="text-xs text-surface-500 max-w-sm">{t('No violations of the HTTP specification (RFC 9110/9111) in this response. This check is automatic and needs no test or spec.')}</p>
              </div>
            ) : (
              <div className="flex flex-col gap-2 max-w-3xl">
                {httpFindings.map((find, i) => {
                  const tone = find.severity === 'error' ? 'border-red-800/60 bg-red-950/20'
                    : find.severity === 'warning' ? 'border-amber-800/50 bg-amber-950/20'
                    : 'border-surface-700 bg-surface-800/40';
                  const label = find.severity === 'error' ? 'text-red-400'
                    : find.severity === 'warning' ? 'text-amber-400' : 'text-surface-400';
                  return (
                    <div key={i} className={`border-l-2 rounded-r px-3 py-2 ${tone}`}>
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className={`text-[10px] font-bold uppercase tracking-wider ${label}`}>{find.severity}</span>
                        <span className="text-[10px] font-mono text-surface-500 bg-surface-900 px-1.5 py-0.5 rounded">{find.rule}</span>
                        {find.ref && <span className="text-[10px] text-surface-600 ml-auto">{find.ref}</span>}
                      </div>
                      <p className="text-xs text-surface-200 mt-1">{find.message}</p>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        ) : tab === 'history' ? (
          <div className="flex-1 min-h-0 overflow-y-auto">{historyContent}</div>
        ) : null}
      </div>

      {/* Header right-click: create environment variable */}
      {headerMenu && (
        <ContextMenu
          x={headerMenu.x}
          y={headerMenu.y}
          onClose={() => setHeaderMenu(null)}
          items={[
            { type: 'header', label: headerMenu.key },
            activeEnvironmentId
              ? {
                  type: 'item',
                  label: t('Create variable in ":env"', { env: activeEnvName ?? '' }),
                  onClick: () => {
                    setVarDialog({ name: headerMenu.key.replaceAll(/[^a-zA-Z0-9]+/g, '_').replaceAll(/^_+|_+$/g, ''), value: headerMenu.value });
                    setHeaderMenu(null);
                  },
                }
              : { type: 'header', label: t('Select an environment first') },
          ]}
        />
      )}

      {/* Name the new environment variable */}
      {varDialog && (
        <Modal onClose={() => setVarDialog(null)} title={t('Create environment variable')} panelClassName="bg-surface-900 border border-surface-800 rounded-lg shadow-2xl w-[420px]">
          <div className="flex flex-col gap-3 p-4">
            <label className="flex flex-col gap-1">
              <span className={labelCls}>{t('Variable name')}</span>
              <input
                autoFocus
                value={varDialog.name}
                onChange={e => setVarDialog(d => d && { ...d, name: e.target.value })}
                className="bg-surface-800 border border-surface-700 rounded px-2.5 py-1.5 text-sm font-mono focus:outline-none focus:border-blue-500"
              />
            </label>
            <label className="flex flex-col gap-1">
              <span className={labelCls}>{t('Value')}</span>
              <input
                value={varDialog.value}
                onChange={e => setVarDialog(d => d && { ...d, value: e.target.value })}
                className="bg-surface-800 border border-surface-700 rounded px-2.5 py-1.5 text-sm font-mono focus:outline-none focus:border-blue-500"
              />
            </label>
            <p className="text-[11px] text-surface-500">
              {t('Saved to :env. Use it as', { env: activeEnvName ? `"${activeEnvName}"` : t('the active environment') })} <code className="text-surface-300">{'{{'}{varDialog.name || 'name'}{'}}'}</code>.
            </p>
            <div className="flex justify-end gap-2 mt-1">
              <button onClick={() => setVarDialog(null)} className="px-3 py-1.5 text-xs text-surface-400 hover:text-surface-200 transition-colors">{t('Cancel')}</button>
              <button
                onClick={() => {
                  if (activeEnvironmentId && varDialog.name.trim()) {
                    upsertEnvVar(activeEnvironmentId, varDialog.name.trim(), varDialog.value);
                    assertToast.show(t('✓ Saved {{:name}}', { name: varDialog.name.trim() }), true);
                  }
                  setVarDialog(null);
                }}
                disabled={!varDialog.name.trim()}
                className="px-3 py-1.5 text-xs rounded bg-blue-600 hover:bg-blue-500 text-white font-semibold disabled:opacity-50 transition-colors"
              >
                {t('Create')}
              </button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}
