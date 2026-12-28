// Copyright (c) 2024-2026 Testsmith.io
// SPDX-License-Identifier: MIT

import React, { useMemo, lazy, Suspense } from 'react';
import CodeMirror, { EditorView } from '@uiw/react-codemirror';
import { cmLabel } from '../../lib/cmA11y';
import { oneDark } from '@codemirror/theme-one-dark';
import type { ApiRequest, RequestBody } from '../../../../shared/types';
import { KVTable } from './KVTable';
import { MultipartTable } from './MultipartTable';
import { varCompletionExtension, varHoverTooltipExtension } from './atCompletions';
import { jsonWithComments, xmlWithComments, commentKeymap } from './commentKeymap';
import { useVarSources } from '../../hooks/useVarSources';
import { useVarValues } from '../../hooks/useVarValues';
import { useStore } from '../../store';
import { WrapToggle } from '../common/WrapToggle';
import { useT } from '../../i18n';

// GraphQL and SOAP editors are heavy, so they load on demand for those modes.
const GraphQLEditor = lazy(() => import('./GraphQLEditor').then(m => ({ default: m.GraphQLEditor })));
const SoapEditor = lazy(() => import('./SoapEditor').then(m => ({ default: m.SoapEditor })));

type BodyMode = RequestBody['mode']

// Disambiguate the form bodies: `form` is urlencoded, `multipart` is form-data.
const MODE_LABELS: Partial<Record<BodyMode, string>> = {
  form: 'form-url',
  multipart: 'form-data',
};

export function BodyTab({ request, onChange }: { readonly request: ApiRequest; readonly onChange: (p: Partial<ApiRequest>) => void }) {
  const t = useT();
  const editorFallback = <div className="p-4 text-xs text-surface-500">{t('Loading editor…')}</div>;
  const body     = request.body;
  const mode     = body.mode;
  const isSoap   = request.protocol === 'soap';
  const { names: varNames, scopeOf } = useVarSources();
  const varValues = useVarValues();
  const varExt    = useMemo(
    () => [varCompletionExtension(varNames, scopeOf), varHoverTooltipExtension(varValues)],
    [varNames, scopeOf, varValues],
  );
  const wrap      = useStore(s => s.editorWrap);
  const wrapExt   = wrap ? [EditorView.lineWrapping] : [];

  function setMode(m: BodyMode) {
    onChange({ body: { ...body, mode: m } });
  }

  // SOAP requests skip the body-mode picker; hand the whole pane to SoapEditor.
  if (isSoap) {
    return (
      <div className="flex flex-col h-full min-h-0">
        <Suspense fallback={editorFallback}><SoapEditor request={request} onChange={onChange} /></Suspense>
      </div>
    );
  }

  // The 'soap' option is kept for raw control; reachable but not the main entry.
  return (
    <div className="flex flex-col gap-2 h-full min-h-0">
      {/* Mode selector */}
      <div className="flex gap-3 text-xs flex-shrink-0">
        {(['none', 'json', 'form', 'multipart', 'raw', 'graphql', 'soap'] as BodyMode[]).map(m => (
          <label key={m} className="flex items-center gap-1 cursor-pointer">
            <input
              type="radio"
              value={m}
              checked={mode === m}
              onChange={() => setMode(m)}
              className="accent-blue-500"
            />
            <span className={mode === m ? 'text-white' : 'text-surface-400'}>{MODE_LABELS[m] ?? m}</span>
          </label>
        ))}
      </div>

      {mode === 'none' && (
        <p className="text-xs text-surface-400">{t('No request body.')}</p>
      )}

      {mode === 'json' && (
        <div className="rounded overflow-hidden border border-surface-700">
          <div className="flex justify-end items-center gap-3 px-2 py-0.5 bg-surface-800/50 border-b border-surface-700">
            <WrapToggle />
            <button
              onClick={() => {
                try { onChange({ body: { ...body, json: JSON.stringify(JSON.parse(body.json ?? ''), null, 2) } }); } catch { /* invalid json */ }
              }}
              className="text-[10px] text-surface-500 hover:text-white transition-colors"
              title={t('Format JSON')}
            >
              {t('Format')}
            </button>
          </div>
          <CodeMirror
            value={body.json ?? ''}
            height="300px"
            maxHeight="50vh"
            theme={oneDark}
            extensions={[jsonWithComments(), varExt, ...wrapExt, ...cmLabel(t('Request body'))]}
            onChange={val => onChange({ body: { ...body, json: val } })}
            basicSetup={{ lineNumbers: true, foldGutter: false, autocompletion: false }}
          />
        </div>
      )}

      {mode === 'form' && (
        <KVTable
          rows={body.form ?? []}
          onChange={rows => onChange({ body: { ...body, form: rows } })}
          keyPlaceholder={t('field')}
          valuePlaceholder={t('value')}
        />
      )}

      {mode === 'multipart' && (
        <div className="flex flex-col gap-1">
          <p className="text-[10px] text-surface-500">
            {t('Sent as multipart/form-data. File parts are read from disk when the request runs.')}
          </p>
          <MultipartTable
            rows={body.multipart ?? []}
            onChange={rows => onChange({ body: { ...body, multipart: rows } })}
          />
        </div>
      )}

      {mode === 'raw' && (
        <div className="flex flex-col gap-1">
          <div className="flex items-center justify-between gap-3">
            <input
              value={body.rawContentType ?? 'text/plain'}
              onChange={e => onChange({ body: { ...body, rawContentType: e.target.value } })}
              placeholder="Content-Type"
              className="text-xs bg-surface-800 border border-surface-700 rounded px-2 py-1 w-48 focus:outline-none focus:border-blue-500"
            />
            <WrapToggle />
          </div>
          <div className="rounded overflow-hidden border border-surface-700">
            <CodeMirror
              value={body.raw ?? ''}
              height="300px"
              maxHeight="50vh"
              theme={oneDark}
              // XML payloads get the XML language so Cmd/Ctrl+/ toggles <!-- -->
              // comments; anything else stays plain text with the same keymap.
              extensions={[...(/xml/i.test(body.rawContentType ?? '') ? [xmlWithComments(), varExt] : [commentKeymap, varExt]), ...wrapExt, ...cmLabel(t('Request body'))]}
              onChange={val => onChange({ body: { ...body, raw: val } })}
              basicSetup={{ lineNumbers: true, foldGutter: false, autocompletion: false }}
            />
          </div>
        </div>
      )}

      {mode === 'graphql' && (
        <div className="flex-1 min-h-0">
          <Suspense fallback={editorFallback}><GraphQLEditor request={request} onChange={onChange} /></Suspense>
        </div>
      )}

      {mode === 'soap' && (
        <div className="flex-1 min-h-0">
          <Suspense fallback={editorFallback}><SoapEditor request={request} onChange={onChange} /></Suspense>
        </div>
      )}
    </div>
  );
}
