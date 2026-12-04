/**
 * More of Meta Ads for the assistant (the Meta submenus' data):
 * - meta_day: one day – which ads spent and sold, and which products (catalog ads),
 * - meta_products: catalog ads per product – what sells and what only costs,
 * - meta_audiences: every audience, where it is used, what it gives; prospecting without a buyer exclusion,
 * - meta_tests: the A/B test in each ad set (significance, two weeks) and the themes not tested,
 * - meta_budget_plan: a budget shift from weak to strong ad sets (≤ 20 % a step), ready for update_meta,
 * - meta_copy_check: an ad's texts against the playbook,
 * - meta_season_plan: the Black Week / season checklist, checked where the data allows,
 * - meta_channels: Meta, Microsoft and the shop's own sales side by side (blended ROAS),
 * - meta_competitor_ads: competitors' active ads in Meta's ad library,
 * - meta_create_ad_variant / meta_duplicate_adset: the two new changes – approval card, read back.
 */
import { z } from 'zod';
import { adViews, roas, STAGE_LABEL, type AdView } from '@/meta/analysis';
import { metaAdLibrary, metaCreateAdVariant, metaDay, metaDuplicateAdset, metaFeed, metaProducts, metaSnapshot, metaStatus } from '@/meta/api';
import { abTests, audienceViews, budgetPlan, channelDays, copyCheck, prospectingWithoutBuyerExclusion, seasonChecklist, testThemes } from '@/meta/insights';
import type { ChangeLine } from '@/stores/activity';
import { inventarland } from '@/workspace/shared';
import { report, verify, type LineCheck } from './checks';
import { defineRead, defineWrite, memo, type ToolContext } from './context';
import { period, rangeOf } from './meta';

export const META_MORE_TOOL_NAMES = new Set(['meta_day', 'meta_products', 'meta_audiences', 'meta_tests', 'meta_budget_plan', 'meta_copy_check', 'meta_season_plan', 'meta_channels', 'meta_competitor_ads', 'meta_create_ad_variant', 'meta_duplicate_adset']);

const r2 = (n: number | null) => (n === null ? null : Math.round(n * 100) / 100);
async function snap(ctx: ToolContext, input: { preset?: (typeof period.preset)['_output']; from?: string; to?: string }) {
  const { range, label } = rangeOf(input, ctx.defaultPreset);
  const { snapshot } = await memo(ctx, `meta-snapshot:${range.from}:${range.to}`, () => metaSnapshot(range));
  return { s: snapshot, label: `${label} (${range.from} – ${range.to})`, range };
}

export const metaMoreTools = [
  defineRead({
    name: 'meta_day',
    kind: 'read',
    description: 'One day in Meta Ads: which ads spent and sold (spend, purchases, revenue, link clicks) and – for catalog ads – which products sold. Read only.',
    schema: z.object({ date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/) }),
    label: (i) => `Henter Meta-dagen ${i.date}`,
    async run(input) {
      const { day } = await metaDay(input.date);
      return {
        result: { date: day.date, ads: day.ads.slice(0, 40).map((a) => ({ ...a, roas: a.spend > 0 ? r2(a.revenue / a.spend) : null })), products: day.products?.slice(0, 30) ?? 'no product breakdown (no catalog ads, or Meta gave none)' },
        summary: `${day.ads.filter((a) => a.purchases > 0).length} annoncer solgte`,
      };
    },
  }),

  defineRead({
    name: 'meta_products',
    kind: 'read',
    description: 'Meta catalog ads per product (Meta\'s product breakdown): spend, purchases, revenue and ROAS for each product – the sellers, and the products that only cost. Read only.',
    schema: z.object({ ...period }),
    label: () => 'Henter Meta-katalog pr. produkt',
    async run(input, ctx) {
      const { range, label } = rangeOf(input, ctx.defaultPreset);
      const { products } = await metaProducts(range);
      const withRoas = products.map((p) => ({ ...p, roas: p.spend > 0 ? r2(p.revenue / p.spend) : null }));
      return {
        result: {
          period: label,
          products: withRoas.length,
          topSellers: [...withRoas].sort((a, b) => b.revenue - a.revenue).slice(0, 20),
          costNoSales: withRoas.filter((p) => p.purchases === 0 && p.spend > 0).sort((a, b) => b.spend - a.spend).slice(0, 20),
          note: 'Product is Meta\'s "retailer id, name". Products that only cost can be left out of the product set (custom_label in the feed) – not changeable from here.',
        },
        summary: `${withRoas.length} produkter`,
      };
    },
  }),

  defineRead({
    name: 'meta_audiences',
    kind: 'read',
    description: 'Meta audiences: every custom audience and lookalike (type, size, %, days), which ad sets include or exclude it, and the spend, purchases and ROAS of the ad sets that use it – plus live prospecting ad sets that do not exclude buyers. Read only.',
    schema: z.object({ ...period }),
    label: () => 'Henter Meta-målgrupper',
    async run(input, ctx) {
      const { s, label } = await snap(ctx, input);
      if (s.audiences === null) throw new Error('Målgrupperne kan ikke læses med dette token – det mangler ads_management.');
      const views = audienceViews(s);
      return {
        result: {
          period: label,
          audiences: views.map((v) => ({
            name: v.audience.name,
            kind: v.kind,
            ...(v.audience.lookalikeRatio !== undefined ? { lookalikePct: Math.round(v.audience.lookalikeRatio * 100) } : {}),
            ...(v.audience.retentionDays ? { days: v.audience.retentionDays } : {}),
            ...(v.audience.sizeLower ? { size: `${v.audience.sizeLower}–${v.audience.sizeUpper ?? '?'}` } : {}),
            includedIn: v.includedIn.map((x) => `${x.name}${x.live ? '' : ' (ikke aktiv)'}`),
            excludedIn: v.excludedIn.map((x) => x.name),
            spend: Math.round(v.metrics.spend),
            roas: r2(roas(v.metrics)),
          })),
          prospectingWithoutBuyerExclusion: prospectingWithoutBuyerExclusion(s).map((a) => a.name),
        },
        summary: `${views.length} målgrupper`,
      };
    },
  }),

  defineRead({
    name: 'meta_tests',
    kind: 'read',
    description: 'Meta A/B tests: in each live ad set with two spending ads, the two biggest against each other (conversion rate and link CTR with significance, days running, ROAS/CPA) with status early / winner / no difference – and Mojo\'s four themes (visual, message, targeting, CTA): which are tested and the next test to run. Read only.',
    schema: z.object({ ...period }),
    label: () => 'Henter Meta-tests',
    async run(input, ctx) {
      const { s, label } = await snap(ctx, input);
      const tests = abTests(s);
      return {
        result: {
          period: label,
          tests: tests.map((t) => ({ adset: t.adsetName, a: t.a.name, b: t.b.name, days: t.days, status: t.status, conversion: t.cvr.verdict, clickThrough: t.ctr.verdict, roas: { a: r2(t.cvr.a.roas), b: r2(t.cvr.b.roas) } })),
          themes: testThemes(adViews(s)),
          rules: 'One variable at a time; about two weeks before judging (Mojo); new variants as new ads in the same ad set keep the learning (Qwestyon) – meta_create_ad_variant.',
        },
        summary: `${tests.length} tests`,
      };
    },
  }),

  defineRead({
    name: 'meta_budget_plan',
    kind: 'read',
    description: 'A Meta budget shift: ad sets (or campaign budgets) out of the learning phase with enough purchases, ranked by ROAS – the weak give, the strong get, at most 20 % of either budget per move. Returns the moves with ids, levels and new budgets ready for update_meta. Read only.',
    schema: z.object({ ...period, stepPct: z.number().min(0.05).max(0.3).optional().describe('Default 0.2.') }),
    label: () => 'Regner budgetflyt i Meta',
    async run(input, ctx) {
      const { s, label } = await snap(ctx, input);
      const p = budgetPlan(s, input.stepPct ?? 0.2);
      return {
        result: {
          period: label,
          averageRoas: r2(p.average),
          moves: p.moves.map((m) => ({ from: { ...m.from, roas: r2(m.from.roas), newDaily: m.from.daily - m.amount }, to: { ...m.to, roas: r2(m.to.roas), newDaily: m.to.daily + m.amount }, amount: m.amount })),
          note: p.note,
          howToApply: 'Propose it with update_meta (dailyBudget on each id at its level) on one card, with the reason (ROAS numbers, period). Never move budget out of an ad set in learning.',
        },
        summary: p.moves.length ? `${p.moves.length} flyt foreslået` : 'Intet flyt',
      };
    },
  }),

  defineRead({
    name: 'meta_copy_check',
    kind: 'read',
    description: 'Check Meta ad copy against the playbook: what shows before "… mere" (~125 characters), headline ~40, description ~30, price, exact saving, social proof, delivery promise, pain point for strangers, strong vs soft CTA. Give an adId (its texts) or texts of your own (e.g. a variant you are writing).',
    schema: z.object({ adId: z.string().optional(), body: z.string().optional(), title: z.string().optional(), description: z.string().optional(), cta: z.string().optional(), stage: z.enum(['cold', 'lookalike', 'advantage', 'warm', 'customers']).optional(), ...period }),
    label: () => 'Tjekker annoncetekst',
    async run(input, ctx) {
      let texts = { body: input.body, title: input.title, description: input.description, cta: input.cta };
      let stage = input.stage;
      if (input.adId) {
        const { s } = await snap(ctx, input);
        const v: AdView | undefined = adViews(s).find((x) => x.ad.id === input.adId);
        if (!v?.ad.creative) throw new Error('Annoncen findes ikke i perioden – hent id\'et med meta_creatives.');
        texts = { body: input.body ?? v.ad.creative.body, title: input.title ?? v.ad.creative.title, description: input.description ?? v.ad.creative.description, cta: input.cta ?? v.ad.creative.cta };
        stage = stage ?? v.stage;
      }
      const f = copyCheck(texts, stage);
      return { result: { texts, stage: stage ? STAGE_LABEL[stage] : undefined, findings: f }, summary: `${f.filter((x) => !x.ok).length} forbedringer` };
    },
  }),

  defineRead({
    name: 'meta_season_plan',
    kind: 'read',
    description: 'The Black Week / season checklist for Meta (Qwestyon): sale_price and brand in the feed, a seasonal variant of a design already running, in the always-on campaigns, catalog ads live, 9:16, urgency swap, the swap scheduled in and out, budget raised in steps beforehand – each checked from the account where possible.',
    schema: z.object({ start: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(), end: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(), includeFeed: z.boolean().optional() }),
    label: () => 'Laver sæsonplan for Meta',
    async run(input, ctx) {
      const { s } = await snap(ctx, { preset: 'last30' });
      const views = adViews(s);
      const setId = input.includeFeed !== false ? s.ads.find((a) => a.creative?.productSetId && a.effectiveStatus === 'ACTIVE')?.creative?.productSetId : undefined;
      const feed = setId ? ((await metaFeed(setId).catch(() => null))?.feed ?? null) : null;
      const items = seasonChecklist(s, views, feed, { start: input.start, end: input.end });
      return { result: { items, howToUse: 'Go through the todo and manual items with the user; offer follow-up reminders (schedule_follow_up) for the swap in, the swap out and the budget steps.' }, summary: `${items.filter((i) => i.status === 'todo').length} mangler` };
    },
  }),

  defineRead({
    name: 'meta_channels',
    kind: 'read',
    description: 'Meta, Microsoft Advertising and the shop\'s own sales (Inventarland) per day for a period: each channel\'s spend and claimed revenue, the shop\'s real revenue, blended ROAS (shop sales per krone on both channels), ad cost share, and how much the channels together claim of what was sold (over 100 % = they count the same orders). Read only.',
    schema: z.object({ ...period }),
    label: () => 'Sammenligner Meta, Microsoft og webshop',
    async run(input, ctx) {
      const { s, label, range } = await snap(ctx, input);
      const ms = await ctx.backend.runReport(ctx.accountId, { kind: 'account', range, aggregation: 'Daily' }).catch(() => []);
      const shop = await inventarland<{ series: { date: string; revenue: number }[] }>('sales', { from: range.from, to: range.to, compare: 'previous' })
        .then((r) => r.series)
        .catch(() => null);
      const c = channelDays(s.days, ms, shop);
      return {
        result: {
          period: label,
          totals: { ...c.totals, metaRoas: r2(c.totals.metaSpend ? c.totals.metaRevenue / c.totals.metaSpend : null), msRoas: r2(c.totals.msSpend ? c.totals.msRevenue / c.totals.msSpend : null) },
          blendedRoas: r2(c.blendedRoas),
          adCostSharePct: c.costShare === null ? null : r2(c.costShare * 100),
          claimedPctOfShop: c.claimed === null ? null : Math.round(c.claimed * 100),
          days: c.rows,
          note: shop ? 'Shop = Magento via Inventarland (all orders, all channels, incl. organic). Meta and Microsoft each use their own attribution.' : 'The shop\'s sales could not be read (Inventarland not connected).',
        },
        summary: c.blendedRoas === null ? 'Uden webshop-tal' : `Samlet ROAS ${String(r2(c.blendedRoas)).replace('.', ',')}`,
      };
    },
  }),

  defineRead({
    name: 'meta_competitor_ads',
    kind: 'read',
    description: 'Competitors\' active ads in Meta\'s ad library (every ad shown in the EU): page, texts, headline, start date, platforms, EU reach and a link to the ad. Search by words (e.g. a competitor\'s name) or page ids. Needs Ad Library API access on the Meta app (identity confirmed) – the error says so when it is missing. Read only.',
    schema: z.object({ terms: z.string().optional(), pageIds: z.array(z.string()).max(10).optional(), country: z.string().length(2).optional().describe('Default DK.') }),
    label: (i) => `Søger i Metas annoncebibliotek${i.terms ? `: ${i.terms}` : ''}`,
    async run(input) {
      const { ads } = await metaAdLibrary({ terms: input.terms, pageIds: input.pageIds, country: input.country?.toUpperCase() });
      return {
        result: { ads: ads.slice(0, 40).map((a) => ({ page: a.pageName, started: a.started, platforms: a.platforms, text: a.bodies[0]?.slice(0, 400), headline: a.titles[0], reachEu: a.reachEu, link: a.snapshotUrl })), howToUse: 'Summarise their offers, angles, formats and how long ads have run (long-running = probably working) – and what Inventarland can learn, without copying.' },
        summary: `${ads.length} annoncer`,
      };
    },
  }),

  defineWrite({
    name: 'meta_create_ad_variant',
    kind: 'write',
    description:
      'Create a new Meta ad next to an existing one, with new texts (primary text, headline, description) – an A/B test variant in the same ad set. The existing ad is not touched, so its learning goes on (Qwestyon: test without resetting the learning phase); same image/video, link and CTA. Only single-image and single-video ads (not catalog, carousel or flexible). Created paused unless activate is true. Check the texts with meta_copy_check first.',
    schema: z.object({
      sourceAdId: z.string().regex(/^\d{5,25}$/),
      name: z.string().min(1).max(200).describe('E.g. "Ergo Pro – B: smertepunkt".'),
      body: z.string().max(2200).optional(),
      title: z.string().max(255).optional(),
      description: z.string().max(255).optional(),
      activate: z.boolean().optional(),
      reason: z.string().describe('Why, in Danish – shown on the approval card.'),
    }),
    label: () => 'Laver annoncevariant i Meta',
    async plan(input, ctx) {
      if (input.body === undefined && input.title === undefined && input.description === undefined) throw new Error('Angiv mindst én ny tekst (primær tekst, overskrift eller beskrivelse).');
      const { s } = await snap(ctx, { preset: 'last30' });
      const v = adViews(s).find((x) => x.ad.id === input.sourceAdId);
      const c = v?.ad.creative;
      if (!v || !c) throw new Error('Annoncen findes ikke (de seneste 30 dage) – hent id\'et med meta_creatives.');
      if (c.format !== 'image' && c.format !== 'video') throw new Error(`"${v.ad.name}" er en ${c.format}-annonce – kun annoncer med ét billede eller én video kan få en tekstvariant herfra.`);
      const lines: ChangeLine[] = [
        { entity: 'Annonce', field: `Ny annonce i "${v.adset?.name ?? 'annoncesættet'}"`, before: null, after: input.name },
        ...(input.body !== undefined ? [{ entity: 'Annonce', field: 'Primær tekst', before: c.body ?? '', after: input.body, edit: { path: ['body'], maxLength: 2200 } }] : []),
        ...(input.title !== undefined ? [{ entity: 'Annonce', field: 'Overskrift', before: c.title ?? '', after: input.title, edit: { path: ['title'], maxLength: 255 } }] : []),
        ...(input.description !== undefined ? [{ entity: 'Annonce', field: 'Beskrivelse', before: c.description ?? '', after: input.description, edit: { path: ['description'], maxLength: 255 } }] : []),
        { entity: 'Annonce', field: 'Status', before: null, after: input.activate ? 'Aktiv' : 'Pauset' },
      ];
      const weak = copyCheck({ body: input.body ?? c.body, title: input.title ?? c.title, description: input.description ?? c.description, cta: c.cta }, v.stage).filter((f) => !f.ok);
      return {
        plan: {
          kind: 'create',
          title: `Meta · ny variant af "${v.ad.name}"`,
          reason: input.reason,
          changes: lines,
          dailyBudgetDelta: 0,
          increasesSpend: !!input.activate,
          campaignIds: [],
          notes: ['Den eksisterende annonce ændres ikke – samme billede/video, link og knap. Varianten deler annoncesættets budget.', ...weak.slice(0, 3).map((f) => `Tekst-tjek: ${f.text}`)],
        },
        execute: async () => {
          const res = await metaCreateAdVariant({ sourceAdId: input.sourceAdId, name: input.name, body: input.body, title: input.title, description: input.description, status: input.activate ? 'ACTIVE' : 'PAUSED' });
          const want = input.activate ? 'ACTIVE' : 'PAUSED';
          const checks: LineCheck<typeof res.object>[] = [{ line: lines[0]!, index: 0, verify: (o) => (o.status === want ? null : metaStatus(o.status)) }];
          return report(verify(checks, { failed: [] }, res.object), { noun: ['annonce oprettet i Meta', 'annoncer oprettet i Meta'], extra: { newAdId: res.adId } });
        },
      };
    },
  }),

  defineWrite({
    name: 'meta_duplicate_adset',
    kind: 'write',
    description:
      'Copy a Meta ad set with its ads (paused) – optionally aimed at another custom audience or lookalike (audienceId from meta_audiences / meta_structure) – to take a winner to a new audience without touching the original. The copy starts paused; activate it with update_meta when the user says so.',
    schema: z.object({ adsetId: z.string().regex(/^\d{5,25}$/), audienceId: z.string().regex(/^\d{5,25}$/).optional(), suffix: z.string().max(60).optional(), reason: z.string() }),
    label: () => 'Kopierer annoncesæt i Meta',
    async plan(input, ctx) {
      const { s } = await snap(ctx, { preset: 'last30' });
      const a = s.adsets.find((x) => x.id === input.adsetId);
      if (!a) throw new Error('Annoncesættet findes ikke – hent id\'et med meta_structure.');
      const aud = input.audienceId ? s.audiences?.find((x) => x.id === input.audienceId) : undefined;
      if (input.audienceId && s.audiences && !aud) throw new Error('Målgruppen findes ikke i kontoen – hent id\'et med meta_audiences.');
      const lines: ChangeLine[] = [
        { entity: 'Annoncesæt', entityId: a.id, field: 'Kopi (med annoncer)', before: a.name, after: `${a.name}${input.suffix ?? ' – kopi'} (pauset)` },
        ...(input.audienceId ? [{ entity: 'Annoncesæt', field: 'Målgruppe i kopien', before: a.targeting.customAudiences.map((x) => x.name).join(', ') || 'ingen', after: aud?.name ?? input.audienceId }] : []),
      ];
      return {
        plan: { kind: 'create', title: `Meta · kopiér "${a.name}"`, reason: input.reason, changes: lines, dailyBudgetDelta: 0, increasesSpend: false, campaignIds: [], notes: ['Kopien starter pauset og får sin egen læringsfase. Originalen ændres ikke.'] },
        execute: async () => {
          const res = await metaDuplicateAdset({ adsetId: a.id, audienceId: input.audienceId, suffix: input.suffix });
          const checks: LineCheck<typeof res.object>[] = [{ line: lines[0]!, index: 0, verify: (o) => (o.status === 'PAUSED' ? null : metaStatus(o.status)) }];
          return report(verify(checks, { failed: [] }, res.object), { noun: ['annoncesæt kopieret', 'annoncesæt kopieret'], extra: { newAdsetId: res.adsetId } });
        },
      };
    },
  }),
];
