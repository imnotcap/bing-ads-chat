/**
 * Meta Ads → Kampagner: campaigns → ad sets → ads from the snapshot, with budget, funnel stage,
 * learning phase (and the budget it needs for ~50 purchases a week), budget tier and the numbers.
 */
import { Fragment, useState } from 'react';
import { ChevronRight } from '@/components/icons';
import { budgetOf, cpa, learningOf, linkCtr, metricsOfAdset, metricsOfCampaign, roas, stageOf, TIER_LABEL, tierOf, type AdView } from '@/meta/analysis';
import type { MetaMetricsLite, MetaSnapshot } from '@/meta/types';
import { fmtMoney, fmtNumber } from '@/lib/format';
import { cn } from '@/lib/utils';
import { AdThumb } from './AdPreview';
import { budgetPlan } from '@/meta/insights';
import { Section } from './MetaShell';
import { AskButton } from './shared';
import { FatigueBadge, pctText, roasText, StageBadge, StatusDot } from './shared';

function Numbers({ m, currency }: { m: MetaMetricsLite; currency: string }) {
  const r = roas(m);
  return (
    <>
      <td className="px-3 text-right text-[13px] tabular-nums text-ink">{fmtMoney(m.spend, currency, 0)}</td>
      <td className="px-3 text-right text-[13px] tabular-nums text-ink-2">{fmtNumber(m.purchases)}</td>
      <td className="px-3 text-right text-[13px] tabular-nums text-ink-2">{fmtMoney(m.revenue, currency, 0)}</td>
      <td className={cn('px-3 text-right text-[13px] font-medium tabular-nums', r === null ? 'text-subtle' : r >= 3 ? 'text-positive' : r < 1 ? 'text-negative' : 'text-ink')}>{roasText(r)}</td>
      <td className="px-3 text-right text-[13px] tabular-nums text-ink-2">{cpa(m) === null ? '–' : fmtMoney(cpa(m)!, currency, 0)}</td>
      <td className="py-2.5 pl-3 pr-4 text-right text-[13px] tabular-nums text-ink-2">{pctText(linkCtr(m))}</td>
    </>
  );
}

const LEARN_STYLE = { learning: 'bg-[#e8f0fe] text-[#1a56db]', limited: 'bg-negative-bg text-negative', done: 'bg-positive-bg text-positive', unknown: 'bg-line-2 text-muted' } as const;

export function MetaCampaigns({ s, views }: { s: MetaSnapshot; views: AdView[] }) {
  const cur = s.account.currency;
  const [open, setOpen] = useState<Set<string>>(new Set());
  const toggle = (id: string) => setOpen((x) => (x.has(id) ? new Set([...x].filter((y) => y !== id)) : new Set([...x, id])));
  const campaigns = [...s.campaigns]
    .map((c) => ({ c, m: metricsOfCampaign(s, c.id) }))
    .filter((x) => x.c.effectiveStatus === 'ACTIVE' || x.m.spend > 0)
    .sort((a, b) => Number(b.c.effectiveStatus === 'ACTIVE') - Number(a.c.effectiveStatus === 'ACTIVE') || b.m.spend - a.m.spend);
  const plan = budgetPlan(s);
  return (
    <div className="mt-5 grid gap-5">
      <Section
        title="Budgetflyt"
        description="Fra svage til stærke annoncesæt, der er ude af læringsfasen og har mindst 5 køb – højst 20 % af budgettet pr. flyt (Meta: store spring nulstiller læringen; Click Dream: skalér i trin)."
        right={plan.moves.length ? <AskButton prompt={`Gennemgå budgetflyttet i Meta med meta_budget_plan for ${s.range.from} – ${s.range.to}, og foreslå det med update_meta på ét godkendelseskort – med ROAS-tallene som begrundelse.`} label="Flyt budgettet" variant="default" /> : null}
      >
        {plan.moves.length ? (
          <ul className="grid gap-2 text-[12.5px]">
            {plan.moves.map((m) => (
              <li key={`${m.from.id}-${m.to.id}`} className="flex flex-wrap items-center gap-2 rounded-xl bg-surface px-3 py-2">
                <span className="font-medium text-ink">{fmtMoney(m.amount, cur, 0)}/dag</span>
                <span className="text-muted">fra</span>
                <span className="text-ink-2">{m.from.name} (ROAS {roasText(m.from.roas)})</span>
                <span className="text-muted">→</span>
                <span className="text-ink-2">{m.to.name} (ROAS {roasText(m.to.roas)})</span>
              </li>
            ))}
            <li className="text-subtle">{plan.note}</li>
          </ul>
        ) : (
          <p className="text-[12.5px] text-muted">{plan.note}</p>
        )}
      </Section>
    <div className="overflow-hidden rounded-2xl border border-line bg-white">
      <table className="w-full">
        <thead>
          <tr className="text-left text-[12px] font-medium text-muted">
            <th className="py-2.5 pl-4 pr-3 font-medium">Kampagne / annoncesæt / annonce</th>
            <th className="px-3 font-medium">Budget</th>
            <th className="px-3 text-right font-medium">Forbrug</th>
            <th className="px-3 text-right font-medium">Køb</th>
            <th className="px-3 text-right font-medium">Konv.værdi</th>
            <th className="px-3 text-right font-medium">ROAS</th>
            <th className="px-3 text-right font-medium">Pr. køb</th>
            <th className="py-2.5 pl-3 pr-4 text-right font-medium">Link-CTR</th>
          </tr>
        </thead>
        <tbody>
          {!campaigns.length && (
            <tr className="border-t border-line">
              <td colSpan={8} className="py-6 text-center text-[13px] text-muted">Ingen aktive kampagner eller forbrug i perioden.</td>
            </tr>
          )}
          {campaigns.map(({ c, m }) => (
            <Fragment key={c.id}>
              <tr className="cursor-pointer border-t border-line hover:bg-line-2/60" onClick={() => toggle(c.id)}>
                <td className="py-2.5 pl-4 pr-3">
                  <div className="flex items-center gap-2">
                    <ChevronRight className={cn('size-3.5 shrink-0 text-subtle transition-transform', open.has(c.id) && 'rotate-90')} />
                    <div className="min-w-0">
                      <div className="truncate text-[13.5px] font-medium text-ink">{c.name}</div>
                      <div className="flex flex-wrap items-center gap-2">
                        <StatusDot status={c.effectiveStatus} />
                        <span className="text-[11.5px] text-subtle">{TIER_LABEL[tierOf(c)]}</span>
                        {c.smartPromotionType === 'AUTOMATED_SHOPPING_ADS' && <span className="text-[11.5px] text-subtle">· Advantage+ shopping</span>}
                      </div>
                    </div>
                  </div>
                </td>
                <td className="px-3 text-[13px] text-ink-2">{c.dailyBudget !== null ? `${fmtMoney(c.dailyBudget, cur, 0)}/dag` : c.lifetimeBudget !== null ? `${fmtMoney(c.lifetimeBudget, cur, 0)} i alt` : 'På annoncesæt'}</td>
                <Numbers m={m} currency={cur} />
              </tr>
              {open.has(c.id) &&
                s.adsets
                  .filter((a) => a.campaignId === c.id && (a.effectiveStatus === 'ACTIVE' || metricsOfAdset(s, a.id).spend > 0))
                  .map((a) => {
                    const l = learningOf(s, a);
                    const b = budgetOf(s, a);
                    const st = stageOf(a, s.audiences, c);
                    return (
                      <Fragment key={a.id}>
                        <tr className="cursor-pointer border-t border-line bg-surface/60 hover:bg-line-2/60" onClick={() => toggle(a.id)}>
                          <td className="py-2.5 pl-10 pr-3">
                            <div className="flex items-center gap-2">
                              <ChevronRight className={cn('size-3.5 shrink-0 text-subtle transition-transform', open.has(a.id) && 'rotate-90')} />
                              <div className="min-w-0">
                                <div className="truncate text-[13px] font-medium text-ink">{a.name}</div>
                                <div className="mt-0.5 flex flex-wrap items-center gap-1.5">
                                  <StageBadge stage={st} />
                                  <span className={cn('rounded-full px-2 py-0.5 text-[11px] font-medium', LEARN_STYLE[l.status])} title={l.neededDaily ? `Behøver ca. ${Math.round(l.neededDaily)} pr. dag for 50 køb om ugen` : undefined}>
                                    {l.label}
                                    {l.underfunded ? ' · for lidt budget' : ''}
                                  </span>
                                </div>
                              </div>
                            </div>
                          </td>
                          <td className="px-3 text-[12.5px] text-ink-2">{b.level === 'adset' ? (b.daily !== null ? `${fmtMoney(b.daily, cur, 0)}/dag` : b.lifetime !== null ? `${fmtMoney(b.lifetime, cur, 0)} i alt` : '–') : 'Kampagnens'}</td>
                          <Numbers m={metricsOfAdset(s, a.id)} currency={cur} />
                        </tr>
                        {open.has(a.id) &&
                          views
                            .filter((v) => v.ad.adsetId === a.id && (v.ad.effectiveStatus === 'ACTIVE' || v.ad.now.spend > 0))
                            .map((v) => (
                              <tr key={v.ad.id} className="border-t border-line bg-surface">
                                <td className="py-2 pl-16 pr-3">
                                  <div className="flex items-center gap-2.5">
                                    <AdThumb ad={v.ad} className="size-9 shrink-0" />
                                    <div className="min-w-0">
                                      <div className="truncate text-[12.5px] font-medium text-ink">{v.ad.name}</div>
                                      <div className="flex items-center gap-1.5">
                                        <StatusDot status={v.ad.effectiveStatus} />
                                        <FatigueBadge level={v.fatigue.level} reasons={v.fatigue.reasons} />
                                      </div>
                                    </div>
                                  </div>
                                </td>
                                <td className="px-3 text-[12px] text-subtle">–</td>
                                <Numbers m={v.ad.now} currency={cur} />
                              </tr>
                            ))}
                      </Fragment>
                    );
                  })}
            </Fragment>
          ))}
        </tbody>
      </table>
    </div>
    </div>
  );
}
