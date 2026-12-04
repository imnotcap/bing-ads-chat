/**
 * Meta-vagt: once a weekday, the Meta Ads account against the playbook – ads that have gone
 * tired, ad sets stuck in limited learning, purchases or value no longer tracked, and the month's
 * spend running past Meta's monthly budget (Budget og grænser → Meta Ads). Findings become one card
 * on the Agenter board (so they show in "Til i dag"); nothing in Meta is changed. A new card only
 * when the findings change.
 */
import { effectiveLimits } from '@/ai/branchLimits';
import { adViews, audit, isLive } from '@/meta/analysis';
import { metaDaily, metaSnapshot } from '@/meta/api';
import { fmtMoney, presetRange, today } from '@/lib/format';
import { useBoard } from '@/stores/board';
import { allLimits } from '@/workspace/limits';

export interface MetaFinding {
  key: string;
  line: string;
  severity: 'high' | 'medium';
}

/** Pure: what the guard reports from an account read, the month's days and the monthly budget. */
export function metaFindings(input: {
  fatigued: { id: string; name: string; reasons: string[] }[];
  limited: { id: string; name: string }[];
  tracking: string | null;
  monthSpend: number;
  daysElapsed: number;
  daysInMonth: number;
  monthlyBudget: number | null;
  warnAtPct: number;
  currency: string;
}): MetaFinding[] {
  const out: MetaFinding[] = [];
  for (const a of input.fatigued.slice(0, 10)) out.push({ key: `fatigue:${a.id}`, line: `Træt annonce: ${a.name} – ${a.reasons.join(', ')}`, severity: 'medium' });
  for (const a of input.limited.slice(0, 10)) out.push({ key: `limited:${a.id}`, line: `Begrænset læring: ${a.name} – saml annoncesæt eller hæv budgettet, ellers bliver resultaterne ustabile`, severity: 'medium' });
  if (input.tracking) out.push({ key: 'tracking', line: input.tracking, severity: 'high' });
  if (input.monthlyBudget && input.daysElapsed > 0) {
    const projected = (input.monthSpend / input.daysElapsed) * input.daysInMonth;
    const used = input.monthSpend / input.monthlyBudget;
    if (projected > input.monthlyBudget * 1.05)
      out.push({ key: 'pacing:over', line: `Forbruget løber fra månedsbudgettet: ${fmtMoney(input.monthSpend, input.currency, 0)} brugt (${Math.round(used * 100)} %) – i dette tempo ${fmtMoney(projected, input.currency, 0)} mod budgettet ${fmtMoney(input.monthlyBudget, input.currency, 0)}`, severity: 'high' });
    else if (used * 100 >= input.warnAtPct) out.push({ key: `pacing:warn:${input.warnAtPct}`, line: `${Math.round(used * 100)} % af Metas månedsbudget er brugt (${fmtMoney(input.monthSpend, input.currency, 0)} af ${fmtMoney(input.monthlyBudget, input.currency, 0)})`, severity: 'medium' });
  }
  return out;
}

function hash(s: string): string {
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0;
  return (h >>> 0).toString(36);
}

export async function runMeta(env: { claim: (key: string) => Promise<boolean> }): Promise<number> {
  // Not connected (or archived): nothing to watch.
  const snap = await metaSnapshot(presetRange('last7')).catch(() => null);
  if (!snap) return 0;
  const s = snap.snapshot;
  const views = adViews(s);
  const a = audit(s);
  const month = presetRange('thisMonth');
  const days = (await metaDaily(month).catch(() => null))?.days ?? [];
  const limits = effectiveLimits((await allLimits().catch(() => ({}) as Awaited<ReturnType<typeof allLimits>>)).meta_ads);
  const now = new Date(`${today()}T12:00:00`);
  const tracking = a.checks.find((c) => c.id === 'tracking' && c.status === 'fail');
  const found = metaFindings({
    fatigued: views.filter((v) => isLive(v.ad.effectiveStatus) && v.fatigue.level === 'fatigued').map((v) => ({ id: v.ad.id, name: v.ad.name, reasons: v.fatigue.reasons })),
    limited: s.adsets.filter((x) => isLive(x.effectiveStatus) && x.learningStatus === 'FAIL').map((x) => ({ id: x.id, name: x.name })),
    tracking: tracking ? `Sporing: ${tracking.detail}` : null,
    monthSpend: days.reduce((t, d) => t + d.metrics.spend, 0),
    daysElapsed: now.getDate(),
    daysInMonth: new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate(),
    monthlyBudget: limits.monthlyBudget,
    warnAtPct: limits.warnAtPct,
    currency: s.account.currency,
  });
  if (!found.length) return 0;
  if (!(await env.claim(`meta:${s.account.id}:${hash(found.map((f) => f.key).sort().join(','))}`))) return 0;
  const high = found.some((f) => f.severity === 'high');
  const count = (k: string) => found.filter((f) => f.key.startsWith(k)).length;
  const parts = [count('fatigue') ? `${count('fatigue')} trætte annoncer` : '', count('limited') ? `${count('limited')} i begrænset læring` : '', count('tracking') ? 'sporing svigter' : '', count('pacing') ? 'månedsbudget' : ''].filter(Boolean);
  useBoard.getState().addAgentCard({
    label: 'meta',
    title: `Meta-vagt: ${parts.join(' – ')}`,
    description: [`Meta Ads de seneste 7 dage (${s.range.from} – ${s.range.to}):`, ...found.map((f) => `• ${f.line}`), '', 'Se detaljerne under Dashboard → Meta Ads.'].join('\n'),
    priority: high ? 'high' : 'medium',
    ask: [
      'Meta-vagten fandt:',
      ...found.map((f) => `- ${f.line}`),
      'Brug meta_audit og meta_creatives for de seneste 7 dage. For trætte annoncer: foreslå en ny tekstvariant (meta_copy_check, så meta_create_ad_variant) eller pause. For begrænset læring: foreslå at samle annoncesæt eller hæve budgettet (meta_budget_plan / update_meta). For sporing: forklar hvad der skal tjekkes i pixel/Conversions API. For månedsbudgettet: foreslå hvor der skal skæres ned. Alt på godkendelseskort.',
    ].join('\n'),
  });
  return 1;
}
