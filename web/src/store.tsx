import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { api } from './api';
import type { Competitor, Platform } from './lib';

type Meta = {
  platforms: Record<string, Platform>;
  collectors: Record<string, { label: string; auto: boolean; note: string }>;
  palette: string[];
  competitors: Competitor[];
  reloadCompetitors: () => void;
  unread: number;
  reloadAlerts: () => void;
  compById: (id: number) => Competitor | undefined;
};

const MetaCtx = createContext<Meta | null>(null);

export function MetaProvider({ children }: { children: ReactNode }) {
  const [meta, setMeta] = useState<Pick<Meta, 'platforms' | 'collectors' | 'palette'>>({ platforms: {}, collectors: {}, palette: [] });
  const [competitors, setCompetitors] = useState<Competitor[]>([]);
  const [unread, setUnread] = useState(0);
  const reloadCompetitors = useCallback(() => void api<Competitor[]>('/competitors').then(setCompetitors), []);
  const reloadAlerts = useCallback(() => void api<{ unread: number }>('/alerts?unread=1').then((r) => setUnread(r.unread)), []);
  useEffect(() => {
    api('/meta').then(setMeta);
    reloadCompetitors();
    reloadAlerts();
    const t = setInterval(reloadAlerts, 60_000);
    return () => clearInterval(t);
  }, [reloadCompetitors, reloadAlerts]);
  const value = useMemo<Meta>(
    () => ({ ...meta, competitors, reloadCompetitors, unread, reloadAlerts, compById: (id) => competitors.find((c) => c.id === id) }),
    [meta, competitors, reloadCompetitors, unread, reloadAlerts],
  );
  return <MetaCtx.Provider value={value}>{children}</MetaCtx.Provider>;
}
export const useMeta = () => useContext(MetaCtx)!;

/** days: N ngày gần nhất. from/to (YYYY-MM-DD): khoảng ngày tuỳ chỉnh, có thì dùng thay cho days. */
type Filters = { comps: number[]; plats: string[]; days: number; from?: string | null; to?: string | null };
type FiltersCtxT = Filters & { set: (patch: Partial<Filters>) => void; query: Record<string, unknown> };
const FiltersCtx = createContext<FiltersCtxT | null>(null);

function load(): Filters {
  try {
    const v = JSON.parse(localStorage.getItem('radar.filters') ?? '');
    if (v && Array.isArray(v.comps)) return v;
  } catch {
    /* bỏ qua */
  }
  return { comps: [], plats: [], days: 30 };
}

export function FiltersProvider({ children }: { children: ReactNode }) {
  const [f, setF] = useState<Filters>(load);
  const set = useCallback((patch: Partial<Filters>) => {
    setF((cur) => {
      const next = { ...cur, ...patch };
      try {
        localStorage.setItem('radar.filters', JSON.stringify(next));
      } catch {
        /* bỏ qua */
      }
      return next;
    });
  }, []);
  const value = useMemo(() => ({
    ...f, set,
    query: f.from && f.to ? { competitor: f.comps, platform: f.plats, from: f.from, to: f.to } : { competitor: f.comps, platform: f.plats, days: f.days },
  }), [f, set]);
  return <FiltersCtx.Provider value={value}>{children}</FiltersCtx.Provider>;
}
export const useFilters = () => useContext(FiltersCtx)!;
