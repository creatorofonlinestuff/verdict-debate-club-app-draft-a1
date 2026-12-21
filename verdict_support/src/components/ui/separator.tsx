import { clsx } from 'clsx';
import type { ComponentProps } from 'react';

/** shadcn-style separator: a semantic rule, horizontal or vertical. */
export function Separator({ orientation = 'horizontal', className, ...props }: ComponentProps<'div'> & { orientation?: 'horizontal' | 'vertical' }) {
  return <div
    role="separator"
    aria-orientation={orientation}
    className={clsx('ui-separator', `ui-separator-${orientation}`, className)}
    {...props}
  />;
}
