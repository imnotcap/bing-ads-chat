/**
 * Meta Ads → Placeringer og demografi: where the money goes – age × gender as a heat map, and
 * placement, device, hour of day and region as bars – with each segment's ROAS against the
 * average, the segments that waste money and the ones that carry the account. For the whole
 * account or one campaign.
 */
import { useQuery } from '@tanstack/react-query';
import { useMemo, useState } from 'react';
import { Loader2 } from '@/components/icons';
import { Segmented } from '@/components/ui/controls';
import { Select } from '@/components/ui/overlays';
import { metaBreakdown, type MetaBreakdown } from '@/meta/api';
import { segments, type SegmentRow } from '@/meta/insights';
import { fmtMoney, fmtNumber } from '@/lib/format';
import { cn, errorMessage } from '@/lib/utils';
import { Section, type MetaData } from './MetaShell';
import { AskButton, roasText } from './shared';

type By = Extract<MetaBreakdown, 'age_gender' | 'placement' | 'device' | 'hour' | 'region'>;
const BY_LABEL: Record<By, string> = { age_gender: 'Alder og køn', placement: 'Placering', device: 'Enhed', hour: 'Time på dagen', region: 'Region' };
const VERDICT = { waste: { label: 'Spild', cls: 'bg-negative-bg text-negative' }, strong: { label: 'Stærk', cls: 'bg-positive-bg text-positive' }, ok: { label: '', cls: '' }, small: { label: 'Lille', cls: 'bg-line-2 text-muted' } } as const;

/** Colour for a ROAS against the average: red below, green above. */
function heat(r: number | null, avg: number | null): string {
  if (r === null || avg === null || avg === 0) return '#f3f4f6';
  const x = Math.max(-1, Math.min(1, (r / avg - 1) / 0.6));
  return x >= 0 ? `rgba(22,163,74,${0.12 + x * 0.55})` : `rgba(220,38,38,${0.12 + -x * 0.5})`;
}

function Heatmap({ rows, avg, currency }: { rows: SegmentRow[]; avg: number | null; currency: string }) {
  const ages = [...new Set(rows.map((r) => r.key.split(' · ')[0]!))].sort();
  const genders = ['female', 'male', 'unknown'].filter((g) => rows.some((r) => r.key.endsWith(` · ${g}`)));
  const cell = (age: string, g: string) => rows.find((r) => r.key === `${age} · ${g}`);
  return (
    <div className="overflow-x-auto">
      <table className="text-[12.5px]">
        <thead>
          <tr className="text-muted">
            <th className="w-20 py-1 text-left font-medium">Alder</th>
            {genders.map((g) => (
              <th key={g} className="px-1 py-1 font-medium">
                {{ female: 'Kvinder', male: 'Mænd', unknown: 'Ukendt' }[g]}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {ages.map((age) => (
            <tr key={age}>
              <td className="py-1 pr-2 font-medium text-ink">{age}</td>
              {genders.map((g) => {
                const c = cell(age, g);
                return (
                  <td key={g} className="p-1">
                    <div className="w-40 rounded-lg px-2.5 py-2" style={{ background: heat(c?.roas ?? null, avg) }} title={c ? `${c.label}: ${fmtMoney(c.metrics.spend, currency, 0)}, ${fmtNumber(c.metrics.purchases)} køb` : ''}>
                      <div className="font-semibold tabular-nums text-ink">{roasText(c?.roas ?? null)}</div>
                      <div className="tabular-nums text-ink-2">{c ? `${fmtMoney(c.metrics.spend, currency, 0)} · ${Math.round(c.share * 100)} %` : '–'}</div>
                    </div>
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
      <p className="mt-2 text-[12px] text-subtle">Grøn = bedre ROAS end gennemsnittet ({roasText(avg)}), rød = dårligere. Procent = andel af forbruget.</p>
    </div>
  );
}

function Bars({ rows, avg, currency }: { rows: SegmentRow[]; avg: number | null; currency: string }) {
  const max = Math.max(...rows.map((r) => r.metrics.spend), 1);
  return (
    <div className="grid gap-2">
      {rows.slice(0, 30).map((r) => (
        <div key={r.key} className="grid grid-cols-[180px_1fr_auto] items-center gap-3 text-[12.5px]">
          <span className="truncate font-medium text-ink" title={r.key}>
            {r.label}
          </span>
          <div className="h-3 rounded-full bg-line-2">
            <div className="h-3 rounded-full" style={{ width: `${Math.max(2, (r.metrics.spend / max) * 100)}%`, background: heat(r.roas, avg).replace(/[\d.]+\)$/, '0.85)') }} />
          </div>
          <span className="flex w-[300px] items-center justify-end gap-2 tabular-nums text-ink-2">
            {fmtMoney(r.metrics.spend, currency, 0)} · {fmtNumber(r.metrics.purchases)} køb · ROAS <b className="text-ink">{roasText(r.roas)}</b>
            {VERDICT[r.verdict].label && <span className={cn('rounded-full px-1.5 py-0.5 text-[10.5px] font-medium', VERDICT[r.verdict].cls)}>{VERDICT[r.verdict].label}</span>}
          </span>
        </div>
      ))}
    </div>
  );
}

export function MetaPlacements({ d }: { d: MetaData }) {
  const cur = d.s.account.currency;
  const [by, setBy] = useState<By>('age_gender');
  const [campaign, setCampaign] = useState<string | null>(null);
  const q = useQuery({ queryKey: ['meta', 'breakdown', by, campaign, d.range.from, d.range.to], queryFn: () => metaBreakdown(d.range, by, campaign ?? undefined), staleTime: 5 * 60_000, retry: false });
  const seg = useMemo(() => (q.data ? segments(by, q.data.rows) : null), [q.data, by]);
  const waste = seg?.rows.filter((r) => r.verdict === 'waste') ?? [];
  const strong = seg?.rows.filter((r) => r.verdict === 'strong') ?? [];
  return (
    <div className="mt-5 grid gap-5">
      <div className="flex flex-wrap items-center gap-3">
        <Segmented size="sm" layoutId="meta-by" value={by} onChange={setBy} options={(Object.keys(BY_LABEL) as By[]).map((b) => ({ value: b, label: BY_LABEL[b] }))} />
        <div className="w-[320px]">
          <Select aria-label="Kampagne" value={campaign ?? 'all'} onChange={(v) => setCampaign(v === 'all' ? null : v)} options={[{ value: 'all', label: 'Hele kontoen' }, ...d.s.campaigns.filter((c) => c.effectiveStatus === 'ACTIVE').map((c) => ({ value: c.id, label: c.name }))]} />
        </div>
      </div>
      <div className="grid items-start gap-5 lg:grid-cols-[1.6fr_1fr]">
        <Section title={BY_LABEL[by]} description="Forbrug, køb og ROAS pr. segment – mod gennemsnittet for perioden.">
          {q.isLoading ? (
            <p className="py-8 text-center text-[13px] text-muted"><Loader2 className="mr-1.5 inline size-4 animate-spin" /> Henter fra Meta …</p>
          ) : q.error ? (
            <p className="text-[13px] text-negative">{errorMessage(q.error)}</p>
          ) : !seg?.rows.length ? (
            <p className="text-[13px] text-muted">Ingen data i perioden.</p>
          ) : by === 'age_gender' ? (
            <Heatmap rows={seg.rows} avg={seg.average} currency={cur} />
          ) : (
            <Bars rows={by === 'hour' ? [...seg.rows].sort((a, b) => a.key.localeCompare(b.key)) : seg.rows} avg={seg.average} currency={cur} />
          )}
        </Section>
        <Section title="Hvad tallene siger" description="Spild: en reel del af pengene til langt lavere ROAS (under 60 % af gennemsnittet) eller ingen køb. Stærk: mindst 30 % over gennemsnittet.">
          <div className="grid gap-3 text-[12.5px]">
            <div>
              <div className="font-medium text-negative">Spild ({waste.length})</div>
              {waste.length ? (
                <ul className="mt-1 grid gap-1">
                  {waste.map((r) => (
                    <li key={r.key} className="text-ink-2">
                      {r.label}: {fmtMoney(r.metrics.spend, cur, 0)} ({Math.round(r.share * 100)} %) til ROAS {roasText(r.roas)}
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="mt-1 text-muted">Intet segment skiller sig ud som spild.</p>
              )}
            </div>
            <div>
              <div className="font-medium text-positive">Stærke ({strong.length})</div>
              {strong.length ? (
                <ul className="mt-1 grid gap-1">
                  {strong.map((r) => (
                    <li key={r.key} className="text-ink-2">
                      {r.label}: ROAS {roasText(r.roas)} på {fmtMoney(r.metrics.spend, cur, 0)}
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="mt-1 text-muted">Ingen segmenter langt over gennemsnittet.</p>
              )}
            </div>
            <p className="text-subtle">
              Med Advantage+ målgruppe og placeringer finder Meta selv de bedste segmenter – udelukkelser begrænser algoritmen. Udeluk kun, når et segment klart taber penge over tid; ellers lav en særskilt creative til det (fx 9:16 til Reels, en annonce til en aldersgruppe – Qwestyon +52 %).
            </p>
            <AskButton prompt={`Gennemgå Meta Ads fordelt på ${BY_LABEL[by].toLowerCase()} med meta_breakdown (by: ${by}${campaign ? `, campaignId: ${campaign}` : ''}) for ${d.range.from} – ${d.range.to}. Hvor går pengene til spilde, og hvad bør vi gøre – udelukke, lave egen creative, eller lade Advantage+ arbejde? Brug meta_knowledge (audiences, placements).`} label="Hvad skal vi gøre?" />
          </div>
        </Section>
      </div>
    </div>
  );
}
