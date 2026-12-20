import { Command as CommandPrimitive } from 'cmdk';
import { Search } from 'lucide-react';
import { clsx } from 'clsx';
import type { ComponentProps } from 'react';

export function Command({ className, ...props }: ComponentProps<typeof CommandPrimitive>) {
  return <CommandPrimitive className={clsx('ui-command', className)} {...props} />;
}

export function CommandInput({ className, ...props }: ComponentProps<typeof CommandPrimitive.Input>) {
  return <div className="ui-command-input-wrap" cmdk-input-wrapper="">
    <Search size={14} aria-hidden="true" />
    <CommandPrimitive.Input className={clsx('ui-command-input', className)} {...props} />
  </div>;
}

export function CommandList({ className, ...props }: ComponentProps<typeof CommandPrimitive.List>) {
  return <CommandPrimitive.List className={clsx('ui-command-list', className)} {...props} />;
}

export function CommandEmpty(props: ComponentProps<typeof CommandPrimitive.Empty>) {
  return <CommandPrimitive.Empty className="ui-command-empty" {...props} />;
}

export function CommandGroup({ className, ...props }: ComponentProps<typeof CommandPrimitive.Group>) {
  return <CommandPrimitive.Group className={clsx('ui-command-group', className)} {...props} />;
}

export function CommandItem({ className, ...props }: ComponentProps<typeof CommandPrimitive.Item>) {
  return <CommandPrimitive.Item className={clsx('ui-command-item', className)} {...props} />;
}

export function CommandSeparator({ className, ...props }: ComponentProps<typeof CommandPrimitive.Separator>) {
  return <CommandPrimitive.Separator className={clsx('ui-command-separator', className)} {...props} />;
}
