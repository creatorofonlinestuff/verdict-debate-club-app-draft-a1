// A quiet "How this is calculated" disclosure attached to any analytical metric.
export function CalcPopover({ title = 'How this is calculated', formula, children }: {
  title?: string;
  formula?: string;
  children: React.ReactNode;
}) {
  return <details className="calc-popover">
    <summary>{title}</summary>
    <div>
      {formula && <code>{formula}</code>}
      <p>{children}</p>
    </div>
  </details>;
}
