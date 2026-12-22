import type { Post } from '../components';

export type OverviewData = {
  days: number;
  from?: string | null;
  to?: string | null;
  kpis: { current: Record<string, number>; previous: Record<string, number> };
  series: Array<{ d: string; competitor_id: number; e: number; n: number }>;
  sov: Array<{ competitor_id: number; platform: string; e: number }>;
  heatmap: Array<{ dow: number; hour: number; n: number }>;
  topics: Array<{ topic: string; n: number }>;
  formats: Array<{ format: string; n: number; avg_eng: number }>;
  products: Array<{ competitor_id: number; name: string; posts: number; eng: number; ads: number; first_seen: string; is_new: number }>;
  creators: { new_count: number; top: Array<{ handle: string; competitor_id: number; posts: number; eng: number; paid: number }> };
  voice: { kinds: Array<{ kind: string; n: number }>; top: Array<{ kind: string; text: string; n: number }> };
  promos: Array<{ competitor_id: number; kind: 'live' | 'post' | 'ad'; title: string; detail: string | null; at: string | null }>;
  top_posts: Post[];
  alerts: Array<{ id: number; severity: string; title: string; created_at: string; read: number; competitor_name: string | null }>;
};
