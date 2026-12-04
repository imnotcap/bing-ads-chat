/** The Meta pages' shared period (kept while moving between the submenus) and per-PC preferences. */
import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import type { DatePreset } from '@/lib/format';

export type MetaPreset = Extract<DatePreset, 'last7' | 'last14' | 'last30' | 'thisMonth' | 'lastMonth' | 'last90'>;
export const META_PRESETS: MetaPreset[] = ['last7', 'last14', 'last30', 'thisMonth', 'lastMonth', 'last90'];

interface MetaPrefs {
  preset: MetaPreset;
  /** Bumped by "Opdatér" – the next read skips the Worker's 5-minute copy. */
  refresh: number;
  /** Competitors to look up in Meta's ad library (names or page ids). */
  competitors: string[];
  /** The season the plan is for. */
  season: { name: string; start: string; end: string };
  excludeRetargeting: boolean;
  setPreset: (p: MetaPreset) => void;
  bump: () => void;
  setCompetitors: (c: string[]) => void;
  setSeason: (s: Partial<MetaPrefs['season']>) => void;
  setExcludeRetargeting: (v: boolean) => void;
}

export const useMetaPrefs = create<MetaPrefs>()(
  persist(
    (set) => ({
      preset: 'last30',
      refresh: 0,
      competitors: [],
      season: { name: 'Black Week', start: '', end: '' },
      excludeRetargeting: false,
      setPreset: (preset) => set({ preset }),
      bump: () => set((s) => ({ refresh: s.refresh + 1 })),
      setCompetitors: (competitors) => set({ competitors }),
      setSeason: (season) => set((s) => ({ season: { ...s.season, ...season } })),
      setExcludeRetargeting: (excludeRetargeting) => set({ excludeRetargeting }),
    }),
    { name: 'bac.meta', partialize: (s) => ({ preset: s.preset, competitors: s.competitors, season: s.season, excludeRetargeting: s.excludeRetargeting }) },
  ),
);
