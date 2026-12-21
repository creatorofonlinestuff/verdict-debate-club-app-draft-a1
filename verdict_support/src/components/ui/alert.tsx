import { clsx } from 'clsx';
import type { ComponentProps } from 'react';

export type AlertTone = 'default' | 'info' | 'success' | 'warning' | 'danger';

/** shadcn-style alert: a static, tone-coloured callout with a title and body. */
export function Alert({ tone = 'default', className, ...props }: ComponentProps<'div'> & { tone?: AlertTone }) {
  return <div role="alert" className={clsx('ui-alert', `ui-alert-${tone}`, className)} {...props} />;
}

export function AlertTitle({ className, ...props }: ComponentProps<'strong'>) {
  return <strong className={clsx('ui-alert-title', className)} {...props} />;
}

export function AlertDescription({ className, ...props }: ComponentProps<'p'>) {
  return <p className={clsx('ui-alert-description', className)} {...props} />;
}
