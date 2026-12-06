import { useEffect, useRef, useState, type ReactNode } from "react";
import { formatValue, shortDate } from "../format";
import { extent, linePath, linearScale, ticks } from "./scale";

const PAD = { top: 10, right: 10, bottom: 24, left: 52 };

function useWidth<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const observer = new ResizeObserver(([entry]) => setWidth(entry?.contentRect.width ?? 0));
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  return [ref, width] as const;
}

interface FrameProps {
  title: string;
  height: number;
  labels: string[];
  /** Screen-reader table rows: one array of cells per label. */
  rows: string[][];
  columns: string[];
  tooltip: (i: number) => ReactNode;
  children: (size: { width: number; x: (i: number) => number; band: number; hover: number | null }) => ReactNode;
}

/** Shared responsive frame: axes are drawn by children; hover maps the pointer to the nearest day. */
function Frame({ title, height, labels, rows, columns, tooltip, children }: FrameProps) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const [hover, setHover] = useState<number | null>(null);
  const inner = Math.max(width - PAD.left - PAD.right, 1);
  const band = inner / Math.max(labels.length, 1);
  const x = (i: number) => PAD.left + band * (i + 0.5);
  const step = Math.max(1, Math.ceil(labels.length / Math.max(Math.floor(inner / 56), 1)));

  return (
    <div ref={ref} className="relative w-full">
      {width > 0 && (
        <svg
          width={width}
          height={height}
          role="img"
          aria-label={title}
          onPointerMove={(e) => {
            const i = Math.floor((e.clientX - e.currentTarget.getBoundingClientRect().left - PAD.left) / band);
            setHover(i >= 0 && i < labels.length ? i : null);
          }}
          onPointerLeave={() => setHover(null)}
        >
          {children({ width, x, band, hover })}
          <g className="text-kumo-inactive" fill="currentColor" fontSize={10}>
            {labels.map((l, i) =>
              i % step === 0 ? (
                <text key={l} x={x(i)} y={height - 6} textAnchor="middle">
                  {shortDate(l)}
                </text>
              ) : null,
            )}
          </g>
          {hover !== null && <line x1={x(hover)} x2={x(hover)} y1={PAD.top} y2={height - PAD.bottom} stroke="currentColor" className="text-kumo-line" />}
        </svg>
      )}
      {hover !== null && (
        <div
          className="pointer-events-none absolute top-0 z-10 rounded-lg border border-kumo-line bg-kumo-base px-2 py-1 text-xs text-kumo-default shadow-sm"
          style={{ left: Math.min(Math.max(x(hover) - 60, 0), Math.max(width - 140, 0)) }}
        >
          <div className="font-semibold">{shortDate(labels[hover]!)}</div>
          {tooltip(hover)}
        </div>
      )}
      <table className="sr-only">
        <caption>{title}</caption>
        <thead>
          <tr>
            {columns.map((c) => (
              <th key={c}>{c}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={labels[i] ?? i}>
              {r.map((c, j) => (
                <td key={j}>{c}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function YAxis({ width, height, max, min = 0, unit, y }: { width: number; height: number; max: number; min?: number; unit: string | null; y: (v: number) => number }) {
  const values = min === 0 ? ticks(max) : ticks(max - min).map((t) => t + min);
  return (
    <g className="text-kumo-inactive" fontSize={10}>
      {values.map((t) => (
        <g key={t}>
          <line x1={PAD.left} x2={width - PAD.right} y1={y(t)} y2={y(t)} stroke="currentColor" strokeOpacity={0.15} />
          <text x={PAD.left - 6} y={y(t) + 3} textAnchor="end" fill="currentColor">
            {formatValue(t, unit)}
          </text>
        </g>
      ))}
      <line x1={PAD.left} x2={width - PAD.right} y1={height - PAD.bottom} y2={height - PAD.bottom} stroke="currentColor" strokeOpacity={0.3} />
    </g>
  );
}

export function BarChart({ title, labels, values, unit, color = "#3b82f6", height = 220 }: { title: string; labels: string[]; values: (number | null)[]; unit: string | null; color?: string; height?: number }) {
  const [, max] = extent(values);
  const y = linearScale([0, max], [height - PAD.bottom, PAD.top]);
  return (
    <Frame
      title={title}
      height={height}
      labels={labels}
      columns={["Date", title]}
      rows={labels.map((l, i) => [l, formatValue(values[i], unit)])}
      tooltip={(i) => formatValue(values[i], unit)}
    >
      {({ width, x, band, hover }) => (
        <>
          <YAxis width={width} height={height} max={max} unit={unit} y={y} />
          {values.map((v, i) =>
            v === null ? null : (
              <rect key={labels[i]} x={x(i) - band * 0.35} width={band * 0.7} y={y(v)} height={Math.max(y(0) - y(v), 0)} rx={2} fill={color} opacity={hover === null || hover === i ? 1 : 0.5} />
            ),
          )}
        </>
      )}
    </Frame>
  );
}

export function LineChart({
  title,
  labels,
  values,
  unit,
  range,
  color = "#ef4444",
  height = 220,
}: {
  title: string;
  labels: string[];
  values: (number | null)[];
  unit: string | null;
  range?: { min: number | null; max: number | null }[];
  color?: string;
  height?: number;
}) {
  const [lo, hi] = extent([...values, ...(range?.flatMap((r) => [r.min, r.max]) ?? [])], { zero: false });
  const y = linearScale([lo, hi], [height - PAD.bottom, PAD.top]);
  return (
    <Frame
      title={title}
      height={height}
      labels={labels}
      columns={range ? ["Date", "Average", "Min", "Max"] : ["Date", title]}
      rows={labels.map((l, i) => [l, formatValue(values[i], unit), ...(range ? [formatValue(range[i]?.min, unit), formatValue(range[i]?.max, unit)] : [])])}
      tooltip={(i) => (
        <>
          <div>{formatValue(values[i], unit)}</div>
          {range?.[i]?.min != null && (
            <div className="text-kumo-inactive">
              {formatValue(range[i]!.min, unit)} – {formatValue(range[i]!.max, unit)}
            </div>
          )}
        </>
      )}
    >
      {({ width, x }) => (
        <>
          <YAxis width={width} height={height} max={hi} min={lo} unit={unit} y={y} />
          {range?.map((r, i) =>
            r.min === null || r.max === null ? null : <line key={labels[i]} x1={x(i)} x2={x(i)} y1={y(r.min)} y2={y(r.max)} stroke={color} strokeOpacity={0.3} strokeWidth={6} strokeLinecap="round" />,
          )}
          <path d={linePath(values, x, y)} fill="none" stroke={color} strokeWidth={2} />
          {values.map((v, i) => (v === null ? null : <circle key={labels[i]} cx={x(i)} cy={y(v)} r={3} fill={color} />))}
        </>
      )}
    </Frame>
  );
}

export interface StackSeries {
  key: string;
  label: string;
  color: string;
  values: number[];
}

export function StackedBarChart({ title, labels, series, unit, height = 220 }: { title: string; labels: string[]; series: StackSeries[]; unit: string | null; height?: number }) {
  const totals = labels.map((_, i) => series.reduce((n, s) => n + (s.values[i] ?? 0), 0));
  const [, max] = extent(totals);
  const y = linearScale([0, max], [height - PAD.bottom, PAD.top]);
  return (
    <div>
      <Frame
        title={title}
        height={height}
        labels={labels}
        columns={["Date", ...series.map((s) => s.label)]}
        rows={labels.map((l, i) => [l, ...series.map((s) => formatValue(s.values[i] ?? 0, unit))])}
        tooltip={(i) =>
          series
            .filter((s) => (s.values[i] ?? 0) > 0)
            .map((s) => (
              <div key={s.key}>
                <span style={{ color: s.color }}>■</span> {s.label}: {formatValue(s.values[i] ?? 0, unit)}
              </div>
            ))
        }
      >
        {({ width, x, band }) => (
          <>
            <YAxis width={width} height={height} max={max} unit={unit} y={y} />
            {labels.map((l, i) => {
              let base = 0;
              return series.map((s) => {
                const v = s.values[i] ?? 0;
                if (v <= 0) return null;
                const top = base + v;
                const rect = <rect key={`${l}-${s.key}`} x={x(i) - band * 0.35} width={band * 0.7} y={y(top)} height={y(base) - y(top)} fill={s.color} />;
                base = top;
                return rect;
              });
            })}
          </>
        )}
      </Frame>
      <div className="mt-2 flex flex-wrap gap-3 text-xs text-kumo-inactive">
        {series.map((s) => (
          <span key={s.key} className="flex items-center gap-1">
            <span className="inline-block h-2 w-2 rounded-sm" style={{ background: s.color }} />
            {s.label}
          </span>
        ))}
      </div>
    </div>
  );
}

export function Sparkline({ values, color = "#3b82f6", label }: { values: (number | null)[]; color?: string; label: string }) {
  const width = 120;
  const height = 32;
  const [lo, hi] = extent(values, { zero: false });
  const y = linearScale([lo, hi], [height - 3, 3]);
  const x = (i: number) => (values.length <= 1 ? width / 2 : (i / (values.length - 1)) * width);
  return (
    <svg width={width} height={height} role="img" aria-label={label}>
      <path d={linePath(values, x, y)} fill="none" stroke={color} strokeWidth={1.5} />
      {values.map((v, i) => (v === null ? null : <circle key={i} cx={x(i)} cy={y(v)} r={1.5} fill={color} />))}
    </svg>
  );
}

export function ScatterPlot({
  title,
  points,
  xLabel,
  yLabel,
  xUnit,
  yUnit,
  height = 220,
}: {
  title: string;
  points: { date: string; x: number; y: number }[];
  xLabel: string;
  yLabel: string;
  xUnit: string | null;
  yUnit: string | null;
  height?: number;
}) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const [hover, setHover] = useState<number | null>(null);
  const [x0, x1] = extent(points.map((p) => p.x), { zero: false });
  const [y0, y1] = extent(points.map((p) => p.y), { zero: false });
  const x = linearScale([x0, x1], [PAD.left, width - PAD.right]);
  const y = linearScale([y0, y1], [height - PAD.bottom, PAD.top]);
  const hovered = hover === null ? null : points[hover];
  return (
    <div ref={ref} className="relative w-full">
      {width > 0 && (
        <svg width={width} height={height} role="img" aria-label={title}>
          <YAxis width={width} height={height} max={y1} min={y0} unit={yUnit} y={y} />
          <g className="text-kumo-inactive" fontSize={10} fill="currentColor">
            {ticks(x1 - x0).map((t) => (
              <text key={t} x={x(t + x0)} y={height - 6} textAnchor="middle">
                {formatValue(t + x0, xUnit)}
              </text>
            ))}
          </g>
          {points.map((p, i) => (
            <circle key={p.date} cx={x(p.x)} cy={y(p.y)} r={hover === i ? 6 : 4} fill="#8b5cf6" fillOpacity={0.7} onPointerEnter={() => setHover(i)} onPointerLeave={() => setHover(null)} />
          ))}
        </svg>
      )}
      {hovered && (
        <div className="pointer-events-none absolute top-0 right-0 rounded-lg border border-kumo-line bg-kumo-base px-2 py-1 text-xs text-kumo-default shadow-sm">
          <div className="font-semibold">{shortDate(hovered.date)}</div>
          <div>
            {xLabel}: {formatValue(hovered.x, xUnit)}
          </div>
          <div>
            {yLabel}: {formatValue(hovered.y, yUnit)}
          </div>
        </div>
      )}
      <table className="sr-only">
        <caption>{title}</caption>
        <thead>
          <tr>
            <th>Date</th>
            <th>{xLabel}</th>
            <th>{yLabel}</th>
          </tr>
        </thead>
        <tbody>
          {points.map((p) => (
            <tr key={p.date}>
              <td>{p.date}</td>
              <td>{formatValue(p.x, xUnit)}</td>
              <td>{formatValue(p.y, yUnit)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
