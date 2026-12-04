import { describe, expect, it } from 'vitest';
import { abTest, audit, fatigueOf, isCategoryUrl, learningOf, stageOf, tierOf, twoProportionP } from '@/meta/analysis';
import { funnelMath, learningBudget, META_RULES } from '@/meta/knowledge';
import type { MetaAdMetrics, MetaSnapshot, SnapAd, SnapAdset, SnapCreative } from '@/meta/types';
import { parseCreative, parseTargeting, previewSrc, previousRange } from '../../cloudflare/src/metaSnapshot';

const m = (o: Partial<MetaAdMetrics> = {}): MetaAdMetrics => ({ spend: 0, impressions: 0, reach: 0, clicks: 0, linkClicks: 0, purchases: 0, revenue: 0, frequency: null, ...o });
const creative = (o: Partial<SnapCreative> = {}): SnapCreative => ({ id: 'c1', format: 'image', cards: [], imageHashes: [], placementRules: 0, aspects: [1], ...o });
const adset = (o: Partial<SnapAdset> & { id: string }): SnapAdset => ({ name: o.id, campaignId: 'k1', status: 'ACTIVE', effectiveStatus: 'ACTIVE', dailyBudget: 200, lifetimeBudget: null, targeting: { customAudiences: [], excludedAudiences: [], interests: [], advantageAudience: false }, ...o });
const ad = (o: Partial<SnapAd> & { id: string }): SnapAd => ({ name: o.id, adsetId: 's1', campaignId: 'k1', status: 'ACTIVE', effectiveStatus: 'ACTIVE', creative: creative(), now: m(), before: m(), placements: [], ...o });

function snap(o: Partial<MetaSnapshot> = {}): MetaSnapshot {
  return {
    account: { id: 'act_1', name: 'Inventarland', currency: 'DKK', timeZone: 'Europe/Copenhagen' },
    range: { from: '2026-11-01', to: '2026-11-30' },
    previous: { from: '2026-10-02', to: '2026-10-31' },
    campaigns: [{ id: 'k1', name: 'Salg – Kontormøbler', status: 'ACTIVE', effectiveStatus: 'ACTIVE', dailyBudget: null, lifetimeBudget: null }],
    adsets: [adset({ id: 's1' })],
    ads: [],
    audiences: [],
    days: [],
    notes: [],
    fetchedAt: 0,
    ...o,
  };
}

describe('the playbook', () => {
  it('has a source and a reason for every rule, and the funnel arithmetic of the workbook', () => {
    for (const r of META_RULES) expect(r.rule.length && r.why.length).toBeTruthy();
    // Click Dream exercise 4.4: 20 $/day, CPC 1.50, CVR 3 % → 13.3 clicks, 0.4 conversions, 50 $ per conversion.
    const f = funnelMath({ dailyBudget: 20, cpc: 1.5, conversionRate: 0.03, aov: 100, margin: 0.4 });
    expect(f.clicks).toBeCloseTo(13.33, 1);
    expect(f.conversions).toBeCloseTo(0.4, 2);
    expect(f.cpa).toBeCloseTo(50, 0);
    expect(f.roas).toBeCloseTo(2, 2);
    expect(f.breakEvenRoas).toBeCloseTo(2.5, 2);
    expect(learningBudget(140)).toBe(1000);
  });
});

describe('reading Meta (Worker)', () => {
  it('takes the period before of the same length', () => {
    expect(previousRange({ from: '2026-11-01', to: '2026-11-30' })).toEqual({ from: '2026-10-02', to: '2026-10-31' });
    expect(previousRange({ from: '2026-12-01', to: '2026-12-07' })).toEqual({ from: '2026-11-24', to: '2026-11-30' });
  });
  it('reads a creative\'s texts, CTA, link and format – carousel, catalog and flexible', () => {
    const car = parseCreative({ id: '1', object_story_spec: { link_data: { message: 'Hej', name: 'Kontorstole', link: 'https://a.dk/p/stol', call_to_action: { type: 'SHOP_NOW' }, child_attachments: [{ name: 'A', picture: 'x', image_hash: 'h1' }, { name: 'B', picture: 'y', image_hash: 'h2' }] } } });
    expect(car).toMatchObject({ format: 'carousel', body: 'Hej', title: 'Kontorstole', cta: 'SHOP_NOW', link: 'https://a.dk/p/stol', imageHashes: ['h1', 'h2'] });
    expect(parseCreative({ id: '2', product_set_id: '99', object_story_spec: { template_data: { message: '{{product.name}}' } } }).format).toBe('catalog');
    const flex = parseCreative({ id: '3', asset_feed_spec: { bodies: [{ text: 'Tekst' }], titles: [{ text: 'Titel' }], images: [{ hash: 'a' }, { hash: 'b' }], asset_customization_rules: [{}, {}] } });
    expect(flex).toMatchObject({ format: 'flexible', body: 'Tekst', title: 'Titel', placementRules: 2 });
  });
  it('reads targeting: ages, places, audiences, interests, Advantage+ audience', () => {
    const t = parseTargeting({ age_min: 25, age_max: 54, geo_locations: { countries: ['DK'] }, custom_audiences: [{ id: '5', name: 'Besøgende 90 d' }], flexible_spec: [{ interests: [{ id: '1', name: 'Kontorindretning' }] }], targeting_automation: { advantage_audience: 1 } });
    expect(t).toMatchObject({ ageMin: 25, ageMax: 54, countries: ['DK'], customAudiences: [{ id: '5', name: 'Besøgende 90 d' }], interests: ['Kontorindretning'], advantageAudience: true });
  });
  it('only lets a facebook.com preview through', () => {
    expect(previewSrc('<iframe src="https://www.facebook.com/ads/api/preview_iframe.php?d=AQ&amp;t=AQ" width="540"></iframe>')).toBe('https://www.facebook.com/ads/api/preview_iframe.php?d=AQ&t=AQ');
    expect(previewSrc('<iframe src="https://evil.example/x"></iframe>')).toBeNull();
  });
});

describe('the analysis', () => {
  it('places ad sets in the funnel: lookalike, retargeting, customers, Advantage+', () => {
    const aud = [{ id: 'l', name: 'LAL 1 % købere', subtype: 'LOOKALIKE' }, { id: 'w', name: 'Besøgende 90 d', subtype: 'WEBSITE' }, { id: 'c', name: 'Kunder – købere', subtype: 'CUSTOM' }];
    const t = (ids: string[]) => ({ customAudiences: ids.map((id) => ({ id, name: aud.find((a) => a.id === id)!.name })), excludedAudiences: [], interests: [], advantageAudience: false });
    expect(stageOf(adset({ id: '1', targeting: t(['l']) }), aud)).toBe('lookalike');
    expect(stageOf(adset({ id: '2', targeting: t(['w']) }), aud)).toBe('warm');
    expect(stageOf(adset({ id: '3', targeting: t(['c']) }), aud)).toBe('customers');
    expect(stageOf(adset({ id: '4', targeting: { ...t([]), advantageAudience: true } }), aud)).toBe('advantage');
    expect(stageOf(adset({ id: '5', name: 'Retargeting – kurv' }), null)).toBe('warm');
    expect(stageOf(adset({ id: '6', targeting: { ...t([]), interests: ['Kontor'] } }), aud)).toBe('cold');
  });

  it('sees ad fatigue: high frequency with falling CTR and rising CPC – more allowed in retargeting', () => {
    const tired = ad({ id: 'a', now: m({ impressions: 20000, reach: 4000, frequency: 5, linkClicks: 100, spend: 2000 }), before: m({ impressions: 20000, reach: 8000, frequency: 2.5, linkClicks: 200, spend: 2000 }) });
    const f = fatigueOf(tired, 'cold', 7);
    expect(f.level).toBe('fatigued');
    expect(f.reasons.join(' ')).toMatch(/frekvens 5,0.*klikrate -50 %.*pris pr\. klik \+100 %/);
    expect(fatigueOf(ad({ id: 'b', now: m({ impressions: 2000, frequency: 5 }) }), 'warm', 7).level).toBe('ok');
  });

  it('knows the learning phase and the budget it needs (50 purchases in 7 days)', () => {
    const s = snap({ adsets: [adset({ id: 's1', dailyBudget: 300, learningStatus: 'FAIL' })], ads: [ad({ id: 'a', now: m({ spend: 7000, purchases: 50 }) })] });
    const l = learningOf(s, s.adsets[0]!);
    expect(l.status).toBe('limited');
    expect(l.neededDaily).toBeCloseTo(1000, 0);
    expect(l.underfunded).toBe(true);
  });

  it('tells category pages from product pages', () => {
    expect(isCategoryUrl('https://www.inventarland.dk/kategori/kontorstole')).toBe(true);
    expect(isCategoryUrl('https://shop.dk/collections/sale')).toBe(true);
    expect(isCategoryUrl('https://shop.dk/search?q=stol')).toBe(true);
    expect(isCategoryUrl('https://www.inventarland.dk/')).toBe(true);
    expect(isCategoryUrl('https://www.inventarland.dk/produkt/kontorstol-ergo-pro')).toBe(false);
  });

  it('tiers campaigns by their name', () => {
    expect(tierOf({ id: '1', name: 'TEST – UGC mod studie', status: '', effectiveStatus: '', dailyBudget: null, lifetimeBudget: null })).toBe('test');
    expect(tierOf({ id: '2', name: 'Eksperiment: Reels', status: '', effectiveStatus: '', dailyBudget: null, lifetimeBudget: null })).toBe('experiment');
    expect(tierOf({ id: '3', name: 'Salg – katalog', status: '', effectiveStatus: '', dailyBudget: null, lifetimeBudget: null })).toBe('core');
  });

  it('audits: no 9:16 in Stories, category page, single image in retargeting, missing value – and the three to do first', () => {
    const s = snap({
      adsets: [adset({ id: 's1', name: 'Prospektering' }), adset({ id: 's2', name: 'Retargeting 30 d' })],
      ads: [
        ad({ id: 'a1', adsetId: 's1', creative: creative({ id: 'c1', link: 'https://www.inventarland.dk/kategori/stole' }), now: m({ spend: 3000, impressions: 100000, reach: 50000, linkClicks: 1200, purchases: 20, revenue: 0 }), placements: [{ key: 'instagram · story', spend: 1500, impressions: 1 }, { key: 'facebook · feed', spend: 1500, impressions: 1 }] }),
        ad({ id: 'a2', adsetId: 's2', creative: creative({ id: 'c2', link: 'https://www.inventarland.dk/produkt/stol' }), now: m({ spend: 1000, impressions: 20000, reach: 8000, linkClicks: 300, purchases: 10, revenue: 0 }) }),
      ],
    });
    const a = audit(s);
    const st = Object.fromEntries(a.checks.map((c) => [c.id, c.status]));
    expect(st).toMatchObject({ vertical_variant: 'fail', product_page: 'fail', retargeting_multi_image: 'warn', tracking: 'fail', ab_test_live: 'warn' });
    expect(a.top).toHaveLength(3);
    expect(a.top[0]!.status).toBe('fail');
    expect(a.funnel.map((f) => f.stage)).toEqual(['cold', 'warm']);
    expect(a.score).toBeGreaterThan(0);
    expect(a.score).toBeLessThan(60);
  });

  it('judges an A/B test only with enough time and events', () => {
    expect(twoProportionP(50, 1000, 50, 1000)).toBeCloseTo(1, 2);
    expect(twoProportionP(80, 1000, 40, 1000)!).toBeLessThan(0.01);
    const a = m({ linkClicks: 1000, purchases: 40, spend: 2000, revenue: 8000 });
    const b = m({ linkClicks: 1000, purchases: 15, spend: 2000, revenue: 3000 });
    expect(abTest(a, b, 14).winner).toBe('a');
    expect(abTest(m({ linkClicks: 100, purchases: 3 }), m({ linkClicks: 100, purchases: 2 }), 5).verdict).toMatch(/For tidligt/);
  });
});
