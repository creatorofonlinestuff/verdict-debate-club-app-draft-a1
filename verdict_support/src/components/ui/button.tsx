import { clsx } from 'clsx';
import type { ComponentProps } from 'react';

export type ButtonVariant = 'default' | 'secondary' | 'ghost' | 'danger';
export type ButtonSize = 'sm' | 'md' | 'icon';

/**
 * shadcn-style button API mapped onto the existing Papertrail button classes,
 * so the arena keeps one visual language instead of a second button system.
 */
export function Button({ variant = 'default', size = 'md', className, type = 'button', ...props }: ComponentProps<'button'> & { variant?: ButtonVariant; size?: ButtonSize }) {
  return <button
    type={type}
    className={clsx(
      'button',
      variant === 'default' ? 'primary' : variant === 'ghost' ? 'quiet-link' : variant === 'danger' ? 'danger' : 'secondary',
      size === 'sm' && 'small',
      size === 'icon' && 'icon-only',
      className,
    )}
    {...props}
  />;
}
