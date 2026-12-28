// Copyright (c) 2024-2026 Testsmith.io
// SPDX-License-Identifier: MIT

import React, { useState } from 'react';
import { useStore } from '../../store';
import { Modal } from './Modal';
import { LOCALES, useLocale, useT, type Locale } from '../../i18n';
import { START_TOUR_EVENT } from './ProductTour';
import { AI_PROVIDERS, aiTokenRef, type AiProvider } from '../../../../shared/types';
import { getAiConfig, setAiConfig, invalidateAiAvailable } from '../../lib/ai';
import { labelCls, inputCls } from '../../lib/ui-classes';
import { useConfirm } from './useConfirm';
import { SyncSettingsPanel } from './SyncSettingsPanel';
import { VarInput } from './VarInput';
import { mergeSettings } from '../../../../shared/workspace-settings-transfer';

const { electron } = window;

const DEFAULT_PII_PATTERNS = ['authorization', 'password', 'token', 'secret', 'api-key', 'x-api-key'];
const ZOOM_STEPS = [0.75, 0.90, 1.0, 1.10, 1.25, 1.50];

type SettingsTab = 'general' | 'appearance' | 'proxy' | 'tls' | 'privacy' | 'cloud' | 'sync' | 'ai' | 'secrets'

const SETTINGS_TABS: SettingsTab[] = ['general', 'appearance', 'proxy', 'tls', 'privacy', 'cloud', 'sync', 'ai', 'secrets'];

export function WorkspaceSettingsModal({ onClose, initialTab }: { readonly onClose: () => void; readonly initialTab?: string | null }) {
  const workspace = useStore(s => s.workspace);
  const updateWorkspaceSettings = useStore(s => s.updateWorkspaceSettings);
  const environments = useStore(s => s.environments);

  // Appearance (applied live)
  const theme   = useStore(s => s.theme);
  const zoom    = useStore(s => s.zoom);
  const setTheme = useStore(s => s.setTheme);
  const setZoom  = useStore(s => s.setZoom);
  const responseLayout    = useStore(s => s.responseLayout);
  const setResponseLayout = useStore(s => s.setResponseLayout);
  const showRequestPath    = useStore(s => s.showRequestPath);
  const setShowRequestPath = useStore(s => s.setShowRequestPath);
  // Per-machine (localStorage), applied live - not part of the saved workspace.
  const defaultRequestTab    = useStore(s => s.defaultRequestTab);
  const setDefaultRequestTab = useStore(s => s.setDefaultRequestTab);
  const [locale, setLocale] = useLocale();
  const t = useT();
  const { confirm, dialog: confirmDialog } = useConfirm();

  const existing = workspace?.settings ?? {};

  const [activeTab, setActiveTab] = useState<SettingsTab>(
    initialTab && SETTINGS_TABS.includes(initialTab as SettingsTab) ? initialTab as SettingsTab : 'general',
  );

  // General state
  const [defaultEnvironment, setDefaultEnvironment] = useState(existing.defaultEnvironment ?? '');
  const [persistHistory, setPersistHistory] = useState(existing.persistHistory ?? false);
  const [performanceTesting, setPerformanceTesting] = useState(existing.performanceTesting ?? false);

  // Proxy state
  const [proxyUrl,      setProxyUrl]      = useState(existing.proxy?.url ?? '');
  const [proxyUser,     setProxyUser]     = useState(existing.proxy?.auth?.username ?? '');
  const [proxyPass,     setProxyPass]     = useState(existing.proxy?.auth?.password ?? '');

  // TLS state
  const [caCertPath,      setCaCertPath]      = useState(existing.tls?.caCertPath ?? '');
  const [clientCertPath,  setClientCertPath]  = useState(existing.tls?.clientCertPath ?? '');
  const [clientKeyPath,   setClientKeyPath]   = useState(existing.tls?.clientKeyPath ?? '');
  const [rejectUnauthorized, setRejectUnauthorized] = useState(
    existing.tls?.rejectUnauthorized !== false, // default true
  );

  // Cloud state (token lives in the OS keychain, not the workspace file)
  const [cloudEnabled, setCloudEnabled] = useState(existing.cloud?.enabled ?? false);
  const [cloudToken,   setCloudToken]   = useState('');
  const [cloudTokenSet, setCloudTokenSet] = useState(existing.cloud?.tokenSet ?? false);
  const [cloudTest, setCloudTest] = useState<{ status: 'idle' | 'testing' | 'ok' | 'err'; msg?: string }>({ status: 'idle' });
  const [connecting, setConnecting] = useState(false);

  // One-click connect: browser consent + PKCE in the main process, then store
  // the returned token and turn cloud on.
  async function connectCloud() {
    setConnecting(true);
    setCloudTest({ status: 'testing' });
    try {
      const r = await electron.cloudConnect();
      await electron.setSecret('cloud:token', r.token);
      setCloudEnabled(true);
      setCloudTokenSet(true);
      setCloudToken('');
      setCloudTest({ status: 'ok', msg: t('Connected as :email', { email: r.email }) });
    } catch (e) {
      setCloudTest({ status: 'err', msg: e instanceof Error ? e.message : String(e) });
    } finally {
      setConnecting(false);
    }
  }

  async function testCloud() {
    setCloudTest({ status: 'testing' });
    try {
      if (cloudToken.trim()) await electron.setSecret('cloud:token', cloudToken.trim());
      const me = await electron.cloudTest();
      setCloudTest({ status: 'ok', msg: t('Connected as :email · :organization (:plan)', { email: me.email, organization: me.organization, plan: me.plan }) });
    } catch (e) {
      setCloudTest({ status: 'err', msg: (e as Error).message });
    }
  }

  // AI state. Keys live only in the OS keychain (one per provider); the chosen
  // provider/model/base URL live in localStorage (per-machine); nothing reaches
  // the .spector file or version control.
  const [aiProvider, setAiProvider] = useState<AiProvider>(() => getAiConfig().provider);
  const [aiModel, setAiModel]   = useState(() => getAiConfig().model);
  const [aiBaseUrl, setAiBaseUrl] = useState(() => {
    const c = getAiConfig();
    return c.baseUrl || AI_PROVIDERS[c.provider].defaultBaseUrl;
  });
  const [aiKey, setAiKey]       = useState('');
  const [aiKeySet, setAiKeySet] = useState(false);
  const aiMeta = AI_PROVIDERS[aiProvider];

  // Re-check whether a key is stored whenever the provider changes.
  React.useEffect(() => {
    let live = true;
    electron.hasSecret(aiTokenRef(aiProvider)).then(r => { if (live) setAiKeySet(r.has); }).catch(() => { if (live) setAiKeySet(false); });
    return () => { live = false; };
  }, [aiProvider]);

  // Switching provider resets the model and base URL to that provider's defaults
  // and clears the key input (the saved key, if any, stays in the keychain).
  function changeAiProvider(id: AiProvider) {
    const meta = AI_PROVIDERS[id];
    setAiProvider(id);
    setAiModel(meta.defaultModel);
    setAiBaseUrl(meta.defaultBaseUrl);
    setAiKey('');
  }

  async function removeAiKey() {
    await electron.deleteSecret(aiTokenRef(aiProvider));
    setAiKey('');
    setAiKeySet(false);
    invalidateAiAvailable();
  }

  // Secrets state: non-secret connection config only; tokens/secret-ids come
  // from the environment or the OIDC login button.
  const sec = existing.secrets ?? {};
  const [vAddress,   setVAddress]   = useState(sec.vault?.address ?? '');
  const [vNamespace, setVNamespace] = useState(sec.vault?.namespace ?? '');
  const [vPathPrefix, setVPathPrefix] = useState(sec.vault?.pathPrefix ?? '');
  const [vAuthMethod, setVAuthMethod] = useState<'token' | 'approle' | 'jwt'>(sec.vault?.authMethod ?? 'token');
  const [vRoleId,    setVRoleId]    = useState(sec.vault?.roleId ?? '');
  const [vJwtRole,   setVJwtRole]   = useState(sec.vault?.jwtRole ?? '');
  const [vLoginMount, setVLoginMount] = useState(sec.vault?.loginMount ?? '');
  const [vKvVersion, setVKvVersion] = useState<'auto' | '1' | '2'>(sec.vault?.kvVersion ?? 'auto');
  const [vSkipVerify, setVSkipVerify] = useState(sec.vault?.skipVerify ?? false);
  const [awsRegion,  setAwsRegion]  = useState(sec.aws?.region ?? '');
  const [azVault,    setAzVault]    = useState(sec.azure?.vault ?? '');
  const [azTenantId, setAzTenantId] = useState(sec.azure?.tenantId ?? '');
  const [azClientId, setAzClientId] = useState(sec.azure?.clientId ?? '');
  const [opConnectHost, setOpConnectHost] = useState(sec.onePassword?.connectHost ?? '');
  const [gcpProject, setGcpProject] = useState(sec.gcp?.project ?? '');
  const [oidc, setOidc] = useState<{ status: 'idle' | 'busy' | 'ok' | 'err'; msg?: string }>({ status: 'idle' });

  async function vaultOidcLogin() {
    setOidc({ status: 'busy', msg: t('Complete the sign-in in your browser…') });
    try {
      const r = await electron.vaultOidcLogin({
        address: vAddress.trim(),
        mount: vLoginMount.trim() || undefined,
        role: vJwtRole.trim() || undefined,
        namespace: vNamespace.trim() || undefined,
        skipVerify: vSkipVerify,
      });
      const mins = Math.round((r.expiresInSeconds ?? 0) / 60);
      setOidc({ status: 'ok', msg: mins ? t('Signed in · token expires in ~:mins min', { mins }) : t('Signed in') });
    } catch (e) {
      setOidc({ status: 'err', msg: (e as Error).message });
    }
  }

  // Privacy state
  const [patterns, setPatterns] = useState<string[]>(
    existing.piiMaskPatterns ?? DEFAULT_PII_PATTERNS,
  );
  const [newPattern, setNewPattern] = useState('');

  function addPattern() {
    const p = newPattern.trim().toLowerCase();
    if (p && !patterns.includes(p)) setPatterns(prev => [...prev, p]);
    setNewPattern('');
  }

  function removePattern(p: string) {
    setPatterns(prev => prev.filter(x => x !== p));
  }

  // Build the settings object from the current form state (not yet persisted).
  // Shared by Save and Export, so Export reflects in-progress edits rather than
  // only the last saved values. Side effects (keychain writes, AI config) are
  // kept out of here and stay in save().
  function buildSettings(): NonNullable<NonNullable<typeof workspace>['settings']> {
    // Start from the existing settings so anything this form doesn't manage is
    // preserved. Drop legacy per-machine keys that older workspace files may
    // still carry (appearance + defaultRequestTab now live in localStorage).
    const settings: NonNullable<NonNullable<typeof workspace>['settings']> = {
      ...workspace?.settings,
    };
    for (const k of ['theme', 'zoom', 'defaultRequestTab']) delete (settings as Record<string, unknown>)[k];

    if (proxyUrl.trim()) {
      settings.proxy = { url: proxyUrl.trim() };
      if (proxyUser.trim() || proxyPass.trim()) {
        settings.proxy.auth = { username: proxyUser, password: proxyPass };
      }
    } else {
      delete settings.proxy;
    }

    settings.tls = {
      caCertPath:     caCertPath.trim()     || undefined,
      clientCertPath: clientCertPath.trim() || undefined,
      clientKeyPath:  clientKeyPath.trim()  || undefined,
      rejectUnauthorized,
    };

    // Commit a pattern typed into the box but not yet added with Enter/Add, so
    // Save and Export do not silently drop it.
    const pendingPattern = newPattern.trim().toLowerCase();
    settings.piiMaskPatterns = pendingPattern && !patterns.includes(pendingPattern)
      ? [...patterns, pendingPattern]
      : patterns;

    if (cloudEnabled || cloudTokenSet || cloudToken.trim()) {
      settings.cloud = {
        enabled: cloudEnabled,
        tokenSet: cloudTokenSet || Boolean(cloudToken.trim()),
      };
    } else {
      delete settings.cloud;
    }

    if (defaultEnvironment) settings.defaultEnvironment = defaultEnvironment;
    else delete settings.defaultEnvironment;

    if (persistHistory) settings.persistHistory = true;
    else delete settings.persistHistory;

    if (performanceTesting) settings.performanceTesting = true;
    else delete settings.performanceTesting;

    // Only store a non-default value.

    // Non-secret connection config only; each block omitted when empty, and the
    // whole `secrets` block dropped when all are.
    const secrets: NonNullable<typeof settings.secrets> = {};
    const vault: NonNullable<typeof secrets.vault> = {};
    if (vAddress.trim())    vault.address = vAddress.trim();
    if (vNamespace.trim())  vault.namespace = vNamespace.trim();
    if (vPathPrefix.trim()) vault.pathPrefix = vPathPrefix.trim();
    if (vAuthMethod !== 'token') vault.authMethod = vAuthMethod;
    if (vRoleId.trim())     vault.roleId = vRoleId.trim();
    if (vJwtRole.trim())    vault.jwtRole = vJwtRole.trim();
    if (vLoginMount.trim()) vault.loginMount = vLoginMount.trim();
    if (vKvVersion !== 'auto') vault.kvVersion = vKvVersion;
    if (vSkipVerify)        vault.skipVerify = true;
    if (Object.keys(vault).length) secrets.vault = vault;

    if (awsRegion.trim()) secrets.aws = { region: awsRegion.trim() };

    const azure: NonNullable<typeof secrets.azure> = {};
    if (azVault.trim())    azure.vault = azVault.trim();
    if (azTenantId.trim()) azure.tenantId = azTenantId.trim();
    if (azClientId.trim()) azure.clientId = azClientId.trim();
    if (Object.keys(azure).length) secrets.azure = azure;

    if (opConnectHost.trim()) secrets.onePassword = { connectHost: opConnectHost.trim() };

    if (gcpProject.trim()) secrets.gcp = { project: gcpProject.trim() };

    if (Object.keys(secrets).length) settings.secrets = secrets;
    else delete settings.secrets;

    return settings;
  }

  async function save() {
    const settings = buildSettings();

    if (cloudToken.trim()) await electron.setSecret('cloud:token', cloudToken.trim());

    // AI: key to the keychain (one per provider), provider/model/base URL to
    // localStorage, nothing into `settings`.
    if (aiKey.trim()) await electron.setSecret(aiTokenRef(aiProvider), aiKey.trim());
    setAiConfig({ provider: aiProvider, model: aiModel.trim() || aiMeta.defaultModel, baseUrl: aiBaseUrl.trim() });
    invalidateAiAvailable();

    updateWorkspaceSettings(settings);

    const updated = useStore.getState().workspace;
    if (updated) await electron.saveWorkspace(updated);

    // On switching persistence on, save the current in-memory history too, not
    // just future sends.
    if (persistHistory) {
      await electron.saveHistory(useStore.getState().history).catch(() => {});
    }
    onClose();
  }

  // Export / import the Workspace Settings block (not collections or
  // environments). The portable subset excludes the machine-local cloud/sync.
  const [transfer, setTransfer] = useState<{ kind: 'ok' | 'err'; msg: string } | null>(null);

  async function exportSettings() {
    try {
      const ok = await electron.exportSettings(buildSettings());
      if (ok) setTransfer({ kind: 'ok', msg: t('Settings exported.') });
    } catch (e) {
      setTransfer({ kind: 'err', msg: e instanceof Error ? e.message : String(e) });
    }
  }

  async function importSettings() {
    let imported: NonNullable<typeof workspace>['settings'] | null | undefined;
    try {
      imported = await electron.importSettings();
    } catch (e) {
      setTransfer({ kind: 'err', msg: e instanceof Error ? e.message : String(e) });
      return;
    }
    if (!imported) return; // cancelled
    const incoming = imported;
    confirm(
      t('Import these settings? This replaces the current TLS, privacy, appearance, and secrets-connection settings. Collections and environments are not affected.'),
      () => {
        void (async () => {
          const merged = mergeSettings(workspace?.settings, incoming);
          updateWorkspaceSettings(merged);
          const updated = useStore.getState().workspace;
          if (updated) await electron.saveWorkspace(updated);
          onClose();
        })();
      },
    );
  }

  function zoomStep(dir: 1 | -1) {
    const idx  = ZOOM_STEPS.indexOf(zoom);
    const next = idx === -1
      ? ZOOM_STEPS[2]
      : ZOOM_STEPS[Math.max(0, Math.min(ZOOM_STEPS.length - 1, idx + dir))];
    setZoom(next);
  }

  const tabs: { id: SettingsTab; label: string }[] = [
    { id: 'general',    label: t('General') },
    { id: 'appearance', label: t('Appearance') },
    { id: 'proxy',      label: t('Proxy') },
    { id: 'tls',        label: t('TLS / Certificates') },
    { id: 'privacy',    label: t('Privacy') },
    { id: 'secrets',    label: t('Secrets') },
    { id: 'cloud',      label: t('Cloud') },
    { id: 'sync',       label: t('Sync') },
    { id: 'ai',         label: t('AI') },
  ];

  return (
    <Modal
      onClose={onClose}
      overlayClassName="bg-black/50 z-50 flex items-start justify-center pt-16"
      panelClassName="bg-surface-900 border border-surface-800 rounded-lg shadow-2xl w-[900px] max-w-[90vw] flex flex-col h-[600px] max-h-[85vh]"
      title={t('Workspace Settings')}
    >
        {confirmDialog}
        {/* Tabs. Wrap so every tab stays reachable: the row is wider than the
            560px panel now, and without wrapping the last tab (AI) spilled off
            the right edge, leaving no way to reach the AI key settings. */}
        <div className="flex flex-wrap border-b border-surface-800 flex-shrink-0 px-4">
          {tabs.map(tab => (
            <button
              key={tab.id}
              onClick={() => setActiveTab(tab.id)}
              className={`px-3 py-2 text-xs border-b-2 -mb-px transition-colors ${
                activeTab === tab.id
                  ? 'border-blue-500 text-white'
                  : 'border-transparent text-surface-600 hover:text-white'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        {/* Tab content */}
        <div className="flex-1 overflow-y-auto px-4 py-4 text-xs flex flex-col gap-4">
          {activeTab === 'general' && (
            <>
              <div className="flex flex-col gap-1">
                <label className={labelCls}>
                  {t('Default environment')}
                </label>
                <select
                  value={defaultEnvironment}
                  onChange={e => setDefaultEnvironment(e.target.value)}
                  aria-label={t('Default environment')}
                  className="bg-surface-800 border border-surface-700 rounded px-2.5 py-1.5 focus:outline-none focus:border-blue-500"
                >
                  <option value="">{t('(none)')}</option>
                  {Object.values(environments).map(({ data: env }) => (
                    <option key={env.id} value={env.name}>{env.name}</option>
                  ))}
                </select>
              </div>
              <p className="text-surface-600 text-[11px]">
                {t('CLI runs without --environment use this environment, and the app selects it when no environment is active.')}
              </p>

              <div className="flex flex-col gap-1 mt-2">
                <label className={labelCls}>{t('Default request tab')}</label>
                <select
                  value={defaultRequestTab}
                  onChange={e => setDefaultRequestTab(e.target.value as typeof defaultRequestTab)}
                  aria-label={t('Default request tab')}
                  className="bg-surface-800 border border-surface-700 rounded px-2.5 py-1.5 focus:outline-none focus:border-blue-500"
                >
                  <option value="docs">{t('Docs')}</option>
                  <option value="params">{t('Params')}</option>
                  <option value="headers">{t('Headers')}</option>
                  <option value="body">{t('Body')}</option>
                  <option value="auth">{t('Auth')}</option>
                  <option value="scripts">{t('Scripts')}</option>
                </select>
              </div>
              <p className="text-surface-600 text-[11px]">
                {t('Which tab a request opens on. Examples always open on Body.')}
              </p>

              <label className="flex items-start gap-2 mt-2 cursor-pointer">
                <input
                  type="checkbox"
                  aria-label={t('Persist request history')}
                  checked={persistHistory}
                  onChange={e => setPersistHistory(e.target.checked)}
                  className="mt-0.5"
                />
                <span className="flex flex-col gap-0.5">
                  <span className="text-surface-200">{t('Persist request history')}</span>
                  <span className="text-surface-600 text-[11px]">
                    {t('Save history to history.json in the workspace folder so it survives restarts. The file is gitignored. Off by default; history stays in memory otherwise.')}
                  </span>
                </span>
              </label>

              <label className="flex items-start gap-2 mt-2 cursor-pointer">
                <input
                  type="checkbox"
                  aria-label={t('Enable performance testing')}
                  checked={performanceTesting}
                  onChange={e => setPerformanceTesting(e.target.checked)}
                  className="mt-0.5"
                />
                <span className="flex flex-col gap-0.5">
                  <span className="text-surface-200 flex items-center gap-1.5">
                    {t('Enable performance testing')}
                    <span className="text-[8px] font-bold uppercase tracking-wide px-1 py-px rounded bg-amber-500/20 text-amber-400">{t('Beta')}</span>
                  </span>
                  <span className="text-surface-600 text-[11px]">
                    {t('Show the Performance (load) testing view and its left-nav icon. Off by default so it stays out of the way of functional testing.')}
                  </span>
                </span>
              </label>

              <div className="flex items-start justify-between gap-3 mt-2">
                <span className="flex flex-col gap-0.5">
                  <span className="text-surface-200">{t('Product tour')}</span>
                  <span className="text-surface-600 text-[11px]">
                    {t('Replay the guided walkthrough of collections, environments and requests.')}
                  </span>
                </span>
                <button
                  onClick={() => { onClose(); window.dispatchEvent(new CustomEvent(START_TOUR_EVENT)); }}
                  className="flex-shrink-0 px-3 py-1.5 rounded border border-surface-700 text-surface-200 hover:bg-surface-800 transition-colors"
                >
                  {t('Restart tour')}
                </button>
              </div>
            </>
          )}

          {activeTab === 'appearance' && (
            <>
              <div className="flex flex-col gap-1">
                <label className={labelCls}>
                  {t('Language')}
                </label>
                <select
                  value={locale}
                  onChange={e => setLocale(e.target.value as Locale)}
                  aria-label={t('Language')}
                  className="bg-surface-800 hover:bg-surface-700 text-surface-300 text-xs rounded py-1.5 px-2 outline-none"
                >
                  {Object.entries(LOCALES).map(([code, name]) => (
                    <option key={code} value={code}>{name}</option>
                  ))}
                </select>
              </div>

              <div className="flex flex-col gap-1">
                <label className={labelCls}>
                  {t('Theme')}
                </label>
                <div className="flex gap-1">
                  {(['system', 'dark', 'light'] as const).map(th => (
                    <button
                      key={th}
                      onClick={() => setTheme(th)}
                      className={`flex-1 py-1.5 text-xs rounded capitalize transition-colors ${
                        theme === th
                          ? 'bg-blue-600 text-white'
                          : 'bg-surface-800 hover:bg-surface-700 text-surface-300'
                      }`}
                    >
                      {th === 'system' ? t('⊙ Auto') : th === 'dark' ? t('☾ Dark') : t('☀ Light')}
                    </button>
                  ))}
                </div>
              </div>

              <div className="flex flex-col gap-1">
                <label className={labelCls}>
                  {t('Response panel')}
                </label>
                <div className="flex gap-1">
                  {([
                    { id: 'right',  label: t('Right of request'), glyph: '▐' },
                    { id: 'bottom', label: t('Below request'),    glyph: '▂' },
                  ] as const).map(opt => (
                    <button
                      key={opt.id}
                      onClick={() => setResponseLayout(opt.id)}
                      className={`flex-1 py-1.5 text-xs rounded transition-colors ${
                        responseLayout === opt.id
                          ? 'bg-blue-600 text-white'
                          : 'bg-surface-800 hover:bg-surface-700 text-surface-300'
                      }`}
                    >
                      <span className="mr-1">{opt.glyph}</span>{opt.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="flex flex-col gap-1">
                <label className={labelCls}>
                  {t('Request path')}
                </label>
                <div className="flex gap-1">
                  {([
                    { id: true,  label: t('Show') },
                    { id: false, label: t('Hide') },
                  ] as const).map(opt => (
                    <button
                      key={String(opt.id)}
                      onClick={() => setShowRequestPath(opt.id)}
                      className={`flex-1 py-1.5 text-xs rounded transition-colors ${
                        showRequestPath === opt.id
                          ? 'bg-blue-600 text-white'
                          : 'bg-surface-800 hover:bg-surface-700 text-surface-300'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
                <p className="text-[10px] text-surface-500">{t('Show each request\'s path under its name in the sidebar.')}</p>
              </div>

              <div className="flex flex-col gap-1">
                <label className={labelCls}>
                  {t('Interface size')}
                </label>
                <div className="flex items-center gap-2">
                  <button
                    onClick={() => zoomStep(-1)}
                    disabled={zoom <= ZOOM_STEPS[0]}
                    className="w-7 h-7 flex items-center justify-center bg-surface-800 hover:bg-surface-700 disabled:opacity-30 rounded text-sm transition-colors"
                  >
                    −
                  </button>
                  <span className="flex-1 text-center font-mono">{Math.round(zoom * 100)}%</span>
                  <button
                    onClick={() => zoomStep(1)}
                    disabled={zoom >= ZOOM_STEPS[ZOOM_STEPS.length - 1]}
                    className="w-7 h-7 flex items-center justify-center bg-surface-800 hover:bg-surface-700 disabled:opacity-30 rounded text-sm transition-colors"
                  >
                    +
                  </button>
                </div>
                <div className="flex gap-0.5 mt-1">
                  {ZOOM_STEPS.map(z => (
                    <button
                      key={z}
                      onClick={() => setZoom(z)}
                      className={`flex-1 py-0.5 text-[9px] rounded transition-colors ${
                        zoom === z ? 'bg-blue-600 text-white' : 'bg-surface-800 hover:bg-surface-700 text-surface-600'
                      }`}
                    >
                      {Math.round(z * 100)}
                    </button>
                  ))}
                </div>
              </div>

              <p className="text-surface-600 text-[11px]">
                {t('Theme and interface size are stored with the workspace and travel with it to other machines.')}
              </p>
            </>
          )}

          {activeTab === 'proxy' && (
            <>
              <div className="flex flex-col gap-1">
                <label className={labelCls}>
                  {t('Proxy URL')}
                </label>
                <input
                  value={proxyUrl}
                  onChange={e => setProxyUrl(e.target.value)}
                  placeholder="http://proxy.example.com:8080"
                  className={`${inputCls} placeholder-surface-600`}
                />
              </div>

              <div className="flex flex-col gap-1">
                <label className={labelCls}>
                  {t('Proxy Authentication (optional)')}
                </label>
                <div className="flex gap-2">
                  <input
                    value={proxyUser}
                    onChange={e => setProxyUser(e.target.value)}
                    placeholder={t('Username')}
                    className="flex-1 bg-surface-800 border border-surface-700 rounded px-2.5 py-1.5 focus:outline-none focus:border-blue-500 placeholder-surface-600"
                  />
                  <input
                    type="password"
                    value={proxyPass}
                    onChange={e => setProxyPass(e.target.value)}
                    placeholder={t('Password')}
                    className="flex-1 bg-surface-800 border border-surface-700 rounded px-2.5 py-1.5 focus:outline-none focus:border-blue-500 placeholder-surface-600"
                  />
                </div>
              </div>
            </>
          )}

          {activeTab === 'cloud' && (
            <>
              <label className="flex items-start gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  aria-label={t('Enable API Spector Cloud')}
                  checked={cloudEnabled}
                  onChange={e => setCloudEnabled(e.target.checked)}
                  className="mt-0.5 accent-blue-500"
                />
                <span className="flex flex-col gap-0.5">
                  <span className="text-surface-200">{t('Enable API Spector Cloud')}</span>
                  <span className="text-surface-600 text-[11px]">
                    {t('Push mocks and monitors to a hosted instance. When on, "Push to cloud" actions appear on mocks and requests.')}
                  </span>
                </span>
              </label>

              {/* One-click connect: the primary path. */}
              <button
                onClick={connectCloud}
                disabled={connecting}
                className="flex items-center justify-center gap-2 px-3 py-2 bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-white rounded font-medium transition-colors"
              >
                {connecting ? t('Waiting for your browser…') : t('Sign in with API Spector')}
              </button>
              <p className="text-surface-600 text-[11px] -mt-1">
                {t('Opens your browser to approve this device, then connects automatically. Free to start, no card.')}
              </p>

              <div className="text-surface-600 text-[11px] uppercase tracking-wide pt-1">{t('or paste a token manually')}</div>

              <div className="flex flex-col gap-1">
                <label className={labelCls}>
                  {t('API token')}
                </label>
                <input
                  type="password"
                  value={cloudToken}
                  onChange={e => setCloudToken(e.target.value)}
                  placeholder={cloudTokenSet ? t('•••••••• (saved - type to replace)') : t('Paste a token from the cloud dashboard')}
                  className={`${inputCls} placeholder-surface-600`}
                />
                <span className="text-surface-600 text-[11px]">
                  {t('Stored in your OS keychain, never in the workspace file. Create one under Tokens in the cloud dashboard.')}
                </span>
              </div>

              <div className="flex items-center gap-2">
                <button
                  onClick={testCloud}
                  disabled={cloudTest.status === 'testing'}
                  className="px-3 py-1.5 bg-surface-700 hover:bg-surface-600 disabled:opacity-40 rounded transition-colors"
                >
                  {cloudTest.status === 'testing' ? t('Testing…') : t('Test connection')}
                </button>
                {cloudTest.status === 'ok'  && <span className="text-green-400 text-[11px]">✓ {cloudTest.msg}</span>}
                {cloudTest.status === 'err' && <span className="text-red-400 text-[11px]">✗ {cloudTest.msg}</span>}
              </div>
            </>
          )}

          {activeTab === 'tls' && (
            <>
              <div className="flex flex-col gap-1">
                <label className={labelCls}>
                  {t('CA Certificate path')}
                </label>
                <input
                  value={caCertPath}
                  onChange={e => setCaCertPath(e.target.value)}
                  placeholder="/path/to/ca.crt"
                  className={`${inputCls} placeholder-surface-600`}
                />
              </div>

              <div className="flex flex-col gap-1">
                <label className={labelCls}>
                  {t('Client certificate path')}
                </label>
                <input
                  value={clientCertPath}
                  onChange={e => setClientCertPath(e.target.value)}
                  placeholder="/path/to/client.crt"
                  className={`${inputCls} placeholder-surface-600`}
                />
              </div>

              <div className="flex flex-col gap-1">
                <label className={labelCls}>
                  {t('Client key path')}
                </label>
                <input
                  value={clientKeyPath}
                  onChange={e => setClientKeyPath(e.target.value)}
                  placeholder="/path/to/client.key"
                  className={`${inputCls} placeholder-surface-600`}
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
            </>
          )}

          {activeTab === 'sync' && (
            <SyncSettingsPanel />
          )}

          {activeTab === 'ai' && (
            <>
              <p className="text-surface-600 text-[11px] leading-relaxed">
                {t('Optional. Generate documentation from the Docs tab of a request, folder, or collection. Pick a provider below. API keys are stored only in your OS keychain, never in the workspace file or version control.')}
              </p>

              <div className="flex flex-col gap-1">
                <label className={labelCls}>{t('Provider')}</label>
                <select
                  value={aiProvider}
                  onChange={e => changeAiProvider(e.target.value as AiProvider)}
                  aria-label={t('Provider')}
                  className="bg-surface-800 border border-surface-700 rounded px-2.5 py-1.5 focus:outline-none focus:border-blue-500"
                >
                  {Object.values(AI_PROVIDERS).map(p => (
                    <option key={p.id} value={p.id}>{p.label}</option>
                  ))}
                </select>
              </div>

              {aiMeta.baseUrlEditable && (
                <div className="flex flex-col gap-1">
                  <label className={labelCls}>{t('Base URL')}</label>
                  <input
                    value={aiBaseUrl}
                    onChange={e => setAiBaseUrl(e.target.value)}
                    placeholder={aiMeta.defaultBaseUrl || 'https://...'}
                    aria-label={t('Base URL')}
                    className={`${inputCls} placeholder-surface-600 font-mono`}
                  />
                </div>
              )}

              {aiMeta.needsKey && (
                <div className="flex flex-col gap-1">
                  <label className={labelCls}>{t('API key')}</label>
                  <input
                    type="password"
                    value={aiKey}
                    onChange={e => setAiKey(e.target.value)}
                    placeholder={aiKeySet ? t('•••••••• (stored in keychain - type to replace)') : t('Paste your API key')}
                    autoComplete="off"
                    className={`${inputCls} placeholder-surface-600`}
                  />
                  {aiKeySet && (
                    <button onClick={() => confirm(t('Remove the stored key for this provider?'), () => { void removeAiKey(); })} className="self-start text-[11px] text-red-400 hover:text-red-300 mt-0.5">{t('Remove key')}</button>
                  )}
                </div>
              )}

              <div className="flex flex-col gap-1">
                <label className={labelCls}>{t('Model')}</label>
                <input
                  value={aiModel}
                  onChange={e => setAiModel(e.target.value)}
                  placeholder={aiMeta.defaultModel || 'model-id'}
                  className={`${inputCls} placeholder-surface-600`}
                />
              </div>

              {aiMeta.hint && <p className="text-[10px] text-surface-600">{aiMeta.hint}</p>}
            </>
          )}

          {activeTab === 'privacy' && (
            <>
              <p className="text-surface-600 text-[11px]">
                {t('Header and variable names matching these patterns will be masked in logs and history.')}
              </p>

              <div className="flex flex-col gap-1">
                {patterns.map(p => (
                  <div
                    key={p}
                    className="flex items-center justify-between px-2.5 py-1 bg-surface-800 rounded border border-surface-700"
                  >
                    <span className="font-mono">{p}</span>
                    <button
                      onClick={() => removePattern(p)}
                      className="text-surface-600 hover:text-red-400 transition-colors text-sm leading-none ml-2"
                      title={t('Remove pattern')}
                    >
                      ×
                    </button>
                  </div>
                ))}
              </div>

              <div className="flex gap-2">
                <input
                  value={newPattern}
                  onChange={e => setNewPattern(e.target.value)}
                  onKeyDown={e => { if (e.key === 'Enter') addPattern(); }}
                  placeholder={t('Add pattern…')}
                  className={`flex-1 ${inputCls} placeholder-surface-600`}
                />
                <button
                  onClick={addPattern}
                  disabled={!newPattern.trim()}
                  className="px-3 py-1.5 bg-surface-700 hover:bg-surface-600 disabled:opacity-40 rounded transition-colors"
                >
                  {t('Add')}
                </button>
              </div>
            </>
          )}
          {activeTab === 'secrets' && (
            <>
              <p className="text-surface-600 text-[11px]">
                {t('Reference secrets from an external manager instead of storing them. Put a reference like')}{' '}
                <span className="font-mono text-surface-400">vault:secret/data/app#token</span>{' '}
                {t('in an environment variable or an auth field; it is resolved at send-time and never written to the workspace. This connection config is non-secret - tokens and secret-ids come from your environment (or the Vault sign-in below).')}
              </p>
              <p className="text-surface-600 text-[11px]">
                {t('Using OpenBao? It is API-compatible, so the same settings apply. Reference secrets with')}{' '}
                <span className="font-mono text-surface-400">bao:secret/data/app#token</span>{' '}
                {t('and set BAO_ADDR / BAO_TOKEN (VAULT_* also works).')}
              </p>

              {/* HashiCorp Vault / OpenBao */}
              <div className="flex flex-col gap-2 border border-surface-800 rounded p-3">
                <div className="text-[10px] uppercase tracking-wider text-surface-500 font-semibold">{t('HashiCorp Vault / OpenBao')}</div>
                <div className="flex flex-col gap-1">
                  <label className={labelCls}>{t('Address (VAULT_ADDR / BAO_ADDR)')}</label>
                  <input value={vAddress} onChange={e => setVAddress(e.target.value)} placeholder="https://vault.acme.internal:8200"
                    className={`${inputCls} placeholder-surface-600`} />
                </div>
                <div className="flex flex-col gap-1">
                  <label className={labelCls}>{t('Path prefix')}</label>
                  <VarInput value={vPathPrefix} onChange={setVPathPrefix} placeholder="secret/data/myteam/"
                    aria-label={t('Path prefix')}
                    className={`${inputCls} placeholder-surface-600 font-mono`} />
                  <span className="text-[10px] text-surface-600 normal-case">
                    {t('Prepended to every vault: / bao: reference (include the KV v2 "data/" segment). A reference starting with / ignores it.')}
                  </span>
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <div className="flex flex-col gap-1">
                    <label className={labelCls}>{t('Namespace')}</label>
                    <input value={vNamespace} onChange={e => setVNamespace(e.target.value)} placeholder={t('(Enterprise)')}
                      className={`${inputCls} placeholder-surface-600`} />
                  </div>
                  <div className="flex flex-col gap-1">
                    <label className={labelCls}>{t('Auth method')}</label>
                    <select value={vAuthMethod} onChange={e => setVAuthMethod(e.target.value as 'token' | 'approle' | 'jwt')}
                      aria-label={t('Auth method')}
                      className="bg-surface-800 border border-surface-700 rounded px-2.5 py-1.5 focus:outline-none focus:border-blue-500">
                      <option value="token">{t('Token / OIDC')}</option>
                      <option value="approle">{t('AppRole')}</option>
                      <option value="jwt">{t('JWT (CI)')}</option>
                    </select>
                  </div>
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <div className="flex flex-col gap-1">
                    <label className={labelCls}>{t('Role (AppRole/JWT/OIDC)')}</label>
                    <input value={vJwtRole} onChange={e => setVJwtRole(e.target.value)} placeholder="apispector"
                      className={`${inputCls} placeholder-surface-600`} />
                  </div>
                  <div className="flex flex-col gap-1">
                    <label className={labelCls}>{t('Login mount')}</label>
                    <input value={vLoginMount} onChange={e => setVLoginMount(e.target.value)} placeholder="oidc / approle / jwt"
                      className={`${inputCls} placeholder-surface-600`} />
                  </div>
                </div>
                {vAuthMethod === 'approle' && (
                  <div className="flex flex-col gap-1">
                    <label className={labelCls}>{t('Role ID')} <span className="text-surface-600 normal-case">{t('(secret id via VAULT_SECRET_ID)')}</span></label>
                    <input value={vRoleId} onChange={e => setVRoleId(e.target.value)}
                      className={inputCls} />
                  </div>
                )}
                <div className="flex items-center gap-3">
                  <div className="flex flex-col gap-1">
                    <label className={labelCls}>{t('KV version')}</label>
                    <select value={vKvVersion} onChange={e => setVKvVersion(e.target.value as 'auto' | '1' | '2')}
                      aria-label={t('KV version')}
                      className="bg-surface-800 border border-surface-700 rounded px-2.5 py-1.5 focus:outline-none focus:border-blue-500">
                      <option value="auto">auto</option>
                      <option value="2">v2</option>
                      <option value="1">v1</option>
                    </select>
                  </div>
                  <label className="flex items-center gap-2 mt-4 cursor-pointer">
                    <input type="checkbox" checked={vSkipVerify} onChange={e => setVSkipVerify(e.target.checked)} />
                    <span className="text-surface-300">{t('Skip TLS verify (dev)')}</span>
                  </label>
                </div>
                <div className="flex items-center gap-2 mt-1">
                  <button onClick={vaultOidcLogin} disabled={!vAddress.trim() || oidc.status === 'busy'}
                    className="px-3 py-1.5 bg-surface-700 hover:bg-surface-600 disabled:opacity-40 rounded transition-colors">
                    {oidc.status === 'busy' ? t('Waiting for browser…') : t('Sign in with OIDC')}
                  </button>
                  {oidc.msg && (
                    <span className={`text-[11px] ${oidc.status === 'ok' ? 'text-green-400' : oidc.status === 'err' ? 'text-red-400' : 'text-surface-500'}`}>{oidc.msg}</span>
                  )}
                </div>
                <p className="text-surface-600 text-[11px]">{t('Opens your browser to sign in; the short-lived token is used for this session only.')}</p>
              </div>

              {/* AWS / Azure / 1Password */}
              <div className="flex flex-col gap-1">
                <label className={labelCls}>{t('AWS region')} <span className="text-surface-600 normal-case">{t('(credentials from AWS_* env)')}</span></label>
                <input value={awsRegion} onChange={e => setAwsRegion(e.target.value)} placeholder="eu-west-1"
                  className={`${inputCls} placeholder-surface-600`} />
              </div>
              <div className="grid grid-cols-3 gap-2">
                <div className="flex flex-col gap-1">
                  <label className={labelCls}>{t('Azure vault')}</label>
                  <input value={azVault} onChange={e => setAzVault(e.target.value)} placeholder="acme-kv"
                    aria-label={t('Azure vault')}
                    className={`${inputCls} placeholder-surface-600`} />
                </div>
                <div className="flex flex-col gap-1">
                  <label className={labelCls}>{t('Tenant id')}</label>
                  <input value={azTenantId} onChange={e => setAzTenantId(e.target.value)}
                    aria-label={t('Tenant id')}
                    className={inputCls} />
                </div>
                <div className="flex flex-col gap-1">
                  <label className={labelCls}>{t('Client id')}</label>
                  <input value={azClientId} onChange={e => setAzClientId(e.target.value)}
                    aria-label={t('Client id')}
                    className={inputCls} />
                </div>
              </div>
              <div className="flex flex-col gap-1">
                <label className={labelCls}>{t('1Password Connect host')} <span className="text-surface-600 normal-case">{t('(token from OP_CONNECT_TOKEN)')}</span></label>
                <input value={opConnectHost} onChange={e => setOpConnectHost(e.target.value)} placeholder="https://op.acme.internal"
                  className={`${inputCls} placeholder-surface-600`} />
              </div>
              <div className="flex flex-col gap-1">
                <label className={labelCls}>{t('GCP project')} <span className="text-surface-600 normal-case">{t('(credentials from GOOGLE_APPLICATION_CREDENTIALS or GCP_ACCESS_TOKEN)')}</span></label>
                <input value={gcpProject} onChange={e => setGcpProject(e.target.value)} placeholder="my-gcp-project"
                  className={`${inputCls} placeholder-surface-600`} />
              </div>
            </>
          )}
        </div>

        {/* Footer */}
        <div className="flex items-center gap-2 px-4 py-3 border-t border-surface-800 flex-shrink-0">
          <button
            onClick={exportSettings}
            title={t("Save this workspace's settings to a file you can import into another workspace")}
            className="px-3 py-1.5 bg-surface-800 hover:bg-surface-700 rounded text-xs transition-colors"
          >
            {t('Export settings')}
          </button>
          <button
            onClick={importSettings}
            title={t('Load settings from a file exported from another workspace')}
            className="px-3 py-1.5 bg-surface-800 hover:bg-surface-700 rounded text-xs transition-colors"
          >
            {t('Import settings')}
          </button>
          {transfer && (
            <span className={`text-[11px] ${transfer.kind === 'ok' ? 'text-green-400' : 'text-red-400'}`}>
              {transfer.kind === 'ok' ? '✓' : '✗'} {transfer.msg}
            </span>
          )}
          <button
            onClick={save}
            className="ml-auto px-4 py-1.5 bg-blue-600 hover:bg-blue-500 text-white rounded text-xs font-medium transition-colors"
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
