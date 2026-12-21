import { clsx } from 'clsx';
import type { ComponentProps, CSSProperties } from 'react';

/**
 * shadcn-style scroll area without a Radix dependency: a bounded, keyboard
 * focusable overflow container. Native scrolling keeps it accessible and the
 * thin scrollbar styling lives in editorial.css.
 */
export function ScrollArea({ className, maxHeight, style, ...props }: ComponentProps<'div'> & { maxHeight?: number | string }) {
  const merged: CSSProperties = maxHeight === undefined ? { ...style } : { maxHeight, ...style };
  return <div tabIndex={0} className={clsx('ui-scroll-area', className)} style={merged} {...props} />;
}
