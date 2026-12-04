/**
 * Dashboard → Meta Ads: Facebook and Instagram, read like a specialist would.
 * - Overblik: the period against the one before, per day, health score and the three things to
 *   do first, the funnel and the 70/20/10 budget.
 * - Kampagner: campaigns → ad sets (funnel stage, learning phase) → ads.
 * - Annoncer: every ad as a card with its image, and a preview in the feed and in Stories/Reels
 *   (with Instagram's zones) next to Meta's own preview.
 * - Sundhedstjek: every check against the team's playbook (src/meta/knowledge.ts), with evidence.
 * One snapshot of the account per period (src/meta/api.ts → the Worker), analysed in
 * src/meta/analysis.ts – the same the assistant's Meta tools use. Changes go through the assistant
 * (approval card); this page only shows.
 */
import { motion } from 'motion/react';
import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Info, Loader2, Plug, RefreshCw } from '@/components/icons';
import { pageTransition } from '@/components/motion';
import { Button } from '@/components/ui/button';
import { Segmented } from '@/components/ui/controls';
import { adViews, audit } from '@/meta/analysis';
import { metaSnapshot } from '@/meta/api';
import { DATE_PRESET_LABELS, fmtRelative, presetRange, type DatePreset } from '@/lib/format';
import { cn, errorMessage } from '@/lib/utils';
import { useUi } from '@/stores/ui';
import { MetaAds } from './MetaAds';
import { MetaCampaigns } from './MetaCampaigns';
import { MetaHealth } from './MetaHealth';
import { MetaOverview } from './MetaOverview';

type Preset = Extract<DatePreset, 'last7' | 'last14' | 'last30' | 'thisMonth' | 'lastMonth' | 'last90'>;
const PRESETS: Preset[] = ['last7', 'last14', 'last30', 'thisMonth', 'lastMonth', 'last90'];
type Tab = 'overview' | 'campaigns' | 'ads' | 'health';

export function MetaPage() {
  const [preset, setPreset] = useState<Preset>('last30');
  const [tab, setTab] = useState<Tab>('overview');
  const range = useMemo(() => presetRange(preset), [preset]);
  const [refresh, setRefresh] = useState(0);
  const q = useQuery({
    queryKey: ['meta', 'snapshot', range.from, range.to, refresh],
    queryFn: () => metaSnapshot(range, refresh > 0),
    staleTime: 5 * 60_000,
    retry: false,
  });
  const go = useUi((s) => s.go);
  const s = q.data?.snapshot;
  const views = useMemo(() => (s ? adViews(s) : []), [s]);
  const a = useMemo(() => (s ? audit(s) : null), [s]);
  const notConnected = q.error && /ikke forbundet|arkiveret/i.test(errorMessage(q.error));
  const attention = a ? a.checks.filter((c) => c.status === 'fail').length : 0;

  return (
    <motion.div {...pageTransition} className="flex min-w-0 flex-1 flex-col overflow-y-auto">
      <div className="mx-auto w-full max-w-[1400px] px-8 pb-28 pt-7">
        <header>
          <h1 className="text-[28px] font-semibold tracking-[-0.03em] text-ink">Meta Ads</h1>
          <p className="mt-1 max-w-[860px] text-[14px] text-muted">
            Facebook og Instagram{s ? ` – ${s.account.name}` : ''}: resultater, tragt, annoncer med forhåndsvisning og et sundhedstjek mod teamets playbook. Pause, aktivering og budget ændres via chatten, hvor du godkender hver ændring.
          </p>
          <div className="mt-4 flex flex-wrap items-center gap-3">
            <Segmented
              size="sm"
              layoutId="meta-tab"
              value={tab}
              onChange={setTab}
              options={[
                { value: 'overview', label: 'Overblik' },
                { value: 'campaigns', label: 'Kampagner' },
                { value: 'ads', label: 'Annoncer' },
                { value: 'health', label: attention ? `Sundhedstjek (${attention})` : 'Sundhedstjek' },
              ]}
            />
            <Segmented size="sm" layoutId="meta-period" value={preset} onChange={setPreset} options={PRESETS.map((p) => ({ value: p, label: DATE_PRESET_LABELS[p] }))} />
            <div className="ml-auto flex items-center gap-2">
              {q.data && <span className="text-[12px] text-subtle">Hentet {fmtRelative(q.data.fetchedAt)}</span>}
              <Button variant="secondary" size="sm" onClick={() => setRefresh((n) => n + 1)} disabled={q.isFetching}>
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
        ) : !s || !a ? (
          <div className="mt-16 text-center text-[13px] text-muted">
            <Loader2 className="mr-1.5 inline size-4 animate-spin" /> Henter kampagner, annoncer og målgrupper fra Meta …
          </div>
        ) : (
          <>
            {tab === 'overview' && <MetaOverview s={s} a={a} />}
            {tab === 'campaigns' && <MetaCampaigns s={s} views={views} />}
            {tab === 'ads' && <MetaAds views={views} page={s.account.name} currency={s.account.currency} />}
            {tab === 'health' && <MetaHealth a={a} />}
            <p className="mt-4 flex items-start gap-2 text-[12.5px] text-muted">
              <Info className="mt-0.5 size-3.5 shrink-0" />
              <span>
                Køb og konverteringsværdi er Metas egne tal (pixel/Conversions API og Metas attribuering) – ikke webshoppens ordrer. Periode {s.range.from} – {s.range.to}, sammenlignet med {s.previous.from} – {s.previous.to}.
                {s.notes.length ? ` ${s.notes.join(' ')}` : ''}
              </span>
            </p>
          </>
        )}
      </div>
    </motion.div>
  );
}
