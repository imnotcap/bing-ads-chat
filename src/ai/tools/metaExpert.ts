/**
 * Meta Ads as a specialist reads it – the assistant's deep tools on one snapshot of the account
 * (src/meta/types.ts, read once per turn) and the playbook (src/meta/knowledge.ts):
 * - meta_audit: health score, the weakest number, the three things to do first, every check
 *   (9:16, product page, fatigue, learning phase, 70/20/10, audiences, catalog, tracking …).
 * - meta_structure: ad sets with funnel stage, targeting, learning phase and the budget they need.
 * - meta_creatives: every ad's creative (texts, CTA, link, format, 9:16), fatigue and diagnoses.
 * - meta_ab_test: two ads against each other, with significance and Mojo's two-week rule.
 * - meta_knowledge: the playbook's rules on a topic, with numbers and sources.
 * - meta_math: funnel arithmetic, break-even ROAS, the learning-phase budget and 70/20/10.
 * All read only. Changes go through update_meta (approval card).
 */
import { z } from 'zod';
import { abTest, adViews, audit, budgetOf, cpa, cvr, FRIEND, learningOf, linkCtr, metricsOfAdset, periodDays, roas, STAGE_LABEL, stageOf, TIER_LABEL, tierOf, type AdView } from '@/meta/analysis';
import { funnelMath, learningBudget, META_RULES, rulesFor, ruleById, SOURCE_NAME, TIER_SPLIT, TOPIC_LABEL, type MetaTopic } from '@/meta/knowledge';
import { metaFeed, metaSnapshot, metaStatus } from '@/meta/api';
import type { MetaFeedSample, MetaMetricsLite, MetaSnapshot } from '@/meta/types';
import { defineRead, memo, type ToolContext } from './context';
import { period, rangeOf } from './meta';

export const META_EXPERT_TOOL_NAMES = new Set(['meta_audit', 'meta_structure', 'meta_creatives', 'meta_ab_test', 'meta_knowledge', 'meta_math']);

async function snapshotOf(ctx: ToolContext, input: { preset?: (typeof period.preset)['_output']; from?: string; to?: string }) {
  const { range, label } = rangeOf(input, ctx.defaultPreset);
  const { snapshot } = await memo(ctx, `meta-snapshot:${range.from}:${range.to}`, () => metaSnapshot(range));
  return { s: snapshot, label: `${label} (${range.from} – ${range.to})` };
}

const r2 = (n: number | null) => (n === null ? null : Math.round(n * 100) / 100);
const nums = (m: MetaMetricsLite) => ({
  spend: Math.round(m.spend),
  purchases: Math.round(m.purchases * 10) / 10,
  revenue: Math.round(m.revenue),
  roas: r2(roas(m)),
  cpa: r2(cpa(m)),
  linkCtrPct: linkCtr(m) === null ? null : r2(linkCtr(m)! * 100),
  cvrPct: cvr(m) === null ? null : r2(cvr(m)! * 100),
});

const TOPICS = Object.keys(TOPIC_LABEL) as [MetaTopic, ...MetaTopic[]];

function ruleRef(id: string) {
  const r = ruleById(id);
  return r ? { rule: r.rule, why: r.why, source: SOURCE_NAME[r.source] } : undefined;
}

function creativeOf(v: AdView) {
  const c = v.ad.creative;
  if (!c) return null;
  return {
    format: c.format,
    ...(c.body ? { primaryText: c.body.slice(0, 600) } : {}),
    ...(c.title ? { headline: c.title } : {}),
    ...(c.description ? { description: c.description } : {}),
    ...(c.cta ? { cta: c.cta } : {}),
    ...(c.link ? { link: c.link } : {}),
    ...(c.cards.length ? { cards: c.cards.map((x) => x.title ?? '').slice(0, 10) } : {}),
    vertical916: c.placementRules > 0 || c.aspects.some((a) => a <= 0.65) ? 'yes' : c.aspects.length ? `no (image ${c.aspects.map((a) => (a >= 0.99 && a <= 1.01 ? '1:1' : a.toFixed(2))).join(', ')})` : c.format === 'catalog' ? 'catalog template (check in Ads Manager)' : 'unknown',
    ...(c.productSetId ? { productSetId: c.productSetId } : {}),
  };
}

export const metaExpertTools = [
  defineRead({
    name: 'meta_audit',
    kind: 'read',
    description:
      'Meta Ads health check like a specialist: score 0–100, the weakest number (reach, click-through or conversion), the three things to do first, and every check from the team\'s playbook (Mojo Dojo, Qwestyon catalog research, Click Dream): 9:16 version for Stories/Reels, product page not category page, 2–3 images in retargeting, ad fatigue (frequency + falling CTR/rising CPC), A/B test always on, CTA test, separate creative per funnel stage (strangers/acquaintances/customers), 1 % lookalike, site-visitor audience, 70/20/10 budget, learning phase and the budget for 50 purchases a week, catalog volume and video, purchase tracking, relevance diagnoses – plus the funnel and the budget split. includeFeed also samples the catalog feed (sale_price, brand, product-page links). Start every Meta analysis here.',
    schema: z.object({ ...period, includeFeed: z.boolean().optional() }),
    label: () => 'Sundhedstjekker Meta Ads',
    async run(input, ctx) {
      const { s, label } = await snapshotOf(ctx, input);
      let feed: MetaFeedSample | null = null;
      const setId = input.includeFeed ? s.ads.find((a) => a.creative?.productSetId && a.effectiveStatus === 'ACTIVE')?.creative?.productSetId : undefined;
      const feedNote = input.includeFeed && !setId ? 'No active catalog ad – no feed to check.' : undefined;
      if (setId) feed = (await metaFeed(setId).catch(() => null))?.feed ?? null;
      const a = audit(s, feed);
      return {
        result: {
          account: `${s.account.name} (${s.account.currency})`,
          period: label,
          score: a.score,
          total: nums(a.total),
          weakest: a.weakest,
          doFirst: a.top.map((c) => ({ check: c.title, status: c.status, finding: c.detail, items: c.items.slice(0, 8), playbook: ruleRef(c.ruleId) })),
          checks: a.checks.map((c) => ({ id: c.id, title: c.title, status: c.status, finding: c.detail, items: c.items.slice(0, 10), spendAtStake: Math.round(c.spendAtStake) })),
          funnel: a.funnel.map((f) => ({ stage: f.label, friend: FRIEND[f.stage], adsets: f.adsets, spendSharePct: Math.round(f.share * 100), ...nums(f.metrics) })),
          budgetTiers: { sharePct: { core: Math.round(a.tiers.share.core * 100), test: Math.round(a.tiers.share.test * 100), experiment: Math.round(a.tiers.share.experiment * 100) }, target: '70/20/10 (Click Dream)' },
          ...(feed ? { feedSample: { productSet: feed.productSet.name, products: feed.products.length } } : {}),
          notes: [...s.notes, ...(feedNote ? [feedNote] : []), input.includeFeed && setId && !feed ? 'The catalog could not be read – the token needs catalog access (catalog_management).' : ''].filter(Boolean),
          howToUse:
            'Lead with the score and the three to do first, each with the evidence (ads, numbers) and the playbook reason. Thresholds marked practice are rules of thumb, not from the guides. Qwestyon\'s brand lifts are before/after reports – a direction to test, not a promise. Never propose more than the user asked for at once.',
        },
        summary: `Score ${a.score}/100 · ${a.top.length ? `først: ${a.top.map((c) => c.title).join(', ')}` : 'intet akut'}`,
      };
    },
  }),

  defineRead({
    name: 'meta_structure',
    kind: 'read',
    description:
      'Meta Ads structure: every ad set with campaign, funnel stage (strangers: interests/lookalike/Advantage+; acquaintances: retargeting; best friends: customers), targeting (ages, places, custom audiences included/excluded, interests, placements, Advantage+ audience), optimisation goal, budget (own or campaign/CBO), learning phase (learning / limited / done) and the daily budget it needs for ~50 purchases in 7 days, budget tier (70/20/10) and metrics. Also the audiences (lookalikes with %, website audiences with days). Read only.',
    schema: z.object({ ...period, campaignId: z.string().optional(), onlyActive: z.boolean().optional().describe('Default true.') }),
    label: () => 'Henter Meta-struktur',
    async run(input, ctx) {
      const { s, label } = await snapshotOf(ctx, input);
      const sets = s.adsets.filter((a) => (!input.campaignId || a.campaignId === input.campaignId) && (input.onlyActive === false || a.effectiveStatus === 'ACTIVE' || metricsOfAdset(s, a.id).spend > 0));
      const gender = (g?: number[]) => (!g?.length ? 'alle' : g.map((x) => (x === 1 ? 'mænd' : x === 2 ? 'kvinder' : String(x))).join('+'));
      return {
        result: {
          period: label,
          campaigns: s.campaigns
            .filter((c) => !input.campaignId || c.id === input.campaignId)
            .map((c) => ({ id: c.id, name: c.name, status: metaStatus(c.effectiveStatus), objective: c.objective, tier: TIER_LABEL[tierOf(c)], ...(c.dailyBudget !== null ? { campaignDailyBudget: c.dailyBudget } : {}), ...(c.smartPromotionType ? { type: c.smartPromotionType } : {}) })),
          adsets: sets.map((a) => {
            const c = s.campaigns.find((x) => x.id === a.campaignId);
            const st = stageOf(a, s.audiences, c);
            const l = learningOf(s, a);
            const b = budgetOf(s, a);
            const t = a.targeting;
            return {
              id: a.id,
              name: a.name,
              campaign: c?.name,
              status: metaStatus(a.effectiveStatus),
              stage: STAGE_LABEL[st],
              optimizationGoal: a.optimizationGoal,
              budget: b.daily !== null ? `${b.daily}/dag (${b.level === 'campaign' ? 'kampagnebudget' : 'annoncesæt'})` : b.lifetime !== null ? `${b.lifetime} i alt` : 'ukendt',
              learning: l.label,
              ...(l.neededDaily !== null ? { neededDailyFor50PerWeek: Math.round(l.neededDaily), underfunded: l.underfunded } : {}),
              targeting: {
                ages: `${t.ageMin ?? 18}–${t.ageMax ?? 65}`,
                genders: gender(t.genders),
                places: [...(t.countries ?? []), ...(t.regions ?? []), ...(t.cities ?? [])].join(', ') || undefined,
                include: t.customAudiences.map((x) => x.name),
                exclude: t.excludedAudiences.map((x) => x.name),
                interests: t.interests.slice(0, 15),
                placements: t.publisherPlatforms ? [...t.publisherPlatforms, ...(t.positions ?? [])].join(', ') : 'Advantage+ placeringer (automatisk)',
                advantageAudience: t.advantageAudience,
              },
              ...nums(metricsOfAdset(s, a.id)),
            };
          }),
          audiences: s.audiences?.map((x) => ({ name: x.name, type: x.subtype, ...(x.lookalikeRatio !== undefined ? { lookalikePct: Math.round(x.lookalikeRatio * 100) } : {}), ...(x.retentionDays ? { days: x.retentionDays } : {}), ...(x.sizeLower ? { size: `${x.sizeLower}–${x.sizeUpper ?? '?'}` } : {}) })) ?? 'not readable with this token',
          notes: s.notes,
        },
        summary: `${sets.length} annoncesæt`,
      };
    },
  }),

  defineRead({
    name: 'meta_creatives',
    kind: 'read',
    description:
      'Meta Ads creatives: every ad with its primary text, headline, description, CTA, link, format (image, video, carousel, catalog, flexible), whether it has a 9:16 version, funnel stage, metrics now vs the period before (ROAS, CPA, link CTR, CVR, frequency), fatigue (with reasons), Meta\'s relevance diagnoses and flags (no 9:16 in Stories/Reels, category page, single image in retargeting). Use it to review the creative against the playbook: information beats aesthetics (one benefit, price, brand, rating, delivery), the exact saving, pain point + solution on Instagram, strong vs soft CTA. Read only.',
    schema: z.object({ ...period, campaignId: z.string().optional(), adsetId: z.string().optional(), limit: z.number().int().min(1).max(100).optional() }),
    label: () => 'Henter Meta-annoncer og creatives',
    async run(input, ctx) {
      const { s, label } = await snapshotOf(ctx, input);
      const views = adViews(s)
        .filter((v) => (!input.campaignId || v.ad.campaignId === input.campaignId) && (!input.adsetId || v.ad.adsetId === input.adsetId))
        .filter((v) => v.ad.effectiveStatus === 'ACTIVE' || v.ad.now.spend > 0)
        .sort((a, b) => b.ad.now.spend - a.ad.now.spend)
        .slice(0, input.limit ?? 40);
      return {
        result: {
          period: label,
          ads: views.map((v) => ({
            id: v.ad.id,
            name: v.ad.name,
            adset: v.adset?.name,
            status: metaStatus(v.ad.effectiveStatus),
            stage: STAGE_LABEL[v.stage],
            creative: creativeOf(v),
            now: { ...nums(v.ad.now), frequency: r2(v.ad.now.frequency) },
            before: nums(v.ad.before),
            fatigue: v.fatigue.level === 'ok' ? 'ok' : `${v.fatigue.level}: ${v.fatigue.reasons.join(', ')}`,
            ...(v.ad.now.qualityRanking ? { diagnoses: { quality: v.ad.now.qualityRanking, engagement: v.ad.now.engagementRanking, conversion: v.ad.now.conversionRanking } } : {}),
            flags: [
              v.flags.noVertical !== null ? `no 9:16 but ${Math.round(v.flags.noVertical * 100)} % of spend in Stories/Reels` : '',
              v.flags.categoryPage ? 'links to a category page' : '',
              v.flags.singleImageRetargeting ? 'retargeting with one image (2–3 recommended)' : '',
            ].filter(Boolean),
            topPlacements: v.ad.placements.slice(0, 3).map((p) => `${p.key}: ${Math.round(p.spend)}`),
          })),
          notes: s.notes,
        },
        summary: `${views.length} annoncer`,
      };
    },
  }),

  defineRead({
    name: 'meta_ab_test',
    kind: 'read',
    description:
      'Compare two Meta ads (an A/B test): link CTR (on impressions) or conversion rate (purchases on link clicks) with a two-proportion significance test, plus ROAS and CPA – and Mojo\'s rules (one variable at a time, about two weeks before judging, enough events). Ids from meta_creatives. Read only.',
    schema: z.object({ adA: z.string(), adB: z.string(), metric: z.enum(['ctr', 'cvr']).optional().describe('cvr (default) = purchases per link click; ctr = link clicks per impression.'), ...period }),
    label: () => 'Sammenligner to Meta-annoncer',
    async run(input, ctx) {
      const { s, label } = await snapshotOf(ctx, input);
      const a = s.ads.find((x) => x.id === input.adA);
      const b = s.ads.find((x) => x.id === input.adB);
      if (!a || !b) throw new Error('Den ene annonce findes ikke i perioden – hent id\'erne med meta_creatives.');
      const res = abTest(a.now, b.now, periodDays(s), input.metric ?? 'cvr');
      const sameSet = a.adsetId === b.adsetId;
      return {
        result: { period: label, adA: { name: a.name, ...nums(a.now), rate: res.a.rate }, adB: { name: b.name, ...nums(b.now), rate: res.b.rate }, metric: res.metric, pValue: res.pValue, winner: res.winner === 'a' ? 'A' : res.winner === 'b' ? 'B' : null, verdict: res.verdict, ...(sameSet ? {} : { warning: 'The ads are in different ad sets – audience and budget differ too, so it is not a clean test of one variable.' }) },
        summary: res.verdict.split('.')[0]!,
      };
    },
  }),

  defineRead({
    name: 'meta_knowledge',
    kind: 'read',
    description: `The team's Meta Ads playbook (Mojo Dojo playbook, Qwestyon catalog-ads research 2026, Click Dream workbook, Meta's rules): the rules for a topic with the measured effect and the source. Topics: ${TOPICS.join(', ')}. Read it before you advise on Meta structure, budget, audiences, creatives, catalog ads, placements, fatigue, learning phase, tests, seasonal/Black Friday or scaling – and cite it.`,
    schema: z.object({ topic: z.enum(TOPICS).optional().describe('Omit to list the topics.') }),
    label: (i) => (i.topic ? `Slår op i Meta-playbook: ${TOPIC_LABEL[i.topic].toLowerCase()}` : 'Slår op i Meta-playbook'),
    async run(input) {
      if (!input.topic) return { result: { topics: TOPICS.map((t) => ({ topic: t, label: TOPIC_LABEL[t], rules: rulesFor(t).length })) }, summary: `${META_RULES.length} regler` };
      const rules = rulesFor(input.topic);
      return {
        result: { topic: TOPIC_LABEL[input.topic], rules: rules.map((r) => ({ rule: r.rule, why: r.why, source: SOURCE_NAME[r.source] })), caveat: 'Qwestyon\'s brand figures are before/after reports, not controlled experiments – test them on the account.' },
        summary: `${rules.length} regler`,
      };
    },
  }),

  defineRead({
    name: 'meta_math',
    kind: 'read',
    description:
      'Meta Ads arithmetic (Click Dream workbook + Meta\'s learning phase): from a daily budget, CPC and conversion rate → clicks, purchases, CPA; with order value → ROAS; with gross margin → break-even ROAS (1/margin); with a CPA → the daily budget for ~50 purchases in 7 days; with a monthly budget → the 70/20/10 split and the daily budget. Use it to plan budgets and test sizes with real numbers.',
    schema: z.object({
      dailyBudget: z.number().positive().optional(),
      cpc: z.number().positive().optional(),
      conversionRate: z.number().min(0).max(1).optional().describe('0.02 = 2 %.'),
      averageOrderValue: z.number().positive().optional(),
      grossMargin: z.number().min(0).max(1).optional().describe('0.4 = 40 %.'),
      cpa: z.number().positive().optional(),
      monthlyBudget: z.number().positive().optional(),
    }),
    label: () => 'Regner på Meta-budget',
    async run(input) {
      const out: Record<string, unknown> = {};
      if (input.dailyBudget && input.cpc && input.conversionRate !== undefined) {
        const f = funnelMath({ dailyBudget: input.dailyBudget, cpc: input.cpc, conversionRate: input.conversionRate, aov: input.averageOrderValue, margin: input.grossMargin });
        out.perDay = { clicks: r2(f.clicks), purchases: r2(f.conversions), cpa: r2(f.cpa), roas: r2(f.roas) };
      }
      if (input.grossMargin) out.breakEvenRoas = r2(1 / input.grossMargin);
      const c = input.cpa ?? (out.perDay as { cpa?: number } | undefined)?.cpa;
      if (c) out.dailyBudgetFor50PurchasesPerWeek = Math.round(learningBudget(c)!);
      if (input.monthlyBudget) {
        out.tiers70_20_10 = { core: Math.round(input.monthlyBudget * TIER_SPLIT.core), test: Math.round(input.monthlyBudget * TIER_SPLIT.test), experiment: Math.round(input.monthlyBudget * TIER_SPLIT.experiment) };
        out.dailyBudget = Math.round(input.monthlyBudget / 30.4);
      }
      if (!Object.keys(out).length) throw new Error('Angiv fx dagligt budget, CPC og konverteringsrate – eller CPA, bruttomargin eller månedsbudget.');
      return { result: { ...out, formula: 'clicks = budget / CPC; purchases = clicks × CVR; CPA = budget / purchases; ROAS = AOV / CPA; break-even ROAS = 1 / gross margin; learning budget = 50 × CPA / 7' }, summary: 'Udregnet' };
    },
  }),
];

export type { MetaSnapshot };
