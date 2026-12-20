import { clsx } from 'clsx';
import type { ReactNode } from 'react';

type BadgeTone = 'default' | 'brand' | 'success' | 'danger' | 'warning' | 'muted' | 'outline';

export function Badge({ tone = 'default', className, children }: { tone?: BadgeTone; className?: string; children: ReactNode }) {
  return <span className={clsx('ui-badge', `ui-badge-${tone}`, className)}>{children}</span>;
}
