/**
 * Meta Ads → Målgrupper: the funnel (Mojo's strangers → acquaintances → best friends), every
 * audience with type, size, where it is included or excluded and what those ad sets give – and
 * what is missing: a 1 % lookalike, site visitors, buyers excluded from prospecting.
 */
import { AlertTriangle, CheckCircle2 } from '@/components/icons';
import { roas, STAGE_LABEL } from '@/meta/analysis';
import { audienceViews, prospectingWithoutBuyerExclusion } from '@/meta/insights';
import { fmtMoney, fmtNumber } from '@/lib/format';
import { cn } from '@/lib/utils';
import { Section, type MetaData } from './MetaShell';
import { AskButton, roasText } from './shared';

const FUNNEL_COLOR: Record<string, string> = { advantage: '#7c5cf6', cold: '#3b82f6', lookalike: '#60a5fa', warm: '#f59e0b', customers: '#10b981' };

export function MetaAudiences({ d }: { d: MetaData }) {
  const cur = d.s.account.currency;
  const views = audienceViews(d.s);
  const noExcl = prospectingWithoutBuyerExclusion(d.s);
  const lal1 = (d.s.audiences ?? []).filter((a) => a.subtype === 'LOOKALIKE' && (a.lookalikeRatio ?? 1) <= 0.011);
  const site = (d.s.audiences ?? []).filter((a) => a.subtype === 'WEBSITE');
  const checks = [
    { ok: lal1.length > 0, text: lal1.length ? `1 % lookalike findes (${lal1.map((a) => a.name).join(', ')})` : 'Ingen 1 % lookalike af de bedste kunder (Mojo: start med 1 %, udvid efter resultater)' },
    { ok: site.length > 0, text: site.length ? `${site.length} målgrupper af websitebesøgende` : 'Ingen målgruppe af websitebesøgende (fx 30/90/180 dage, kurv-forladere)' },
    { ok: !noExcl.length, text: noExcl.length ? `${noExcl.length} prospekterings-annoncesæt udelukker ikke købere: ${noExcl.map((a) => a.name).join(', ')}` : 'Prospektering udelukker købere' },
  ];
  // The funnel as steps.
  const steps = [
    { id: 'strangers', label: 'Fremmede', sub: 'Kender jer ikke – stærkt første indtryk', stages: ['advantage', 'cold', 'lookalike'] },
    { id: 'acq', label: 'Bekendte', sub: 'Har set jer – fremhæv fordele', stages: ['warm'] },
    { id: 'bff', label: 'Bedste venner', sub: 'Kunder – nyheder og eksklusive tilbud', stages: ['customers'] },
  ].map((st) => {
    const parts = d.a.funnel.filter((f) => st.stages.includes(f.stage));
    const spend = parts.reduce((t, f) => t + f.metrics.spend, 0);
    const rev = parts.reduce((t, f) => t + f.metrics.revenue, 0);
    return { ...st, parts, spend, roas: spend > 0 ? rev / spend : null, share: d.a.total.spend > 0 ? spend / d.a.total.spend : 0 };
  });
  return (
    <div className="mt-5 grid gap-5">
      <Section title="Tragten" description="Mojo Dojo: ikke alle, der ser annoncen, kender jer. Hvert trin skal have sit eget budskab – og sit eget budget.">
        <div className="grid gap-3 md:grid-cols-3">
          {steps.map((st, i) => (
            <div key={st.id} className="relative rounded-2xl border border-line p-4" style={{ marginLeft: i * 0 }}>
              <div className="text-[12px] font-medium uppercase tracking-wide text-subtle">Trin {i + 1}</div>
              <div className="mt-0.5 text-[16px] font-semibold text-ink">{st.label}</div>
              <div className="text-[12.5px] text-muted">{st.sub}</div>
              <div className="mt-3 flex items-baseline gap-2">
                <span className="text-[22px] font-semibold tabular-nums text-ink">{Math.round(st.share * 100)} %</span>
                <span className="text-[12.5px] text-muted">af forbruget · ROAS {roasText(st.roas)}</span>
              </div>
              <div className="mt-2 h-2 overflow-hidden rounded-full bg-line-2">
                <div className="flex h-2">
                  {st.parts.map((p) => (
                    <div key={p.stage} style={{ width: `${st.spend > 0 ? (p.metrics.spend / st.spend) * 100 : 0}%`, background: FUNNEL_COLOR[p.stage] }} title={STAGE_LABEL[p.stage]} />
                  ))}
                </div>
              </div>
              <div className="mt-2 grid gap-0.5 text-[12px] text-ink-2">
                {st.parts.length ? st.parts.map((p) => <span key={p.stage}>{STAGE_LABEL[p.stage]}: {fmtMoney(p.metrics.spend, cur, 0)} · {p.adsets} annoncesæt</span>) : <span className="text-warning">Ingen annoncesæt her</span>}
              </div>
            </div>
          ))}
        </div>
      </Section>

      <div className="grid items-start gap-5 lg:grid-cols-[1.6fr_1fr]">
        <Section title="Målgrupper" description="Custom audiences og lookalikes – hvor de bruges, og hvad annoncesættene, der bruger dem, giver.">
          {d.s.audiences === null ? (
            <p className="text-[13px] text-muted">Målgrupperne kan ikke læses med dette token – det mangler ads_management.</p>
          ) : !views.length ? (
            <p className="text-[13px] text-muted">Ingen custom audiences eller lookalikes.</p>
          ) : (
            <div className="overflow-hidden rounded-xl border border-line">
              <table className="w-full text-[12.5px]">
                <thead>
                  <tr className="bg-surface text-left text-[12px] text-muted">
                    <th className="py-2 pl-3 font-medium">Målgruppe</th>
                    <th className="px-2 font-medium">Type</th>
                    <th className="px-2 font-medium">Bruges i</th>
                    <th className="px-2 text-right font-medium">Forbrug</th>
                    <th className="py-2 pl-2 pr-3 text-right font-medium">ROAS</th>
                  </tr>
                </thead>
                <tbody>
                  {views.map((v) => (
                    <tr key={v.audience.id} className="border-t border-line align-top">
                      <td className="py-2 pl-3">
                        <div className="font-medium text-ink">{v.audience.name}</div>
                        <div className="text-[11.5px] text-subtle">
                          {[v.audience.lookalikeRatio !== undefined ? `${Math.round(v.audience.lookalikeRatio * 100)} %${v.audience.lookalikeCountry ? ` ${v.audience.lookalikeCountry}` : ''}` : '', v.audience.retentionDays ? `${v.audience.retentionDays} dage` : '', v.audience.sizeLower ? `${fmtNumber(v.audience.sizeLower)}–${fmtNumber(v.audience.sizeUpper ?? v.audience.sizeLower)} personer` : '']
                            .filter(Boolean)
                            .join(' · ')}
                        </div>
                      </td>
                      <td className="px-2 py-2 text-ink-2">{v.kind}</td>
                      <td className="px-2 py-2 text-ink-2">
                        {v.includedIn.length ? v.includedIn.map((x) => <div key={x.id} className={cn(!x.live && 'text-subtle')}>+ {x.name}</div>) : null}
                        {v.excludedIn.map((x) => (
                          <div key={x.id} className="text-subtle">− udelukket i {x.name}</div>
                        ))}
                        {!v.includedIn.length && !v.excludedIn.length && <span className="text-subtle">Ikke i brug</span>}
                      </td>
                      <td className="px-2 py-2 text-right tabular-nums">{v.metrics.spend ? fmtMoney(v.metrics.spend, cur, 0) : '–'}</td>
                      <td className="py-2 pl-2 pr-3 text-right font-medium tabular-nums">{v.metrics.spend ? roasText(roas(v.metrics)) : '–'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Section>
        <Section title="Tjek" description="Mojo Dojo og branchepraksis.">
          <ul className="grid gap-2 text-[12.5px]">
            {checks.map((c) => (
              <li key={c.text} className="flex items-start gap-2">
                {c.ok ? <CheckCircle2 className="mt-0.5 size-3.5 shrink-0 text-positive" /> : <AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-warning" />}
                <span className={c.ok ? 'text-ink-2' : 'text-ink'}>{c.text}</span>
              </li>
            ))}
          </ul>
          <div className="mt-3">
            <AskButton prompt={`Gennemgå Meta-målgrupperne med meta_audiences og meta_structure for ${d.range.from} – ${d.range.to}: er tragten skruet rigtigt sammen (fremmede, bekendte, kunder), mangler vi en 1 % lookalike eller besøgende-målgrupper, og udelukker prospektering købere? Foreslå konkrete næste skridt – fx at kopiere et vindende annoncesæt til en ny målgruppe (meta_duplicate_adset) – på godkendelseskort.`} label="Forbedr målgrupperne" />
          </div>
        </Section>
      </div>
    </div>
  );
}
