import { describe, expect, it, vi } from 'vitest';
import type { MetaSnapshot } from '@/meta/types';

const m = (o: Record<string, number | null> = {}) => ({ spend: 0, impressions: 0, reach: 0, clicks: 0, linkClicks: 0, purchases: 0, revenue: 0, frequency: null, ...o });
const snapshot: MetaSnapshot = {
  account: { id: 'act_1', name: 'Inventarland', currency: 'DKK', timeZone: 'Europe/Copenhagen' },
  range: { from: '2026-11-01', to: '2026-11-30' },
  previous: { from: '2026-10-02', to: '2026-10-31' },
  campaigns: [{ id: '10001', name: 'Salg', status: 'ACTIVE', effectiveStatus: 'ACTIVE', dailyBudget: 500, lifetimeBudget: null }],
  adsets: [{ id: '20001', name: 'Retargeting 30 d', campaignId: '10001', status: 'ACTIVE', effectiveStatus: 'ACTIVE', dailyBudget: null, lifetimeBudget: null, learningStatus: 'SUCCESS', targeting: { customAudiences: [{ id: 'w', name: 'Besøgende 30 d' }], excludedAudiences: [], interests: [], advantageAudience: false } }],
  ads: [
    { id: '30001', name: 'A – UGC', adsetId: '20001', campaignId: '10001', status: 'ACTIVE', effectiveStatus: 'ACTIVE', creative: { id: 'c1', format: 'image', body: 'Bedste stol', cta: 'SHOP_NOW', link: 'https://a.dk/produkt/stol', cards: [], imageHashes: [], placementRules: 0, aspects: [1] }, now: m({ spend: 2000, impressions: 40000, reach: 8000, linkClicks: 1000, purchases: 40, revenue: 9000 }), before: m(), placements: [] },
    { id: '30002', name: 'B – studie', adsetId: '20001', campaignId: '10001', status: 'ACTIVE', effectiveStatus: 'ACTIVE', creative: { id: 'c2', format: 'image', body: 'Ergo Pro', cta: 'LEARN_MORE', link: 'https://a.dk/produkt/stol', cards: [], imageHashes: [], placementRules: 0, aspects: [1] }, now: m({ spend: 2000, impressions: 40000, reach: 8000, linkClicks: 1000, purchases: 15, revenue: 3000 }), before: m(), placements: [] },
  ],
  audiences: [{ id: 'w', name: 'Besøgende 30 d', subtype: 'WEBSITE', retentionDays: 30 }],
  days: [],
  notes: [],
  fetchedAt: 0,
};
vi.mock('@/meta/api', async (orig) => ({ ...(await orig<typeof import('@/meta/api')>()), metaSnapshot: vi.fn(async () => ({ snapshot, fetchedAt: 0 })) }));

const ctx = { defaultPreset: 'last30', memo: new Map() } as never;
const read = async (name: string) => {
  const { getTool } = await import('@/ai/tools');
  const t = getTool(name)!;
  if (t.kind !== 'read') throw new Error('x');
  return t;
};

describe('the assistant\'s Meta tools', () => {
  it('meta_audit gives a score, the three to do first with the playbook reason, and the funnel', async () => {
    const t = await read('meta_audit');
    const out = (await t.run(t.schema.parse({}), ctx)).result as { score: number; doFirst: { check: string; playbook?: { source: string } }[]; funnel: { friend: string }[] };
    expect(out.score).toBeGreaterThan(0);
    expect(out.doFirst.length).toBeGreaterThan(0);
    expect(out.doFirst.every((d) => d.playbook?.source)).toBe(true);
    expect(out.funnel.map((f) => f.friend)).toEqual(['acquaintances']);
  });
  it('meta_creatives shows texts, CTA, the 9:16 status and the single-image retargeting flag', async () => {
    const t = await read('meta_creatives');
    const out = (await t.run(t.schema.parse({}), ctx)).result as { ads: { creative: { cta: string; vertical916: string }; flags: string[] }[] };
    expect(out.ads[0]!.creative.cta).toBe('SHOP_NOW');
    expect(out.ads[0]!.creative.vertical916).toMatch(/^no/);
    expect(out.ads[0]!.flags.join(' ')).toMatch(/retargeting with one image/);
  });
  it('meta_ab_test names the winner on conversion rate', async () => {
    const t = await read('meta_ab_test');
    const out = (await t.run(t.schema.parse({ adA: '30001', adB: '30002' }), ctx)).result as { winner: string | null; verdict: string };
    expect(out.winner).toBe('A');
    expect(out.verdict).toMatch(/A vinder/);
  });
  it('meta_knowledge returns the rules of a topic with sources, and meta_math does the workbook arithmetic', async () => {
    const k = await read('meta_knowledge');
    const rules = (await k.run(k.schema.parse({ topic: 'placements' }), ctx)).result as { rules: { source: string }[] };
    expect(rules.rules.some((r) => /Qwestyon/.test(r.source))).toBe(true);
    const mm = await read('meta_math');
    const out = (await mm.run(mm.schema.parse({ dailyBudget: 300, cpc: 5, conversionRate: 0.02, averageOrderValue: 1200, grossMargin: 0.35, monthlyBudget: 10000 }), ctx)).result as Record<string, unknown>;
    expect(out).toMatchObject({ perDay: { clicks: 60, purchases: 1.2, cpa: 250, roas: 4.8 }, breakEvenRoas: 2.86, dailyBudgetFor50PurchasesPerWeek: 1786, tiers70_20_10: { core: 7000, test: 2000, experiment: 1000 } });
  });
});

describe('the new Meta tools and the Meta guard', () => {
  it('meta_tests and meta_copy_check read the account', async () => {
    const t = await read('meta_tests');
    const out = (await t.run(t.schema.parse({}), ctx)).result as { tests: { status: string }[]; themes: { theme: string }[] };
    expect(out.tests).toHaveLength(1);
    expect(out.themes.map((x) => x.theme)).toEqual(['visual', 'message', 'targeting', 'cta']);
    const c = await read('meta_copy_check');
    const cc = (await c.run(c.schema.parse({ adId: '30002' }), ctx)).result as { findings: { ok: boolean; text: string }[] };
    expect(cc.findings.some((f) => !f.ok && /pris/.test(f.text))).toBe(true);
  });
  it('meta_create_ad_variant plans a new ad with the new texts, and leaves the old one', async () => {
    const { getTool } = await import('@/ai/tools');
    const t = getTool('meta_create_ad_variant')!;
    if (t.kind !== 'write') throw new Error('x');
    const { plan } = await t.plan(t.schema.parse({ sourceAdId: '30002', name: 'B – smertepunkt', body: 'Ondt i ryggen? Ergo Pro – 1.499 kr.', reason: 'Test' }), ctx);
    expect(plan!.changes.map((l) => l.field)).toEqual(['Ny annonce i "Retargeting 30 d"', 'Primær tekst', 'Status']);
    expect(plan!.changes[1]).toMatchObject({ before: 'Ergo Pro', after: 'Ondt i ryggen? Ergo Pro – 1.499 kr.' });
    expect(plan!.increasesSpend).toBe(false);
  });
  it('the guard reports tired ads, limited learning, tracking and the monthly budget', async () => {
    const { metaFindings } = await import('@/agents/meta');
    const f = metaFindings({ fatigued: [{ id: '1', name: 'A', reasons: ['frekvens 5'] }], limited: [], tracking: null, monthSpend: 12000, daysElapsed: 10, daysInMonth: 30, monthlyBudget: 30000, warnAtPct: 80, currency: 'DKK' });
    expect(f.map((x) => x.key)).toEqual(['fatigue:1', 'pacing:over']);
    expect(f[1]!.severity).toBe('high');
    expect(metaFindings({ fatigued: [], limited: [], tracking: null, monthSpend: 5000, daysElapsed: 10, daysInMonth: 30, monthlyBudget: 30000, warnAtPct: 80, currency: 'DKK' })).toEqual([]);
  });
});
