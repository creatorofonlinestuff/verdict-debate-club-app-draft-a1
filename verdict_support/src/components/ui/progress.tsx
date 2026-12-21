import { clsx } from 'clsx';

export function Progress({ value, max = 100, label, className }: { value: number; max?: number; label?: string; className?: string }) {
  const percent = Math.max(0, Math.min(100, max > 0 ? (value / max) * 100 : 0));
  return <div className={clsx('ui-progress', className)} role="progressbar" aria-valuemin={0} aria-valuemax={max} aria-valuenow={value} aria-label={label}>
    <span className="ui-progress-fill" style={{ width: `${percent}%` }} />
  </div>;
}
