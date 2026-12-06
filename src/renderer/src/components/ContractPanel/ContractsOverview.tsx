// Copyright (c) 2024-2026 Testsmith.io
// SPDX-License-Identifier: MIT

// Main-area Contracts overview: an at-a-glance inventory of everything that will
// run - design-first contracts and their interactions, plus the requests that
// carry a contract expectation - with each item's last-run status and a way to
// open/edit it. A toggle switches to the detailed run results.

import { useState } from 'react';
import { useStore } from '../../store';
import { getMethodColor } from '../../../../shared/colors';
import type { ContractResult, DesignInteraction, ConsumerContract, ContractExpectation } from '../../../../shared/types';
import { ContractResultsPanel } from './ContractResultsPanel';
import { useT } from '../../i18n';

function StatusBadge({ result }: { readonly result?: ContractResult }) {
  const t = useT();
  const cls = 'text-[10px] px-1.5 py-0.5 rounded font-medium shrink-0';
  if (!result) return <span className={`${cls} bg-surface-800 text-surface-500`}>{t('not run')}</span>;
  if (result.pending) return <span className={`${cls} bg-amber-900/50 text-amber-300`}>{t('pending')}</span>;
  return result.passed
    ? <span className={`${cls} bg-emerald-900/50 text-emerald-300`}>{t('pass')}</span>
    : <span className={`${cls} bg-red-900/50 text-red-300`}>{t('fail')}</span>;
}

function expectationAsserts(c: ContractExpectation, t: ReturnType<typeof useT>): string[] {
  const out: string[] = [];
  if (c.statusCode !== undefined) out.push(t('status :code', { code: c.statusCode }));
  if (c.bodySchema) out.push(t('schema'));
  if (c.bodyMatcher) out.push(t('matchers'));
  if (c.headers?.length) out.push(t(':n header|:n headers', { n: c.headers.length }));
  if (c.providerStates?.length) out.push(t(':n state|:n states', { n: c.providerStates.length }));
  return out;
}

export function ContractsOverview() {
  const t = useT();
  const workspace = useStore(s => s.workspace);
  const collections = useStore(s => s.collections);
  const report = useStore(s => s.lastContractReport);
  const openContractDesigner = useStore(s => s.openContractDesigner);
  const openInTab = useStore(s => s.openInTab);
  const [view, setView] = useState<'defined' | 'results'>('defined');
  const [openKey, setOpenKey] = useState<string | null>(null);

  const designContracts: ConsumerContract[] = workspace?.designContracts ?? [];
  const reqExpectations = Object.values(collections).flatMap(c =>
    Object.values(c.data.requests)
      .filter(r => r.contract && (r.contract.statusCode !== undefined || r.contract.bodySchema || r.contract.bodyMatcher || (r.contract.headers?.length ?? 0) > 0))
      .map(r => ({ collectionId: c.data.id, req: r })));

  const interactionCount = designContracts.reduce((n, c) => n + c.interactions.length, 0);
  const byReqId = new Map((report?.results ?? []).map(r => [r.requestId, r] as const));
  // Design interactions have no requestId in the report; match best-effort by
  // method + path prefix (before any {param}).
  const resultForInteraction = (i: DesignInteraction): ContractResult | undefined => {
    const prefix = i.request.path.split('{')[0];
    return (report?.results ?? []).find(r => r.method === i.request.method && (r.url ?? '').includes(prefix));
  };

  const toggle = (key: string) => setOpenKey(k => (k === key ? null : key));
  const nothing = designContracts.length === 0 && reqExpectations.length === 0;

  return (
    <div className="flex flex-col h-full min-h-0">
      {/* Header: counts + last run + Defined/Results toggle */}
      <div className="flex items-center gap-3 px-5 py-2.5 border-b border-surface-800 flex-shrink-0 bg-surface-950">
        <span className="text-sm font-semibold text-white">{t('Contracts')}</span>
        <span className="text-xs text-surface-500">
          {t(':c contract|:c contracts', { c: designContracts.length })} · {t(':i interaction|:i interactions', { i: interactionCount })} · {t(':r request expectation|:r request expectations', { r: reqExpectations.length })}
        </span>
        {report && (
          <span className={`text-xs font-medium ${report.failed > 0 ? 'text-red-400' : 'text-emerald-400'}`}>
            {t('last run :p/:tot passed', { p: report.passed, tot: report.total })}
          </span>
        )}
        <div className="ml-auto flex items-center gap-0.5 bg-surface-900 border border-surface-800 rounded p-0.5">
          {(['defined', 'results'] as const).map(v => (
            <button
              key={v}
              onClick={() => setView(v)}
              className={`px-3 py-1 text-xs rounded transition-colors ${view === v ? 'bg-surface-800 text-white' : 'text-surface-400 hover:text-white'}`}
            >
              {v === 'defined' ? t('Defined') : t('Results')}
            </button>
          ))}
        </div>
      </div>

      {view === 'results' ? (
        <div className="flex-1 min-h-0"><ContractResultsPanel /></div>
      ) : (
        <div className="flex-1 min-h-0 overflow-y-auto">
          {nothing ? (
            <div className="flex flex-col items-center justify-center h-full gap-3 px-4 text-center">
              <p className="text-sm text-surface-400">{t('No contracts defined yet.')}</p>
              <button onClick={() => openContractDesigner()} className="px-3 py-1.5 text-xs bg-blue-600 hover:bg-blue-500 rounded transition-colors">
                ✎ {t('Design a contract')}
              </button>
            </div>
          ) : (
            <div className="flex flex-col">
              {/* Design-first contracts */}
              {designContracts.length > 0 && (
                <div>
                  <div className="flex items-center justify-between px-5 py-2 sticky top-0 bg-surface-950 border-b border-surface-800/60 z-10">
                    <span className="text-[10px] uppercase tracking-widest text-surface-500 font-semibold">{t('Design-first contracts')}</span>
                    <button onClick={() => openContractDesigner()} className="text-[11px] text-blue-400 hover:text-blue-300">✎ {t('Design a contract')}</button>
                  </div>
                  {designContracts.map(c => (
                    <div key={c.id} className="border-b border-surface-800/60">
                      <div className="flex items-center gap-2 px-5 py-2">
                        <span className="text-sm text-surface-200 font-medium">{c.consumer || t('consumer')}</span>
                        <span className="text-surface-600">→</span>
                        <span className="text-sm text-surface-200 font-medium">{c.provider || t('provider')}</span>
                        <span className="text-[10px] text-surface-500">{t(':n interaction|:n interactions', { n: c.interactions.length })}</span>
                        <button onClick={() => openContractDesigner()} className="ml-auto text-[11px] text-surface-400 hover:text-white">{t('Edit')}</button>
                      </div>
                      {c.interactions.map(i => {
                        const key = `${c.id}:${i.id}`;
                        const res = resultForInteraction(i);
                        return (
                          <div key={i.id} className="border-t border-surface-800/40">
                            <button onClick={() => toggle(key)} className="w-full flex items-center gap-2 pl-8 pr-5 py-1.5 text-left hover:bg-surface-800/30 transition-colors">
                              <span className="text-surface-600 text-[22px] leading-none w-3 shrink-0">{openKey === key ? '▾' : '▸'}</span>
                              <span className={`font-bold text-xs w-14 shrink-0 ${getMethodColor(i.request.method)}`}>{i.request.method}</span>
                              <span className="font-mono text-xs text-surface-300 truncate flex-1">{i.request.path}</span>
                              {i.description && <span className="text-[11px] text-surface-500 truncate max-w-[220px]">{i.description}</span>}
                              <StatusBadge result={res} />
                            </button>
                            {openKey === key && (
                              <div className="pl-12 pr-5 pb-2.5 flex flex-col gap-1 text-[11px] text-surface-400">
                                {i.providerState && <div><span className="text-surface-600">{t('given')} </span>{i.providerState}</div>}
                                <div><span className="text-surface-600">{t('expect status')} </span>{i.response.status} · {i.looseMatch === false ? t('exact match') : t('type match')}</div>
                                {res && res.violations.length > 0 && res.violations.map((v, vi) => (
                                  <div key={vi} className="text-red-300 border-l-2 border-red-600 pl-2 mt-0.5">{v.type.replaceAll('_', ' ')}: {v.message}</div>
                                ))}
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  ))}
                </div>
              )}

              {/* Request-based expectations */}
              {reqExpectations.length > 0 && (
                <div>
                  <div className="px-5 py-2 sticky top-0 bg-surface-950 border-b border-surface-800/60 z-10">
                    <span className="text-[10px] uppercase tracking-widest text-surface-500 font-semibold">{t('Request expectations')}</span>
                  </div>
                  {reqExpectations.map(({ collectionId, req }) => {
                    const key = `req:${req.id}`;
                    const res = byReqId.get(req.id);
                    const asserts = expectationAsserts(req.contract!, t);
                    return (
                      <div key={req.id} className="border-b border-surface-800/40">
                        <button onClick={() => toggle(key)} className="w-full flex items-center gap-2 px-5 py-1.5 text-left hover:bg-surface-800/30 transition-colors">
                          <span className="text-surface-600 text-[22px] leading-none w-3 shrink-0">{openKey === key ? '▾' : '▸'}</span>
                          <span className={`font-bold text-xs w-14 shrink-0 ${getMethodColor(req.method)}`}>{req.method}</span>
                          <span className="text-xs text-surface-200 truncate flex-1">{req.name || req.url}</span>
                          <span className="text-[11px] text-surface-500 truncate max-w-[220px]">{asserts.join(' · ')}</span>
                          <StatusBadge result={res} />
                        </button>
                        {openKey === key && (
                          <div className="pl-10 pr-5 pb-2.5 flex flex-col gap-1 text-[11px] text-surface-400">
                            <div className="font-mono text-surface-500 truncate">{req.url}</div>
                            <button onClick={() => openInTab(req.id, collectionId)} className="self-start text-blue-400 hover:text-blue-300">{t('Open request')}</button>
                            {res && res.violations.length > 0 && res.violations.map((v, vi) => (
                              <div key={vi} className="text-red-300 border-l-2 border-red-600 pl-2 mt-0.5">{v.type.replaceAll('_', ' ')}: {v.message}</div>
                            ))}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
