// Copyright (c) 2024-2026 Testsmith.io
// SPDX-License-Identifier: MIT

import type { ReactNode } from 'react';

// Instant styled tooltip, shown on hover/focus (native `title=` has a ~1s delay).
// Visual only: keep an aria-label on the wrapped control for screen readers.
export function Tooltip({
  label,
  align = 'center',
  className = '',
  children,
}: {
  readonly label: string
  readonly align?: 'center' | 'left' | 'right'
  /** Extra classes for the wrapper (e.g. responsive show/hide to match the
   *  control it wraps). */
  readonly className?: string
  readonly children: ReactNode
}) {
  const pos = align === 'right' ? 'right-0'
    : align === 'left' ? 'left-0'
      : 'left-1/2 -translate-x-1/2';
  // The wrapper's display comes from `className` when given (so callers can hide
  // it responsively); otherwise default to inline-flex.
  return (
    <span className={`relative group/tip ${className || 'inline-flex'}`}>
      {children}
      <span
        aria-hidden="true"
        className={`pointer-events-none absolute top-full ${pos} mt-1.5 z-50 hidden group-hover/tip:block group-focus-within/tip:block whitespace-nowrap rounded px-2 py-1 text-[11px] bg-surface-900 text-[var(--text-primary)] border border-surface-700 shadow-lg`}
      >
        {label}
      </span>
    </span>
  );
}
