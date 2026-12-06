import type { ReactNode } from "react";
import { addDays, istDate } from "../core/days";

export const RANGES = [7, 30, 90] as const;
export type RangeDays = (typeof RANGES)[number];

/** Inclusive IST date range ending today. */
export function rangeQuery(days: number, now = Date.now()): string {
  const to = istDate(now);
  return `from=${addDays(to, -(days - 1))}&to=${to}`;
}

export function Card({ title, action, children, className = "" }: { title?: ReactNode; action?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={`rounded-xl border border-kumo-line bg-kumo-base p-4 ${className}`}>
      {(title || action) && (
        <div className="mb-3 flex items-center justify-between gap-2">
          {title && <h2 className="text-sm font-semibold text-kumo-default">{title}</h2>}
          {action}
        </div>
      )}
      {children}
    </section>
  );
}

export function Segmented<T extends string | number>({ options, value, onChange, label, format = String }: { options: readonly T[]; value: T; onChange: (v: T) => void; label: string; format?: (v: T) => string }) {
  return (
    <div role="radiogroup" aria-label={label} className="inline-flex flex-wrap rounded-lg border border-kumo-line bg-kumo-elevated p-0.5 text-xs">
      {options.map((o) => (
        <button
          key={String(o)}
          type="button"
          role="radio"
          aria-checked={o === value}
          onClick={() => onChange(o)}
          className={`rounded-md px-2.5 py-1 transition-colors ${o === value ? "bg-kumo-base font-semibold text-kumo-default shadow-sm" : "text-kumo-inactive hover:text-kumo-default"}`}
        >
          {format(o)}
        </button>
      ))}
    </div>
  );
}

export function RangePicker({ value, onChange }: { value: RangeDays; onChange: (v: RangeDays) => void }) {
  return <Segmented label="Date range" options={RANGES} value={value} onChange={onChange} format={(d) => `${d} days`} />;
}

export function Loading() {
  return <div className="h-40 animate-pulse rounded-lg bg-kumo-elevated" aria-label="Loading" />;
}

export function ErrorState({ error, onRetry }: { error: string; onRetry: () => void }) {
  return (
    <div className="flex items-center justify-between gap-3 rounded-lg border border-kumo-line p-3 text-sm text-kumo-default">
      <span>Couldn’t load this data ({error}).</span>
      <button type="button" className="rounded-md border border-kumo-line px-2 py-1 text-xs" onClick={onRetry}>
        Retry
      </button>
    </div>
  );
}

export function EmptyState({ children }: { children: ReactNode }) {
  return <p className="py-8 text-center text-sm text-kumo-inactive">{children}</p>;
}

export function Note({ children }: { children: ReactNode }) {
  return <p className="text-xs text-kumo-inactive">{children}</p>;
}
