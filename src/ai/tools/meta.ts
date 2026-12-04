/**
 * Meta Ads (Facebook and Instagram) for the assistant – through the workspace's Worker
 * (src/meta/api.ts → cloudflare/src/metaAds.ts):
 * - meta_performance: campaigns, ad sets or ads with spend, purchases, revenue and ROAS,
 * - meta_daily: the account (or a campaign) per day,
 * - meta_breakdown: by age, gender, placement, device, country or region,
 * - update_meta: pause, activate and daily budget – an approval card, checked against Meta's
 *   limits under Budget og grænser, and read back from Meta.
 * Purchases and revenue are Meta's own (pixel/Conversions API, Meta's attribution setting) –
 * not the shop's, and not comparable 1:1 with Microsoft's conversions.
 */
import { z } from 'zod';
import { effectiveLimits } from '@/ai/branchLimits';
import { derived, metaBreakdown, metaDaily, metaObject, metaObjects, metaStatus, metaUpdate, type MetaLevel, type MetaMetrics, type MetaObjectState } from '@/meta/api';
import { DATE_PRESET_LABELS, presetRange, type DatePreset } from '@/lib/format';
import type { ChangeLine } from '@/stores/activity';
import { allLimits } from '@/workspace/limits';
import { report, verify, type LineCheck } from './checks';
import { defineRead, defineWrite } from './context';

export const META_TOOL_NAMES = new Set(['meta_performance', 'meta_daily', 'meta_breakdown', 'update_meta']);

export const PRESETS = ['today', 'yesterday', 'last7', 'last14', 'last30', 'thisMonth', 'lastMonth', 'last90'] as const;
export const period = {
  preset: z.enum(PRESETS).optional().describe('Default: the chat\'s period.'),
  from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
};
export function rangeOf(input: { preset?: DatePreset; from?: string; to?: string }, fallback: DatePreset) {
  if (input.from && input.to) return { range: { from: input.from, to: input.to }, label: `${input.from} – ${input.to}` };
  const p = input.preset ?? fallback;
  return { range: presetRange(p), label: DATE_PRESET_LABELS[p] };
}

const round = (n: number | null, d = 2) => (n === null ? null : Math.round(n * 10 ** d) / 10 ** d);
function numbers(m: MetaMetrics) {
  const x = derived(m);
  return {
    spend: round(m.spend),
    impressions: m.impressions,
    reach: m.reach,
    clicks: m.clicks,
    linkClicks: m.linkClicks,
    purchases: round(m.purchases, 1),
    revenue: round(m.revenue),
    roas: round(x.roas),
    cpa: round(x.cpa),
    ctrPct: x.ctr === null ? null : round(x.ctr * 100),
    cpc: round(x.cpc),
    cpm: round(x.cpm),
    frequency: round(x.frequency),
  };
}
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

const NOTE =
  'Meta numbers: purchases and revenue are Meta\'s own attribution (Ads Manager\'s setting, e.g. 7-day click + 1-day view) – not the shop\'s orders and not 1:1 with Microsoft. Reach is not additive across rows. Budgets are in the account currency.';

const LEVEL_DA: Record<MetaLevel, string> = { campaign: 'Kampagne', adset: 'Annoncesæt', ad: 'Annonce' };

export const metaTools = [
  defineRead({
    name: 'meta_performance',
    kind: 'read',
    description:
      'Meta Ads (Facebook/Instagram): campaigns, ad sets or ads with status, budget, spend, impressions, reach, clicks, purchases, revenue (conversion value), ROAS, CPA, CTR, CPM and frequency for a period. Ad sets of one campaign: level adset + campaignId; ads of one ad set: level ad + adsetId. Read only.',
    schema: z.object({ level: z.enum(['campaign', 'adset', 'ad']).optional().describe('Default campaign.'), campaignId: z.string().optional(), adsetId: z.string().optional(), ...period }),
    label: (i) => `Henter Meta-${i.level === 'adset' ? 'annoncesæt' : i.level === 'ad' ? 'annoncer' : 'kampagner'}`,
    async run(input, ctx) {
      const { range, label } = rangeOf(input, ctx.defaultPreset);
      const level = input.level ?? 'campaign';
      const { account, objects } = await metaObjects(level, range, { campaignId: input.campaignId, adsetId: input.adsetId });
      const rows = [...objects].sort((a, b) => b.metrics.spend - a.metrics.spend);
      const total = sum(rows.map((o) => o.metrics));
      return {
        result: {
          account: `${account.name} (${account.currency})`,
          period: `${label} (${range.from} – ${range.to})`,
          level,
          total: numbers(total),
          rows: rows.slice(0, 150).map((o) => ({
            id: o.id,
            name: o.name,
            status: metaStatus(o.effectiveStatus),
            ...(o.objective ? { objective: o.objective } : {}),
            ...(o.dailyBudget !== null ? { dailyBudget: o.dailyBudget } : {}),
            ...(o.lifetimeBudget !== null ? { lifetimeBudget: o.lifetimeBudget } : {}),
            ...(o.bidStrategy ? { bidStrategy: o.bidStrategy } : {}),
            ...(o.campaignId ? { campaignId: o.campaignId } : {}),
            ...(o.adsetId ? { adsetId: o.adsetId } : {}),
            ...numbers(o.metrics),
          })),
          ...(rows.length > 150 ? { truncated: rows.length } : {}),
          note: NOTE,
        },
        summary: `${rows.length} ${level === 'campaign' ? 'kampagner' : level === 'adset' ? 'annoncesæt' : 'annoncer'} · ${Math.round(total.spend).toLocaleString('da-DK')} ${account.currency} · ROAS ${derived(total).roas?.toFixed(2).replace('.', ',') ?? '–'}`,
      };
    },
  }),

  defineRead({
    name: 'meta_daily',
    kind: 'read',
    description: 'Meta Ads per day (the account, or one campaign): spend, purchases, revenue, ROAS, clicks for each day of the period. Read only.',
    schema: z.object({ campaignId: z.string().optional(), ...period }),
    label: () => 'Henter Meta pr. dag',
    async run(input, ctx) {
      const { range, label } = rangeOf(input, ctx.defaultPreset);
      const { days } = await metaDaily(range, input.campaignId);
      return {
        result: { period: `${label} (${range.from} – ${range.to})`, days: days.map((d) => ({ date: d.date, ...numbers(d.metrics) })), total: numbers(sum(days.map((d) => d.metrics))), note: NOTE },
        summary: `${days.length} dage`,
      };
    },
  }),

  defineRead({
    name: 'meta_breakdown',
    kind: 'read',
    description: 'Meta Ads split by age, gender, age_gender, placement (Facebook/Instagram/Audience Network/Messenger and position), device, country, region or hour of day (account time zone) – for the account or one campaign. Use it to find where the money goes and where ROAS is weak. Read only.',
    schema: z.object({ by: z.enum(['age', 'gender', 'age_gender', 'placement', 'device', 'country', 'region', 'hour']), campaignId: z.string().optional(), ...period }),
    label: (i) => `Henter Meta fordelt på ${{ age: 'alder', gender: 'køn', age_gender: 'alder og køn', placement: 'placering', device: 'enhed', country: 'land', region: 'region', hour: 'time på dagen' }[i.by]}`,
    async run(input, ctx) {
      const { range, label } = rangeOf(input, ctx.defaultPreset);
      const { rows } = await metaBreakdown(range, input.by, input.campaignId);
      return {
        result: { period: `${label} (${range.from} – ${range.to})`, by: input.by, rows: rows.slice(0, 100).map((r) => ({ key: r.key, ...numbers(r.metrics) })), note: NOTE },
        summary: `${rows.length} rækker`,
      };
    },
  }),

  defineWrite({
    name: 'update_meta',
    kind: 'write',
    description:
      'Meta Ads: pause or activate campaigns, ad sets or ads, and change the daily budget of a campaign (Advantage campaign budget) or an ad set – several in one call. Ids and levels from meta_performance. Checked against Meta\'s limits under Budget og grænser (protected campaigns, max daily budget, max increase). Meta allows an ad set\'s budget to change at most 4 times an hour; big budget changes (roughly above 20–30 %) or pausing can restart the learning phase – say so in the reason. Read back from Meta. Nothing else (targeting, creatives, bids) can be changed from here.',
    schema: z.object({
      changes: z
        .array(
          z.object({
            id: z.string().regex(/^\d{5,25}$/),
            level: z.enum(['campaign', 'adset', 'ad']),
            status: z.enum(['ACTIVE', 'PAUSED']).optional(),
            dailyBudget: z.number().positive().optional().describe('New daily budget in the account currency (e.g. 350 = 350 kr).'),
          }),
        )
        .min(1)
        .max(50),
      reason: z.string().describe('Why, in Danish – shown on the approval card.'),
    }),
    label: (i) => `Ændrer ${i.changes.length} i Meta`,
    async plan(input) {
      for (const c of input.changes) if (!c.status && c.dailyBudget === undefined) throw new Error(`Angiv status eller dagligt budget for ${c.id}.`);
      const limits = effectiveLimits((await allLimits().catch(() => ({}) as Awaited<ReturnType<typeof allLimits>>)).meta_ads);
      const now: MetaObjectState[] = [];
      for (const c of input.changes) now.push((await metaObject(c.id, c.level)).object);
      const lines: ChangeLine[] = [];
      const index: { change: (typeof input.changes)[number]; field: 'status' | 'budget' }[] = [];
      let increases = false;
      input.changes.forEach((c, i) => {
        const o = now[i]!;
        if (c.status && c.status !== o.status) {
          if (c.status === 'ACTIVE') increases = true;
          lines.push({ entity: LEVEL_DA[c.level], entityId: c.id, field: `${o.name} · status`, before: metaStatus(o.status), after: metaStatus(c.status) });
          index.push({ change: c, field: 'status' });
        }
        if (c.dailyBudget !== undefined) {
          if (c.level === 'ad') throw new Error(`"${o.name}" er en annonce – budgettet ligger på annoncesættet eller kampagnen.`);
          if (o.dailyBudget === null)
            throw new Error(`"${o.name}" har intet dagligt budget${o.lifetimeBudget !== null ? ' (den har et samlet budget for hele perioden)' : c.level === 'campaign' ? ' – budgettet ligger på annoncesættene' : ' – budgettet ligger på kampagnen (Advantage-kampagnebudget)'}.`);
          if (Math.abs(c.dailyBudget - o.dailyBudget) < 0.005) return;
          if (c.dailyBudget > o.dailyBudget) increases = true;
          if (limits.maxDailyBudgetPerCampaign !== null && c.dailyBudget > limits.maxDailyBudgetPerCampaign)
            throw new Error(`BLOCKED by the user's spending rules for Meta: ${c.dailyBudget} er over loftet på ${limits.maxDailyBudgetPerCampaign} pr. dag (Budget og grænser → Meta Ads).`);
          if (limits.maxBudgetIncreasePct !== null && c.dailyBudget > o.dailyBudget * (1 + limits.maxBudgetIncreasePct / 100))
            throw new Error(`BLOCKED by the user's spending rules for Meta: "${o.name}" må højst stige ${limits.maxBudgetIncreasePct} % ad gangen (fra ${o.dailyBudget} til højst ${Math.floor(o.dailyBudget * (1 + limits.maxBudgetIncreasePct / 100))}).`);
          lines.push({ entity: LEVEL_DA[c.level], entityId: c.id, field: `${o.name} · dagligt budget`, before: o.dailyBudget, after: c.dailyBudget, edit: { path: ['changes', i, 'dailyBudget'], kind: 'money' } });
          index.push({ change: c, field: 'budget' });
        }
      });
      // Protected campaigns (Budget og grænser → Meta Ads): only campaign ids are known there.
      const protectedHit = input.changes.find((c) => c.level === 'campaign' && limits.protectedCampaignIds.includes(c.id));
      if (protectedHit) throw new Error(`BLOCKED by the user's spending rules for Meta: kampagnen ${protectedHit.id} er beskyttet (Budget og grænser → Meta Ads).`);
      if (!lines.length) throw new Error('Intet at ændre – Meta viser allerede de ønskede værdier.');

      const notes = ['Meta: et annoncesæts budget må højst ændres 4 gange i timen. Store budgetændringer eller pause kan starte læringsfasen forfra.'];
      return {
        plan: { kind: 'update', title: `Meta Ads · ${lines.length} ${lines.length === 1 ? 'ændring' : 'ændringer'}`, reason: input.reason, changes: lines, dailyBudgetDelta: 0, increasesSpend: increases, campaignIds: [], notes },
        execute: async () => {
          const after = new Map<string, MetaObjectState>();
          const failed: { index: number; message: string }[] = [];
          // One object at a time: status and budget together, as one call.
          for (const [i, c] of input.changes.entries()) {
            const mine = index.map((x, n) => ({ ...x, n })).filter((x) => x.change === c);
            if (!mine.length) continue;
            try {
              const res = await metaUpdate(c.id, c.level, { ...(mine.some((x) => x.field === 'status') ? { status: c.status } : {}), ...(mine.some((x) => x.field === 'budget') ? { dailyBudget: c.dailyBudget } : {}) });
              after.set(c.id, res.object);
            } catch (e) {
              for (const x of mine) failed.push({ index: x.n, message: e instanceof Error ? e.message : String(e) });
            }
            void i;
          }
          const checks: LineCheck<Map<string, MetaObjectState>>[] = index.map((x, n) => ({
            line: lines[n]!,
            index: n,
            verify: (s) => {
              const o = s.get(x.change.id);
              if (!o) return 'ikke læst tilbage';
              if (x.field === 'status') return o.status === x.change.status ? null : metaStatus(o.status);
              return o.dailyBudget !== null && Math.abs(o.dailyBudget - x.change.dailyBudget!) < 0.01 ? null : String(o.dailyBudget);
            },
          }));
          return report(verify(checks, { failed }, after), { noun: ['ændring i Meta', 'ændringer i Meta'] });
        },
      };
    },
  }),
];
