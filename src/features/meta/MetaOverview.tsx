/**
 * Meta Ads → Overblik: the period against the one before, spend and revenue per day, the health
 * score with the three things to do first, the funnel (Mojo's strangers → acquaintances → best
 * friends) and the budget against 70/20/10 (Click Dream).
 */
import { ArrowRight, Info } from '@/components/icons';
import { ChartBlock } from '@/components/blocks/ChartBlock';
import { cpa, linkCtr, roas, STAGE_LABEL, sumMetrics, TIER_LABEL, type Audit, type Tier } from '@/meta/analysis';
import { ruleById, SOURCE_NAME } from '@/meta/knowledge';
import type { MetaSnapshot } from '@/meta/types';
import { fmtMoney, fmtNumber } from '@/lib/format';
import { cn } from '@/lib/utils';
import { AskButton, change, deltaText, pctText, roasText, ScoreRing, STATUS_STYLE } from './shared';

function Kpi({ label, value, delta, good, sub }: { label: string; value: string; delta: number | null; good: 'up' | 'down' | 'none'; sub?: string }) {
  const d = deltaText(delta);
  const positive = delta !== null && (good === 'up' ? delta > 0 : good === 'down' ? delta < 0 : false);
  const negative = delta !== null && (good === 'up' ? delta < 0 : good === 'down' ? delta > 0 : false);
  return (
    <div className="rounded-2xl border border-line bg-white p-4">
      <div className="flex items-center justify-between gap-2">
        <span className="text-[12.5px] font-medium text-muted">{label}</span>
        {d && <span className={cn('rounded-full px-1.5 py-0.5 text-[11px] font-medium', positive ? 'bg-positive-bg text-positive' : negative ? 'bg-negative-bg text-negative' : 'bg-line-2 text-muted')}>{d}</span>}
      </div>
      <div className="mt-1.5 text-[24px] font-semibold tracking-[-0.02em] text-ink">{value}</div>
      {sub && <div className="mt-0.5 text-[12px] text-subtle">{sub}</div>}
    </div>
  );
}

const FUNNEL_COLOR: Record<string, string> = { advantage: '#7c5cf6', cold: '#3b82f6', lookalike: '#60a5fa', warm: '#f59e0b', customers: '#10b981' };

export function MetaOverview({ s, a }: { s: MetaSnapshot; a: Audit }) {
  const cur = s.account.currency;
  const now = a.total;
  const before = sumMetrics(s.ads.map((x) => x.before));
  const days = s.days.map((d) => ({ date: d.date, spend: Math.round(d.spend), revenue: Math.round(d.revenue) }));
  const maxShare = Math.max(...a.funnel.map((f) => f.share), 0.01);
  return (
    <div className="mt-5 grid gap-5">
      <section className="grid grid-cols-2 gap-3 lg:grid-cols-5">
        <Kpi label="Forbrug" value={fmtMoney(now.spend, cur, 0)} delta={change(now.spend, before.spend)} good="none" sub={`${fmtNumber(now.impressions)} visninger`} />
        <Kpi label="Køb" value={fmtNumber(now.purchases)} delta={change(now.purchases, before.purchases)} good="up" sub={cpa(now) === null ? undefined : `${fmtMoney(cpa(now)!, cur, 0)} pr. køb`} />
        <Kpi label="Konv.værdi" value={fmtMoney(now.revenue, cur, 0)} delta={change(now.revenue, before.revenue)} good="up" />
        <Kpi label="ROAS" value={roasText(roas(now))} delta={change(roas(now), roas(before))} good="up" />
        <Kpi label="Link-CTR" value={pctText(linkCtr(now))} delta={change(linkCtr(now), linkCtr(before))} good="up" sub={`${fmtNumber(now.linkClicks)} linkklik`} />
      </section>

      <div className="grid items-start gap-5 lg:grid-cols-[1.5fr_1fr]">
        <section className="rounded-2xl border border-line bg-white p-4">
          <h3 className="text-[14px] font-semibold text-ink">Forbrug og konverteringsværdi pr. dag</h3>
          <div className="mt-3">
            {days.length ? (
              <ChartBlock
                chart="area"
                data={days}
                xKey="date"
                series={[
                  { key: 'spend', label: 'Forbrug', format: 'money' },
                  { key: 'revenue', label: 'Konv.værdi', format: 'money' },
                ]}
                currency={cur}
                height={220}
              />
            ) : (
              <p className="py-10 text-center text-[13px] text-muted">Ingen dage med forbrug i perioden.</p>
            )}
          </div>
        </section>

        <section className="rounded-2xl border border-line bg-white p-4">
          <div className="flex items-center gap-4">
            <ScoreRing score={a.score} />
            <div className="min-w-0">
              <h3 className="text-[14px] font-semibold text-ink">Sundhedsscore</h3>
              <p className="mt-0.5 text-[12.5px] text-muted">Tjekket mod teamets playbook – 9:16, landingsside, træthed, læringsfase, målgrupper, budget og sporing.</p>
              {a.weakest && (
                <p className="mt-1.5 text-[12.5px] text-ink-2">
                  Svageste tal: <b>{a.weakest.label}</b> – {a.weakest.why}
                </p>
              )}
            </div>
          </div>
          <div className="mt-4 grid gap-2">
            <div className="text-[12px] font-medium uppercase tracking-wide text-subtle">Gør først</div>
            {a.top.length ? (
              a.top.map((c, i) => {
                const r = ruleById(c.ruleId);
                return (
                  <div key={c.id} className="rounded-xl border border-line p-3">
                    <div className="flex items-start gap-2">
                      <span className={cn('mt-0.5 grid size-5 shrink-0 place-items-center rounded-full text-[11px] font-semibold', STATUS_STYLE[c.status].bg, STATUS_STYLE[c.status].text)}>{i + 1}</span>
                      <div className="min-w-0">
                        <div className="text-[13px] font-medium text-ink">{c.title}</div>
                        <div className="mt-0.5 text-[12.5px] text-muted">{c.detail}</div>
                        {r && <div className="mt-1 text-[11.5px] text-subtle">{r.why} · {SOURCE_NAME[r.source]}</div>}
                      </div>
                    </div>
                  </div>
                );
              })
            ) : (
              <p className="text-[12.5px] text-muted">Intet akut – godt gået.</p>
            )}
            {a.top.length > 0 && (
              <div className="mt-1">
                <AskButton prompt={`Gennemgå Meta Ads-kontoen med meta_audit for perioden ${s.range.from} – ${s.range.to}, og forklar de tre ting, vi skal gøre først (${a.top.map((c) => c.title).join('; ')}). Vis beviserne fra kontoen og playbooken, og foreslå konkrete næste skridt – ændringer kun på godkendelseskort.`} label="Lav en plan med assistenten" />
              </div>
            )}
          </div>
        </section>
      </div>

      <div className="grid gap-5 lg:grid-cols-2">
        <section className="rounded-2xl border border-line bg-white p-4">
          <h3 className="text-[14px] font-semibold text-ink">Tragten – fremmede, bekendte og bedste venner</h3>
          <p className="mt-0.5 text-[12.5px] text-muted">Hvor pengene går hen i tragten, og hvad hvert trin giver tilbage. Hvert trin skal have sit eget budskab (Mojo Dojo).</p>
          <div className="mt-4 grid gap-2.5">
            {a.funnel.length ? (
              a.funnel.map((f) => (
                <div key={f.stage}>
                  <div className="flex items-baseline justify-between gap-3 text-[12.5px]">
                    <span className="font-medium text-ink">{STAGE_LABEL[f.stage]}</span>
                    <span className="tabular-nums text-muted">
                      {fmtMoney(f.metrics.spend, cur, 0)} · ROAS <b className="text-ink">{roasText(roas(f.metrics))}</b> · {f.adsets} annoncesæt
                    </span>
                  </div>
                  <div className="mt-1 h-3 rounded-full bg-line-2">
                    <div className="h-3 rounded-full" style={{ width: `${Math.max(3, (f.share / maxShare) * 100)}%`, background: FUNNEL_COLOR[f.stage] }} />
                  </div>
                </div>
              ))
            ) : (
              <p className="text-[12.5px] text-muted">Intet forbrug i perioden.</p>
            )}
          </div>
        </section>

        <section className="rounded-2xl border border-line bg-white p-4">
          <h3 className="text-[14px] font-semibold text-ink">Budget i tre lag – mål 70/20/10</h3>
          <p className="mt-0.5 text-[12.5px] text-muted">Kerne bærer resultatet, test finder næste vinder, eksperimenter prøver nyt (Click Dream). Kampagner med "test" eller "eksperiment" i navnet tælles dér.</p>
          <div className="mt-4 grid gap-3">
            {(['core', 'test', 'experiment'] as Tier[]).map((t) => (
              <div key={t}>
                <div className="flex items-baseline justify-between text-[12.5px]">
                  <span className="font-medium text-ink">{TIER_LABEL[t]}</span>
                  <span className="tabular-nums text-muted">
                    {Math.round(a.tiers.share[t] * 100)} % · {fmtMoney(a.tiers.spend[t], cur, 0)}
                  </span>
                </div>
                <div className="relative mt-1 h-3 rounded-full bg-line-2">
                  <div className={cn('h-3 rounded-full', t === 'core' ? 'bg-ink' : t === 'test' ? 'bg-brand' : 'bg-[#f59e0b]')} style={{ width: `${Math.round(a.tiers.share[t] * 100)}%` }} />
                  <div className="absolute -top-1 h-5 w-0.5 rounded bg-ink/60" style={{ left: `${a.tiers.target[t] * 100}%` }} title={`Mål ${Math.round(a.tiers.target[t] * 100)} %`} />
                </div>
              </div>
            ))}
          </div>
          <p className="mt-3 flex items-start gap-1.5 text-[12px] text-subtle">
            <Info className="mt-0.5 size-3.5 shrink-0" /> Stregen er målet. <ArrowRight className="mt-0.5 size-3.5 shrink-0" /> Omdøb en kampagne med "TEST" for at tælle den som test.
          </p>
        </section>
      </div>
    </div>
  );
}
