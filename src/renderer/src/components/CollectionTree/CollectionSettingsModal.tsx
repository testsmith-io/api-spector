// Copyright (c) 2024-2026 Testsmith.io
// SPDX-License-Identifier: MIT

import React, { useState } from 'react';
import type { Collection, AuthConfig, KeyValuePair } from '../../../../shared/types';
import { useStore } from '../../store';
import { KVTable } from '../RequestBuilder/KVTable';
import { Modal } from '../common/Modal';
import { AuthEditor, type AuthEditorPatch } from '../common/AuthEditor';
import { ScopeScriptsEditor } from '../common/ScopeScriptsEditor';
import { useT } from '../../i18n';
import { labelCls } from '../../lib/ui-classes';

type ModalTab = 'auth' | 'headers' | 'scripts' | 'tls'

interface Props {
  readonly collection: Collection
  readonly onClose: () => void
}

export function CollectionSettingsModal({ collection, onClose }: Props) {
  const t = useT();
  const updateCollectionTls             = useStore(s => s.updateCollectionTls);
  const updateCollectionAuthAndHeaders  = useStore(s => s.updateCollectionAuthAndHeaders);
  const updateCollectionScripts         = useStore(s => s.updateCollectionScripts);

  const [activeTab, setActiveTab] = useState<ModalTab>('auth');

  // Auth & headers
  const [auth, setAuth]       = useState<AuthConfig>(collection.auth ?? { type: 'none' });
  const [headers, setHeaders] = useState<KeyValuePair[]>(collection.headers ?? []);

  // Scripts (run around every request in the collection)
  const [preScript, setPreScript]   = useState(collection.preRequestScript ?? '');
  const [postScript, setPostScript] = useState(collection.postRequestScript ?? '');

  // TLS
  const existing = collection.tls;
  const [caCertPath,         setCaCertPath]         = useState(existing?.caCertPath ?? '');
  const [clientCertPath,     setClientCertPath]     = useState(existing?.clientCertPath ?? '');
  const [clientKeyPath,      setClientKeyPath]       = useState(existing?.clientKeyPath ?? '');
  const [rejectUnauthorized, setRejectUnauthorized] = useState(existing?.rejectUnauthorized !== false);

  function patchAuth(patch: AuthEditorPatch) {
    setAuth(prev => ({ ...prev, ...patch } as AuthConfig));
  }

  function save() {
    updateCollectionAuthAndHeaders(collection.id, auth, headers);
    updateCollectionScripts(
      collection.id,
      preScript.trim()  ? preScript  : undefined,
      postScript.trim() ? postScript : undefined,
    );

    const hasAny = caCertPath.trim() || clientCertPath.trim() || clientKeyPath.trim();
    updateCollectionTls(collection.id, hasAny ? {
      caCertPath:         caCertPath.trim()     || undefined,
      clientCertPath:     clientCertPath.trim() || undefined,
      clientKeyPath:      clientKeyPath.trim()  || undefined,
      rejectUnauthorized,
    } : undefined);

    onClose();
  }

  return (
    <Modal
      onClose={onClose}
      overlayClassName="bg-black/50 z-50 flex items-start justify-center pt-16"
      panelClassName="w-[600px] bg-surface-900 border border-surface-800 rounded-lg shadow-2xl flex flex-col max-h-[80vh]"
    >
        {/* Header */}
        <div data-modal-drag className="flex items-center justify-between px-4 py-2.5 border-b border-surface-800 shrink-0 cursor-move select-none">
          <div>
            <h2 className="text-sm font-semibold">{t('Collection settings')}</h2>
            <p className="text-[10px] text-surface-600 mt-0.5">{t(':name - auth and headers inherited by all requests in this collection', { name: collection.name })}</p>
          </div>
          <button onClick={onClose} aria-label="Close" title="Close" className="text-surface-400 hover:text-white text-lg leading-none">×</button>
        </div>

        {/* Tabs */}
        <div className="flex border-b border-surface-800 px-4 shrink-0">
          {(['auth', 'headers', 'scripts', 'tls'] as ModalTab[]).map(tab => (
            <button
              key={tab}
              onClick={() => setActiveTab(tab)}
              className={`px-3 py-1.5 text-xs transition-colors border-b-2 -mb-px capitalize ${
                activeTab === tab
                  ? 'border-blue-500 text-white'
                  : 'border-transparent text-surface-400 hover:text-white'
              }`}
            >
              {tab === 'tls' ? 'TLS' : tab}
            </button>
          ))}
        </div>

        {/* Content */}
        <div className="px-4 py-3 flex-1 overflow-y-auto text-xs">
          {activeTab === 'auth' && (
            <AuthEditor
              auth={auth}
              onChange={patchAuth}
              authScope={{ collectionId: collection.id }}
              intro={
                <p className="text-[10px] text-surface-600">
                  {t('Auth configured here is inherited by all requests in this collection unless a folder or request overrides it with its own non-none auth type.')}
                </p>
              }
            />
          )}
          {activeTab === 'headers' && (
            <KVTable
              rows={headers}
              onChange={setHeaders}
              keyPlaceholder={t('Header-Name')}
              valuePlaceholder={t('value')}
              headerMode
            />
          )}
          {activeTab === 'scripts' && (
            <ScopeScriptsEditor
              pre={preScript}
              post={postScript}
              onChange={patch => {
                if (patch.preRequestScript  !== undefined) setPreScript(patch.preRequestScript);
                if (patch.postRequestScript !== undefined) setPostScript(patch.postRequestScript);
              }}
            />
          )}
          {activeTab === 'tls' && (
            <div className="flex flex-col gap-3">
              <p className="text-surface-500">
                {t('TLS settings override the workspace-level configuration for every request in this collection. Leave all paths empty to inherit from the workspace.')}
              </p>
              <div className="flex flex-col gap-1">
                <label className={labelCls}>{t('CA Certificate path')}</label>
                <input
                  value={caCertPath}
                  onChange={e => setCaCertPath(e.target.value)}
                  placeholder={t('/path/to/ca.crt  (leave empty to inherit)')}
                  className="bg-surface-800 border border-surface-700 rounded px-2.5 py-1.5 focus:outline-none focus:border-blue-500 font-mono placeholder-surface-600"
                />
              </div>
              <div className="flex flex-col gap-1">
                <label className={labelCls}>{t('Client certificate path')}</label>
                <input
                  value={clientCertPath}
                  onChange={e => setClientCertPath(e.target.value)}
                  placeholder={t('/path/to/client.crt  (leave empty to inherit)')}
                  className="bg-surface-800 border border-surface-700 rounded px-2.5 py-1.5 focus:outline-none focus:border-blue-500 font-mono placeholder-surface-600"
                />
              </div>
              <div className="flex flex-col gap-1">
                <label className={labelCls}>{t('Client key path')}</label>
                <input
                  value={clientKeyPath}
                  onChange={e => setClientKeyPath(e.target.value)}
                  placeholder={t('/path/to/client.key  (leave empty to inherit)')}
                  className="bg-surface-800 border border-surface-700 rounded px-2.5 py-1.5 focus:outline-none focus:border-blue-500 font-mono placeholder-surface-600"
                />
              </div>
              <label className="flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={rejectUnauthorized}
                  onChange={e => setRejectUnauthorized(e.target.checked)}
                  className="accent-blue-500"
                />
                <span>{t('Reject unauthorized / self-signed certificates')}</span>
              </label>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex gap-2 px-4 py-3 border-t border-surface-800 shrink-0">
          <button
            onClick={save}
            className="px-4 py-1.5 bg-blue-600 hover:bg-blue-500 rounded text-xs font-medium transition-colors"
          >
            {t('Save')}
          </button>
          <button
            onClick={onClose}
            className="px-4 py-1.5 bg-surface-800 hover:bg-surface-700 rounded text-xs transition-colors"
          >
            {t('Cancel')}
          </button>
        </div>
    </Modal>
  );
}
