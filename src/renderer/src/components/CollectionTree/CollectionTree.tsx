// Copyright (c) 2024-2026 Testsmith.io
// SPDX-License-Identifier: MIT

import React, { useState, useRef, useEffect, useContext, useMemo, createContext } from 'react';
import { useStore } from '../../store';
import type { Folder, Collection, ApiRequest, ChildRef } from '../../../../shared/types';
import { orderedChildren } from '../../../../shared/folder-tree';
import { FolderSettingsModal } from './FolderSettingsModal';
import { CollectionSettingsModal } from './CollectionSettingsModal';
import { SchemaSyncModal } from './SchemaSyncModal';
import { PushContractModal } from './PushContractModal';
import { RequestRow, HOOK_LABELS, HOOK_COLORS } from './RequestRow';
import { onActivateKey } from '../../lib/a11y';
import { cloudEnabled, shareCollectionToCloud, shareFolderToCloud } from '../../lib/cloud-push';
import { CloudRequiredModal } from '../common/CloudRequiredModal';
import { ShareModal } from '../common/ShareModal';
import { isCollectionCollapsed, setCollectionCollapsed } from '../../lib/collapsed-collections';
import { collectTagged } from '../../../../shared/request-collection';
import { InlineEdit } from '../common/InlineEdit';
import { ConfirmDialog } from '../common/ConfirmDialog';
import { Tooltip } from '../common/Tooltip';
import { useConfirm } from '../common/useConfirm';
import { DotsBtn } from '../common/ContextMenu';
import { LibraryTreeGroup, requestNewLibrary } from './LibraryTreeGroup';
import {
  PlayIcon, PlusIcon, FolderIcon, TagIcon, PencilIcon, TrashIcon, TableIcon,
  CopyIcon, ExpandAllIcon, CollapseAllIcon, SyncIcon, GearIcon, BanIcon,
  SortAzIcon, FileCodeIcon,
} from '../common/icons';
import { useT } from '../../i18n';

// Drag-and-drop context

export type DragState =
  | { type: 'request'; requestId: string; collectionId: string }
  | { type: 'folder'; folderId: string; collectionId: string }

export const DragCtx = createContext<{
  dragging: DragState | null
  setDragging: ( d: DragState | null ) => void
  /** `copy` true duplicates the dragged request(s) instead of moving, set when
   *  the drop happens with the copy modifier (Ctrl / Cmd). Folders always move. */
  onDropRequest: ( destCollectionId: string, destFolderId: string, destIndex?: number, copy?: boolean ) => void
  onDropFolder: ( destCollectionId: string, destParentFolderId: string, destIndex?: number ) => void
  /** Drop the dragged item at a unified position among a folder's children. */
  onReorderChild: ( destCollectionId: string, destParentFolderId: string, destIndex: number, copy?: boolean ) => void
}>( { dragging: null, setDragging: () => { }, onDropRequest: () => { }, onDropFolder: () => { }, onReorderChild: () => { } } );

// A drop copies instead of moves when Ctrl/Cmd is held (Explorer/Finder
// convention); the cursor shows a "+" via dropEffect.
export function isCopyDrag ( e: React.DragEvent ): boolean {
  return e.ctrlKey || e.metaKey;
}

// Left padding (px) for a tree row at a given folder depth. Only folders add a
// level (requests and examples don't). Capped so deep nesting can't push content
// off-screen.
const INDENT_STEP = 12;
// First-level gutter hosts the hover-only selection checkbox, overlaid in the
// indentation so it reserves no column.
const INDENT_BASE = 16;
const INDENT_MAX_DEPTH = 12;
function indentPx ( depth: number ): number {
  return Math.min( depth, INDENT_MAX_DEPTH ) * INDENT_STEP + INDENT_BASE;
}

// Drop line (unified child ordering)
// A thin target between rows that drops the dragged item at a specific position
// among a folder's children.

function DropLine ( { collectionId, parentFolderId, index, indent }: {
  readonly collectionId: string
  readonly parentFolderId: string
  readonly index: number
  readonly indent: number
} ) {
  const dragCtx = useContext( DragCtx );
  const [over, setOver] = useState( false );
  if ( !dragCtx.dragging ) return null;
  return (
    <div
      style={{ paddingLeft: indent }}
      className="relative h-2 -my-1 z-20"
      onDragOver={e => { e.preventDefault(); e.stopPropagation(); if ( dragCtx.dragging?.type === 'request' ) e.dataTransfer.dropEffect = isCopyDrag( e ) ? 'copy' : 'move'; setOver( true ); }}
      onDragLeave={() => setOver( false )}
      onDrop={e => { e.preventDefault(); e.stopPropagation(); setOver( false ); dragCtx.onReorderChild( collectionId, parentFolderId, index, isCopyDrag( e ) ); }}
    >
      {over && <div className="absolute inset-x-2 top-1/2 -translate-y-1/2 h-0.5 bg-blue-500 rounded pointer-events-none" />}
    </div>
  );
}

// Multi-select context
// Selection lives at the tree root and is read by RequestRow through context.
// Keys pair the collection id with the request id so ids can't collide.

export const SelectionCtx = createContext<{
  active: boolean
  count: number
  /** True when the current selection can be run: non-empty and within one collection. */
  canRun: boolean
  isSelected: ( collectionId: string, requestId: string ) => boolean
  toggle: ( collectionId: string, requestId: string ) => void
  /** Remember the row a Shift-range should extend from (set on plain / Cmd-Ctrl click). */
  setAnchor: ( collectionId: string, requestId: string ) => void
  /** Select the contiguous range from the anchor to this row, in tree display order. */
  rangeTo: ( collectionId: string, requestId: string ) => void
  /** Run the selected requests sequentially via the Runner (no-op if multi-collection). */
  run: () => void
  clear: () => void
}>( {
  active: false, count: 0, canRun: false, isSelected: () => false, toggle: () => { },
  setAnchor: () => { }, rangeTo: () => { }, run: () => { }, clear: () => { },
} );

// Tag chips

export function TagChips ( {
  tags, onRemove, onAdd, forceAdding = false, onDoneAdding,
}: {
  readonly tags: string[]
  readonly onRemove: ( tag: string ) => void
  readonly onAdd: ( tag: string ) => void
  readonly forceAdding?: boolean
  readonly onDoneAdding?: () => void
} ) {
  const t = useT();
  const [adding, setAdding] = useState( false );
  const [draft, setDraft] = useState( '' );
  const inputRef = useRef<HTMLInputElement>( null );
  useEffect( () => { if ( adding ) inputRef.current?.focus(); }, [adding] );
  useEffect( () => { if ( forceAdding ) setAdding( true ); }, [forceAdding] );

  function commit () {
    // Preserve case as typed. Tag matching at run-time is case-sensitive
    // (see request-collection.ts), so lowercasing here would silently make
    // tags entered as e.g. "Smoke" un-runnable via `--tags Smoke`.
    const t = draft.trim();
    if ( t && !tags.includes( t ) ) onAdd( t );
    setDraft( '' );
    setAdding( false );
    onDoneAdding?.();
  }

  return (
    <div
      role="group"
      aria-label="Tags"
      className="flex flex-wrap items-center gap-0.5 mt-0.5"
      onClick={e => e.stopPropagation()}
      onKeyDown={e => e.stopPropagation()}
    >
      {tags.map( tag => (
        <span
          key={tag}
          className="flex items-center gap-0.5 px-1 py-px rounded text-[9px] bg-blue-900/50 text-blue-300 border border-blue-800/50"
        >
          {tag}
          <button
            onClick={() => onRemove( tag )}
            className="hover:text-red-400 leading-none ml-0.5"
          >×</button>
        </span>
      ) )}
      {adding ? (
        <input
          ref={inputRef}
          value={draft}
          onChange={e => setDraft( e.target.value )}
          onKeyDown={e => { if ( e.key === 'Enter' ) commit(); if ( e.key === 'Escape' ) { setAdding( false ); setDraft( '' ); onDoneAdding?.(); } e.stopPropagation(); }}
          onBlur={commit}
          className="w-16 text-[9px] bg-surface-700 rounded px-1 py-px focus:outline-none focus:ring-1 focus:ring-blue-500"
          placeholder={t( 'tag…' )}
        />
      ) : null}
    </div>
  );
}

// Root tree

// Search

function methodColor ( method: string ): string {
  switch ( method ) {
    case 'GET':    return 'text-emerald-400';
    case 'POST':   return 'text-amber-400';
    case 'PUT':    return 'text-sky-400';
    case 'PATCH':  return 'text-violet-400';
    case 'DELETE': return 'text-red-400';
    default:       return 'text-surface-300';
  }
}

type SearchMatch = { collectionId: string; collectionName: string; req: ApiRequest; path: string[] };

/** Every request whose name, URL, method, or tags contain the (lower-cased)
 *  query, with its folder path for display. */
function collectMatches ( col: Collection, q: string ): SearchMatch[] {
  const out: SearchMatch[] = [];
  const walk = ( folder: Folder, path: string[] ) => {
    for ( const reqId of folder.requestIds ) {
      const req = col.requests[reqId];
      if ( !req ) continue;
      const hay = [req.name, req.url, req.method, ...( req.meta?.tags ?? [] )].join( ' ' ).toLowerCase();
      if ( hay.includes( q ) ) out.push( { collectionId: col.id, collectionName: col.name, req, path } );
    }
    for ( const sub of folder.folders ) walk( sub, [...path, sub.name] );
  };
  walk( col.rootFolder, [] );
  return out;
}

export function CollectionTree () {
  const t = useT();
  const collections = useStore( s => s.collections );
  const activeCollectionId = useStore( s => s.activeCollectionId );
  const activeTabId = useStore( s => s.activeTabId );
  const tabs = useStore( s => s.tabs );
  const openInTab = useStore( s => s.openInTab );
  const setActiveCollection = useStore( s => s.setActiveCollection );
  const setCollectionPanelOpen = useStore( s => s.setCollectionPanelOpen );

  // Derive the active request id from the active tab
  const activeRequestId = tabs.find( t => t.id === activeTabId )?.requestId ?? null;
  const addCollection = useStore( s => s.addCollection );
  const addRequest = useStore( s => s.addRequest );
  const addFolder = useStore( s => s.addFolder );
  const renameCollection = useStore( s => s.renameCollection );
  const deleteCollection = useStore( s => s.deleteCollection );
  const renameFolder = useStore( s => s.renameFolder );
  const deleteFolder = useStore( s => s.deleteFolder );
  const renameRequest = useStore( s => s.renameRequest );
  const deleteRequest = useStore( s => s.deleteRequest );
  const duplicateRequest = useStore( s => s.duplicateRequest );
  const duplicateCollection = useStore( s => s.duplicateCollection );
  const toggleCollectionDisabled = useStore( s => s.toggleCollectionDisabled );
  const duplicateFolder = useStore( s => s.duplicateFolder );
  const toggleFolderDisabled = useStore( s => s.toggleFolderDisabled );
  const updateFolderTags = useStore( s => s.updateFolderTags );
  const updateRequestTags = useStore( s => s.updateRequestTags );
  const updateRequest = useStore( s => s.updateRequest );
  const openRunner = useStore( s => s.openRunner );
  const openRunnerForSelection = useStore( s => s.openRunnerForSelection );

  const moveRequest = useStore( s => s.moveRequest );
  const copyRequest = useStore( s => s.copyRequest );
  const moveFolder = useStore( s => s.moveFolder );
  const reorderChild = useStore( s => s.reorderChild );

  const colList = Object.values( collections );
  const [query, setQuery] = useState( '' );
  const q = query.trim().toLowerCase();
  const matches = q ? colList.flatMap( ( { data } ) => collectMatches( data, q ) ) : [];
  const [pendingConfirm, setPendingConfirm] = useState<{ message: string; onConfirm: () => void } | null>( null );

  // Multi-select
  const [selected, setSelected] = useState<Set<string>>( () => new Set() );
  const selKey = ( c: string, r: string ) => `${c} ${r}`;
  const colOf = ( k: string ) => k.slice( 0, k.indexOf( ' ' ) );
  // Row a Shift-range extends from; a ref so updating it never re-renders the tree.
  const anchorRef = useRef<string | null>( null );
  // Memoized so it changes only with the selection; otherwise every RequestRow
  // consumer re-renders on every tree render.
  const selectionCtx = useMemo( () => {
    // Request keys in tree display order, read live from the store so collection edits
    // between selection changes don't make this stale. onlySelected limits to the selection.
    const orderedKeys = ( onlySelected: boolean ): string[] => {
      const out: string[] = [];
      const walk = ( collectionId: string, folder: Folder ): void => {
        for ( const child of orderedChildren( folder ) ) {
          if ( child.type === 'request' ) {
            const k = selKey( collectionId, child.id );
            if ( !onlySelected || selected.has( k ) ) out.push( k );
          } else {
            const sub = folder.folders.find( f => f.id === child.id );
            if ( sub ) walk( collectionId, sub );
          }
        }
      };
      for ( const { data } of Object.values( useStore.getState().collections ) ) walk( data.id, data.rootFolder );
      return out;
    };
    const selCollIds = new Set<string>();
    selected.forEach( k => selCollIds.add( colOf( k ) ) );
    return {
      active:     selected.size > 0,
      count:      selected.size,
      canRun:     selected.size > 0 && selCollIds.size === 1,
      isSelected: ( c: string, r: string ) => selected.has( selKey( c, r ) ),
      toggle:     ( c: string, r: string ) => setSelected( prev => {
        const next = new Set( prev );
        const k = selKey( c, r );
        if ( next.has( k ) ) next.delete( k ); else next.add( k );
        return next;
      } ),
      setAnchor:  ( c: string, r: string ) => { anchorRef.current = selKey( c, r ); },
      rangeTo:    ( c: string, r: string ) => {
        const target = selKey( c, r );
        const keys   = orderedKeys( false );
        const ti     = keys.indexOf( target );
        if ( ti < 0 ) return;
        const ai = anchorRef.current ? keys.indexOf( anchorRef.current ) : -1;
        if ( ai < 0 ) { anchorRef.current = target; setSelected( new Set( [target] ) ); return; }
        const [lo, hi] = ai <= ti ? [ai, ti] : [ti, ai];
        setSelected( new Set( keys.slice( lo, hi + 1 ) ) );
      },
      run:        () => {
        const keys = orderedKeys( true );
        if ( keys.length === 0 ) return;
        const cid = colOf( keys[0] );
        if ( keys.some( k => colOf( k ) !== cid ) ) return;   // single-collection only
        openRunnerForSelection( cid, keys.map( k => k.slice( k.indexOf( ' ' ) + 1 ) ) );
      },
      clear:      () => setSelected( new Set() ),
    };
  }, [selected, openRunnerForSelection] );
  function forEachSelected ( fn: ( collectionId: string, requestId: string ) => void ) {
    selected.forEach( k => { const i = k.indexOf( ' ' ); fn( k.slice( 0, i ), k.slice( i + 1 ) ); } );
  }
  const [newRequestId, setNewRequestId] = useState<string | null>( null );
  const [dragging, setDragging] = useState<DragState | null>( null );
  // Collapse / expand all collections. `value` is the intended state (true =
  // expanded); `seq` increments per click so rows react even when toggled back
  // to a value they already hold.
  const [colExpand, setColExpand] = useState<{ value: boolean; seq: number }>( { value: true, seq: 0 } );

  function confirmThen ( message: string, action: () => void ) {
    setPendingConfirm( { message, onConfirm: () => { action(); setPendingConfirm( null ); } } );
  }

  // Selected requests in tree order, so a multi-drag moves them as a block in
  // display order, not pick order.
  function orderedSelectedRequests (): { collectionId: string; requestId: string }[] {
    const out: { collectionId: string; requestId: string }[] = [];
    const walk = ( collectionId: string, folder: Folder ): void => {
      for ( const child of orderedChildren( folder ) ) {
        if ( child.type === 'request' ) {
          if ( selected.has( selKey( collectionId, child.id ) ) ) out.push( { collectionId, requestId: child.id } );
        } else {
          const sub = folder.folders.find( f => f.id === child.id );
          if ( sub ) walk( collectionId, sub );
        }
      }
    };
    for ( const { data } of colList ) walk( data.id, data.rootFolder );
    return out;
  }

  // The request(s) a drag should move: the whole multi-selection when the dragged
  // request is part of it, otherwise just the dragged one.
  function draggedRequests (): { collectionId: string; requestId: string }[] {
    if ( dragging?.type !== 'request' ) return [];
    const dragKey = selKey( dragging.collectionId, dragging.requestId );
    if ( selected.size > 1 && selected.has( dragKey ) ) return orderedSelectedRequests();
    return [{ collectionId: dragging.collectionId, requestId: dragging.requestId }];
  }

  function onDropRequest ( destCollectionId: string, destFolderId: string, destIndex?: number, copy = false ) {
    const reqs = draggedRequests();
    if ( reqs.length === 0 ) return;
    // Callers always append (no index) here; keep the block's relative order.
    const op = copy ? copyRequest : moveRequest;
    reqs.forEach( ( r, i ) =>
      op( r.collectionId, r.requestId, destCollectionId, destFolderId,
        destIndex === undefined ? undefined : destIndex + i ) );
    if ( reqs.length > 1 ) selectionCtx.clear();
    setDragging( null );
  }

  function onDropFolder ( destCollectionId: string, destParentFolderId: string, destIndex?: number ) {
    if ( dragging?.type !== 'folder' ) return;
    if ( dragging.collectionId !== destCollectionId ) return;  // cross-collection folder moves not supported
    moveFolder( dragging.collectionId, dragging.folderId, destParentFolderId, destIndex );
    setDragging( null );
  }

  // Drop the dragged item at a unified position among destParent's children.
  // Same-collection only; cross-collection drags fall back to appending/nesting.
  function onReorderChild ( destCollectionId: string, destParentFolderId: string, destIndex: number, copy = false ) {
    if ( !dragging ) return;
    if ( dragging.type === 'folder' ) {
      // Folders are always moved (copy modifier applies to requests only).
      if ( dragging.collectionId === destCollectionId ) {
        reorderChild( destCollectionId, { type: 'folder', id: dragging.folderId }, destParentFolderId, destIndex );
      }
      setDragging( null );
      return;
    }
    // Request(s): a multi-selection moves (or copies) as a contiguous block at destIndex.
    const reqs = draggedRequests();
    reqs.forEach( ( r, i ) => {
      if ( copy ) {
        copyRequest( r.collectionId, r.requestId, destCollectionId, destParentFolderId, destIndex + i );
      } else if ( r.collectionId === destCollectionId ) {
        reorderChild( destCollectionId, { type: 'request', id: r.requestId }, destParentFolderId, destIndex + i );
      } else {
        moveRequest( r.collectionId, r.requestId, destCollectionId, destParentFolderId );
      }
    } );
    if ( reqs.length > 1 ) selectionCtx.clear();
    setDragging( null );
  }

  return (
    <DragCtx.Provider value={{ dragging, setDragging, onDropRequest, onDropFolder, onReorderChild }}>
     <SelectionCtx.Provider value={selectionCtx}>
      <div className="flex flex-col flex-1 min-h-0 select-none">
        {pendingConfirm && (
          <ConfirmDialog
            message={pendingConfirm.message}
            onConfirm={pendingConfirm.onConfirm}
            onCancel={() => setPendingConfirm( null )}
          />
        )}
        {colList.length > 0 && (
          <div className="px-2 py-1.5 border-b border-surface-800 shrink-0 flex items-center gap-1">
            <div className="relative flex-1 min-w-0">
              <input
                value={query}
                onChange={e => setQuery( e.target.value )}
                onKeyDown={e => { if ( e.key === 'Escape' ) setQuery( '' ); }}
                placeholder={t( 'Search requests…' )}
                className="w-full text-xs bg-surface-800 border border-surface-700 rounded pl-2 pr-6 py-1 focus:outline-none focus:border-blue-500 placeholder-surface-500"
              />
              {query && (
                <button
                  onClick={() => setQuery( '' )}
                  title={t( 'Clear (Esc)' )}
                  className="absolute right-1 top-1/2 -translate-y-1/2 w-4 h-4 flex items-center justify-center text-surface-500 hover:text-surface-200 leading-none"
                >
                  ×
                </button>
              )}
            </div>
            <Tooltip label={colExpand.value ? t( 'Collapse all collections' ) : t( 'Expand all collections' )} align="right">
              <button
                onClick={() => setColExpand( c => ( { value: !c.value, seq: c.seq + 1 } ) )}
                aria-label={colExpand.value ? t( 'Collapse all collections' ) : t( 'Expand all collections' )}
                className="shrink-0 w-6 h-6 flex items-center justify-center rounded text-surface-400 hover:text-surface-100 hover:bg-surface-800 transition-colors"
              >
                {colExpand.value ? <CollapseAllIcon /> : <ExpandAllIcon />}
              </button>
            </Tooltip>
            <Tooltip label={t( 'New workspace library' )} align="right">
              <button
                onClick={() => void requestNewLibrary( 'workspace' )}
                aria-label={t( 'New workspace library' )}
                className="shrink-0 w-6 h-6 flex items-center justify-center rounded text-surface-400 hover:text-surface-100 hover:bg-surface-800 transition-colors"
              >
                <FileCodeIcon />
              </button>
            </Tooltip>
          </div>
        )}
        <div className="flex-1 overflow-y-auto">
          {q ? (
            matches.length === 0 ? (
              <p className="px-3 py-3 text-xs text-surface-500">
                {t( 'No requests match “:query”.', { query: query.trim() } )}
              </p>
            ) : (
              <div className="py-1">
                <p className="px-3 pb-1 text-[10px] uppercase tracking-wider text-surface-500">
                  {t( ':count match|:count matches', { count: matches.length } )}
                </p>
                {matches.map( ( { collectionId, collectionName, req, path } ) => (
                  <button
                    key={`${collectionId}:${req.id}`}
                    onClick={() => openInTab( req.id, collectionId )}
                    className={`w-full text-left flex items-baseline gap-2 px-3 py-1 hover:bg-surface-800 transition-colors ${req.id === activeRequestId ? 'bg-surface-800' : ''}`}
                  >
                    <span className={`text-[9px] font-mono font-bold w-10 shrink-0 ${methodColor( req.method )}`}>{req.method}</span>
                    <span className="flex-1 min-w-0">
                      <span className="text-xs text-surface-200 truncate block">{req.name}</span>
                      <span className="text-[10px] text-surface-500 truncate block">{[collectionName, ...path].join( ' › ' )}</span>
                    </span>
                  </button>
                ) )}
              </div>
            )
          ) : (
          <>
          <LibraryTreeGroup scope="workspace" depth={0} />
          {colList.map( ( { data: col } ) => (
            <CollectionNode
              key={col.id}
              col={col}
              isActive={col.id === activeCollectionId}
              activeRequestId={activeRequestId}
              collapseSignal={colExpand}
              existingCollectionNames={colList.map( c => c.data.name )}
              onSelectCollection={() => { setActiveCollection( col.id ); setCollectionPanelOpen( true ); }}
              onSelectRequest={( reqId ) => openInTab( reqId, col.id )}
              newRequestId={newRequestId}
              onAddRequest={folderId => setNewRequestId( addRequest( col.id, folderId ) )}
              onAddFolder={( parentId, name ) => addFolder( col.id, parentId, name )}
              onRenameCollection={name => renameCollection( col.id, name )}
              onDeleteCollection={() => confirmThen( t( 'Delete collection ":name"?', { name: col.name } ), () => deleteCollection( col.id ) )}
              onDuplicateCollection={() => duplicateCollection( col.id )}
              onToggleCollectionDisabled={() => toggleCollectionDisabled( col.id )}
              onRenameFolder={( folderId, name ) => renameFolder( col.id, folderId, name )}
              onDeleteFolder={folderId => confirmThen( t( 'Delete this folder and all its requests?' ), () => deleteFolder( col.id, folderId ) )}
              onDuplicateFolder={folderId => duplicateFolder( col.id, folderId )}
              onToggleFolderDisabled={folderId => toggleFolderDisabled( col.id, folderId )}
              onRenameRequest={renameRequest}
              onDeleteRequest={reqId => deleteRequest( col.id, reqId )}
              onDuplicateRequest={reqId => duplicateRequest( col.id, reqId )}
              onUpdateFolderTags={( folderId, tags ) => updateFolderTags( col.id, folderId, tags )}
              onUpdateRequestTags={updateRequestTags}
              onSetRequestHookType={( reqId, hookType ) => updateRequest( reqId, { hookType } )}
              onToggleRequestDisabled={reqId => {
                const r = col.requests[reqId];
                if ( r ) updateRequest( reqId, { disabled: !r.disabled } );
              }}
              onRunCollection={() => openRunner( col.id )}
              onRunFolder={folderId => openRunner( col.id, folderId )}
            />
          ) )}

          {colList.length === 0 && (
            <div className="px-3 py-4 text-xs text-surface-400 space-y-1">
              <p>{t( 'No collections yet.' )}</p>
              <button onClick={() => addCollection( 'New Collection' )} className="text-blue-400 hover:text-blue-300 transition-colors">
                {t( '+ New collection' )}
              </button>
              <p className="pt-1">{t( 'or import from Postman / OpenAPI above.' )}</p>
            </div>
          )}
          </>
          )}
        </div>

        {selected.size > 0 && (
          <div className="shrink-0 border-t border-surface-700 bg-surface-900 px-2 py-1.5 flex items-center gap-1 text-xs">
            <span className="text-surface-300 mr-auto">{t( ':count selected', { count: selected.size } )}</span>
            <button
              onClick={selectionCtx.run}
              disabled={!selectionCtx.canRun}
              className="px-2 py-0.5 rounded text-emerald-400 hover:bg-emerald-900/40 disabled:text-surface-600 disabled:hover:bg-transparent transition-colors flex items-center gap-1"
              title={selectionCtx.canRun ? t( 'Run selected requests' ) : t( 'Select requests in a single collection to run them' )}
            ><PlayIcon />{t( 'Run' )}</button>
            <button
              onClick={() => forEachSelected( ( _c, r ) => updateRequest( r, { disabled: false } ) )}
              className="px-2 py-0.5 rounded hover:bg-surface-800 text-surface-300 transition-colors"
              title={t( 'Enable selected requests' )}
            >{t( 'Enable' )}</button>
            <button
              onClick={() => forEachSelected( ( _c, r ) => updateRequest( r, { disabled: true } ) )}
              className="px-2 py-0.5 rounded hover:bg-surface-800 text-surface-300 transition-colors"
              title={t( 'Disable selected requests' )}
            >{t( 'Disable' )}</button>
            <button
              onClick={() => { forEachSelected( ( c, r ) => duplicateRequest( c, r ) ); selectionCtx.clear(); }}
              className="px-2 py-0.5 rounded hover:bg-surface-800 text-surface-300 transition-colors"
            >{t( 'Duplicate' )}</button>
            <button
              onClick={() => confirmThen(
                t( 'Delete :count request?|Delete :count requests?', { count: selected.size } ),
                () => { forEachSelected( ( c, r ) => deleteRequest( c, r ) ); selectionCtx.clear(); },
              )}
              className="px-2 py-0.5 rounded hover:bg-red-900/40 text-red-400 transition-colors"
            >{t( 'Delete' )}</button>
            <button
              onClick={selectionCtx.clear}
              className="px-1.5 py-0.5 rounded hover:bg-surface-800 text-surface-500 transition-colors"
              title={t( 'Clear selection' )}
            >×</button>
          </div>
        )}
      </div>
     </SelectionCtx.Provider>
    </DragCtx.Provider>
  );
}

// Collection row

// `ids` null/undefined = every folder reacts (collection-level expand/collapse);
// a folder-scoped expand sets `ids` to that folder's subtree.
type ExpandCtrl = { value: boolean; seq: number; ids?: Set<string> | null };

/** All folder ids in a subtree, including the folder itself. */
function collectFolderIds ( folder: Folder ): Set<string> {
  const ids = new Set<string>( [folder.id] );
  for ( const sub of folder.folders ) for ( const id of collectFolderIds( sub ) ) ids.add( id );
  return ids;
}

function CollectionNode ( {
  col, isActive, activeRequestId,
  collapseSignal,
  existingCollectionNames,
  newRequestId,
  onSelectCollection, onSelectRequest,
  onAddRequest, onAddFolder,
  onRenameCollection, onDeleteCollection, onDuplicateCollection, onToggleCollectionDisabled,
  onRenameFolder, onDeleteFolder, onDuplicateFolder, onToggleFolderDisabled,
  onRenameRequest, onDeleteRequest, onDuplicateRequest,
  onUpdateFolderTags, onUpdateRequestTags, onSetRequestHookType, onToggleRequestDisabled,
  onRunCollection, onRunFolder,
}: {
  readonly col: Collection
  readonly isActive: boolean
  readonly activeRequestId: string | null
  readonly collapseSignal: { value: boolean; seq: number }
  readonly existingCollectionNames: string[]
  readonly newRequestId: string | null
  readonly onSelectCollection: () => void
  readonly onSelectRequest: ( id: string ) => void
  readonly onAddRequest: ( folderId: string ) => void
  readonly onAddFolder: ( parentId: string, name: string ) => void
  readonly onRenameCollection: ( name: string ) => void
  readonly onDeleteCollection: () => void
  readonly onDuplicateCollection: () => void
  readonly onToggleCollectionDisabled: () => void
  readonly onRenameFolder: ( folderId: string, name: string ) => void
  readonly onDeleteFolder: ( folderId: string ) => void
  readonly onDuplicateFolder: ( folderId: string ) => void
  readonly onToggleFolderDisabled: ( folderId: string ) => void
  readonly onRenameRequest: ( id: string, name: string ) => void
  readonly onDeleteRequest: ( id: string ) => void
  readonly onDuplicateRequest: ( id: string ) => void
  readonly onUpdateFolderTags: ( folderId: string, tags: string[] ) => void
  readonly onUpdateRequestTags: ( requestId: string, tags: string[] ) => void
  readonly onSetRequestHookType: ( requestId: string, hookType: ApiRequest['hookType'] ) => void
  readonly onToggleRequestDisabled: ( requestId: string ) => void
  readonly onRunCollection: () => void
  readonly onRunFolder: ( folderId: string ) => void
} ) {
  const t = useT();
  // Restore collapsed/expanded state from the previous session (default
  // expanded), keyed per collection id.
  const [expanded, setExpanded] = useState( () => !isCollectionCollapsed( col.id ) );
  // React to the tree-wide collapse/expand-all button. Keyed on `seq` so a
  // repeated click re-applies; skips the initial mount (seq 0) to keep the
  // restored state.
  useEffect( () => {
    if ( collapseSignal.seq > 0 ) setExpanded( collapseSignal.value );
  }, [collapseSignal.seq, collapseSignal.value] );
  // Persist every change so it's remembered next launch.
  useEffect( () => { setCollectionCollapsed( col.id, !expanded ); }, [col.id, expanded] );
  const [renaming, setRenaming] = useState( false );
  const [showSettings, setShowSettings] = useState( false );
  const [showSchemaSync, setShowSchemaSync] = useState( false );
  const [showPushContract, setShowPushContract] = useState( false );
  // The collection panel is showing THIS collection (clicked, not just owning
  // the active request); highlight the row like a request/folder.
  const panelActive = useStore( s => s.collectionPanelOpen && s.activeCollectionId === col.id );
  const sortChildren = useStore( s => s.sortChildren );
  const [expandCtrl, setExpandCtrl] = useState<ExpandCtrl>( { value: true, seq: 0 } );
  const [dropOver, setDropOver] = useState( false );
  const dragCtx = useContext( DragCtx );
  const openWorkspaceSettings = useStore( s => s.openWorkspaceSettings );
  const [showCloudRequired, setShowCloudRequired] = useState( false );
  const [showShare, setShowShare] = useState( false );

  // Open the share dialog. Sharing needs the cloud; without it, invite the user
  // to connect instead.
  function openShare () {
    if ( !cloudEnabled() ) { setShowCloudRequired( true ); return; }
    setShowShare( true );
  }

  function expandAll () { setExpandCtrl( c => ( { value: true, seq: c.seq + 1, ids: null } ) ); }
  function collapseAll () { setExpandCtrl( c => ( { value: false, seq: c.seq + 1, ids: null } ) ); }
  // Expand / collapse just one folder's subtree (folder context menu).
  function requestExpand ( ids: Set<string>, value: boolean ) { setExpandCtrl( c => ( { value, seq: c.seq + 1, ids } ) ); }

  return (
    <div>
      <div
        data-row
        className={`group flex items-center gap-1 px-2 py-1.5 cursor-pointer hover:bg-surface-800 transition-colors outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-blue-400 ${panelActive ? 'bg-surface-800 text-[var(--text-primary)]' : isActive ? 'text-[var(--text-primary)]' : 'text-surface-400'
          } ${col.disabled ? 'opacity-50' : ''} ${dropOver ? 'outline outline-1 outline-blue-500 rounded' : ''}`}
        tabIndex={0}
        onClick={onSelectCollection}
        onDoubleClick={e => { e.stopPropagation(); setRenaming( true ); }}
        onKeyDown={onActivateKey( onSelectCollection )}
        onDragOver={dragCtx.dragging ? e => { e.preventDefault(); if ( dragCtx.dragging?.type === 'request' ) e.dataTransfer.dropEffect = isCopyDrag( e ) ? 'copy' : 'move'; setDropOver( true ); } : undefined}
        onDragLeave={() => setDropOver( false )}
        onDrop={e => {
          e.preventDefault(); setDropOver( false );
          if ( dragCtx.dragging?.type === 'folder' ) dragCtx.onDropFolder( col.id, col.rootFolder.id );
          else dragCtx.onDropRequest( col.id, col.rootFolder.id, undefined, isCopyDrag( e ) );
        }}
      >
        <button
          type="button"
          onClick={e => { e.stopPropagation(); setExpanded( e2 => !e2 ); }}
          aria-expanded={expanded}
          title={expanded ? t( 'Collapse' ) : t( 'Expand' )}
          className="text-[22px] leading-none w-4 h-4 shrink-0 flex items-center justify-center text-surface-500 hover:text-[var(--text-primary)]"
        >{expanded ? '▾' : '▸'}</button>

        <div className="flex-1 min-w-0">
          {renaming ? (
            <InlineEdit
              value={col.name}
              onCommit={v => { onRenameCollection( v ); setRenaming( false ); }}
              onCancel={() => setRenaming( false )}
              className="w-full text-xs"
              validate={v => existingCollectionNames.filter( n => n !== col.name ).includes( v )
                ? t( '":name" already exists', { name: v } ) : null}
            />
          ) : (
            <span className="text-xs font-semibold truncate block">
              {col.name}
              {col.disabled && <span className="ml-1.5 text-[9px] uppercase tracking-wider text-surface-500 border border-surface-700 rounded px-1 py-px">{t( 'Disabled' )}</span>}
            </span>
          )}
        </div>

        <div className="shrink-0">
          <DotsBtn items={[
            { type: 'item', label: t( 'Run collection' ), icon: <PlayIcon />, onClick: onRunCollection },
            { type: 'separator' },
            { type: 'item', label: t( 'Add request' ), icon: <PlusIcon />, onClick: () => onAddRequest( col.rootFolder.id ) },
            { type: 'item', label: t( 'Add folder' ), icon: <FolderIcon />, onClick: () => { setExpanded( true ); onAddFolder( col.rootFolder.id, 'New Folder' ); } },
            { type: 'item', label: t( 'New library' ), icon: <FileCodeIcon />, onClick: () => { setExpanded( true ); void requestNewLibrary( 'collection', col.id ); } },
            { type: 'item', label: t( 'Sort A to Z' ), icon: <SortAzIcon />, onClick: () => sortChildren( col.id, col.rootFolder.id ) },
            { type: 'separator' },
            { type: 'item', label: t( 'Expand all' ), icon: <ExpandAllIcon />, onClick: expandAll },
            { type: 'item', label: t( 'Collapse all' ), icon: <CollapseAllIcon />, onClick: collapseAll },
            { type: 'separator' },
            { type: 'item', label: t( 'Rename' ), icon: <PencilIcon />, onClick: () => setRenaming( true ) },
            { type: 'item', label: t( 'Duplicate' ), icon: <CopyIcon />, onClick: onDuplicateCollection },
            { type: 'separator' },
            { type: 'item', label: t( 'Collection data' ), icon: <TableIcon />, onClick: onSelectCollection },
            { type: 'item', label: t( 'Settings' ), icon: <GearIcon />, onClick: () => setShowSettings( true ) },
            { type: 'item', label: t( 'Sync schemas' ), icon: <SyncIcon />, onClick: () => setShowSchemaSync( true ) },
            ...( cloudEnabled() ? [{ type: 'item' as const, label: t( 'Push contract to cloud' ), icon: <SyncIcon />, onClick: () => setShowPushContract( true ) }] : [] ),
            { type: 'item', label: t( 'Share collection (public link)' ), icon: <CopyIcon />, onClick: openShare },
            { type: 'item', label: col.disabled ? t( 'Enable' ) : t( 'Disable' ), icon: <BanIcon />, onClick: onToggleCollectionDisabled },
            { type: 'separator' },
            { type: 'item', label: t( 'Delete collection' ), icon: <TrashIcon />, danger: true, onClick: onDeleteCollection },
          ]} />
        </div>
      </div>

      {expanded && (
        <LibraryTreeGroup scope="collection" scopeId={col.id} depth={0} />
      )}
      {expanded && (
        <FolderContents
          folder={col.rootFolder}
          collectionId={col.id}
          requests={col.requests}
          activeRequestId={activeRequestId}
          depth={0}
          expandCtrl={expandCtrl}
          onRequestExpand={requestExpand}
          onSelectRequest={onSelectRequest}
          onAddRequest={onAddRequest}
          onAddFolder={onAddFolder}
          onRenameFolder={onRenameFolder}
          onDeleteFolder={onDeleteFolder}
          onDuplicateFolder={onDuplicateFolder}
          onToggleFolderDisabled={onToggleFolderDisabled}
          newRequestId={newRequestId}
          onRenameRequest={onRenameRequest}
          onDeleteRequest={onDeleteRequest}
          onDuplicateRequest={onDuplicateRequest}
          onUpdateFolderTags={onUpdateFolderTags}
          onUpdateRequestTags={onUpdateRequestTags}
          onSetRequestHookType={onSetRequestHookType}
          onToggleRequestDisabled={onToggleRequestDisabled}
          onRunFolder={onRunFolder}
        />
      )}
      {showPushContract && (
        <PushContractModal
          requests={collectTagged( col.rootFolder, col.requests, col.collectionVariables ?? {}, [] ).map( c => c.request )}
          defaultConsumer={col.name}
          onClose={() => setShowPushContract( false )}
        />
      )}
      {showSettings && (
        <CollectionSettingsModal collection={col} onClose={() => setShowSettings( false )} />
      )}
      {showSchemaSync && (
        <SchemaSyncModal collectionId={col.id} scope={{ type: 'collection' }} onClose={() => setShowSchemaSync( false )} />
      )}
      {showCloudRequired && (
        <CloudRequiredModal
          action={t( 'share this collection' )}
          onConnect={() => { setShowCloudRequired( false ); openWorkspaceSettings( 'cloud' ); }}
          onClose={() => setShowCloudRequired( false )}
        />
      )}
      {showShare && (
        <ShareModal
          title={col.name}
          type="collection"
          sourceId={col.id}
          onCreate={() => shareCollectionToCloud( col )}
          onClose={() => setShowShare( false )}
        />
      )}
    </div>
  );
}

// Folder row

function FolderRow ( {
  folder, collectionId, depth,
  expandCtrl, onRequestExpand,
  onAddRequest, onAddFolder,
  onRename, onDelete, onDuplicate, onToggleDisabled,
  onUpdateTags, onRun, siblingNames = [],
  children,
}: {
  readonly folder: Folder
  readonly collectionId: string
  readonly parentFolderId: string
  readonly depth: number
  readonly expandCtrl: ExpandCtrl
  readonly onRequestExpand: ( ids: Set<string>, value: boolean ) => void
  readonly onAddRequest: () => void
  readonly onAddFolder: () => void
  readonly onRename: ( name: string ) => void
  readonly onDelete: () => void
  readonly onDuplicate: () => void
  readonly onToggleDisabled: () => void
  readonly onUpdateTags: ( tags: string[] ) => void
  readonly onRun: () => void
  /** Folder names at this level (siblings, incl. this one); blocks a colliding
   *  rename. */
  readonly siblingNames?: string[]
  readonly children: React.ReactNode
} ) {
  const t = useT();
  // Folders start collapsed so expanding a collection doesn't blow the whole
  // tree open. "Expand all" propagates through expandCtrl.
  const [expanded, setExpanded] = useState( false );
  useEffect( () => {
    // React to collection-level expand/collapse (ids null) or a folder-scoped
    // one that names this folder in its subtree.
    if ( expandCtrl.seq > 0 && ( !expandCtrl.ids || expandCtrl.ids.has( folder.id ) ) ) {
      setExpanded( expandCtrl.value );
    }
  }, [expandCtrl.seq] ); // eslint-disable-line react-hooks/exhaustive-deps
  const [renaming, setRenaming] = useState( false );
  const [showSettings, setShowSettings] = useState( false );
  const [showSchemaSync, setShowSchemaSync] = useState( false );
  const [showPushContract, setShowPushContract] = useState( false );
  const [addingTag, setAddingTag] = useState( false );
  const folderCollection = useStore( s => s.collections[collectionId]?.data );
  const setFolderHookType = useStore( s => s.setFolderHookType );
  const sortChildren = useStore( s => s.sortChildren );
  const openFolderPanel = useStore( s => s.openFolderPanel );
  const isActive = useStore( s => s.folderPanel?.folderId === folder.id && s.folderPanel?.collectionId === collectionId );
  // "Hook type" submenu: run the whole folder as a lifecycle hook (or clear it).
  const hookMenuItems = ( ['beforeAll', 'before', 'after', 'afterAll'] as const ).map( ht => ( {
    type: 'item' as const,
    label: ( folder.hookType === ht ? '✓ ' : '    ' ) + t( HOOK_LABELS[ht] ),
    onClick: () => setFolderHookType( collectionId, folder.id, folder.hookType === ht ? undefined : ht ),
  } ) );
  // Dropping onto the folder body nests the dragged item inside it; positioning
  // between siblings is handled by the DropLine elements around each row.
  const [dropInside, setDropInside] = useState( false );
  const dragCtx = useContext( DragCtx );
  const openWorkspaceSettings = useStore( s => s.openWorkspaceSettings );
  const [showCloudRequired, setShowCloudRequired] = useState( false );
  const [showShare, setShowShare] = useState( false );
  function openShare () {
    if ( !cloudEnabled() ) { setShowCloudRequired( true ); return; }
    setShowShare( true );
  }
  const tags = folder.tags ?? [];
  const indent = indentPx( depth );
  const hasInheritedConfig = ( folder.auth && folder.auth.type !== 'none' ) || ( folder.headers && folder.headers.length > 0 );

  function handleFolderDragOver ( e: React.DragEvent<HTMLDivElement> ) {
    if ( !dragCtx.dragging ) return;
    // Don't allow dropping a folder onto itself.
    if ( dragCtx.dragging.type === 'folder' && dragCtx.dragging.folderId === folder.id ) return;
    e.preventDefault();
    if ( dragCtx.dragging.type === 'request' ) e.dataTransfer.dropEffect = isCopyDrag( e ) ? 'copy' : 'move';
    setDropInside( true );
  }

  function handleFolderDrop ( e: React.DragEvent<HTMLDivElement> ) {
    e.preventDefault();
    e.stopPropagation();
    setDropInside( false );
    if ( !dragCtx.dragging ) return;
    if ( dragCtx.dragging.type === 'folder' ) dragCtx.onDropFolder( collectionId, folder.id );
    else dragCtx.onDropRequest( collectionId, folder.id, undefined, isCopyDrag( e ) );
  }

  return (
    <div className="relative">
      <div
        data-row
        draggable
        className={`group flex items-center gap-1 py-1 transition-colors cursor-pointer outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-blue-400 ${isActive ? 'bg-surface-800 text-[var(--text-primary)]' : 'text-surface-400 hover:bg-surface-800'} ${folder.disabled ? 'opacity-40' : ''} ${dropInside ? 'outline outline-1 outline-blue-500 rounded' : ''}`}
        style={{ paddingLeft: indent }}
        tabIndex={0}
        onClick={() => openFolderPanel( collectionId, folder.id )}
        onDoubleClick={e => { e.stopPropagation(); setRenaming( true ); }}
        onKeyDown={onActivateKey(() => openFolderPanel( collectionId, folder.id ))}
        onDragStart={e => { e.dataTransfer.effectAllowed = 'move'; e.stopPropagation(); dragCtx.setDragging( { type: 'folder', folderId: folder.id, collectionId } ); }}
        onDragEnd={() => { dragCtx.setDragging( null ); setDropInside( false ); }}
        onDragOver={handleFolderDragOver}
        onDragLeave={() => setDropInside( false )}
        onDrop={handleFolderDrop}
      >
        <button
          type="button"
          onClick={e => { e.stopPropagation(); setExpanded( e2 => !e2 ); }}
          aria-expanded={expanded}
          title={expanded ? t( 'Collapse' ) : t( 'Expand' )}
          className="text-[22px] leading-none w-4 h-4 shrink-0 flex items-center justify-center text-surface-500 hover:text-[var(--text-primary)]"
        >{expanded ? '▾' : '▸'}</button>
        <FolderIcon className={`shrink-0 ${hasInheritedConfig ? 'text-blue-500' : 'text-amber-600'}`} />

        <div className="flex-1 min-w-0">
          {renaming ? (
            <InlineEdit
              value={folder.name}
              onCommit={v => { onRename( v ); setRenaming( false ); }}
              onCancel={() => setRenaming( false )}
              className="w-full text-xs"
              validate={v => siblingNames.filter( n => n !== folder.name ).includes( v.trim() )
                ? t( '":name" already exists', { name: v.trim() } ) : null}
            />
          ) : (
            <span className="text-xs truncate flex items-center gap-1.5">
              <span className="truncate">{folder.name}</span>
              {folder.hookType && (
                <span className={`shrink-0 text-[9px] font-bold px-1 py-px rounded ${HOOK_COLORS[folder.hookType]}`}>{t( HOOK_LABELS[folder.hookType] ).toUpperCase()}</span>
              )}
              {folder.disabled && (
                <span className="shrink-0 text-[9px] uppercase tracking-wide px-1 py-px rounded bg-surface-700 text-surface-400">{t( 'Disabled' )}</span>
              )}
            </span>
          )}
          {( tags.length > 0 || addingTag ) && (
            <TagChips
              tags={tags}
              onRemove={tag => onUpdateTags( tags.filter( t => t !== tag ) )}
              onAdd={tag => onUpdateTags( [...tags, tag] )}
              forceAdding={addingTag}
              onDoneAdding={() => setAddingTag( false )}
            />
          )}
        </div>

        <div className="shrink-0">
          <DotsBtn items={[
            { type: 'item', label: t( 'Run folder' ), icon: <PlayIcon />, onClick: onRun },
            { type: 'separator' },
            { type: 'item', label: t( 'Add request' ), icon: <PlusIcon />, onClick: onAddRequest },
            { type: 'item', label: t( 'Add sub-folder' ), icon: <FolderIcon />, onClick: () => { setExpanded( true ); onAddFolder(); } },
            { type: 'item', label: t( 'New library' ), icon: <FileCodeIcon />, onClick: () => { setExpanded( true ); void requestNewLibrary( 'folder', folder.id ); } },
            { type: 'item', label: t( 'Sort A to Z' ), icon: <SortAzIcon />, onClick: () => sortChildren( collectionId, folder.id ) },
            { type: 'separator' },
            { type: 'item', label: t( 'Expand all' ), icon: <ExpandAllIcon />, onClick: () => { setExpanded( true ); onRequestExpand( collectFolderIds( folder ), true ); } },
            { type: 'item', label: t( 'Collapse all' ), icon: <CollapseAllIcon />, onClick: () => { const ids = collectFolderIds( folder ); ids.delete( folder.id ); onRequestExpand( ids, false ); } },
            { type: 'separator' },
            { type: 'item', label: t( 'Rename' ), icon: <PencilIcon />, onClick: () => setRenaming( true ) },
            { type: 'item', label: t( 'Duplicate' ), icon: <CopyIcon />, onClick: onDuplicate },
            { type: 'item', label: t( 'Add tag' ), icon: <TagIcon />, onClick: () => setAddingTag( true ) },
            { type: 'separator' },
            { type: 'item', label: t( 'Settings' ), icon: <GearIcon />, onClick: () => setShowSettings( true ) },
            { type: 'item', label: t( 'Sync schemas' ), icon: <SyncIcon />, onClick: () => setShowSchemaSync( true ) },
            ...( cloudEnabled() ? [{ type: 'item' as const, label: t( 'Push contract to cloud' ), icon: <SyncIcon />, onClick: () => setShowPushContract( true ) }] : [] ),
            { type: 'item', label: t( 'Share folder (public link)' ), icon: <CopyIcon />, onClick: openShare },
            { type: 'item', label: folder.disabled ? t( 'Enable' ) : t( 'Disable' ), icon: <BanIcon />, onClick: onToggleDisabled },
            { type: 'separator' },
            { type: 'header', label: t( 'Run folder as hook' ) },
            ...hookMenuItems,
            { type: 'separator' },
            { type: 'item', label: t( 'Delete folder' ), icon: <TrashIcon />, danger: true, onClick: onDelete },
          ]} />
        </div>
      </div>

      {expanded && children}

      {showPushContract && folderCollection && (
        <PushContractModal
          requests={collectTagged( folder, folderCollection.requests, {}, [] ).map( c => c.request )}
          defaultConsumer={folder.name}
          onClose={() => setShowPushContract( false )}
        />
      )}
      {showSettings && (
        <FolderSettingsModal
          collectionId={collectionId}
          folder={folder}
          onClose={() => setShowSettings( false )}
        />
      )}
      {showSchemaSync && (
        <SchemaSyncModal
          collectionId={collectionId}
          scope={{ type: 'folder', folderId: folder.id }}
          onClose={() => setShowSchemaSync( false )}
        />
      )}
      {showCloudRequired && (
        <CloudRequiredModal
          action={t( 'share this folder' )}
          onConnect={() => { setShowCloudRequired( false ); openWorkspaceSettings( 'cloud' ); }}
          onClose={() => setShowCloudRequired( false )}
        />
      )}
      {showShare && folderCollection && (
        <ShareModal
          title={folder.name}
          type="folder"
          sourceId={folder.id}
          onCreate={() => shareFolderToCloud( folderCollection, folder )}
          onClose={() => setShowShare( false )}
        />
      )}
    </div>
  );
}

// Folder contents (recursive)

function FolderContents ( {
  folder, collectionId, requests, activeRequestId, depth,
  expandCtrl, onRequestExpand, newRequestId,
  onSelectRequest, onAddRequest, onAddFolder,
  onRenameFolder, onDeleteFolder, onDuplicateFolder, onToggleFolderDisabled,
  onRenameRequest, onDeleteRequest, onDuplicateRequest,
  onUpdateFolderTags, onUpdateRequestTags, onSetRequestHookType, onToggleRequestDisabled, onRunFolder,
}: {
  readonly folder: Folder
  readonly collectionId: string
  readonly requests: Collection['requests']
  readonly activeRequestId: string | null
  readonly depth: number
  readonly expandCtrl: ExpandCtrl
  readonly onRequestExpand: ( ids: Set<string>, value: boolean ) => void
  readonly newRequestId: string | null
  readonly onSelectRequest: ( id: string ) => void
  readonly onAddRequest: ( folderId: string ) => void
  readonly onAddFolder: ( parentId: string, name: string ) => void
  readonly onRenameFolder: ( folderId: string, name: string ) => void
  readonly onDeleteFolder: ( folderId: string ) => void
  readonly onDuplicateFolder: ( folderId: string ) => void
  readonly onToggleFolderDisabled: ( folderId: string ) => void
  readonly onRenameRequest: ( id: string, name: string ) => void
  readonly onDeleteRequest: ( id: string ) => void
  readonly onDuplicateRequest: ( id: string ) => void
  readonly onUpdateFolderTags: ( folderId: string, tags: string[] ) => void
  readonly onUpdateRequestTags: ( requestId: string, tags: string[] ) => void
  readonly onSetRequestHookType: ( requestId: string, hookType: ApiRequest['hookType'] ) => void
  readonly onToggleRequestDisabled: ( requestId: string ) => void
  readonly onRunFolder: ( folderId: string ) => void
} ) {
  // Example actions + the currently-open example are read here so they don't
  // have to be threaded through the whole folder prop chain.
  const activeExampleId  = useStore( s => { const t = s.tabs.find( x => x.id === s.activeTabId ); return t?.exampleId ?? null; } );
  const addExampleFromRequest = useStore( s => s.addExampleFromRequest );
  const openExample      = useStore( s => s.openExample );
  const renameExample    = useStore( s => s.renameExample );
  const deleteExample    = useStore( s => s.deleteExample );
  const duplicateExample = useStore( s => s.duplicateExample );
  const reorderExample   = useStore( s => s.reorderExample );
  const sortExamples     = useStore( s => s.sortExamples );
  const { confirm, dialog: confirmDialog } = useConfirm();
  const t = useT();

  const dropIndent = indentPx( depth );

  // Requests and sub-folders render in one unified, drag-orderable list
  // (folder.childOrder). A drop line sits before every child and after the last,
  // so an item can land at any position.
  const renderChild = ( child: ChildRef ) => {
    if ( child.type === 'folder' ) {
      const sub = folder.folders.find( f => f.id === child.id );
      if ( !sub ) return null;
      return (
        <FolderRow
          folder={sub}
          collectionId={collectionId}
          parentFolderId={folder.id}
          depth={depth}
          expandCtrl={expandCtrl}
          onRequestExpand={onRequestExpand}
          siblingNames={folder.folders.map( f => f.name )}
          onAddRequest={() => onAddRequest( sub.id )}
          onAddFolder={() => onAddFolder( sub.id, 'New Folder' )}
          onRename={name => onRenameFolder( sub.id, name )}
          onDelete={() => onDeleteFolder( sub.id )}
          onDuplicate={() => onDuplicateFolder( sub.id )}
          onToggleDisabled={() => onToggleFolderDisabled( sub.id )}
          onUpdateTags={tags => onUpdateFolderTags( sub.id, tags )}
          onRun={() => onRunFolder( sub.id )}
        >
          <FolderContents
            folder={sub}
            collectionId={collectionId}
            requests={requests}
            activeRequestId={activeRequestId}
            depth={depth + 1}
            expandCtrl={expandCtrl}
            onRequestExpand={onRequestExpand}
            newRequestId={newRequestId}
            onSelectRequest={onSelectRequest}
            onAddRequest={onAddRequest}
            onAddFolder={onAddFolder}
            onRenameFolder={onRenameFolder}
            onDeleteFolder={onDeleteFolder}
            onDuplicateFolder={onDuplicateFolder}
          onToggleFolderDisabled={onToggleFolderDisabled}
            onRenameRequest={onRenameRequest}
            onDeleteRequest={onDeleteRequest}
            onDuplicateRequest={onDuplicateRequest}
            onUpdateFolderTags={onUpdateFolderTags}
            onUpdateRequestTags={onUpdateRequestTags}
            onSetRequestHookType={onSetRequestHookType}
            onToggleRequestDisabled={onToggleRequestDisabled}
            onRunFolder={onRunFolder}
          />
        </FolderRow>
      );
    }
    const req = requests[child.id];
    if ( !req ) return null;
    return (
      <RequestRow
        reqId={req.id}
        collectionId={collectionId}
        folderId={folder.id}
        name={req.name}
        url={req.url}
        method={req.method}
        protocol={req.protocol}
        authType={req.auth.type}
        hookType={req.hookType}
        disabled={req.disabled}
        tags={req.meta?.tags ?? []}
        isActive={req.id === activeRequestId}
        autoRename={req.id === newRequestId}
        indent={indentPx( depth )}
        examples={req.examples?.map( e => ( { id: e.id, name: e.name } ) )}
        activeExampleId={req.id === activeRequestId ? activeExampleId : null}
        onSelect={() => onSelectRequest( req.id )}
        onRename={name => onRenameRequest( req.id, name )}
        onDelete={() => onDeleteRequest( req.id )}
        onDuplicate={() => onDuplicateRequest( req.id )}
        onUpdateTags={tags => onUpdateRequestTags( req.id, tags )}
        onSetHookType={ht => onSetRequestHookType( req.id, ht )}
        onToggleDisabled={() => onToggleRequestDisabled( req.id )}
        onAddExample={() => { const exId = addExampleFromRequest( req.id ); if ( exId ) openExample( req.id, collectionId, exId ); }}
        onOpenExample={exId => openExample( req.id, collectionId, exId )}
        onRenameExample={( exId, name ) => renameExample( req.id, exId, name )}
        onDeleteExample={exId => {
          const ex = req.examples?.find( e => e.id === exId );
          confirm( t( 'Delete example ":name"?', { name: ex?.name ?? '' } ), () => deleteExample( req.id, exId ) );
        }}
        onDuplicateExample={exId => duplicateExample( req.id, exId )}
        onReorderExample={( fromId, toId ) => reorderExample( req.id, fromId, toId )}
        onSortExamples={() => sortExamples( req.id )}
      />
    );
  };

  const children = orderedChildren( folder );
  return (
    <>
      {confirmDialog}
      <LibraryTreeGroup scope="folder" scopeId={folder.id} depth={depth} />
      <DropLine collectionId={collectionId} parentFolderId={folder.id} index={0} indent={dropIndent} />
      {children.map( ( child, k ) => (
        <React.Fragment key={child.type + ':' + child.id}>
          {renderChild( child )}
          <DropLine collectionId={collectionId} parentFolderId={folder.id} index={k + 1} indent={dropIndent} />
        </React.Fragment>
      ) )}
    </>
  );
}

