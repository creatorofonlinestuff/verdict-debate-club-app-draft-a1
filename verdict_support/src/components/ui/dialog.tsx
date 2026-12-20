import * as DialogPrimitive from '@radix-ui/react-dialog';
import { X } from 'lucide-react';
import { clsx } from 'clsx';
import type { ComponentProps, ReactNode } from 'react';

export const Dialog = DialogPrimitive.Root;
export const DialogTrigger = DialogPrimitive.Trigger;
export const DialogClose = DialogPrimitive.Close;

function Overlay() {
  return <DialogPrimitive.Overlay className="ui-dialog-overlay" />;
}

export function DialogContent({ className, children, title, description, ...props }: ComponentProps<typeof DialogPrimitive.Content> & { title: string; description?: string }) {
  return <DialogPrimitive.Portal>
    <Overlay />
    <DialogPrimitive.Content className={clsx('ui-dialog-content', className)} {...props}>
      <header className="ui-dialog-head">
        <div>
          <DialogPrimitive.Title className="ui-dialog-title">{title}</DialogPrimitive.Title>
          {description ? <DialogPrimitive.Description className="ui-dialog-description">{description}</DialogPrimitive.Description> : <DialogPrimitive.Description className="ui-visually-hidden">{title}</DialogPrimitive.Description>}
        </div>
        <DialogPrimitive.Close className="ui-icon-button" aria-label="Close dialog"><X size={16} /></DialogPrimitive.Close>
      </header>
      <div className="ui-dialog-body">{children}</div>
    </DialogPrimitive.Content>
  </DialogPrimitive.Portal>;
}

type SheetSide = 'right' | 'left' | 'bottom';
export function SheetContent({ side = 'right', className, children, title, description, ...props }: ComponentProps<typeof DialogPrimitive.Content> & { side?: SheetSide; title: string; description?: string; children: ReactNode }) {
  return <DialogPrimitive.Portal>
    <Overlay />
    <DialogPrimitive.Content className={clsx('ui-sheet-content', `ui-sheet-${side}`, className)} {...props}>
      <header className="ui-dialog-head">
        <div>
          <DialogPrimitive.Title className="ui-dialog-title">{title}</DialogPrimitive.Title>
          {description ? <DialogPrimitive.Description className="ui-dialog-description">{description}</DialogPrimitive.Description> : <DialogPrimitive.Description className="ui-visually-hidden">{title}</DialogPrimitive.Description>}
        </div>
        <DialogPrimitive.Close className="ui-icon-button" aria-label="Close panel"><X size={16} /></DialogPrimitive.Close>
      </header>
      <div className="ui-dialog-body">{children}</div>
    </DialogPrimitive.Content>
  </DialogPrimitive.Portal>;
}
