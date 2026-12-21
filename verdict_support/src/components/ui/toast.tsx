import { createContext, useCallback, useContext, useMemo, useRef, useState, type ReactNode } from 'react';
import { clsx } from 'clsx';
import { X } from 'lucide-react';

export type ToastTone = 'default' | 'success' | 'danger' | 'warning';

export type ToastInput = { title: string; description?: string; tone?: ToastTone };
type ToastItem = ToastInput & { id: number };

type ToastContextValue = {
  toast: (input: ToastInput) => void;
  dismiss: (id: number) => void;
};

const ToastContext = createContext<ToastContextValue | null>(null);

/**
 * Lightweight shadcn-style toast host. No extra dependency: a bounded stack,
 * polite live region, auto-dismiss and a manual close button.
 */
export function ToastProvider({ children, timeout = 4200, limit = 4 }: { children: ReactNode; timeout?: number; limit?: number }) {
  const [items, setItems] = useState<ToastItem[]>([]);
  const idRef = useRef(0);
  const dismiss = useCallback((id: number) => {
    setItems(current => current.filter(item => item.id !== id));
  }, []);
  const toast = useCallback((input: ToastInput) => {
    const id = idRef.current + 1;
    idRef.current = id;
    setItems(current => [...current.slice(Math.max(0, current.length - limit + 1)), { id, ...input }]);
    if (timeout > 0) setTimeout(() => dismiss(id), timeout);
  }, [dismiss, limit, timeout]);
  const value = useMemo(() => ({ toast, dismiss }), [toast, dismiss]);
  return <ToastContext.Provider value={value}>
    {children}
    <div className="ui-toast-viewport" aria-live="polite" aria-relevant="additions">
      {items.map(item => <div key={item.id} className={clsx('ui-toast', `ui-toast-${item.tone ?? 'default'}`)} role="status">
        <div className="ui-toast-copy">
          <strong>{item.title}</strong>
          {item.description && <span>{item.description}</span>}
        </div>
        <button type="button" className="ui-toast-close" onClick={() => dismiss(item.id)} aria-label="Dismiss notification"><X size={13} /></button>
      </div>)}
    </div>
  </ToastContext.Provider>;
}

export function useToast(): ToastContextValue {
  const context = useContext(ToastContext);
  if (!context) throw new Error('useToast must be used inside a ToastProvider.');
  return context;
}
