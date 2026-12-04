import { describe, expect, it } from 'vitest';
import { adViews } from '@/meta/analysis';
import { abTests, audienceViews, budgetPlan, channelDays, copyCheck, dailyRows, prospectingWithoutBuyerExclusion, seasonChecklist, segmentLabel, segments, testThemes, warmAdsetIds } from '@/meta/insights';
import type { MetaAdMetrics, MetaSnapshot, SnapAd, SnapAdset } from '@/meta/types';

const m = (o: Partial<MetaAdMetrics> = {}): MetaAdMetrics => ({ spend: 0, impressions: 0, reach: 0, clicks: 0, linkClicks: 0, purchases: 0, revenue: 0, frequency: null, ...o });
const T = (o = {}) => ({ customAudiences: [], excludedAudiences: [], interests: [], advantageAudience: false, ...o });
const adset = (o: Partial<SnapAdset> & { id: string }): SnapAdset => ({ name: o.id, campaignId: 'k1', status: 'ACTIVE', effectiveStatus: 'ACTIVE', dailyBudget: 100, lifetimeBudget: null, learningStatus: 'SUCCESS', targeting: T(), ...o });
const ad = (o: Partial<SnapAd> & { id: string }): SnapAd => ({ name: o.id, adsetId: 's1', campaignId: 'k1', status: 'ACTIVE', effectiveStatus: 'ACTIVE', creative: { id: `c${o.id}`, format: 'image', cards: [], imageHashes: [], placementRules: 0, aspects: [1] }, now: m(), before: m(), placements: [], ...o });
const snap = (o: Partial<MetaSnapshot>): MetaSnapshot => ({
  account: { id: 'act_1', name: 'X', currency: 'DKK', timeZone: 'Europe/Copenhagen' },
  range: { from: '2026-11-01', to: '2026-11-30' },
  previous: { from: '2026-10-02', to: '2026-10-31' },
  campaigns: [{ id: 'k1', name: 'Salg', status: 'ACTIVE', effectiveStatus: 'ACTIVE', dailyBudget: null, lifetimeBudget: null }],
  adsets: [],
  ads: [],
  audiences: [],
  days: [],
  notes: [],
  fetchedAt: 0,
  ...o,
});

describe('segments', () => {
  it('finds the segment that wastes money and the one that carries the account', () => {
    const r = segments('age', [
      { key: '25-34', metrics: { spend: 5000, impressions: 1, reach: 1, clicks: 1, linkClicks: 1, purchases: 40, revenue: 25000 } },
      { key: '55-64', metrics: { spend: 3000, impressions: 1, reach: 1, clicks: 1, linkClicks: 1, purchases: 5, revenue: 3000 } },
      { key: '18-24', metrics: { spend: 100, impressions: 1, reach: 1, clicks: 1, linkClicks: 1, purchases: 0, revenue: 0 } },
    ]);
    expect(Object.fromEntries(r.rows.map((x) => [x.key, x.verdict]))).toEqual({ '25-34': 'strong', '55-64': 'waste', '18-24': 'small' });
  });
  it('names placements, genders and hours in Danish', () => {
    expect(segmentLabel('placement', 'instagram · instagram_reels')).toBe('Instagram Reels');
    expect(segmentLabel('gender', 'female')).toBe('Kvinder');
    expect(segmentLabel('hour', '20:00:00 - 20:59:59')).toBe('20–21');
  });
});

describe('days and channels', () => {
  it('leaves retargeting out of the day when asked', () => {
    const s = snap({ adsets: [adset({ id: 's1' }), adset({ id: 's2', name: 'Retargeting 30 d' })] });
    const warm = warmAdsetIds(s);
    const rows = [
      { date: '2026-11-01', adsetId: 's1', spend: 100, purchases: 1, revenue: 500, linkClicks: 10, impressions: 1000 },
      { date: '2026-11-01', adsetId: 's2', spend: 50, purchases: 2, revenue: 900, linkClicks: 5, impressions: 300 },
    ];
    expect(dailyRows(rows, new Set())[0]!.revenue).toBe(1400);
    expect(dailyRows(rows, warm)[0]!.revenue).toBe(500);
  });
  it('puts Meta, Microsoft and the shop side by side – and shows when the channels claim more than was sold', () => {
    const c = channelDays([{ date: '2026-11-01', spend: 1000, revenue: 6000 }], [{ date: '2026-11-01', spend: 500, revenue: 3000 }], [{ date: '2026-11-01', revenue: 7500 }]);
    expect(c.claimed).toBeCloseTo(1.2, 2);
    expect(c.blendedRoas).toBeCloseTo(5, 2);
    expect(c.costShare).toBeCloseTo(0.2, 2);
  });
});

describe('tests, audiences, budget, copy, season', () => {
  const s = snap({
    adsets: [
      adset({ id: 's1', name: 'Prospektering', dailyBudget: 500 }),
      adset({ id: 's2', name: 'LAL 1 %', dailyBudget: 300, targeting: T({ customAudiences: [{ id: 'l', name: 'LAL 1 % købere' }], excludedAudiences: [{ id: 'b', name: 'Købere 180 d' }] }) }),
    ],
    audiences: [{ id: 'l', name: 'LAL 1 % købere', subtype: 'LOOKALIKE', lookalikeRatio: 0.01 }, { id: 'b', name: 'Købere 180 d', subtype: 'WEBSITE', retentionDays: 180 }],
    ads: [
      ad({ id: 'a', adsetId: 's1', createdTime: '2026-11-01T00:00:00Z', now: m({ spend: 3000, linkClicks: 1000, impressions: 50000, purchases: 10, revenue: 6000 }) }),
      ad({ id: 'b', adsetId: 's1', createdTime: '2026-11-01T00:00:00Z', now: m({ spend: 3000, linkClicks: 1000, impressions: 50000, purchases: 35, revenue: 21000 }) }),
      ad({ id: 'c', adsetId: 's2', now: m({ spend: 2000, linkClicks: 500, impressions: 20000, purchases: 30, revenue: 24000 }) }),
    ],
  });
  it('runs the A/B test of each ad set and says which themes are not tested', () => {
    const t = abTests(s);
    expect(t).toHaveLength(1);
    expect(t[0]!.status).toBe('winner');
    expect(t[0]!.cvr.winner).toBe('b');
    const themes = testThemes(adViews(s));
    expect(themes.find((x) => x.theme === 'visual')!.tested).toBe(false);
  });
  it('shows where each audience is used, and prospecting without a buyer exclusion', () => {
    const a = audienceViews(s);
    expect(a.find((x) => x.audience.id === 'l')!.includedIn.map((x) => x.id)).toEqual(['s2']);
    expect(a.find((x) => x.audience.id === 'b')!.excludedIn.map((x) => x.id)).toEqual(['s2']);
    expect(prospectingWithoutBuyerExclusion(s).map((x) => x.id)).toEqual(['s1']);
  });
  it('moves budget from the weak to the strong ad set, at most 20 % of either', () => {
    const p = budgetPlan(s);
    expect(p.moves).toEqual([expect.objectContaining({ from: expect.objectContaining({ id: 's1' }), to: expect.objectContaining({ id: 's2' }), amount: 60 })]);
  });
  it('checks copy against the playbook', () => {
    const f = copyCheck({ body: 'Ondt i ryggen? Ergo Pro – 1.499 kr. Spar 300 kr. ⭐ 4,8 · fri fragt', title: 'Kontorstol Ergo Pro', cta: 'SHOP_NOW' }, 'cold');
    expect(f.every((x) => x.ok)).toBe(true);
    const bad = copyCheck({ body: 'Se vores flotte udvalg af møbler til kontoret, som vi har samlet med omhu gennem mange år, så du altid finder lige præcis det, du leder efter, uanset hvad.', cta: 'LEARN_MORE' }, 'warm');
    expect(bad.filter((x) => !x.ok).map((x) => x.text).join(' ')).toMatch(/125.*pris.*besparelse.*social proof.*levering.*stærk knap/);
  });
  it('builds the season checklist', () => {
    const items = seasonChecklist(s, adViews(s), null, { start: '2026-11-20', end: '2026-11-30' });
    expect(items.find((i) => i.id === 'feed_sale')!.status).toBe('unknown');
    expect(items.find((i) => i.id === 'schedule')!.status).toBe('done');
  });
});
