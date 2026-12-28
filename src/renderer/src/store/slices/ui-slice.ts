// Copyright (c) 2024-2026 Testsmith.io
// SPDX-License-Identifier: MIT

// Workspace-agnostic UI chrome: theme, zoom, sidebar, command palette, pane
// flags. Theme/zoom mirror into workspace.settings and always into localStorage
// (so the welcome screen remembers them without a workspace open).

import type { StateCreator } from 'zustand';
import type { ResponsePayload } from '../../../../shared/types';
import type { FullState } from '../index';
import { STORAGE_KEYS } from '../../lib/storage-keys';

export type Theme = 'dark' | 'light' | 'system';

/** Where the response panel sits relative to the request builder. */
export type ResponseLayout = 'right' | 'bottom';

/** Which sub-tab a request opens on. A per-machine workflow preference. */
export type DefaultRequestTab = 'docs' | 'params' | 'headers' | 'body' | 'auth' | 'scripts';

/** A tool that takes over the main content area (beside the activity bar). */
export type MainTool = 'none' | 'codegen' | 'docs';

/** The active Git panel sub-tab. Lifted to the store so the CI tab's pipeline
 *  editor can render in the main area while its nav stays in the side panel. */
export type GitTab = 'changes' | 'log' | 'branches' | 'ci';

export interface UiSliceState {
  /** Full-screen tool filling the main area, or 'none' for the normal editor. */
  mainTool: MainTool
  /** Active Git panel sub-tab. */
  gitTab: GitTab
  /** CI pipeline file content, shared so the CI config renders in the Git side
   *  panel while the pipeline editor fills the main area. `ciEdited` is true once
   *  the user has hand-edited it (so regeneration never silently overwrites). */
  ciPreview: string
  ciEdited: boolean
  /** Bumped by the main-area "Regenerate" button; the CI config (side panel)
   *  watches it and rebuilds the pipeline from the current settings. */
  ciRegenNonce: number
  theme: Theme
  zoom: number
  /** Response panel placement: right of the request (default) or below it. */
  responseLayout: ResponseLayout
  /** Sub-tab a request opens on. Per-machine (does not travel with the workspace). */
  defaultRequestTab: DefaultRequestTab
  sidebarTab: 'collections' | 'history' | 'mocks' | 'contracts' | 'git' | 'flows' | 'perf'
  /** The selected performance test plan (perfPlans live inline in the workspace). */
  activePerfPlanId: string | null

  workspaceSettingsOpen: boolean
  /** When set, the settings modal opens on this tab (e.g. 'cloud' from a nudge). */
  workspaceSettingsTab: string | null

  // Command palette
  commandPaletteOpen: boolean

  // Pinned response for diffing
  pinnedResponse: ResponsePayload | null

  /** With sidebarTab === 'git', the main pane renders this file's diff at full
   *  width instead of the request builder. */
  activeGitDiff: { path: string; staged: boolean } | null

  /** Scripts-tab "Quick Inserts" sidebar visibility; in the store so handleAssert
   *  can collapse it after adding a snippet. */
  quickInsertsOpen: boolean

  /** Show the collection/folder data panel over an open request tab. Cleared when
   *  a request tab is (re)activated, so it's "bring to front", not a mode. */
  collectionPanelOpen: boolean
  /** Show the folder panel (docs/data/variables). Exclusive with a request tab / collection panel. */
  folderPanel: { collectionId: string; folderId: string } | null
  /** Active folder-panel sub-tab per folder (keyed by folderId), so returning to
   *  a folder restores the tab you left it on instead of resetting to docs. */
  folderPanelTabs: Record<string, 'documentation' | 'data' | 'variables' | 'auth'>
  coverageOpen: boolean
  compareOpen: boolean

  /** Counter bumped by requestSend(); the active RequestBuilder watches it and
   *  replays the request through its normal send pipeline. */
  sendSignal: number

  /** Which editor pane sub-tab navigation targets; drives the focus ring too. */
  focusedPane: 'request' | 'response'
  /** Bumped by cycleSubTab(): the focused pane watches `nonce` and moves to the
   *  previous/next of its own visible sub-tabs. */
  subTabCycle: { nonce: number; pane: 'request' | 'response'; dir: -1 | 1 }

  /** Wrap long lines in the request/response body editors. Per-machine. */
  editorWrap: boolean

  /** Show each request's path under its name in the sidebar tree. Per-machine. */
  showRequestPath: boolean
}

export interface UiSliceActions {
  setMainTool: (v: MainTool) => void
  setGitTab: (v: GitTab) => void
  /** A hand edit (marks the pipeline as edited). */
  setCiPreview: (v: string) => void
  /** A (re)generated pipeline (clears the edited flag). */
  setCiGenerated: (v: string) => void
  /** Request a regenerate from the current CI settings. */
  requestCiRegen: () => void
  setTheme: (t: Theme) => void
  setZoom: (z: number) => void
  setResponseLayout: (l: ResponseLayout) => void
  setDefaultRequestTab: (tab: DefaultRequestTab) => void
  setSidebarTab: (tab: UiSliceState['sidebarTab']) => void
  setActivePerfPlanId: (id: string | null) => void
  setWorkspaceSettingsOpen: (open: boolean) => void
  /** Open the settings modal, optionally jumping straight to a tab. */
  openWorkspaceSettings: (tab?: string | null) => void
  setCommandPaletteOpen: (open: boolean) => void
  setPinnedResponse: (r: ResponsePayload | null) => void
  setActiveGitDiff: (d: { path: string; staged: boolean } | null) => void
  setQuickInsertsOpen: (open: boolean) => void
  /** Ask the active request builder to (re)send the current request. */
  requestSend: () => void
  /** Move keyboard focus to a pane (request / response) for sub-tab navigation. */
  setFocusedPane: (pane: 'request' | 'response') => void
  /** Ask the focused pane to move to its previous (-1) or next (1) sub-tab. */
  cycleSubTab: (dir: -1 | 1) => void
  /** Show or hide the collection/folder data panel over an open request. */
  setCollectionPanelOpen: (open: boolean) => void
  /** Bring the folder panel (docs/data/variables) to the front for a folder. */
  openFolderPanel: (collectionId: string, folderId: string) => void
  /** Remember which folder-panel sub-tab a folder is on. */
  setFolderPanelTab: (folderId: string, tab: 'documentation' | 'data' | 'variables' | 'auth') => void
  /** Toggle line wrapping in the body editors. */
  setEditorWrap: (on: boolean) => void
  /** Show or hide the request path under each sidebar request. */
  setShowRequestPath: (on: boolean) => void
  setCoverageOpen: (open: boolean) => void
  setCoverageSpec: (spec: string) => void
  setCompareOpen: (open: boolean) => void
}

export type UiSlice = UiSliceState & UiSliceActions

export const createUiSlice: StateCreator<
  FullState,
  [['zustand/immer', never]],
  [],
  UiSlice
> = (set, get) => ({
  mainTool: 'none',
  gitTab: 'changes',
  ciPreview: '',
  ciEdited: false,
  ciRegenNonce: 0,
  theme: (localStorage.getItem(STORAGE_KEYS.theme) as Theme) ?? 'dark',
  zoom: Number(localStorage.getItem(STORAGE_KEYS.zoom) ?? '1.1'),
  responseLayout: (localStorage.getItem(STORAGE_KEYS.responseLayout) as ResponseLayout) ?? 'right',
  defaultRequestTab: (localStorage.getItem(STORAGE_KEYS.defaultRequestTab) as DefaultRequestTab) ?? 'docs',
  sidebarTab: 'collections' as UiSliceState['sidebarTab'],
  activePerfPlanId: null,
  workspaceSettingsOpen: false,
  workspaceSettingsTab: null,
  commandPaletteOpen: false,
  pinnedResponse: null,
  activeGitDiff: null,
  quickInsertsOpen: true,
  sendSignal: 0,
  focusedPane: 'request',
  subTabCycle: { nonce: 0, pane: 'request', dir: 1 },
  editorWrap: localStorage.getItem(STORAGE_KEYS.editorWrap) === 'true',
  // Defaults on: only an explicit 'false' hides the sidebar request path.
  showRequestPath: localStorage.getItem(STORAGE_KEYS.showRequestPath) !== 'false',
  collectionPanelOpen: false,
  folderPanel: null,
  folderPanelTabs: {},
  coverageOpen: false,
  compareOpen: false,

  setMainTool: v => set(s => { s.mainTool = v; }),
  setGitTab: v => set(s => { s.gitTab = v; }),
  setCiPreview: v => set(s => { s.ciPreview = v; s.ciEdited = true; }),
  setCiGenerated: v => set(s => { s.ciPreview = v; s.ciEdited = false; }),
  requestCiRegen: () => set(s => { s.ciRegenNonce += 1; }),

  // Theme & zoom: per-machine UI preferences (localStorage only). They do not
  // travel with the workspace - appearance is a property of the machine/user.
  setTheme: (t) => set(s => {
    s.theme = t;
    localStorage.setItem(STORAGE_KEYS.theme, t);
    if (t === 'system') {
      const dark = window.matchMedia('(prefers-color-scheme: dark)').matches;
      document.documentElement.classList.toggle('light', !dark);
    } else {
      document.documentElement.classList.toggle('light', t === 'light');
    }
  }),

  setZoom: (z) => set(s => {
    s.zoom = z;
    localStorage.setItem(STORAGE_KEYS.zoom, String(z));
    window.electron.setZoomFactor(z);
  }),

  // Response panel placement: a per-machine UI preference (localStorage only),
  // like language / product tour / AI settings. It never touches the workspace
  // file, so it can't cause workspace churn or travel between machines.
  setResponseLayout: (l) => set(s => {
    s.responseLayout = l;
    localStorage.setItem(STORAGE_KEYS.responseLayout, l);
  }),

  setDefaultRequestTab: (tab) => set(s => {
    s.defaultRequestTab = tab;
    localStorage.setItem(STORAGE_KEYS.defaultRequestTab, tab);
  }),

  setSidebarTab: (tab) => set(s => { s.sidebarTab = tab; }),
  setActivePerfPlanId: (id) => set(s => { s.activePerfPlanId = id; }),

  setWorkspaceSettingsOpen: (open) => set(s => { s.workspaceSettingsOpen = open; if (!open) s.workspaceSettingsTab = null; }),
  openWorkspaceSettings: (tab = null) => set(s => { s.workspaceSettingsOpen = true; s.workspaceSettingsTab = tab; }),

  setCommandPaletteOpen: (open) => set(s => { s.commandPaletteOpen = open; }),

  setPinnedResponse: (r) => set(s => { s.pinnedResponse = r; }),

  setActiveGitDiff: (d) => set(s => { s.activeGitDiff = d; }),

  setQuickInsertsOpen: (open) => set(s => { s.quickInsertsOpen = open; }),

  requestSend: () => set(s => { s.sendSignal += 1; }),
  setFocusedPane: pane => set(s => { s.focusedPane = pane; }),
  cycleSubTab: dir => set(s => { s.subTabCycle = { nonce: s.subTabCycle.nonce + 1, pane: s.focusedPane, dir }; }),

  // Collections/folders open as tabs now; these keep their old names but delegate
  // to the tab openers.
  setCollectionPanelOpen: (open) => {
    if (!open) { set(s => { s.collectionPanelOpen = false; }); return; }
    const collectionId = get().activeCollectionId;
    if (collectionId) get().openCollectionTab(collectionId);
    else set(s => { s.collectionPanelOpen = true; s.folderPanel = null; });
  },
  openFolderPanel: (collectionId, folderId) => get().openFolderTab(collectionId, folderId),
  setFolderPanelTab: (folderId, tab) => set(s => { s.folderPanelTabs[folderId] = tab; }),

  setEditorWrap: (on) => set(s => {
    s.editorWrap = on;
    localStorage.setItem(STORAGE_KEYS.editorWrap, String(on));
  }),

  setShowRequestPath: (on) => set(s => {
    s.showRequestPath = on;
    localStorage.setItem(STORAGE_KEYS.showRequestPath, String(on));
  }),

  setCoverageOpen: (open) => set(s => { s.coverageOpen = open; }),

  setCompareOpen: (open) => set(s => { s.compareOpen = open; }),

  // The coverage OpenAPI spec travels with the workspace, like theme/zoom.
  setCoverageSpec: (spec) => set(s => {
    if (s.workspace) {
      if (!s.workspace.settings) s.workspace.settings = {};
      s.workspace.settings.coverageSpec = spec;
    }
  }),
});
