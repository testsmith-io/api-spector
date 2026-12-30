// Copyright (c) 2024-2026 Testsmith.io
// SPDX-License-Identifier: MIT

// A compact JS code field with the same sp.* / faker / dayjs / {{var}} autocomplete
// and variable-value hover as the request script editor. Used for the small code
// fields in the flow inspector (if conditions, scripts, value expressions).

import { useMemo } from 'react';
import CodeMirror from '@uiw/react-codemirror';
import { EditorView } from '@codemirror/view';
import { javascript } from '@codemirror/lang-javascript';
import { oneDark } from '@codemirror/theme-one-dark';
import { cmLabel } from '../../lib/cmA11y';
import { atCompletionExtension, varHoverTooltipExtension } from '../RequestBuilder/atCompletions';

interface Props {
  readonly value: string
  readonly onChange: (code: string) => void
  readonly varNames: string[]
  readonly varValues: Record<string, string>
  readonly ariaLabel: string
  readonly placeholder?: string
  readonly minHeight?: number
}

export function CodeField({ value, onChange, varNames, varValues, ariaLabel, placeholder, minHeight = 48 }: Props) {
  const extensions = useMemo(
    () => [
      javascript({ typescript: true }),
      atCompletionExtension(varNames),
      varHoverTooltipExtension(varValues),
      EditorView.lineWrapping,
      ...cmLabel(ariaLabel),
    ],
    [varNames, varValues, ariaLabel],
  );

  return (
    <div className="rounded overflow-hidden border border-surface-700 focus-within:border-blue-500 transition-colors">
      <CodeMirror
        value={value}
        onChange={onChange}
        theme={oneDark}
        placeholder={placeholder}
        extensions={extensions}
        minHeight={`${minHeight}px`}
        basicSetup={{ lineNumbers: false, foldGutter: false, autocompletion: false, highlightActiveLine: false, highlightActiveLineGutter: false }}
      />
    </div>
  );
}
