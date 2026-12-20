import { clsx } from 'clsx';
import type { ComponentProps } from 'react';

export function Table({ className, ...props }: ComponentProps<'table'>) {
  return <div className="ui-table-wrap"><table className={clsx('ui-table', className)} {...props} /></div>;
}

export function TableHeader({ className, ...props }: ComponentProps<'thead'>) {
  return <thead className={clsx('ui-table-header', className)} {...props} />;
}

export function TableBody({ className, ...props }: ComponentProps<'tbody'>) {
  return <tbody className={clsx('ui-table-body', className)} {...props} />;
}

export function TableRow({ className, ...props }: ComponentProps<'tr'>) {
  return <tr className={clsx('ui-table-row', className)} {...props} />;
}

export function TableHead({ className, ...props }: ComponentProps<'th'>) {
  return <th className={clsx('ui-table-head', className)} {...props} />;
}

export function TableCell({ className, ...props }: ComponentProps<'td'>) {
  return <td className={clsx('ui-table-cell', className)} {...props} />;
}

export function TableCaption({ className, ...props }: ComponentProps<'caption'>) {
  return <caption className={clsx('ui-table-caption', className)} {...props} />;
}
