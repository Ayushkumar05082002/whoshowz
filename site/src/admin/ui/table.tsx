/**
 * DataTable: typed columns, sortable headers (aria-sort, on the loaded rows), sticky header,
 * optional row selection with bulk actions, keyset "load more", skeleton / empty / error states,
 * column visibility and CSV export of what's loaded.
 */
import type { ComponentChildren } from 'preact';
import { useMemo, useState } from 'preact/hooks';
import { download } from '../format.ts';
import { Button, EmptyState, ErrorState } from './core.tsx';
import { Icon } from './icons.tsx';

const BOM = String.fromCharCode(0xfeff);

export interface Column<T> {
  key: string;
  label: string;
  render: (row: T) => ComponentChildren;
  /** Enables sorting (on the rows already loaded). */
  sort?: (row: T) => string | number | null;
  /** The cell as text, for CSV export (defaults to sort value). */
  csv?: (row: T) => string | number | null;
  align?: 'left' | 'right' | 'center';
  width?: string;
  /** Hidden by default (the column picker can show it). */
  hidden?: boolean;
  /** Can't be hidden. */
  fixed?: boolean;
}

export interface TableProps<T> {
  label: string;
  columns: Column<T>[];
  rows: T[] | undefined;
  rowKey: (row: T) => string;
  loading?: boolean;
  refreshing?: boolean;
  error?: unknown;
  onRetry?: () => void;
  onRowClick?: (row: T) => void;
  rowHref?: (row: T) => string;
  empty?: ComponentChildren;
  selectable?: boolean;
  bulk?: (selected: T[], clear: () => void) => ComponentChildren;
  hasMore?: boolean;
  loadingMore?: boolean;
  onLoadMore?: () => void;
  csvName?: string;
  toolbar?: ComponentChildren;
  rowClass?: (row: T) => string | undefined;
}

export function DataTable<T>(p: TableProps<T>) {
  const [sort, setSort] = useState<{ key: string; dir: 1 | -1 } | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [hidden, setHidden] = useState<Set<string>>(() => new Set(p.columns.filter((c) => c.hidden).map((c) => c.key)));
  const [picker, setPicker] = useState(false);
  const cols = p.columns.filter((c) => !hidden.has(c.key));

  const rows = useMemo(() => {
    if (!p.rows || !sort) return p.rows;
    const col = p.columns.find((c) => c.key === sort.key);
    if (!col?.sort) return p.rows;
    const get = col.sort;
    return [...p.rows].sort((a, b) => {
      const x = get(a);
      const y = get(b);
      if (x === y) return 0;
      if (x === null) return 1;
      if (y === null) return -1;
      return (x < y ? -1 : 1) * sort.dir;
    });
  }, [p.rows, sort, p.columns]);

  const selRows = (rows ?? []).filter((r) => selected.has(p.rowKey(r)));
  const allOn = Boolean(rows?.length) && selRows.length === rows!.length;
  const clear = () => setSelected(new Set());

  const exportCsv = () => {
    if (!rows) return;
    const esc = (v: unknown) => {
      let s = v === null || v === undefined ? '' : String(v);
      if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
      return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    const exportCols = cols.filter((c) => c.csv || c.sort);
    const lines = [exportCols.map((c) => esc(c.label)).join(','), ...rows.map((r) => exportCols.map((c) => esc((c.csv ?? c.sort)!(r))).join(','))];
    download(p.csvName ?? 'export.csv', `${BOM}${lines.join('\r\n')}\r\n`);
  };

  return (
    <div class={`dt-card${p.refreshing ? ' is-refreshing' : ''}`}>
      {p.toolbar || p.csvName || p.columns.some((c) => !c.fixed) ? (
        <div class="dt-toolbar">
          <div class="dt-toolbar-main">{selRows.length && p.bulk ? <div class="dt-bulk">{selRows.length} selected {p.bulk(selRows, clear)}</div> : p.toolbar}</div>
          <div class="dt-toolbar-side">
            {p.csvName ? <Button size="sm" variant="ghost" icon="download" onClick={exportCsv} disabled={!rows?.length}>csv</Button> : null}
            <div class="menu-wrap">
              <Button size="sm" variant="ghost" icon="table" aria-expanded={picker} onClick={() => setPicker(!picker)}>columns</Button>
              {picker ? (
                <div class="menu menu-end col-picker" role="group" aria-label="columns">
                  {p.columns.map((c) => (
                    <label key={c.key} class="menu-check">
                      <input
                        type="checkbox"
                        checked={!hidden.has(c.key)}
                        disabled={c.fixed}
                        onChange={() => {
                          const n = new Set(hidden);
                          if (n.has(c.key)) n.delete(c.key);
                          else n.add(c.key);
                          setHidden(n);
                        }}
                      />
                      {c.label}
                    </label>
                  ))}
                </div>
              ) : null}
            </div>
          </div>
        </div>
      ) : null}
      <div class="dt-scroll">
        <table class="dt" aria-label={p.label} aria-busy={p.loading || p.refreshing || undefined}>
          <thead>
            <tr>
              {p.selectable ? (
                <th class="dt-check" scope="col">
                  <input
                    type="checkbox"
                    aria-label="select all"
                    checked={allOn}
                    onChange={() => setSelected(allOn ? new Set() : new Set((rows ?? []).map(p.rowKey)))}
                  />
                </th>
              ) : null}
              {cols.map((c) => {
                const active = sort?.key === c.key;
                return (
                  <th
                    key={c.key}
                    scope="col"
                    style={c.width ? { width: c.width } : undefined}
                    class={c.align ? `is-${c.align}` : undefined}
                    aria-sort={active ? (sort!.dir === 1 ? 'ascending' : 'descending') : c.sort ? 'none' : undefined}
                  >
                    {c.sort ? (
                      <button
                        type="button"
                        class="dt-sort"
                        onClick={() => setSort(active ? (sort!.dir === 1 ? { key: c.key, dir: -1 } : null) : { key: c.key, dir: 1 })}
                      >
                        {c.label}
                        <Icon name="chevronDown" size={13} class={`dt-sort-ic${active ? (sort!.dir === 1 ? ' is-asc' : ' is-desc') : ''}`} />
                      </button>
                    ) : (
                      c.label
                    )}
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {p.loading
              ? Array.from({ length: 6 }, (_, i) => (
                  <tr key={i} class="dt-sk">
                    {p.selectable ? <td /> : null}
                    {cols.map((c) => <td key={c.key}><span class="sk-line" style={{ width: `${50 + ((i * 13 + c.key.length * 7) % 45)}%` }} /></td>)}
                  </tr>
                ))
              : (rows ?? []).map((r) => {
                  const k = p.rowKey(r);
                  const link = p.rowHref?.(r);
                  return (
                    <tr
                      key={k}
                      class={`${p.onRowClick || link ? 'is-clickable' : ''} ${p.rowClass?.(r) ?? ''}`}
                      onClick={(e) => {
                        if ((e.target as HTMLElement).closest('a,button,input,select,label')) return;
                        if (link) location.hash = link.replace(/^#/, '');
                        else p.onRowClick?.(r);
                      }}
                    >
                      {p.selectable ? (
                        <td class="dt-check">
                          <input
                            type="checkbox"
                            aria-label="select row"
                            checked={selected.has(k)}
                            onChange={() => {
                              const n = new Set(selected);
                              if (n.has(k)) n.delete(k);
                              else n.add(k);
                              setSelected(n);
                            }}
                          />
                        </td>
                      ) : null}
                      {cols.map((c, ci) => (
                        <td key={c.key} class={c.align ? `is-${c.align}` : undefined}>
                          {ci === 0 && link ? <a class="dt-link" href={link}>{c.render(r)}</a> : c.render(r)}
                        </td>
                      ))}
                    </tr>
                  );
                })}
          </tbody>
        </table>
      </div>
      {p.error && !p.loading ? <ErrorState error={p.error} onRetry={p.onRetry} compact /> : null}
      {!p.loading && !p.error && rows && rows.length === 0 ? (p.empty ?? <EmptyState title="nothing here yet" />) : null}
      {p.hasMore ? (
        <div class="dt-more">
          <Button onClick={p.onLoadMore} busy={p.loadingMore}>load more</Button>
        </div>
      ) : null}
    </div>
  );
}

export function FilterBar({ children, actions }: { children: ComponentChildren; actions?: ComponentChildren }) {
  return (
    <div class="filterbar" role="search">
      <div class="filterbar-main">{children}</div>
      {actions ? <div class="filterbar-actions">{actions}</div> : null}
    </div>
  );
}
