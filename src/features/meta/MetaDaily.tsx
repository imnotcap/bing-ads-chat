/**
 * Meta Ads → Dagligt overblik: the account day by day (with or without retargeting), a click on a
 * day shows the ads – and products – that sold; and Meta against Microsoft and the shop's own sales
 * (blended ROAS, and how much the channels together claim of what was actually sold).
 */
import { useQuery } from '@tanstack/react-query';
import { Fragment, useMemo, useState } from 'react';
import { Loader2 } from '@/components/icons';
import { ChartBlock } from '@/components/blocks/ChartBlock';
import { Segmented } from '@/components/ui/controls';
import { metaAdsetDays, metaDay } from '@/meta/api';
import { channelDays, dailyRows, warmAdsetIds } from '@/meta/insights';
import { useAccountTrend } from '@/hooks/useAdsData';
import { fmtDate, fmtMoney, fmtNumber } from '@/lib/format';
import { cn, errorMessage } from '@/lib/utils';
import { inventarland } from '@/workspace/shared';
import { Section, type MetaData } from './MetaShell';
import { useMetaPrefs } from './period';
import { AskButton, pctText, roasText } from './shared';

function DayDetail({ date, currency }: { date: string; currency: string }) {
  const q = useQuery({ queryKey: ['meta', 'day', date], queryFn: () => metaDay(date), staleTime: 10 * 60_000, retry: false });
  if (q.isLoading) return <p className="py-4 text-[13px] text-muted"><Loader2 className="mr-1.5 inline size-4 animate-spin" /> Henter dagen …</p>;
  if (q.error) return <p className="py-4 text-[13px] text-negative">{errorMessage(q.error)}</p>;
  const d = q.data!.day;
  const sold = d.ads.filter((a) => a.spend > 0 || a.purchases > 0);
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <div>
        <div className="text-[12.5px] font-medium text-ink">Annoncer</div>
        <table className="mt-1.5 w-full text-[12.5px]">
          <tbody>
            {sold.slice(0, 15).map((a) => (
              <tr key={a.adId} className="border-t border-line">
                <td className="max-w-[260px] truncate py-1.5 pr-2 text-ink">{a.name}</td>
                <td className="px-2 text-right tabular-nums text-muted">{fmtMoney(a.spend, currency, 0)}</td>
                <td className="px-2 text-right tabular-nums text-ink-2">{fmtNumber(a.purchases)} køb</td>
                <td className="pl-2 text-right tabular-nums font-medium text-ink">{fmtMoney(a.revenue, currency, 0)}</td>
              </tr>
            ))}
            {!sold.length && (
              <tr>
                <td className="py-2 text-muted">Ingen annoncer brugte penge denne dag.</td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      <div>
        <div className="text-[12.5px] font-medium text-ink">Produkter (katalogannoncer)</div>
        {d.products?.length ? (
          <table className="mt-1.5 w-full text-[12.5px]">
            <tbody>
              {d.products
                .filter((p) => p.purchases > 0)
                .slice(0, 15)
                .map((p) => (
                  <tr key={p.product} className="border-t border-line">
                    <td className="max-w-[280px] truncate py-1.5 pr-2 text-ink">{p.product}</td>
                    <td className="px-2 text-right tabular-nums text-ink-2">{fmtNumber(p.purchases)} køb</td>
                    <td className="pl-2 text-right tabular-nums font-medium text-ink">{fmtMoney(p.revenue, currency, 0)}</td>
                  </tr>
                ))}
            </tbody>
          </table>
        ) : (
          <p className="mt-1.5 text-[12.5px] text-muted">Ingen produktopdeling – kun katalogannoncer har den.</p>
        )}
      </div>
    </div>
  );
}

export function MetaDaily({ d }: { d: MetaData }) {
  const cur = d.s.account.currency;
  const exclude = useMetaPrefs((p) => p.excludeRetargeting);
  const setExclude = useMetaPrefs((p) => p.setExcludeRetargeting);
  const [open, setOpen] = useState<string | null>(null);
  const setDays = useQuery({ queryKey: ['meta', 'adset-days', d.range.from, d.range.to], queryFn: () => metaAdsetDays(d.range), staleTime: 5 * 60_000, retry: false });
  const warm = useMemo(() => warmAdsetIds(d.s), [d.s]);
  const rows = useMemo(() => {
    if (setDays.data) return dailyRows(setDays.data.rows, exclude ? warm : new Set());
    return d.s.days.map((x) => ({ date: x.date, spend: x.spend, purchases: x.purchases, revenue: x.revenue, linkClicks: x.clicks, impressions: x.impressions }));
  }, [setDays.data, exclude, warm, d.s.days]);
  const ms = useAccountTrend(d.range);
  const shop = useQuery({
    queryKey: ['inv', 'sales', d.range.from, d.range.to],
    queryFn: () => inventarland<{ series: { date: string; revenue: number }[] }>('sales', { from: d.range.from, to: d.range.to, compare: 'previous' }),
    staleTime: 10 * 60_000,
    retry: false,
  });
  const ch = useMemo(() => channelDays(d.s.days, ms.data?.daily ?? [], shop.data?.series ?? null), [d.s.days, ms.data, shop.data]);
  const total = rows.reduce((t, r) => ({ spend: t.spend + r.spend, purchases: t.purchases + r.purchases, revenue: t.revenue + r.revenue, linkClicks: t.linkClicks + r.linkClicks, impressions: t.impressions + r.impressions }), { spend: 0, purchases: 0, revenue: 0, linkClicks: 0, impressions: 0 });

  return (
    <div className="mt-5 grid gap-5">
      <Section
        title="Dag for dag"
        description={exclude ? 'Uden retargeting og kunder – kun det, der når nye mennesker.' : 'Hele kontoen. Klik på en dag for at se, hvilke annoncer og produkter der solgte.'}
        right={
          <Segmented
            size="sm"
            layoutId="meta-daily-rt"
            value={exclude ? 'ex' : 'all'}
            onChange={(v) => setExclude(v === 'ex')}
            options={[
              { value: 'all', label: 'Alle annoncesæt' },
              { value: 'ex', label: 'Ekskl. retargeting' },
            ]}
          />
        }
      >
        {exclude && setDays.error && <p className="mb-2 text-[12.5px] text-negative">Tal pr. annoncesæt kunne ikke hentes: {errorMessage(setDays.error)}</p>}
        <div className="overflow-hidden rounded-xl border border-line">
          <table className="w-full text-[13px]">
            <thead>
              <tr className="bg-surface text-left text-[12px] text-muted">
                <th className="py-2 pl-3 font-medium">Dag</th>
                <th className="px-3 text-right font-medium">Forbrug</th>
                <th className="px-3 text-right font-medium">Køb</th>
                <th className="px-3 text-right font-medium">Konv.værdi</th>
                <th className="px-3 text-right font-medium">ROAS</th>
                <th className="px-3 text-right font-medium">Pr. køb</th>
                <th className="py-2 pl-3 pr-3 text-right font-medium">Link-CTR</th>
              </tr>
            </thead>
            <tbody>
              {[...rows].reverse().map((r) => (
                <Fragment key={r.date}>
                  <tr className={cn('cursor-pointer border-t border-line hover:bg-line-2/60', open === r.date && 'bg-line-2/60')} onClick={() => setOpen((o) => (o === r.date ? null : r.date))}>
                    <td className="py-2 pl-3 text-ink">{fmtDate(r.date)}</td>
                    <td className="px-3 text-right tabular-nums">{fmtMoney(r.spend, cur, 0)}</td>
                    <td className="px-3 text-right tabular-nums text-ink-2">{fmtNumber(r.purchases)}</td>
                    <td className="px-3 text-right tabular-nums text-ink-2">{fmtMoney(r.revenue, cur, 0)}</td>
                    <td className="px-3 text-right font-medium tabular-nums">{roasText(r.spend > 0 ? r.revenue / r.spend : null)}</td>
                    <td className="px-3 text-right tabular-nums text-ink-2">{r.purchases > 0 ? fmtMoney(r.spend / r.purchases, cur, 0) : '–'}</td>
                    <td className="py-2 pl-3 pr-3 text-right tabular-nums text-ink-2">{pctText(r.impressions > 0 ? r.linkClicks / r.impressions : null)}</td>
                  </tr>
                  {open === r.date && (
                    <tr className="border-t border-line bg-surface">
                      <td colSpan={7} className="px-4 py-3">
                        <DayDetail date={r.date} currency={cur} />
                      </td>
                    </tr>
                  )}
                </Fragment>
              ))}
            </tbody>
            <tfoot>
              <tr className="border-t border-line bg-surface font-medium">
                <td className="py-2 pl-3">I alt</td>
                <td className="px-3 text-right tabular-nums">{fmtMoney(total.spend, cur, 0)}</td>
                <td className="px-3 text-right tabular-nums">{fmtNumber(total.purchases)}</td>
                <td className="px-3 text-right tabular-nums">{fmtMoney(total.revenue, cur, 0)}</td>
                <td className="px-3 text-right tabular-nums">{roasText(total.spend > 0 ? total.revenue / total.spend : null)}</td>
                <td className="px-3 text-right tabular-nums">{total.purchases > 0 ? fmtMoney(total.spend / total.purchases, cur, 0) : '–'}</td>
                <td className="py-2 pl-3 pr-3 text-right tabular-nums">{pctText(total.impressions > 0 ? total.linkClicks / total.impressions : null)}</td>
              </tr>
            </tfoot>
          </table>
        </div>
      </Section>

      <Section
        title="Alle kanaler – Meta, Microsoft og webshoppen"
        description="Hver kanal tager æren for de salg, dens egen attribuering ser. Webshoppens egne ordrer (Inventarland) er det, der reelt blev solgt – også organisk. Samlet ROAS = webshoppens salg pr. annoncekrone på begge kanaler."
        right={<AskButton prompt={`Sammenlign Meta, Microsoft og webshoppen med meta_channels for ${d.range.from} – ${d.range.to}. Hvad betyder den samlede ROAS og andelen, kanalerne tager æren for? Hvor bør næste krone gå hen?`} label="Spørg assistenten" />}
      >
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          {[
            { label: 'Meta – forbrug / ROAS', value: `${fmtMoney(ch.totals.metaSpend, cur, 0)} · ${roasText(ch.totals.metaSpend ? ch.totals.metaRevenue / ch.totals.metaSpend : null)}` },
            { label: 'Microsoft – forbrug / ROAS', value: `${fmtMoney(ch.totals.msSpend, cur, 0)} · ${roasText(ch.totals.msSpend ? ch.totals.msRevenue / ch.totals.msSpend : null)}` },
            { label: 'Samlet ROAS (webshop / annoncer)', value: ch.blendedRoas === null ? (shop.isLoading ? '…' : 'Ingen webshop-tal') : roasText(ch.blendedRoas) },
            { label: 'Kanalerne tager æren for', value: ch.claimed === null ? '–' : `${Math.round(ch.claimed * 100)} % af salget` },
          ].map((k) => (
            <div key={k.label} className="rounded-xl bg-surface p-3">
              <div className="text-[11.5px] text-muted">{k.label}</div>
              <div className="mt-1 text-[16px] font-semibold tabular-nums text-ink">{k.value}</div>
            </div>
          ))}
        </div>
        {ch.claimed !== null && ch.claimed > 1 && <p className="mt-2 text-[12.5px] text-warning">Kanalerne tager tilsammen æren for mere, end webshoppen solgte – de tæller de samme ordrer. Brug samlet ROAS til budgettet, ikke den enkelte kanals.</p>}
        <div className="mt-4">
          <ChartBlock
            chart="bar"
            data={ch.rows.map((r) => ({ date: r.date, meta: Math.round(r.metaRevenue), ms: Math.round(r.msRevenue), shop: Math.round(r.shopRevenue ?? 0) }))}
            xKey="date"
            series={[
              { key: 'meta', label: 'Meta (egen attribuering)', format: 'money' },
              { key: 'ms', label: 'Microsoft (egen attribuering)', format: 'money' },
              { key: 'shop', label: 'Webshop (alle ordrer)', format: 'money' },
            ]}
            currency={cur}
            height={220}
          />
        </div>
        {shop.error && <p className="mt-2 text-[12px] text-muted">Webshoppens salg kunne ikke hentes ({errorMessage(shop.error)}) – forbind Inventarland under Indstillinger → Forbindelser.</p>}
      </Section>
    </div>
  );
}
