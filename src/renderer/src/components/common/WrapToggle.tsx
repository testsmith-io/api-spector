// Copyright (c) 2024-2026 Testsmith.io
// SPDX-License-Identifier: MIT

import { useStore } from '../../store';
import { useT } from '../../i18n';

// Toggles line wrapping in the request/response body editors. The preference is
// per-machine (ui-slice -> localStorage), so one toggle flips every body editor.
export function WrapToggle({ className = '' }: { readonly className?: string }) {
  const wrap = useStore(s => s.editorWrap);
  const setWrap = useStore(s => s.setEditorWrap);
  const t = useT();
  return (
    <button
      onClick={() => setWrap(!wrap)}
      aria-pressed={wrap}
      className={`px-2 py-0.5 text-[10px] rounded transition-colors ${
        wrap ? 'bg-blue-700 text-white' : 'bg-surface-800 hover:bg-surface-700'
      } ${className}`}
      title={wrap ? t('Line wrap on - click to turn off') : t('Wrap long lines')}
    >
      {t('Wrap')}
    </button>
  );
}
