/**
 * The frame of every Meta Ads submenu: title, the shared period, "Opdatér", the not-connected
 * state – and the account snapshot with its analysis, read once per period (react-query keeps it
 * while moving between the submenus).
 */
import { motion } from 'motion/react';
import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Info, Loader2, Plug, RefreshCw } from '@/components/icons';
import { pageTransition } from '@/components/motion';
import { Button } from '@/components/ui/button';
import { Segmented } from '@/components/ui/controls';
import { adViews, audit, type AdView, type Audit } from '@/meta/analysis';
import { metaSnapshot } from '@/meta/api';
import type { MetaSnapshot } from '@/meta/types';
import { DATE_PRESET_LABELS, fmtRelative, presetRange, type DateRange } from '@/lib/format';
import { cn, errorMessage } from '@/lib/utils';
import { useUi } from '@/stores/ui';
import { META_PRESETS, useMetaPrefs } from './period';

export interface MetaData {
  s: MetaSnapshot;
  a: Audit;
  views: AdView[];
  range: DateRange;
}

export function useMetaSnapshot() {
  const preset = useMetaPrefs((p) => p.preset);
  const refresh = useMetaPrefs((p) => p.refresh);
  const range = useMemo(() => presetRange(preset), [preset]);
  const q = useQuery({ queryKey: ['meta', 'snapshot', range.from, range.to, refresh], queryFn: () => metaSnapshot(range, refresh > 0), staleTime: 5 * 60_000, retry: false });
  const s = q.data?.snapshot;
  const data = useMemo<MetaData | null>(() => (s ? { s, a: audit(s), views: adViews(s), range } : null), [s, range]);
  return { q, data, range };
}

export function MetaShell({ title, description, children, showPeriod = true }: { title: string; description: string; children: (d: MetaData) => React.ReactNode; showPeriod?: boolean }) {
  const { q, data } = useMetaSnapshot();
  const preset = useMetaPrefs((p) => p.preset);
  const setPreset = useMetaPrefs((p) => p.setPreset);
  const bump = useMetaPrefs((p) => p.bump);
  const go = useUi((s) => s.go);
  const notConnected = q.error && /ikke forbundet|arkiveret/i.test(errorMessage(q.error));
  return (
    <motion.div {...pageTransition} className="flex min-w-0 flex-1 flex-col overflow-y-auto">
      <div className="mx-auto w-full max-w-[1400px] px-8 pb-28 pt-7">
        <header>
          <h1 className="text-[28px] font-semibold tracking-[-0.03em] text-ink">{title}</h1>
          <p className="mt-1 max-w-[880px] text-[14px] text-muted">{description}</p>
          <div className="mt-4 flex flex-wrap items-center gap-3">
            {showPeriod && <Segmented size="sm" layoutId="meta-period" value={preset} onChange={setPreset} options={META_PRESETS.map((p) => ({ value: p, label: DATE_PRESET_LABELS[p] }))} />}
            <div className="ml-auto flex items-center gap-2">
              {q.data && <span className="text-[12px] text-subtle">Hentet {fmtRelative(q.data.fetchedAt)}</span>}
              <Button variant="secondary" size="sm" onClick={bump} disabled={q.isFetching}>
                <RefreshCw className={cn(q.isFetching && 'animate-spin')} /> Opdatér
              </Button>
            </div>
          </div>
        </header>
        {notConnected ? (
          <div className="mt-8 flex flex-col items-center rounded-3xl border border-dashed border-line bg-white px-6 py-14 text-center">
            <Plug className="size-6 text-subtle" />
            <h2 className="mt-3 text-[17px] font-semibold text-ink">Forbind Meta Ads</h2>
            <p className="mt-1.5 max-w-[520px] text-[13.5px] text-muted">
              Opret en systembruger i Meta Business med adgang til annoncekontoen, lav et token med ads_read og ads_management, og indsæt det sammen med annoncekonto-ID'et. Tokenet gemmes kun på jeres Cloudflare – aldrig i appen.
            </p>
            <Button className="mt-5" onClick={() => go('settings', 'connections')}>
              Åbn Forbindelser
            </Button>
          </div>
        ) : q.error ? (
          <div className="mt-6 rounded-2xl border border-negative/30 bg-negative-bg px-4 py-3 text-[13px] text-negative">{errorMessage(q.error)}</div>
        ) : !data ? (
          <div className="mt-16 text-center text-[13px] text-muted">
            <Loader2 className="mr-1.5 inline size-4 animate-spin" /> Henter kampagner, annoncer og målgrupper fra Meta …
          </div>
        ) : (
          <>
            {children(data)}
            <p className="mt-4 flex items-start gap-2 text-[12.5px] text-muted">
              <Info className="mt-0.5 size-3.5 shrink-0" />
              <span>
                Køb og konverteringsværdi er Metas egne tal (pixel/Conversions API og Metas attribuering) – ikke webshoppens ordrer. Periode {data.s.range.from} – {data.s.range.to}, sammenlignet med {data.s.previous.from} – {data.s.previous.to}.
                {data.s.notes.length ? ` ${data.s.notes.join(' ')}` : ''}
              </span>
            </p>
          </>
        )}
      </div>
    </motion.div>
  );
}

/** A section card with a title. */
export function Section({ title, description, children, className, right }: { title: string; description?: string; children: React.ReactNode; className?: string; right?: React.ReactNode }) {
  return (
    <section className={cn('rounded-2xl border border-line bg-white p-4', className)}>
      <div className="flex flex-wrap items-start gap-3">
        <div className="min-w-0 flex-1">
          <h3 className="text-[14px] font-semibold text-ink">{title}</h3>
          {description && <p className="mt-0.5 text-[12.5px] text-muted">{description}</p>}
        </div>
        {right}
      </div>
      <div className="mt-3">{children}</div>
    </section>
  );
}
