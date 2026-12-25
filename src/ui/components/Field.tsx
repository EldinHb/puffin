import type { ReactNode } from 'react';

/** A setting with its name beside it, or above it in a narrow pane. */
export function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <div className="field">
      <span className="label">{label}</span>
      <div>
        {children}
        {hint && <p className="dim">{hint}</p>}
      </div>
    </div>
  );
}
