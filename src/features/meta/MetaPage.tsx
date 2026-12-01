/**
 * Dashboard → Meta Ads: Facebook and Instagram at a glance – spend, purchases, revenue and ROAS
 * for a period, per campaign, with each campaign's ad sets one click away. Read through the
 * workspace's Meta Ads connection (src/meta/api.ts). Changes (pause, activate, budget) go through
 * the assistant, with an approval card – this page only shows.
 */
import { motion } from 'motion/react';
import { Fragment, useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ChevronRight, Info, Loader2, Plug, RefreshCw } from '@/components/icons';
import { pageTransition } from '@/components/motion';
import { Button } from '@/components/ui/button';
import { Segmented } from '@/components/ui/controls';
import { derived, metaObjects, metaStatus, type MetaMetrics, type MetaObject } from '@/meta/api';
import { DATE_PRESET_LABELS, fmtMoney, fmtNumber, presetRange, type DatePreset } from '@/lib/format';
import { cn, errorMessage } from '@/lib/utils';
import { useUi } from '@/stores/ui';

type Preset = Extract<DatePreset, 'last7' | 'last30' | 'thisMonth' | 'lastMonth' | 'last90'>;
const PRESETS: Preset[] = ['last7', 'last30', 'thisMonth', 'lastMonth', 'last90'];

const sum = (list: MetaMetrics[]): MetaMetrics =>
  list.reduce((a, m) => ({ spend: a.spend + m.spend, impressions: a.impressions + m.impressions, clicks: a.clicks + m.clicks, reach: a.reach + m.reach, purchases: a.purchases + m.purchases, revenue: a.revenue + m.revenue, linkClicks: a.linkClicks + m.linkClicks }), {
    spend: 0,
    impressions: 0,
    clicks: 0,
    reach: 0,
    purchases: 0,
    revenue: 0,
    linkClicks: 0,
  });

const roasText = (v: number | null) => (v === null ? '–' : `${v.toFixed(2).replace('.', ',')}x`);
const pctText = (v: number | null) => (v === null ? '–' : `${(v * 100).toFixed(2).replace('.', ',')} %`);

function StatusDot({ status }: { status: string }) {
  const active = status === 'ACTIVE';
  return (
    <span className={cn('inline-flex items-center gap-1.5 text-[12px]', active ? 'text-positive' : 'text-muted')}>
      <span className={cn('size-1.5 rounded-full', active ? 'bg-positive' : 'bg-subtle')} />
      {metaStatus(status)}
    </span>
  );
}

function Kpi({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="rounded-2xl border border-line bg-white p-4">
      <div className="text-[12.5px] font-medium text-muted">{label}</div>
      <div className="mt-1.5 text-[24px] font-semibold tracking-[-0.02em] text-ink">{value}</div>
      {sub && <div className="mt-0.5 text-[12px] text-subtle">{sub}</div>}
    </div>
  );
}

function Row({ o, currency, depth, open, onToggle }: { o: MetaObject; currency: string; depth: number; open?: boolean; onToggle?: () => void }) {
  const d = derived(o.metrics);
  const budget = o.dailyBudget !== null ? `${fmtMoney(o.dailyBudget, currency, 0)}/dag` : o.lifetimeBudget !== null ? `${fmtMoney(o.lifetimeBudget, currency, 0)} i alt` : depth ? '–' : 'På annoncesæt';
  return (
    <tr className={cn('border-t border-line', onToggle && 'cursor-pointer hover:bg-line-2/60', depth && 'bg-surface/60')} onClick={onToggle}>
      <td className="py-2.5 pl-4 pr-3">
        <div className="flex items-center gap-2" style={{ paddingLeft: depth * 22 }}>
          {onToggle ? <ChevronRight className={cn('size-3.5 shrink-0 text-subtle transition-transform', open && 'rotate-90')} /> : <span className="w-3.5" />}
          <div className="min-w-0">
            <div className="truncate text-[13.5px] font-medium text-ink">{o.name}</div>
            <StatusDot status={o.effectiveStatus} />
          </div>
        </div>
      </td>
      <td className="px-3 text-right text-[13px] text-ink-2">{budget}</td>
      <td className="px-3 text-right text-[13px] tabular-nums text-ink">{fmtMoney(o.metrics.spend, currency, 0)}</td>
      <td className="px-3 text-right text-[13px] tabular-nums text-ink-2">{fmtNumber(o.metrics.purchases)}</td>
      <td className="px-3 text-right text-[13px] tabular-nums text-ink-2">{fmtMoney(o.metrics.revenue, currency, 0)}</td>
      <td className={cn('px-3 text-right text-[13px] font-medium tabular-nums', d.roas === null ? 'text-subtle' : d.roas >= 3 ? 'text-positive' : d.roas < 1 ? 'text-negative' : 'text-ink')}>{roasText(d.roas)}</td>
      <td className="px-3 text-right text-[13px] tabular-nums text-ink-2">{d.cpa === null ? '–' : fmtMoney(d.cpa, currency, 0)}</td>
      <td className="py-2.5 pl-3 pr-4 text-right text-[13px] tabular-nums text-ink-2">{pctText(d.ctr)}</td>
    </tr>
  );
}

function AdSets({ campaignId, range, currency }: { campaignId: string; range: { from: string; to: string }; currency: string }) {
  const q = useQuery({ queryKey: ['meta', 'adsets', campaignId, range.from, range.to], queryFn: () => metaObjects('adset', range, { campaignId }), staleTime: 5 * 60_000 });
  if (q.isLoading)
    return (
      <tr className="border-t border-line bg-surface/60">
        <td colSpan={8} className="py-3 pl-12 text-[12.5px] text-muted">
          <Loader2 className="mr-1.5 inline size-3.5 animate-spin" /> Henter annoncesæt …
        </td>
      </tr>
    );
  if (q.error)
    return (
      <tr className="border-t border-line bg-surface/60">
        <td colSpan={8} className="py-3 pl-12 text-[12.5px] text-negative">{errorMessage(q.error)}</td>
      </tr>
    );
  const list = [...(q.data?.objects ?? [])].sort((a, b) => b.metrics.spend - a.metrics.spend);
  if (!list.length)
    return (
      <tr className="border-t border-line bg-surface/60">
        <td colSpan={8} className="py-3 pl-12 text-[12.5px] text-muted">Ingen annoncesæt.</td>
      </tr>
    );
  return (
    <>
      {list.map((o) => (
        <Row key={o.id} o={o} currency={currency} depth={1} />
      ))}
    </>
  );
}

export function MetaPage() {
  const [preset, setPreset] = useState<Preset>('last30');
  const range = useMemo(() => presetRange(preset), [preset]);
  const [open, setOpen] = useState<Set<string>>(new Set());
  const [refresh, setRefresh] = useState(0);
  const q = useQuery({
    queryKey: ['meta', 'campaigns', range.from, range.to, refresh],
    queryFn: () => metaObjects('campaign', range, {}, refresh > 0),
    staleTime: 5 * 60_000,
    retry: false,
  });
  const go = useUi((s) => s.go);
  const currency = q.data?.account.currency ?? 'DKK';
  const campaigns = useMemo(() => [...(q.data?.objects ?? [])].sort((a, b) => Number(b.effectiveStatus === 'ACTIVE') - Number(a.effectiveStatus === 'ACTIVE') || b.metrics.spend - a.metrics.spend), [q.data]);
  const total = sum(campaigns.map((c) => c.metrics));
  const t = derived(total);
  const notConnected = q.error && /ikke forbundet|arkiveret/i.test(errorMessage(q.error));

  return (
    <motion.div {...pageTransition} className="flex min-w-0 flex-1 flex-col overflow-y-auto">
      <div className="mx-auto w-full max-w-[1400px] px-8 pb-28 pt-7">
        <header>
          <h1 className="text-[28px] font-semibold tracking-[-0.03em] text-ink">Meta Ads</h1>
          <p className="mt-1 max-w-[860px] text-[14px] text-muted">
            Facebook og Instagram: forbrug, køb og ROAS pr. kampagne{q.data ? ` – ${q.data.account.name}` : ''}. Klik på en kampagne for dens annoncesæt. Pause, aktivering og budget ændres via chatten, hvor du godkender hver ændring.
          </p>
          <div className="mt-4 flex flex-wrap items-center gap-3">
            <Segmented size="sm" layoutId="meta-period" value={preset} onChange={setPreset} options={PRESETS.map((p) => ({ value: p, label: DATE_PRESET_LABELS[p] }))} />
            <Button variant="secondary" size="sm" className="ml-auto" onClick={() => setRefresh((n) => n + 1)} disabled={q.isFetching}>
              <RefreshCw className={cn(q.isFetching && 'animate-spin')} /> Opdatér
            </Button>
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
        ) : (
          <>
            <section className="mt-6 grid grid-cols-2 gap-3 lg:grid-cols-5">
              <Kpi label="Forbrug" value={q.data ? fmtMoney(total.spend, currency, 0) : '…'} sub={`${fmtNumber(total.impressions)} visninger`} />
              <Kpi label="Køb" value={q.data ? fmtNumber(total.purchases) : '…'} sub={t.cpa === null ? undefined : `${fmtMoney(t.cpa, currency, 0)} pr. køb`} />
              <Kpi label="Konv.værdi" value={q.data ? fmtMoney(total.revenue, currency, 0) : '…'} />
              <Kpi label="ROAS" value={q.data ? roasText(t.roas) : '…'} />
              <Kpi label="Klik" value={q.data ? fmtNumber(total.clicks) : '…'} sub={t.ctr === null ? undefined : `CTR ${pctText(t.ctr)} · CPC ${t.cpc === null ? '–' : fmtMoney(t.cpc, currency, 2)}`} />
            </section>

            <div className="mt-5 overflow-hidden rounded-2xl border border-line bg-white">
              <table className="w-full">
                <thead>
                  <tr className="text-left text-[12px] font-medium text-muted">
                    <th className="py-2.5 pl-4 pr-3 font-medium">Kampagne</th>
                    <th className="px-3 text-right font-medium">Budget</th>
                    <th className="px-3 text-right font-medium">Forbrug</th>
                    <th className="px-3 text-right font-medium">Køb</th>
                    <th className="px-3 text-right font-medium">Konv.værdi</th>
                    <th className="px-3 text-right font-medium">ROAS</th>
                    <th className="px-3 text-right font-medium">Pr. køb</th>
                    <th className="py-2.5 pl-3 pr-4 text-right font-medium">CTR</th>
                  </tr>
                </thead>
                <tbody>
                  {q.isLoading && (
                    <tr className="border-t border-line">
                      <td colSpan={8} className="py-6 text-center text-[13px] text-muted">
                        <Loader2 className="mr-1.5 inline size-4 animate-spin" /> Henter fra Meta …
                      </td>
                    </tr>
                  )}
                  {!q.isLoading && !campaigns.length && (
                    <tr className="border-t border-line">
                      <td colSpan={8} className="py-6 text-center text-[13px] text-muted">Ingen kampagner i annoncekontoen.</td>
                    </tr>
                  )}
                  {campaigns.map((c) => (
                    <Fragment key={c.id}>
                      <Row
                        o={c}
                        currency={currency}
                        depth={0}
                        open={open.has(c.id)}
                        onToggle={() =>
                          setOpen((s) => {
                            const n = new Set(s);
                            if (n.has(c.id)) n.delete(c.id);
                            else n.add(c.id);
                            return n;
                          })
                        }
                      />
                      {open.has(c.id) && <AdSets campaignId={c.id} range={range} currency={currency} />}
                    </Fragment>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="mt-3 flex items-start gap-2 text-[12.5px] text-muted">
              <Info className="mt-0.5 size-3.5 shrink-0" /> Køb og konverteringsværdi er Metas egne tal (pixel/Conversions API og Metas attribueringsindstilling) – ikke webshoppens ordrer, og ikke direkte sammenlignelige med Microsofts konverteringer. Periode: {range.from} – {range.to}.
            </p>
          </>
        )}
      </div>
    </motion.div>
  );
}
