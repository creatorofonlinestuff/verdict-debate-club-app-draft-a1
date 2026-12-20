import { Info } from 'lucide-react';
import { Popover, PopoverContent, PopoverTrigger } from './ui';

// A quiet "How this is calculated" disclosure attached to any analytical metric.
export function CalcPopover({ title = 'How this is calculated', formula, children }: {
  title?: string;
  formula?: string;
  children: React.ReactNode;
}) {
  return <Popover>
    <PopoverTrigger asChild>
      <button type="button" className="calc-popover-trigger" aria-label={title} title={title}>
        <Info size={12} aria-hidden="true" />
        <span>{title}</span>
      </button>
    </PopoverTrigger>
    <PopoverContent>
      <p className="calc-popover-title">{title}</p>
      {formula && <code>{formula}</code>}
      <p>{children}</p>
    </PopoverContent>
  </Popover>;
}
