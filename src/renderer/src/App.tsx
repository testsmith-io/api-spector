// Copyright (c) 2024-2026 Testsmith.io
// SPDX-License-Identifier: MIT

import React, { useState, useEffect, useRef, useMemo, useCallback, lazy, Suspense } from 'react';
import type { ApiRequest, Collection } from '../../shared/types';
import { findFolder } from '../../shared/folder-tree';
import { mergeExampleIntoRequest } from '../../shared/request-collection';
import { libNameFromPath } from '../../shared/libraries';
import { useStore } from './store';
import { STORAGE_KEYS } from './lib/storage-keys';
import { useAutoSave } from './hooks/useAutoSave';
import { useWorkspaceLoader } from './hooks/useWorkspaceLoader';
import { CollectionTree } from './components/CollectionTree/CollectionTree';
import { RequestBuilder } from './components/RequestBuilder/RequestBuilder';
import { ResponseViewer } from './components/ResponseViewer/ResponseViewer';
import { ErrorBoundary } from './components/common/ErrorBoundary';
import { WelcomeScreen } from './components/common/WelcomeScreen';
import { Toolbar } from './components/common/Toolbar';
import { Tooltip } from './components/common/Tooltip';
import { RunnerModal } from './components/Runner/RunnerModal';
import { CoverageModal } from './components/Coverage/CoverageModal';
import { CompareModal } from './components/Compare/CompareModal';
import { CollectionPanel } from './components/CollectionPanel/CollectionPanel';
import { LibraryEditorPane } from './components/common/LibraryEditorPane';
import { FolderPanel } from './components/CollectionPanel/FolderPanel';
import { CommandPalette } from './components/common/CommandPalette';

// Heavy, route-level panels are code-split so they stay out of the initial
// bundle and load only when their sidebar tab / view is opened. @xyflow/react
// (Flows) is the single largest renderer dependency; Performance, Git, Contract,
// Mock and Generator pull their own weight too.
const PerformancePanel      = lazy(() => import('./components/Performance/PerformancePanel').then(m => ({ default: m.PerformancePanel })));
const PerfPlansPanel        = lazy(() => import('./components/Performance/PerfPlansPanel').then(m => ({ default: m.PerfPlansPanel })));
const GeneratorPanel        = lazy(() => import('./components/GeneratorPanel/GeneratorPanel').then(m => ({ default: m.GeneratorPanel })));
const HistoryPanel          = lazy(() => import('./components/History/HistoryPanel').then(m => ({ default: m.HistoryPanel })));
const MockPanel             = lazy(() => import('./components/MockPanel/MockPanel').then(m => ({ default: m.MockPanel })));
const MockDetailPanel       = lazy(() => import('./components/MockPanel/MockDetailPanel').then(m => ({ default: m.MockDetailPanel })));
const RecorderPanel         = lazy(() => import('./components/MockPanel/RecorderPanel').then(m => ({ default: m.RecorderPanel })));
const ContractPanel         = lazy(() => import('./components/ContractPanel/ContractPanel').then(m => ({ default: m.ContractPanel })));
const ContractsOverview     = lazy(() => import('./components/ContractPanel/ContractsOverview').then(m => ({ default: m.ContractsOverview })));
const ContractDesigner      = lazy(() => import('./components/ContractPanel/ContractDesignerModal').then(m => ({ default: m.ContractDesigner })));
const GitDiffPane           = lazy(() => import('./components/GitPanel/GitDiffPane').then(m => ({ default: m.GitDiffPane })));
const GitPanel              = lazy(() => import('./components/GitPanel/GitPanel').then(m => ({ default: m.GitPanel })));
const GitCiPipeline         = lazy(() => import('./components/GitPanel/GitPanel').then(m => ({ default: m.CiPipelineEditor })));
const FlowsPanel            = lazy(() => import('./components/Flows/FlowsPanel').then(m => ({ default: m.FlowsPanel })));
const FlowCanvas            = lazy(() => import('./components/Flows/FlowCanvas').then(m => ({ default: m.FlowCanvas })));
const DocsGenerator         = lazy(() => import('./components/common/DocsGeneratorModal').then(m => ({ default: m.DocsGenerator })));

// Warm the lazy chunk(s) each left-panel section needs. Called on hover/focus of
// an activity-bar button (so the chunk is loading before the click lands) and,
// as a fallback, for every section during idle after startup. import() is cached
// by the bundler, so repeat calls are cheap no-ops. Collections isn't listed - it
// is not lazy-loaded.
const PANEL_PREFETCH: Record<string, () => void> = {
  history:   () => { void import('./components/History/HistoryPanel'); },
  flows:     () => { void import('./components/Flows/FlowsPanel'); void import('./components/Flows/FlowCanvas'); },
  perf:      () => { void import('./components/Performance/PerformancePanel'); void import('./components/Performance/PerfPlansPanel'); },
  contracts: () => { void import('./components/ContractPanel/ContractsOverview'); void import('./components/ContractPanel/ContractPanel'); },
  mocks:     () => { void import('./components/MockPanel/MockPanel'); void import('./components/MockPanel/MockDetailPanel'); },
  git:       () => { void import('./components/GitPanel/GitPanel'); void import('./components/GitPanel/GitDiffPane'); },
};

import { UpdateToast } from './components/common/UpdateToast';
import { ProductTour } from './components/common/ProductTour';
import { useT } from './i18n';

const { electron } = window;

// Activity bar icons

function IconCollections () {
  return (
    <svg viewBox="0 0 20 20" fill="currentColor" width="22" height="22">
      <path d="M2 6a2 2 0 012-2h4l2 2h4a2 2 0 012 2v6a2 2 0 01-2 2H4a2 2 0 01-2-2V6z" />
    </svg>
  );
}

function IconHistory () {
  return (
    <svg viewBox="0 0 20 20" fill="currentColor" width="22" height="22">
      <path
        fillRule="evenodd"
        d="M10 18a8 8 0 100-16 8 8 0 000 16zm1-12a1 1 0 10-2 0v4a1 1 0 00.293.707l2.828 2.829a1 1 0 101.415-1.415L11 9.586V6z"
        clipRule="evenodd"
      />
    </svg>
  );
}

function IconMock () {
  return (
    <svg viewBox="0 0 20 20" fill="currentColor" width="22" height="22">
      <path fillRule="evenodd" d="M2 5a2 2 0 012-2h12a2 2 0 012 2v2a2 2 0 01-2 2H4a2 2 0 01-2-2V5zm14 1a1 1 0 11-2 0 1 1 0 012 0zM2 13a2 2 0 012-2h12a2 2 0 012 2v2a2 2 0 01-2 2H4a2 2 0 01-2-2v-2zm14 1a1 1 0 11-2 0 1 1 0 012 0z" clipRule="evenodd" />
    </svg>
  );
}

function IconContract () {
  return (
    <svg viewBox="0 0 20 20" fill="currentColor" width="22" height="22">
      <path fillRule="evenodd" d="M10 2a1 1 0 011 1v1.323l3.954 1.582 1.599-.8a1 1 0 01.894 1.79l-1.233.616 1.738 5.42a1 1 0 01-.285 1.05A3.989 3.989 0 0115 14a3.989 3.989 0 01-2.667-1.019 1 1 0 01-.285-1.05l1.715-5.349L11 5.477V17H13a1 1 0 110 2H7a1 1 0 110-2h2V5.477L6.237 6.582l1.715 5.349a1 1 0 01-.285 1.05A3.989 3.989 0 015 14a3.989 3.989 0 01-2.667-1.019 1 1 0 01-.285-1.05l1.738-5.42-1.233-.617a1 1 0 01.894-1.788l1.599.799L9 3.323V3a1 1 0 011-1z" clipRule="evenodd" />
    </svg>
  );
}

function IconGit () {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" width="22" height="22">
      <circle cx="6"  cy="6"  r="2.5" />
      <circle cx="6"  cy="18" r="2.5" />
      <circle cx="18" cy="6"  r="2.5" />
      <line x1="6" y1="8.5" x2="6"  y2="15.5" />
      <path d="M6 8.5 C6 13 18 10 18 8.5" />
    </svg>
  );
}

function IconFlows () {
  return (
    <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" width="22" height="22">
      <rect x="2" y="7.5" width="5" height="5" rx="1" />
      <rect x="13" y="2.5" width="5" height="5" rx="1" />
      <rect x="13" y="12.5" width="5" height="5" rx="1" />
      <path d="M7 10h3a2 2 0 002-2V6.5M7 10h3a2 2 0 012 2v3" />
    </svg>
  );
}

function IconPerf () {
  return (
    <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" width="22" height="22">
      <path d="M2.8 13.3a7.2 7.2 0 0 1 14.4 0" />
      <path d="M3.4 15.4h13.2" />
      <path d="M10 13.3l3.8-3.6" />
      <circle cx="10" cy="13.3" r="1.3" fill="currentColor" stroke="none" />
    </svg>
  );
}

function ActivityBarBtn ( {
  active,
  onClick,
  onPrefetch,
  title,
  badge,
  beta,
  children,
  dataTour,
}: {
  readonly active: boolean
  readonly onClick: () => void
  /** Warm this section's lazy chunk on hover/focus, before the click lands. */
  readonly onPrefetch?: () => void
  readonly title: string
  readonly badge?: number
  readonly beta?: boolean
  readonly children: React.ReactNode
  readonly dataTour?: string
} ) {
  const t = useT();
  return (
    <div className="relative group/ab" data-tour={dataTour}>
      <button
        onClick={onClick}
        onMouseEnter={onPrefetch}
        onFocus={onPrefetch}
        aria-label={beta ? `${title} (${t( 'Beta' )})` : title}
        aria-pressed={active}
        className={`relative w-10 h-10 flex flex-col items-center justify-center rounded transition-colors ${active
          ? 'text-white bg-surface-800'
          : 'text-surface-600 hover:text-surface-300 hover:bg-surface-800/50'
          }`}
      >
        {children}
        {/* "Beta" sits under the glyph as part of the icon. aria-hidden because
            the aria-label already carries it (axe: label-content-name-mismatch). */}
        {beta && (
          <span aria-hidden="true" className="text-[7px] font-bold uppercase tracking-tight text-amber-400 leading-none mt-px">
            {t( 'Beta' )}
          </span>
        )}
      </button>
      {/* Badge lives outside the button so it isn't visible text conflicting with
          the aria-label (axe: label-content-name-mismatch). */}
      {badge !== undefined && badge > 0 && (
        <span aria-hidden="true" className="pointer-events-none absolute top-1 right-1 text-[9px] bg-blue-600 text-white rounded-full w-3.5 h-3.5 flex items-center justify-center font-semibold leading-none">
          {badge > 9 ? '9+' : badge}
        </span>
      )}
      <div className="pointer-events-none absolute left-full top-1/2 -translate-y-1/2 ml-2 z-50 hidden group-hover/ab:block">
        <span className="whitespace-nowrap rounded px-2 py-1 text-[11px] bg-surface-900 text-[var(--text-primary)] border border-surface-700 shadow-lg inline-flex items-center gap-1.5">
          {title}
          {beta && (
            <span className="text-[8px] font-bold uppercase tracking-wide px-1 py-px rounded bg-amber-500/20 text-amber-400">{t( 'Beta' )}</span>
          )}
        </span>
      </div>
    </div>
  );
}

// App

// Method badge colors for tab bar

const TAB_METHOD_COLORS: Record<string, string> = {
  GET: 'text-emerald-400',
  POST: 'text-blue-400',
  PUT: 'text-amber-400',
  PATCH: 'text-orange-400',
  DELETE: 'text-red-400',
  HEAD: 'text-purple-400',
  OPTIONS: 'text-gray-400',
  QUERY: 'text-fuchsia-400',
};

// Memoized tab row so one tab's state change doesn't re-render every tab. Props
// are scalar so React.memo's shallow compare catches no-op renders.
interface TabRowProps {
  readonly tabId: string
  readonly kind?: 'request' | 'folder' | 'collection' | 'library'
  readonly method?: string
  readonly name: string
  readonly isActive: boolean
  readonly onActivate: ( id: string ) => void
  readonly onClose: ( id: string ) => void
  readonly onContextMenu: ( id: string, x: number, y: number ) => void
}

const TabRow = React.memo( function TabRow ( {
  tabId, kind = 'request', method, name, isActive, onActivate, onClose, onContextMenu,
}: TabRowProps ) {
  const t = useT();
  // Close shortcut, platform-styled: ⌘W on macOS, Ctrl+W elsewhere.
  const closeShortcut = window.electron.platform === 'darwin' ? '⌘W' : 'Ctrl+W';
  return (
    // Plain container so the activate + close buttons are siblings, not nested
    // interactives (screen readers announce both).
    <div
      onContextMenu={e => {
        e.preventDefault();
        onContextMenu( tabId, e.clientX, e.clientY );
      }}
      // Middle-click closes the tab (browser-style).
      onAuxClick={e => {
        if ( e.button === 1 ) { e.preventDefault(); onClose( tabId ); }
      }}
      className={`group flex items-center gap-1.5 pr-1 border-r border-surface-800 min-w-0 max-w-[200px] flex-shrink-0 transition-colors ${isActive
        ? 'bg-surface-900 border-b-2 border-b-blue-500 -mb-px'
        : 'hover:bg-surface-900/50 text-surface-600'
        }`}
    >
      <button
        onClick={() => onActivate( tabId )}
        className="flex items-center gap-1.5 pl-3 py-1.5 min-w-0 flex-1 cursor-pointer focus:outline-none"
      >
        {kind === 'folder' ? (
          <svg className="w-3 h-3 shrink-0 text-amber-600" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true"><path d="M2 5a2 2 0 012-2h3.5l2 2H16a2 2 0 012 2v6a2 2 0 01-2 2H4a2 2 0 01-2-2V5z"/></svg>
        ) : kind === 'collection' ? (
          <svg className="w-3 h-3 shrink-0 text-blue-400" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true"><path d="M3 4h14v2.5H3V4zm0 4.75h14v2.5H3v-2.5zM3 13.5h14V16H3v-2.5z"/></svg>
        ) : kind === 'library' ? (
          <svg className="w-3 h-3 shrink-0 text-emerald-400" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true"><path d="M7 3a1 1 0 00-1 1v12a1 1 0 001 1h8a1 1 0 001-1V7l-4-4H7zm4 1.5L14.5 8H11V4.5zM4 6a1 1 0 00-1 1v9a2 2 0 002 2h7a1 1 0 100-2H5V7a1 1 0 00-1-1z"/></svg>
        ) : method ? (
          <span className={`text-[10px] font-bold shrink-0 ${TAB_METHOD_COLORS[method] ?? 'text-gray-400'}`}>
            {method}
          </span>
        ) : null}
        <span className={`text-xs truncate ${isActive ? 'text-white' : ''}`}>
          {name}
        </span>
      </button>
      <button
        onClick={e => { e.stopPropagation(); onClose( tabId ); }}
        className="mr-2 opacity-0 group-hover:opacity-100 focus:opacity-100 shrink-0 text-surface-600 hover:text-white transition-all leading-none"
        aria-label={t( 'Close tab' )}
        title={`${t( 'Close tab' )} (${closeShortcut})`}
      >
        ×
      </button>
    </div>
  );
} );

export default function App () {
  const t = useT();
  useAutoSave();
  const { applyWorkspace } = useWorkspaceLoader();
  const workspace = useStore( s => s.workspace );
  // Performance testing is opt-in (Workspace Settings).
  const perfEnabled = Boolean( workspace?.settings?.performanceTesting );
  const collections = useStore( s => s.collections );
  const tabs = useStore( s => s.tabs );
  const activeTabId = useStore( s => s.activeTabId );
  const setActiveTabId = useStore( s => s.setActiveTabId );
  const focusedPane = useStore( s => s.focusedPane );
  const setFocusedPane = useStore( s => s.setFocusedPane );
  const cycleSubTab = useStore( s => s.cycleSubTab );
  const closeTab = useStore( s => s.closeTab );
  const closeAllTabs = useStore( s => s.closeAllTabs );
  const closeOtherTabs = useStore( s => s.closeOtherTabs );
  const [tabContextMenu, setTabContextMenu] = useState<{ x: number; y: number; tabId: string } | null>( null );
  const mainTool = useStore( s => s.mainTool );
  const setMainTool = useStore( s => s.setMainTool );
  const gitTab = useStore( s => s.gitTab );
  const sidebarTab = useStore( s => s.sidebarTab );
  const collectionPanelOpen = useStore( s => s.collectionPanelOpen );
  const folderPanel = useStore( s => s.folderPanel );
  const setSidebarTab = useStore( s => s.setSidebarTab );
  // If performance testing is turned off while its view is open, leave it.
  useEffect( () => {
    if ( !perfEnabled && sidebarTab === 'perf' ) setSidebarTab( 'collections' );
  }, [perfEnabled, sidebarTab, setSidebarTab] );
  const contractDesignerOpen = useStore( s => s.contractDesignerOpen );
  const contractDesignerSeed = useStore( s => s.contractDesignerSeed );
  const closeContractDesigner = useStore( s => s.closeContractDesigner );
  const historyCount = useStore( s => s.history.length );
  const addCollection = useStore( s => s.addCollection );
  const addFlow = useStore( s => s.addFlow );
  const addMockHit = useStore( s => s.addMockHit );
  const activeMockId       = useStore( s => s.activeMockId );
  const recorderRunning       = useStore( s => s.recorderRunning );
  const recorderTargetMockId  = useStore( s => s.recorderTargetMockId );
  const setRecorderRunning    = useStore( s => s.setRecorderRunning );
  const loadMock           = useStore( s => s.loadMock );
  const setActiveMockId    = useStore( s => s.setActiveMockId );
  const updateMock         = useStore( s => s.updateMock );
  const theme = useStore( s => s.theme );
  const setCommandPaletteOpen = useStore( s => s.setCommandPaletteOpen );
  const requestSend = useStore( s => s.requestSend );
  const setWsStatus = useStore( s => s.setWsStatus );
  const addWsMessage = useStore( s => s.addWsMessage );
  const setSocketIoStatus = useStore( s => s.setSocketIoStatus );
  const addSocketIoMessage = useStore( s => s.addSocketIoMessage );
  const setGraphqlWsStatus = useStore( s => s.setGraphqlWsStatus );
  const addGraphqlWsMessage = useStore( s => s.addGraphqlWsMessage );
  const setMqttStatus = useStore( s => s.setMqttStatus );
  const addMqttMessage = useStore( s => s.addMqttMessage );
  const pushLiveStreamEvents = useStore( s => s.pushLiveStreamEvents );

  const [sidebarOpen, setSidebarOpen] = useState( true );
  const [responseOpen, setResponseOpen] = useState( false );
  const [sidebarWidth, setSidebarWidth] = useState( () => {
    const n = Number( localStorage.getItem( STORAGE_KEYS.sidebarWidth ) );
    return n >= 160 && n <= 520 ? n : 256;
  } );
  const [requestPaneWidth, setRequestPaneWidth] = useState<number | null>( null );
  // Stacked layout ('bottom') sizes the request pane by height instead of width.
  const [requestPaneHeight, setRequestPaneHeight] = useState<number | null>( null );
  const responseLayout = useStore( s => s.responseLayout );
  const stacked = responseLayout === 'bottom';
  const dragging = useRef<'sidebar' | 'request' | 'request-v' | null>( null );
  const dragStart = useRef( { x: 0, w: 0 } );
  const leftPaneRef = useRef<HTMLDivElement>( null );
  const rightPaneRef = useRef<HTMLDivElement>( null );

  useEffect( () => {
    function onMouseMove ( e: MouseEvent ) {
      if ( !dragging.current ) return;
      if ( dragging.current === 'sidebar' ) {
        setSidebarWidth( Math.max( 160, Math.min( 520, dragStart.current.w + ( e.clientX - dragStart.current.x ) ) ) );
      } else if ( dragging.current === 'request-v' ) {
        // Stacked layout: drag sizes the request pane's height.
        setRequestPaneHeight( Math.max( 140, Math.min( window.innerHeight - 220, dragStart.current.w + ( e.clientY - dragStart.current.x ) ) ) );
      } else {
        setRequestPaneWidth( Math.max( 200, Math.min( window.innerWidth - 300, dragStart.current.w + ( e.clientX - dragStart.current.x ) ) ) );
      }
    }
    function onMouseUp () {
      if ( !dragging.current ) return;
      dragging.current = null;
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
    }
    window.addEventListener( 'mousemove', onMouseMove );
    window.addEventListener( 'mouseup', onMouseUp );
    return () => {
      window.removeEventListener( 'mousemove', onMouseMove );
      window.removeEventListener( 'mouseup', onMouseUp );
    };
  }, [] );

  // Persist the sidebar width (per-machine) so it survives a restart. Debounced
  // so a drag doesn't thrash localStorage.
  useEffect( () => {
    const id = setTimeout( () => {
      try { localStorage.setItem( STORAGE_KEYS.sidebarWidth, String( sidebarWidth ) ); } catch { /* ignore */ }
    }, 300 );
    return () => clearTimeout( id );
  }, [sidebarWidth] );

  // Warm the lazy panel chunks during idle time after startup so the first open
  // of History / Flows / Performance / Contracts / Mocks / Git mounts instantly
  // instead of loading (and parsing) its chunk on click. React.lazy reuses the
  // import cache, so prefetching here makes the later render resolve immediately.
  useEffect( () => {
    const warm = () => { for ( const fn of Object.values( PANEL_PREFETCH ) ) fn(); };
    const w = window as Window & {
      requestIdleCallback?: ( cb: () => void, opts?: { timeout: number } ) => number
      cancelIdleCallback?: ( id: number ) => void
    };
    let idleId: number | undefined;
    let timeoutId: ReturnType<typeof setTimeout> | undefined;
    if ( w.requestIdleCallback ) idleId = w.requestIdleCallback( warm, { timeout: 3000 } );
    else timeoutId = setTimeout( warm, 1500 );
    return () => {
      if ( idleId !== undefined ) w.cancelIdleCallback?.( idleId );
      if ( timeoutId !== undefined ) clearTimeout( timeoutId );
    };
  }, [] );

  // "Open in API Spector" deep link (spector://open-from-git?url=…): run the same
  // open-from-Git flow as the welcome-screen button.
  useEffect( () => {
    electron.onOpenFromGit( async ( repoUrl: string ) => {
      try {
        const result = await electron.openFromGit( repoUrl );
        if ( result ) await applyWorkspace( result.workspace, result.workspacePath );
      } catch ( err ) {
        console.error( 'Open from Git (deep link) failed:', err );
      }
    } );
    return () => electron.offOpenFromGit();
  }, [applyWorkspace] );

  // "Open in API Spector" deep link (spector://import?token=…): fetch the shared
  // collection/request and import it as a new collection, then show the sidebar.
  useEffect( () => {
    electron.onImportShare( async ( token: string ) => {
      try {
        const { type, name, payload } = await electron.cloudImportShare( token );
        let collection: Collection;
        if ( type === 'request' ) {
          const r = payload as ApiRequest;
          const reqId = r.id || crypto.randomUUID();
          const req: ApiRequest = { ...r, id: reqId };
          collection = {
            version: '1.0',
            id: crypto.randomUUID(),
            name: name || req.name || 'Shared request',
            rootFolder: { id: crypto.randomUUID(), name: '', folders: [], requestIds: [reqId] },
            requests: { [reqId]: req },
          };
        } else {
          // A fresh collection id so it can't collide with / overwrite an existing one.
          collection = { ...( payload as Collection ), id: crypto.randomUUID() };
        }

        const store = useStore.getState();
        const id = store.addCollectionObject( collection );

        // Persist to disk + workspace when one is open; the collection is already
        // in memory regardless.
        try {
          const entry = useStore.getState().collections[id];
          if ( entry && useStore.getState().workspace ) {
            await electron.saveCollection( entry.relPath, entry.data );
            await electron.saveWorkspace( useStore.getState().workspace! );
          }
        } catch ( persistErr ) {
          console.error( 'Imported shared collection but could not save it yet:', persistErr );
        }

        setSidebarTab( 'collections' );
      } catch ( err ) {
        console.error( 'Import from share link failed:', err );
      }
    } );
    return () => electron.offImportShare();
  }, [setSidebarTab] );

  useEffect( () => {
    electron.onMockHit( addMockHit );
    return () => electron.offMockHit();
  }, [addMockHit] );

  useEffect( () => {
    electron.onWsMessage( ( { requestId, message }: { requestId: string; message: Parameters<typeof addWsMessage>[1] } ) => {
      addWsMessage( requestId, message );
    } );
    electron.onWsStatus( ( { requestId, status, error }: { requestId: string; status: Parameters<typeof setWsStatus>[1]; error?: string } ) => {
      setWsStatus( requestId, status, error );
    } );
    return () => electron.offWsEvents();
  }, [addWsMessage, setWsStatus] );

  useEffect( () => {
    electron.onSocketIoMessage( ( { requestId, message }: { requestId: string; message: Parameters<typeof addSocketIoMessage>[1] } ) => {
      addSocketIoMessage( requestId, message );
    } );
    electron.onSocketIoStatus( ( { requestId, status, error }: { requestId: string; status: Parameters<typeof setSocketIoStatus>[1]; error?: string } ) => {
      setSocketIoStatus( requestId, status, error );
    } );
    return () => electron.offSocketIoEvents();
  }, [addSocketIoMessage, setSocketIoStatus] );

  useEffect( () => {
    electron.onGraphqlWsMessage( ( { requestId, message }: { requestId: string; message: Parameters<typeof addGraphqlWsMessage>[1] } ) => {
      addGraphqlWsMessage( requestId, message );
    } );
    electron.onGraphqlWsStatus( ( { requestId, status, error }: { requestId: string; status: Parameters<typeof setGraphqlWsStatus>[1]; error?: string } ) => {
      setGraphqlWsStatus( requestId, status, error );
    } );
    return () => electron.offGraphqlWsEvents();
  }, [addGraphqlWsMessage, setGraphqlWsStatus] );

  useEffect( () => {
    electron.onMqttMessage( ( { requestId, message }: { requestId: string; message: Parameters<typeof addMqttMessage>[1] } ) => {
      addMqttMessage( requestId, message );
    } );
    electron.onMqttStatus( ( { requestId, status, error }: { requestId: string; status: Parameters<typeof setMqttStatus>[1]; error?: string } ) => {
      setMqttStatus( requestId, status, error );
    } );
    return () => electron.offMqttEvents();
  }, [addMqttMessage, setMqttStatus] );

  useEffect( () => {
    electron.onRequestStreamEvent( ( { streamId, events } ) => {
      pushLiveStreamEvents( streamId, events );
    } );
    return () => electron.offRequestStreamEvent();
  }, [pushLiveStreamEvents] );

  useEffect( () => {
    function handleKeyDown ( e: KeyboardEvent ) {
      if ( e.key === 'k' && ( e.metaKey || e.ctrlKey ) ) {
        e.preventDefault();
        setCommandPaletteOpen( true );
      }
      // Cmd/Ctrl+Enter (re)sends the active request. The RequestBuilder handles
      // the send and ignores it for WebSocket/gRPC tabs.
      if ( e.key === 'Enter' && ( e.metaKey || e.ctrlKey ) ) {
        e.preventDefault();
        requestSend();
        return;
      }

      const mod = e.metaKey || e.ctrlKey;

      // Cmd/Ctrl+W closes the active tab. On macOS the app menu owns this
      // accelerator and forwards it via IPC, so only handle it here off macOS
      // (otherwise the tab would be closed twice).
      if ( e.key === 'w' && mod && window.electron.platform !== 'darwin' ) {
        e.preventDefault();
        if ( activeTabId ) closeTab( activeTabId );
        return;
      }

      // Switch between OPEN request tabs
      // Ctrl+Tab / Ctrl+Shift+Tab cycle; Cmd/Ctrl+1..9 jump (9 = last).
      if ( tabs.length > 0 ) {
        if ( e.key === 'Tab' && e.ctrlKey ) {
          e.preventDefault();
          const i = tabs.findIndex( tb => tb.id === activeTabId );
          const n = tabs.length;
          const next = e.shiftKey ? ( i - 1 + n ) % n : ( i + 1 ) % n;
          setActiveTabId( tabs[next].id );
          return;
        }
        if ( mod && !e.altKey && !e.shiftKey && e.key >= '1' && e.key <= '9' ) {
          e.preventDefault();
          const idx = e.key === '9' ? tabs.length - 1 : Number( e.key ) - 1;
          if ( tabs[idx] ) setActiveTabId( tabs[idx].id );
          return;
        }
      }

      // Navigate within the request/response area (only when a request is open)
      // Cmd/Ctrl+Alt+Left/Right moves focus between the two panes;
      // Cmd/Ctrl+Alt+Up/Down moves through the focused pane's sub-tabs.
      if ( activeTabId && mod && e.altKey ) {
        if ( e.key === 'ArrowLeft' ) {
          e.preventDefault();
          setFocusedPane( 'request' );
          leftPaneRef.current?.focus();
          return;
        }
        if ( e.key === 'ArrowRight' ) {
          e.preventDefault();
          setResponseOpen( true );
          setFocusedPane( 'response' );
          // Focus after the pane has a chance to mount.
          setTimeout( () => rightPaneRef.current?.focus(), 0 );
          return;
        }
        if ( e.key === 'ArrowUp' ) { e.preventDefault(); cycleSubTab( -1 ); return; }
        if ( e.key === 'ArrowDown' ) { e.preventDefault(); cycleSubTab( 1 ); return; }
      }
    }
    window.addEventListener( 'keydown', handleKeyDown );
    return () => window.removeEventListener( 'keydown', handleKeyDown );
  }, [setCommandPaletteOpen, requestSend, tabs, activeTabId, setActiveTabId, setFocusedPane, cycleSubTab, setResponseOpen, closeTab] );

  // macOS: the app menu's Cmd+W arrives here as an IPC event (the native menu
  // owns the accelerator). Read the active tab fresh so the listener can stay
  // subscribed once.
  useEffect( () => {
    if ( window.electron.platform !== 'darwin' ) return;
    window.electron.onCloseActiveTab( () => {
      const id = useStore.getState().activeTabId;
      if ( id ) useStore.getState().closeTab( id );
    } );
    return () => window.electron.offCloseActiveTab();
  }, [] );

  // Keep light class in sync when OS preference changes (system theme)
  useEffect( () => {
    if ( theme !== 'system' ) return;
    const mq = window.matchMedia( '(prefers-color-scheme: dark)' );
    const handler = ( e: MediaQueryListEvent ) =>
      document.documentElement.classList.toggle( 'light', !e.matches );
    mq.addEventListener( 'change', handler );
    return () => mq.removeEventListener( 'change', handler );
  }, [theme] );

  // Single requestId -> ApiRequest lookup from all collections, so tab/request
  // lookups are O(1) instead of O(tabs × collections).
  const requestsById = useMemo( () => {
    const map = new Map<string, ApiRequest>();
    for ( const col of Object.values( collections ) ) {
      for ( const req of Object.values( col.data.requests ) ) {
        map.set( req.id, req );
      }
    }
    return map;
  }, [collections] );

  const activeTab = useMemo( () => tabs.find( t => t.id === activeTabId ) ?? null, [tabs, activeTabId] );
  // Resolve the open request from the tab's OWN collection first. Request ids can
  // collide across collections (import/clone reuses them); the id->request map is
  // last-collection-wins, so without this a duplicate id would show one copy while
  // edits (scoped to the tab's collection) land on another - looking un-editable.
  const activeBaseRequest = activeTab?.requestId
    ? ( ( activeTab.collectionId ? collections[activeTab.collectionId]?.data.requests[activeTab.requestId] : undefined )
        ?? requestsById.get( activeTab.requestId ) ?? null )
    : null;
  // When the tab is on an example, the example replaces the request (params,
  // headers, body sent verbatim; a field it doesn't list is sent empty), except
  // the endpoint (url), which is parent-owned and shared by every example. See
  // mergeExampleIntoRequest for the exact rules.
  const activeRequest = useMemo( () => {
    if ( !activeBaseRequest ) return null;
    if ( !activeTab?.exampleId ) return activeBaseRequest;
    const ex = activeBaseRequest.examples?.find( e => e.id === activeTab.exampleId );
    if ( !ex ) return activeBaseRequest;
    return mergeExampleIntoRequest( activeBaseRequest, ex );
  }, [activeBaseRequest, activeTab?.exampleId] );

  // Stable callback so <TabRow> memoization holds; a fresh inline arrow would
  // invalidate every row's shallow-equal check.
  const openTabContextMenu = useCallback( ( tabId: string, x: number, y: number ) => {
    setTabContextMenu( { x, y, tabId } );
  }, [] );

  // Response panel mirrors whether the active tab has a response: open when one
  // arrives or on switching to a tab with one, collapse otherwise. User can
  // still toggle manually afterward.
  useEffect( () => {
    setResponseOpen( Boolean( activeTab?.lastResponse ) );
  }, [activeTabId, activeTab?.lastResponse] );

  function selectPanel ( tab: 'collections' | 'history' | 'mocks' | 'contracts' | 'git' | 'flows' | 'perf' ) {
    // Leaving a full-screen tool (code/docs generation) back to a section.
    if ( mainTool !== 'none' ) setMainTool( 'none' );
    if ( sidebarTab === tab && sidebarOpen ) {
      setSidebarOpen( false );
    } else {
      setSidebarTab( tab );
      setSidebarOpen( true );
      // Opening Mocking with nothing selected: show the first mock's routes in
      // the centre instead of leaving the request builder up.
      if ( tab === 'mocks' && !useStore.getState().activeMockId ) {
        const firstMock = Object.values( useStore.getState().mocks )[0];
        if ( firstMock ) setActiveMockId( firstMock.data.id );
      }
    }
  }

  return (
    <div className="flex flex-col h-screen bg-surface-950" style={{ color: 'var(--text-primary)' }}>
      <RunnerModal />
      <CoverageModal />
      <CompareModal />
      <CommandPalette />
      <UpdateToast />
      <ProductTour />
      {/* macOS drag region with centered title; hidden on Windows (native title bar). */}
      {window.electron.platform !== 'win32' && (
        <div className="drag-region flex-shrink-0 bg-surface-950 flex items-center justify-center">
          <span className="no-drag text-[11px] font-medium tracking-widest select-none" style={{ color: 'var(--text-muted)' }}>
            <span style={{ color: 'var(--wordmark-muted)' }}>API</span> <span style={{ color: 'var(--wordmark-accent)' }}>Spector</span>
            {__APP_VERSION__ && <span className="ml-2 text-[10px] font-normal" style={{ color: 'var(--text-muted)' }}>v{__APP_VERSION__}</span>}
            <span className="mx-2 opacity-30" aria-hidden="true">·</span>
            <button
              onClick={() => window.electron.openExternal('https://testsmith.io')}
              className="no-drag text-[10px] font-normal hover:underline focus:outline-none"
              style={{ color: 'var(--wordmark-accent)' }}
            >
              testsmith.io
            </button>
          </span>
        </div>
      )}

      {/* Header */}
      <Toolbar />

      {workspace ? (
        <div className="flex flex-1 min-h-0">
          {/* Activity bar (icon rail) */}
          <div className="w-12 flex-shrink-0 flex flex-col items-center pt-1 gap-0.5 border-r border-surface-800 bg-surface-950">
            <ActivityBarBtn
              active={sidebarOpen && sidebarTab === 'collections'}
              onClick={() => selectPanel( 'collections' )}
              title={t( 'Collections' )}
            >
              <IconCollections />
            </ActivityBarBtn>
            <ActivityBarBtn
              active={sidebarOpen && sidebarTab === 'history'}
              onClick={() => selectPanel( 'history' )}
              onPrefetch={PANEL_PREFETCH.history}
              title={t( 'History' )}
              badge={historyCount}
              dataTour="history"
            >
              <IconHistory />
            </ActivityBarBtn>
            <ActivityBarBtn
              active={sidebarOpen && sidebarTab === 'flows'}
              onClick={() => selectPanel( 'flows' )}
              onPrefetch={PANEL_PREFETCH.flows}
              title={t( 'Flows' )}
              dataTour="flows"
            >
              <IconFlows />
            </ActivityBarBtn>
            {perfEnabled && (
              <ActivityBarBtn
                active={sidebarOpen && sidebarTab === 'perf'}
                onClick={() => selectPanel( 'perf' )}
                onPrefetch={PANEL_PREFETCH.perf}
                title={t( 'Performance testing' )}
                beta
                dataTour="perf"
              >
                <IconPerf />
              </ActivityBarBtn>
            )}
            <ActivityBarBtn
              active={sidebarOpen && sidebarTab === 'contracts'}
              onClick={() => selectPanel( 'contracts' )}
              onPrefetch={PANEL_PREFETCH.contracts}
              title={t( 'Contract testing' )}
              dataTour="contracts"
            >
              <IconContract />
            </ActivityBarBtn>
            <ActivityBarBtn
              active={sidebarOpen && sidebarTab === 'mocks'}
              onClick={() => selectPanel( 'mocks' )}
              onPrefetch={PANEL_PREFETCH.mocks}
              title={t( 'Mock servers' )}
              dataTour="mocks"
            >
              <IconMock />
            </ActivityBarBtn>
            <ActivityBarBtn
              active={sidebarOpen && sidebarTab === 'git'}
              onClick={() => selectPanel( 'git' )}
              onPrefetch={PANEL_PREFETCH.git}
              title={t( 'Git' )}
              dataTour="git"
            >
              <IconGit />
            </ActivityBarBtn>
          </div>

          {/* A full-area tool (code or docs generation) takes over the space
              beside the activity bar; otherwise the normal side panel + editor. */}
          {mainTool !== 'none' ? (
            <section className="flex-1 min-w-0 flex flex-col min-h-0">
              <Suspense fallback={null}>
                {mainTool === 'codegen' ? <GeneratorPanel /> : <DocsGenerator onClose={() => setMainTool( 'none' )} />}
              </Suspense>
            </section>
          ) : (
          <>
          {/* Side panel */}
          {sidebarOpen ? (
            <>
              <aside data-tour="collections-panel" style={{ width: sidebarWidth }} className="flex-shrink-0 flex flex-col overflow-hidden">
                <div className="px-3 py-2 flex items-center justify-between border-b border-surface-800 flex-shrink-0">
                  <span className="text-[10px] font-semibold uppercase tracking-widest text-surface-600">
                    {sidebarTab === 'collections' ? t( 'Collections' ) : sidebarTab === 'history' ? t( 'History' ) : sidebarTab === 'mocks' ? t( 'Mocks' ) : sidebarTab === 'git' ? t( 'Git' ) : sidebarTab === 'flows' ? t( 'Flows' ) : sidebarTab === 'perf' ? t( 'Performance' ) : t( 'Contracts' )}
                  </span>
                  <div className="flex items-center gap-1.5">
                    {sidebarTab === 'history' && historyCount > 0 && (
                      <span className="text-[10px] bg-blue-600 text-white rounded px-1.5 py-0.5">
                        {historyCount}
                      </span>
                    )}
                    {sidebarTab === 'collections' && (
                      <Tooltip label={t( 'New collection' )} align="right">
                        <button
                          data-tour="new-collection"
                          onClick={() => addCollection( 'New Collection' )}
                          aria-label={t( 'New collection' )}
                          className="w-6 h-6 inline-flex items-center justify-center rounded text-surface-400 hover:text-surface-100 hover:bg-surface-800 transition-colors text-base leading-none"
                        >+</button>
                      </Tooltip>
                    )}
                    {sidebarTab === 'flows' && (
                      <Tooltip label={t( 'New flow' )} align="right">
                        <button
                          onClick={() => addFlow( 'New Flow' )}
                          aria-label={t( 'New flow' )}
                          className="w-6 h-6 inline-flex items-center justify-center rounded text-surface-400 hover:text-surface-100 hover:bg-surface-800 transition-colors text-base leading-none"
                        >+</button>
                      </Tooltip>
                    )}
                    <Tooltip label={t( 'Collapse sidebar' )} align="right">
                      <button
                        onClick={() => setSidebarOpen( false )}
                        aria-label={t( 'Collapse sidebar' )}
                        className="w-6 h-6 inline-flex items-center justify-center rounded text-surface-400 hover:text-surface-100 hover:bg-surface-800 transition-colors text-base leading-none"
                      >‹</button>
                    </Tooltip>
                  </div>
                </div>
                <Suspense fallback={null}>
                {sidebarTab === 'collections' ? <CollectionTree /> :
                  sidebarTab === 'history' ? <HistoryPanel /> :
                    sidebarTab === 'mocks' ? <MockPanel /> :
                      sidebarTab === 'git' ? <GitPanel /> :
                        sidebarTab === 'flows' ? <FlowsPanel /> :
                          sidebarTab === 'perf' ? <PerfPlansPanel /> :
                          <ContractPanel />}
                </Suspense>
              </aside>
              {/* Sidebar resize handle */}
              <div
                role="separator"
                aria-orientation="vertical"
                aria-label="Resize sidebar"
                aria-valuemin={160}
                aria-valuemax={520}
                aria-valuenow={sidebarWidth}
                tabIndex={0}
                className="flex-shrink-0 w-1 cursor-col-resize border-r border-surface-800 hover:bg-blue-500/50 focus:bg-blue-500/60 focus:outline-none transition-colors"
                onMouseDown={e => {
                  dragging.current = 'sidebar';
                  dragStart.current = { x: e.clientX, w: sidebarWidth };
                  document.body.style.cursor = 'col-resize';
                  document.body.style.userSelect = 'none';
                  e.preventDefault();
                }}
                onKeyDown={e => {
                  if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
                    e.preventDefault();
                    const step = e.key === 'ArrowLeft' ? -16 : 16;
                    setSidebarWidth(w => Math.max(160, Math.min(520, w + step)));
                  }
                }}
              />
            </>
          ) : (
            <button
              onClick={() => setSidebarOpen( true )}
              title={t( 'Expand sidebar' )}
              className="flex-shrink-0 w-5 flex items-center justify-center border-r border-surface-800 bg-surface-950 hover:bg-surface-800 text-surface-700 hover:text-surface-300 transition-colors"
            >
              <span className="text-xs">›</span>
            </button>
          )}

          {/* Main area */}
          <main className="flex-1 min-w-0 flex flex-col min-h-0">
            {/* Tab bar - only in the Collections section; tabs persist in the
                store, so they reappear on return. Other sections show their own pane. */}
            {sidebarTab === 'collections' && tabs.length > 0 && (
              <div className="flex items-center border-b border-surface-800 bg-surface-950 flex-shrink-0">
                <div className="flex items-center overflow-x-auto flex-1 min-w-0">
                  {tabs.map( tab => {
                    const kind = tab.kind ?? 'request';
                    let name: string;
                    let method: string | undefined;
                    if ( kind === 'collection' ) {
                      name = ( tab.collectionId ? collections[tab.collectionId]?.data.name : null ) ?? t( 'Collection' );
                    } else if ( kind === 'folder' ) {
                      const root = tab.collectionId ? collections[tab.collectionId]?.data.rootFolder : undefined;
                      name = ( root && tab.folderId ? findFolder( root, tab.folderId )?.name : null ) ?? t( 'Folder' );
                    } else if ( kind === 'library' ) {
                      name = tab.libraryPath ? libNameFromPath( tab.libraryPath ) : t( 'Library' );
                    } else {
                      const req = tab.requestId ? requestsById.get( tab.requestId ) ?? null : null;
                      const exampleName = tab.exampleId ? req?.examples?.find( e => e.id === tab.exampleId )?.name : null;
                      method = req?.method;
                      name = exampleName ? `${req?.name ?? t( 'Untitled' )} · ${exampleName}` : ( req?.name ?? t( 'Untitled' ) );
                    }
                    return (
                      <TabRow
                        key={tab.id}
                        tabId={tab.id}
                        kind={kind}
                        method={method}
                        name={name}
                        isActive={tab.id === activeTabId}
                        onActivate={setActiveTabId}
                        onClose={closeTab}
                        onContextMenu={openTabContextMenu}
                      />
                    );
                  } )}
                </div>
                {/* Close-all button, always at the far right of the tab strip */}
                <button
                  onClick={closeAllTabs}
                  title={t( 'Close all tabs' )}
                  className="flex-shrink-0 px-2 py-1.5 text-surface-500 hover:text-white hover:bg-surface-900/50 border-l border-surface-800 text-xs leading-none transition-colors"
                >
                  {t( '⨯ all' )}
                </button>
              </div>
            )}

            {/* Tab context menu */}
            {tabContextMenu && (
              <>
                <div
                  role="button"
                  tabIndex={-1}
                  aria-label={t( 'Close menu' )}
                  className="fixed inset-0 z-40"
                  onClick={() => setTabContextMenu( null )}
                  onKeyDown={e => { if ( e.key === 'Escape' ) setTabContextMenu( null ); }}
                  onContextMenu={e => { e.preventDefault(); setTabContextMenu( null ); }}
                />
                <div
                  className="fixed z-50 bg-surface-900 border border-surface-700 rounded shadow-2xl py-1 text-xs min-w-[160px]"
                  style={{ left: tabContextMenu.x, top: tabContextMenu.y }}
                >
                  <button
                    onClick={() => { closeTab( tabContextMenu.tabId ); setTabContextMenu( null ); }}
                    className="w-full text-left px-3 py-1.5 text-surface-300 hover:bg-surface-800 hover:text-white transition-colors"
                  >
                    {t( 'Close' )}
                  </button>
                  <button
                    onClick={() => { closeOtherTabs( tabContextMenu.tabId ); setTabContextMenu( null ); }}
                    disabled={tabs.length < 2}
                    className="w-full text-left px-3 py-1.5 text-surface-300 hover:bg-surface-800 hover:text-white disabled:text-surface-600 disabled:hover:bg-transparent transition-colors"
                  >
                    {t( 'Close others' )}
                  </button>
                  <button
                    onClick={() => { closeAllTabs(); setTabContextMenu( null ); }}
                    className="w-full text-left px-3 py-1.5 text-surface-300 hover:bg-surface-800 hover:text-white transition-colors"
                  >
                    {t( 'Close all' )}
                  </button>
                </div>
              </>
            )}

            <Suspense fallback={<div className="flex-1" />}>
            {sidebarTab === 'flows' ? (
              <div className="flex-1 min-h-0 flex flex-col">
                <FlowCanvas />
              </div>
            ) : sidebarTab === 'perf' ? (
              <div className="flex-1 min-h-0 flex flex-col">
                <PerformancePanel />
              </div>
            ) : sidebarTab === 'git' ? (
              <div className="flex-1 min-h-0 flex flex-col">
                {gitTab === 'ci' ? <GitCiPipeline /> : <GitDiffPane />}
              </div>
            ) : sidebarTab === 'contracts' ? (
              <div className="flex-1 min-h-0 flex flex-col">
                {contractDesignerOpen
                  ? <ContractDesigner seed={contractDesignerSeed ?? undefined} onClose={closeContractDesigner} />
                  : <ContractsOverview />}
              </div>
            ) : sidebarTab === 'mocks' && recorderRunning ? (
              <div className="flex-1 min-h-0">
                <RecorderPanel
                  defaultTargetMockId={recorderTargetMockId}
                  onClose={() => setRecorderRunning(false)}
                  onImportMock={async (session, targetMockId) => {
                    const name = `Recorded - ${new URL(session.upstream).hostname}`;
                    const newRoutes = await electron.recordToMock(session.entries, session.upstream, name, session.port);

                    if (targetMockId) {
                      // Append routes to existing mock server, skipping duplicates
                      const existing = useStore.getState().mocks[targetMockId];
                      if (existing) {
                        const existingKeys = new Set(existing.data.routes.map(r => `${r.method}:${r.path}`));
                        const toAdd = newRoutes.routes.filter((r: { method: string; path: string }) => !existingKeys.has(`${r.method}:${r.path}`));
                        const updated = { ...existing.data, routes: [...existing.data.routes, ...toAdd] };
                        updateMock(targetMockId, updated);
                        await electron.saveMock(existing.relPath, updated);
                        setActiveMockId(targetMockId);
                        setRecorderRunning(false);
                      }
                    } else {
                      // Create new mock server, register in workspace
                      const relPath = `mocks/${newRoutes.id}.mock.json`;
                      loadMock(relPath, newRoutes);
                      await electron.saveMock(relPath, newRoutes);
                      const ws = useStore.getState().workspace;
                      if (ws) {
                        ws.mocks ??= [];
                        ws.mocks.push(relPath);
                        await electron.saveWorkspace(ws);
                      }
                      setActiveMockId(newRoutes.id);
                      setRecorderRunning(false);
                    }
                  }}
                />
              </div>
            ) : sidebarTab === 'mocks' && activeMockId ? (
              <div className="flex-1 min-h-0">
                <MockDetailPanel mockId={activeMockId} />
              </div>
            ) : folderPanel ? (
              <div className="flex-1 min-h-0">
                <FolderPanel />
              </div>
            ) : collectionPanelOpen ? (
              <div className="flex-1 min-h-0">
                <CollectionPanel />
              </div>
            ) : activeTab?.kind === 'library' && activeTab.libraryPath ? (
              <LibraryEditorPane key={activeTab.libraryPath} path={activeTab.libraryPath} />
            ) : activeRequest ? (
              <div className={`flex-1 flex min-h-0 min-w-0 ${stacked ? 'flex-col' : ''}`}>
                {/* Request pane. Sized by width (right layout) or height (stacked). */}
                <div
                  ref={leftPaneRef}
                  tabIndex={-1}
                  onMouseDownCapture={() => setFocusedPane( 'request' )}
                  aria-label={t( 'Request pane' )}
                  className={`min-w-0 min-h-0 flex flex-col overflow-hidden outline-none ${responseOpen && focusedPane === 'request' ? 'ring-1 ring-inset ring-blue-500/30' : ''}`}
                  style={
                    !responseOpen
                      ? { flex: '1 1 0%' }
                      : stacked
                        ? ( requestPaneHeight === null ? { flex: '1 1 0%' } : { height: requestPaneHeight, flexShrink: 0 } )
                        : ( requestPaneWidth === null ? { flex: '1 1 0%' } : { width: requestPaneWidth, flexShrink: 0 } )
                  }
                >
                  <RequestBuilder request={activeRequest} />
                </div>
                {/* Resize + collapse handle. Separator and collapse button are
                    siblings, not nested, so the separator doesn't contain a
                    focusable button (axe: nested-interactive). */}
                <div className={`flex-shrink-0 relative group ${stacked ? 'h-1' : 'w-1'}`}>
                  <div
                    role="separator"
                    aria-orientation={stacked ? 'horizontal' : 'vertical'}
                    aria-label="Resize request pane"
                    aria-valuemin={stacked ? 140 : 200}
                    aria-valuenow={stacked
                      ? ( requestPaneHeight ?? leftPaneRef.current?.offsetHeight ?? 300 )
                      : ( requestPaneWidth ?? leftPaneRef.current?.offsetWidth ?? 400 )}
                    tabIndex={0}
                    className={`absolute inset-0 ${stacked ? 'cursor-row-resize border-y' : 'cursor-col-resize border-x'} border-surface-800 hover:bg-blue-500/50 focus:bg-blue-500/60 focus:outline-none transition-colors`}
                    onMouseDown={e => {
                      if ( stacked ) {
                        dragging.current = 'request-v';
                        dragStart.current = { x: e.clientY, w: leftPaneRef.current?.offsetHeight ?? requestPaneHeight ?? 300 };
                        document.body.style.cursor = 'row-resize';
                      } else {
                        dragging.current = 'request';
                        dragStart.current = { x: e.clientX, w: leftPaneRef.current?.offsetWidth ?? requestPaneWidth ?? 400 };
                        document.body.style.cursor = 'col-resize';
                      }
                      document.body.style.userSelect = 'none';
                      e.preventDefault();
                    }}
                    onKeyDown={e => {
                      const keys = stacked ? ['ArrowUp', 'ArrowDown'] : ['ArrowLeft', 'ArrowRight'];
                      if (!keys.includes(e.key)) return;
                      e.preventDefault();
                      const step = (e.key === 'ArrowLeft' || e.key === 'ArrowUp') ? -16 : 16;
                      if (stacked) {
                        const cur = leftPaneRef.current?.offsetHeight ?? requestPaneHeight ?? 300;
                        setRequestPaneHeight(Math.max(140, Math.min(window.innerHeight - 220, cur + step)));
                      } else {
                        const cur = leftPaneRef.current?.offsetWidth ?? requestPaneWidth ?? 400;
                        setRequestPaneWidth(Math.max(200, Math.min(window.innerWidth - 300, cur + step)));
                      }
                    }}
                  />
                  <button
                    onClick={() => setResponseOpen( v => !v )}
                    title={responseOpen ? t( 'Collapse response' ) : t( 'Expand response' )}
                    className={`absolute top-1/2 -translate-y-1/2 left-1/2 -translate-x-1/2 flex items-center justify-center rounded opacity-0 group-hover:opacity-100 bg-surface-800 text-surface-400 hover:text-white transition-all text-xs z-10 ${stacked ? 'w-8 h-4' : 'w-4 h-8'}`}
                  >
                    {stacked ? ( responseOpen ? '⌄' : '⌃' ) : ( responseOpen ? '›' : '‹' )}
                  </button>
                </div>
                {/* Response pane */}
                {responseOpen && (
                  <div
                    ref={rightPaneRef}
                    tabIndex={-1}
                    onMouseDownCapture={() => setFocusedPane( 'response' )}
                    aria-label={t( 'Response pane' )}
                    className={`flex-1 min-w-0 min-h-0 flex flex-col overflow-hidden outline-none ${focusedPane === 'response' ? 'ring-1 ring-inset ring-blue-500/30' : ''}`}
                  >
                    <ErrorBoundary
                      resetKey={activeTabId}
                      fallback={(error, reset) => (
                        <div className="flex-1 min-h-0 flex flex-col items-center justify-center gap-3 p-6 text-center">
                          <div className="text-sm font-medium text-red-400">{t('The response view hit an error')}</div>
                          <div className="text-xs text-surface-500 max-w-md whitespace-pre-wrap break-words font-mono">{error.message}</div>
                          <button onClick={reset} className="px-3 py-1 text-xs rounded bg-surface-700 hover:bg-surface-600 transition-colors">{t('Dismiss')}</button>
                        </div>
                      )}
                    >
                      <ResponseViewer />
                    </ErrorBoundary>
                  </div>
                )}
              </div>
            ) : tabs.length === 0 ? (
              <div className="flex-1 min-h-0 flex items-center justify-center p-6 text-center text-surface-600 text-sm">
                {t( 'No tabs open. Select a request, folder, or collection from the sidebar.' )}
              </div>
            ) : (
              <div className="flex-1 min-h-0">
                <CollectionPanel />
              </div>
            )}
            </Suspense>
          </main>
          </>
          )}
        </div>
      ) : (
        <WelcomeScreen />
      )}
    </div>
  );
}
