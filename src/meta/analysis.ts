/**
 * The Meta account read like a specialist would (knowledge.ts): every ad set's place in the funnel
 * (Mojo's "three kinds of friend"), ad fatigue, the learning phase and the budget it needs, the
 * 70/20/10 split, creative checks from the catalog research (9:16, product page, 2–3 images in
 * retargeting, relevance), an account health score and the three things to do first – aimed at
 * the weakest number (reach, click-through or conversion), as Mojo advises.
 *
 * Pure functions over a MetaSnapshot (types.ts): the Meta page and the assistant's tools share them.
 */
import { learningBudget, ruleById, TIER_SPLIT, type MetaCheckId } from './knowledge';
import type { MetaAdMetrics, MetaFeedSample, MetaMetricsLite, MetaSnapshot, SnapAd, SnapAdset, SnapAudience, SnapCampaign } from './types';

/* ----------------------------------------------- basics ----------------------------------------------- */

export const isLive = (s: string) => s === 'ACTIVE';
const empty = (): MetaMetricsLite => ({ spend: 0, impressions: 0, reach: 0, clicks: 0, linkClicks: 0, purchases: 0, revenue: 0 });
export function sumMetrics(list: MetaMetricsLite[]): MetaMetricsLite {
  return list.reduce(
    (a, m) => ({ spend: a.spend + m.spend, impressions: a.impressions + m.impressions, reach: a.reach + m.reach, clicks: a.clicks + m.clicks, linkClicks: a.linkClicks + m.linkClicks, purchases: a.purchases + m.purchases, revenue: a.revenue + m.revenue }),
    empty(),
  );
}
export const roas = (m: MetaMetricsLite) => (m.spend > 0 ? m.revenue / m.spend : null);
export const cpa = (m: MetaMetricsLite) => (m.purchases > 0 ? m.spend / m.purchases : null);
/** Link click-through rate (link clicks / impressions). */
export const linkCtr = (m: MetaMetricsLite) => (m.impressions > 0 ? m.linkClicks / m.impressions : null);
/** Purchases per link click. */
export const cvr = (m: MetaMetricsLite) => (m.linkClicks > 0 ? m.purchases / m.linkClicks : null);
export const cpm = (m: MetaMetricsLite) => (m.impressions > 0 ? (m.spend / m.impressions) * 1000 : null);
export const cpc = (m: MetaMetricsLite) => (m.linkClicks > 0 ? m.spend / m.linkClicks : null);
const change = (now: number | null, before: number | null) => (now === null || before === null || before === 0 ? null : now / before - 1);

export function metricsOfAdset(s: MetaSnapshot, adsetId: string): MetaMetricsLite {
  return sumMetrics(s.ads.filter((a) => a.adsetId === adsetId).map((a) => a.now));
}
export function metricsOfCampaign(s: MetaSnapshot, campaignId: string): MetaMetricsLite {
  return sumMetrics(s.ads.filter((a) => a.campaignId === campaignId).map((a) => a.now));
}

/** The budget an ad set spends from: its own, or the campaign's (Advantage campaign budget). */
export function budgetOf(s: MetaSnapshot, adset: SnapAdset): { daily: number | null; lifetime: number | null; level: 'adset' | 'campaign' } {
  if (adset.dailyBudget !== null || adset.lifetimeBudget !== null) return { daily: adset.dailyBudget, lifetime: adset.lifetimeBudget, level: 'adset' };
  const c = s.campaigns.find((x) => x.id === adset.campaignId);
  return { daily: c?.dailyBudget ?? null, lifetime: c?.lifetimeBudget ?? null, level: 'campaign' };
}

/* ------------------------------------------- funnel stage ------------------------------------------- */

/** Mojo's three kinds of friend, plus how Meta finds the strangers. */
export type FunnelStage = 'cold' | 'lookalike' | 'advantage' | 'warm' | 'customers';
export const STAGE_LABEL: Record<FunnelStage, string> = {
  cold: 'Fremmede · interesser/bred',
  lookalike: 'Fremmede · lookalike',
  advantage: 'Fremmede · Advantage+',
  warm: 'Bekendte · retargeting',
  customers: 'Bedste venner · kunder',
};
/** Which of the three "friends" a stage is. */
export const FRIEND: Record<FunnelStage, 'strangers' | 'acquaintances' | 'bffs'> = { cold: 'strangers', lookalike: 'strangers', advantage: 'strangers', warm: 'acquaintances', customers: 'bffs' };
export const isWarm = (st: FunnelStage) => st === 'warm' || st === 'customers';

const RE_CUSTOMERS = /k[øo]b(er|t)?|kunde|customer|purchas|buyer|crm|nyhedsbrev|newsletter/i;
const RE_WARM = /retarget|remarket|\brt\b|bes[øo]g|visitor|engag|atc|kurv|cart|view.?content|vc\b|video.?view|ig.?engag|fb.?engag/i;
const RE_LOOKALIKE = /lookalike|\blal\b|\bla\b|ligner|similar/i;

export function stageOf(adset: SnapAdset, audiences: SnapAudience[] | null, campaign?: SnapCampaign): FunnelStage {
  const sub = new Map((audiences ?? []).map((a) => [a.id, a.subtype]));
  const included = adset.targeting.customAudiences.map((a) => ({ name: a.name, subtype: sub.get(a.id) ?? '' }));
  if (included.some((a) => a.subtype === 'LOOKALIKE' || RE_LOOKALIKE.test(a.name))) return 'lookalike';
  if (included.some((a) => (a.subtype === 'CUSTOM' || a.subtype === 'OFFLINE_CONVERSION') && RE_CUSTOMERS.test(a.name)) || included.some((a) => RE_CUSTOMERS.test(a.name) && !RE_WARM.test(a.name))) return 'customers';
  if (included.length) return 'warm';
  if (RE_WARM.test(adset.name) || (campaign && RE_WARM.test(campaign.name))) return 'warm';
  if (RE_LOOKALIKE.test(adset.name)) return 'lookalike';
  if (campaign?.smartPromotionType === 'AUTOMATED_SHOPPING_ADS' || /advantage|asc\b|a\+/i.test(campaign?.name ?? '') || (adset.targeting.advantageAudience && !adset.targeting.interests.length)) return 'advantage';
  return 'cold';
}

/* --------------------------------------------- fatigue --------------------------------------------- */

export type FatigueLevel = 'ok' | 'watch' | 'fatigued';
export interface Fatigue {
  level: FatigueLevel;
  reasons: string[];
  frequency: number | null;
  ctrChange: number | null;
  cpcChange: number | null;
}

const pct = (v: number) => `${v > 0 ? '+' : ''}${Math.round(v * 100)} %`;

/** Mojo's signs (falling reach and CTR, rising CPC) with frequency limits by funnel stage (practice). */
export function fatigueOf(ad: SnapAd, stage: FunnelStage, days: number): Fatigue {
  const warm = isWarm(stage);
  // Frequency over the period, scaled to a week.
  const f = ad.now.frequency !== null ? ad.now.frequency * Math.min(1, 7 / Math.max(days, 1)) : null;
  const [watch, high] = warm ? [6, 10] : [3, 4.5];
  const enough = ad.now.impressions >= 1000 && ad.before.impressions >= 1000;
  const ctrChange = enough ? change(linkCtr(ad.now), linkCtr(ad.before)) : null;
  const cpcChange = enough ? change(cpc(ad.now), cpc(ad.before)) : null;
  const reachChange = enough && ad.before.reach > 0 ? ad.now.reach / ad.before.reach - 1 : null;
  const reasons: string[] = [];
  let score = 0;
  if (f !== null && f >= high) (score += 2), reasons.push(`frekvens ${f.toFixed(1).replace('.', ',')} pr. uge (over ${String(high).replace('.', ',')} for ${warm ? 'retargeting' : 'prospektering'})`);
  else if (f !== null && f >= watch) (score += 1), reasons.push(`frekvens ${f.toFixed(1).replace('.', ',')} pr. uge`);
  if (ctrChange !== null && ctrChange <= -0.25) (score += 1), reasons.push(`klikrate ${pct(ctrChange)} mod perioden før`);
  if (cpcChange !== null && cpcChange >= 0.25) (score += 1), reasons.push(`pris pr. klik ${pct(cpcChange)}`);
  if (reachChange !== null && reachChange <= -0.3 && ad.now.spend >= ad.before.spend * 0.8) (score += 1), reasons.push(`rækkevidde ${pct(reachChange)} ved samme forbrug`);
  return { level: score >= 2 ? 'fatigued' : score === 1 ? 'watch' : 'ok', reasons, frequency: f, ctrChange, cpcChange };
}

/* ------------------------------------------ learning phase ------------------------------------------ */

export interface Learning {
  status: 'learning' | 'limited' | 'done' | 'unknown';
  label: string;
  /** The daily budget needed for ~50 events in 7 days at the current CPA. */
  neededDaily: number | null;
  daily: number | null;
  underfunded: boolean;
}

export function learningOf(s: MetaSnapshot, adset: SnapAdset): Learning {
  const m = metricsOfAdset(s, adset.id);
  const need = cpa(m) !== null ? learningBudget(cpa(m)!) : null;
  const b = budgetOf(s, adset);
  // With a campaign budget the ad set gets a share: compare with the campaign's budget per live ad set.
  const liveSiblings = b.level === 'campaign' ? Math.max(1, s.adsets.filter((x) => x.campaignId === adset.campaignId && isLive(x.effectiveStatus)).length) : 1;
  const daily = b.daily !== null ? b.daily / liveSiblings : null;
  const st = adset.learningStatus;
  const status = st === 'LEARNING' ? 'learning' : st === 'FAIL' ? 'limited' : st === 'SUCCESS' ? 'done' : 'unknown';
  const label = { learning: 'I læringsfasen', limited: 'Begrænset læring', done: 'Ude af læringsfasen', unknown: 'Ukendt læringsstatus' }[status];
  return { status, label, neededDaily: need, daily, underfunded: need !== null && daily !== null && daily < need * 0.8 };
}

/* ------------------------------------------- budget tiers ------------------------------------------- */

export type Tier = 'core' | 'test' | 'experiment';
export const TIER_LABEL: Record<Tier, string> = { core: 'Kerne (70 %)', test: 'Test (20 %)', experiment: 'Eksperiment (10 %)' };

/** From the campaign's name: "test"/"A/B" → test, "eksperiment"/"exp"/"ny" → experiment, else core. */
export function tierOf(c: SnapCampaign): Tier {
  if (/\b(test|a\/?b|split)\b/i.test(c.name)) return 'test';
  if (/\b(eksperiment\w*|experiment\w*|exp|pilot|ny|new|beta)\b/i.test(c.name)) return 'experiment';
  return 'core';
}

export function tierSplit(s: MetaSnapshot) {
  const spend: Record<Tier, number> = { core: 0, test: 0, experiment: 0 };
  for (const c of s.campaigns) spend[tierOf(c)] += metricsOfCampaign(s, c.id).spend;
  const total = spend.core + spend.test + spend.experiment;
  const share = (t: Tier) => (total > 0 ? spend[t] / total : 0);
  return {
    spend,
    total,
    share: { core: share('core'), test: share('test'), experiment: share('experiment') },
    target: TIER_SPLIT,
    /** Off by more than 15 points somewhere. */
    off: total > 0 && (Math.abs(share('core') - TIER_SPLIT.core) > 0.15 || share('test') + share('experiment') < 0.1),
  };
}

/* ------------------------------------------ creative checks ------------------------------------------ */

/** A collection, category or search page – not a product page (Qwestyon: −24 % ROAS). */
export function isCategoryUrl(url: string | undefined): boolean {
  if (!url) return false;
  try {
    const u = new URL(url);
    const p = u.pathname.toLowerCase();
    if (u.searchParams.has('q') || u.searchParams.has('s') || /\/(search|soeg|søg)\b/.test(p)) return true;
    if (/\/(collections?|kategori(er)?|category|categories|c|shop|alle|all|tilbud|kampagne|sale|udsalg)\/?[^/]*\/?$/.test(p) && !/\/(products?|produkt|p|item|vare)\//.test(p)) return true;
    return p === '/' || p === '';
  } catch {
    return false;
  }
}

const VERTICAL = (a: number) => a <= 0.65;
const storyShare = (ad: SnapAd) => {
  const total = ad.placements.reduce((t, p) => t + p.spend, 0);
  const story = ad.placements.filter((p) => /story|reels/i.test(p.key)).reduce((t, p) => t + p.spend, 0);
  return total > 0 ? story / total : 0;
};

export interface CreativeFlags {
  /** Runs in Stories/Reels (share of spend) without a 9:16 asset. */
  noVertical: number | null;
  categoryPage: boolean;
  /** Retargeting with one image (Qwestyon: 2–3 images). */
  singleImageRetargeting: boolean;
  belowAverage: string[];
}

export function creativeFlags(ad: SnapAd, stage: FunnelStage): CreativeFlags {
  const c = ad.creative;
  const share = storyShare(ad);
  const hasVertical = !!c && (c.placementRules > 0 || c.aspects.some(VERTICAL) || c.format === 'catalog');
  const below = [
    ['kvalitet', ad.now.qualityRanking],
    ['engagement', ad.now.engagementRanking],
    ['konvertering', ad.now.conversionRanking],
  ]
    .filter(([, v]) => typeof v === 'string' && v.startsWith('BELOW'))
    .map(([k]) => k as string);
  return {
    noVertical: c && share >= 0.1 && !hasVertical && (c.aspects.length > 0 || c.format === 'image' || c.format === 'video') ? share : null,
    categoryPage: !!c && c.format !== 'catalog' && isCategoryUrl(c.link),
    singleImageRetargeting: !!c && isWarm(stage) && (c.format === 'image' || c.format === 'video'),
    belowAverage: ad.now.impressions >= 500 ? below : [],
  };
}

/* --------------------------------------------- the audit --------------------------------------------- */

export type CheckStatus = 'pass' | 'warn' | 'fail' | 'unknown';
export interface Check {
  id: MetaCheckId;
  title: string;
  status: CheckStatus;
  detail: string;
  /** Ads, ad sets or campaigns it concerns. */
  items: { id: string; name: string; note?: string }[];
  /** Spend in the period that the finding concerns – for the order of what to do first. */
  spendAtStake: number;
  ruleId: string;
  /** Which weak number it helps: reach, click-through or conversion. */
  lever: 'reach' | 'ctr' | 'conversion' | 'efficiency';
}

export interface AdView {
  ad: SnapAd;
  adset?: SnapAdset;
  campaign?: SnapCampaign;
  stage: FunnelStage;
  fatigue: Fatigue;
  flags: CreativeFlags;
}

export function periodDays(s: MetaSnapshot) {
  return Math.round((Date.parse(s.range.to) - Date.parse(s.range.from)) / 86_400_000) + 1;
}

export function adViews(s: MetaSnapshot): AdView[] {
  const days = periodDays(s);
  return s.ads.map((ad) => {
    const adset = s.adsets.find((x) => x.id === ad.adsetId);
    const campaign = s.campaigns.find((x) => x.id === ad.campaignId);
    const stage = adset ? stageOf(adset, s.audiences, campaign) : 'cold';
    return { ad, adset, campaign, stage, fatigue: fatigueOf(ad, stage, days), flags: creativeFlags(ad, stage) };
  });
}

export interface Audit {
  score: number;
  checks: Check[];
  weakest: { lever: 'reach' | 'ctr' | 'conversion'; label: string; why: string } | null;
  /** The three things to do first. */
  top: Check[];
  funnel: { stage: FunnelStage; label: string; adsets: number; metrics: MetaMetricsLite; share: number }[];
  tiers: ReturnType<typeof tierSplit>;
  total: MetaMetricsLite;
}

/** "1 annonce" / "3 annoncer". */
const n = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

const check = (c: Omit<Check, 'title' | 'ruleId'> & { ruleId: string; title?: string }): Check => ({ title: c.title ?? ruleById(c.ruleId)?.rule.split(/[.:–]/)[0] ?? c.id, ...c });

export function audit(s: MetaSnapshot, feed?: MetaFeedSample | null): Audit {
  const views = adViews(s);
  const live = views.filter((v) => isLive(v.ad.effectiveStatus));
  const spending = views.filter((v) => v.ad.now.spend > 0);
  const total = sumMetrics(s.ads.map((a) => a.now));
  const checks: Check[] = [];
  const sp = (list: AdView[]) => list.reduce((t, v) => t + v.ad.now.spend, 0);

  // 9:16 for Stories and Reels.
  const noVert = spending.filter((v) => v.flags.noVertical !== null);
  checks.push(
    check({
      id: 'vertical_variant',
      ruleId: 'vertical_9_16',
      title: '9:16-version til Stories og Reels',
      status: noVert.length ? 'fail' : spending.length ? 'pass' : 'unknown',
      detail: noVert.length ? `${n(noVert.length, 'annonce', 'annoncer')} bruger penge i Stories/Reels uden en lodret (9:16) version – de vises med bjælker, og pris og logo kan forsvinde bag knapperne.` : 'Annoncerne i Stories/Reels har en lodret version (eller kører ikke dér).',
      items: noVert.map((v) => ({ id: v.ad.id, name: v.ad.name, note: `${Math.round(v.flags.noVertical! * 100)} % af forbruget i Stories/Reels` })),
      spendAtStake: noVert.reduce((t, v) => t + v.ad.now.spend * (v.flags.noVertical ?? 0), 0),
      lever: 'ctr',
    }),
  );

  // Product page, not category page.
  const cat = spending.filter((v) => v.flags.categoryPage);
  checks.push(
    check({
      id: 'product_page',
      ruleId: 'product_page',
      title: 'Annoncer til produktsider – ikke kategorisider',
      status: cat.length ? 'fail' : spending.length ? 'pass' : 'unknown',
      detail: cat.length ? `${n(cat.length, 'annonce', 'annoncer')} sender trafik til en kategori-, kampagne- eller forside. Qwestyon målte −24 % ROAS for kategorisider.` : 'Annoncerne linker til produktsider (katalogannoncer bruger feedets link).',
      items: cat.map((v) => ({ id: v.ad.id, name: v.ad.name, note: v.ad.creative?.link })),
      spendAtStake: sp(cat),
      lever: 'conversion',
    }),
  );

  // 2–3 images in retargeting.
  const single = spending.filter((v) => v.flags.singleImageRetargeting);
  const warmSpending = spending.filter((v) => isWarm(v.stage));
  checks.push(
    check({
      id: 'retargeting_multi_image',
      ruleId: 'retargeting_2_3_images',
      title: '2–3 billeder i retargeting',
      status: !warmSpending.length ? 'unknown' : single.length ? 'warn' : 'pass',
      detail: !warmSpending.length ? 'Ingen retargeting med forbrug i perioden.' : single.length ? `${n(single.length, 'retargeting-annonce', 'retargeting-annoncer')} viser ét billede/én video. Karrusel eller katalog med flere vinkler: +33 % ROAS.` : 'Retargeting viser flere billeder.',
      items: single.map((v) => ({ id: v.ad.id, name: v.ad.name })),
      spendAtStake: sp(single),
      lever: 'conversion',
    }),
  );

  // Fatigue.
  const tired = spending.filter((v) => v.fatigue.level === 'fatigued');
  const watch = spending.filter((v) => v.fatigue.level === 'watch');
  checks.push(
    check({
      id: 'frequency',
      ruleId: 'ad_fatigue',
      title: 'Annoncetræthed og frekvens',
      status: tired.length ? 'fail' : watch.length ? 'warn' : spending.length ? 'pass' : 'unknown',
      detail: tired.length || watch.length ? `${n(tired.length, 'træt', 'trætte')} og ${watch.length} at holde øje med – høj frekvens, faldende klikrate eller stigende klikpris.` : 'Ingen tegn på træthed.',
      items: [...tired, ...watch].map((v) => ({ id: v.ad.id, name: v.ad.name, note: v.fatigue.reasons.join(', ') })),
      spendAtStake: sp(tired) + sp(watch) / 2,
      lever: 'reach',
    }),
  );

  // A/B test always on: live ad sets with 2+ live ads.
  const liveSets = s.adsets.filter((a) => isLive(a.effectiveStatus));
  const testing = liveSets.filter((a) => live.filter((v) => v.ad.adsetId === a.id).length >= 2);
  checks.push(
    check({
      id: 'ab_test_live',
      ruleId: 'ab_always_on',
      title: 'A/B-test kørende',
      status: !liveSets.length ? 'unknown' : testing.length ? 'pass' : 'warn',
      detail: !liveSets.length ? 'Ingen aktive annoncesæt.' : testing.length ? `${testing.length} af ${liveSets.length} aktive annoncesæt har mindst to annoncer, der konkurrerer.` : 'Ingen aktive annoncesæt har to annoncer at sammenligne – der testes ikke.',
      items: liveSets.filter((a) => !testing.includes(a)).map((a) => ({ id: a.id, name: a.name })),
      spendAtStake: liveSets.filter((a) => !testing.includes(a)).reduce((t, a) => t + metricsOfAdset(s, a.id).spend, 0) * 0.2,
      lever: 'ctr',
    }),
  );

  // CTA test.
  const ctaSets = liveSets.filter((a) => new Set(live.filter((v) => v.ad.adsetId === a.id).map((v) => v.ad.creative?.cta).filter(Boolean)).size >= 2);
  checks.push(
    check({
      id: 'cta_test',
      ruleId: 'ab_themes',
      title: 'Forskellige CTA\'er testes',
      status: !liveSets.length ? 'unknown' : ctaSets.length ? 'pass' : 'warn',
      detail: ctaSets.length ? `${ctaSets.length} annoncesæt tester forskellige knapper (fx "Køb nu" mod "Læs mere").` : 'Alle aktive annoncer i hvert annoncesæt bruger samme knap – stærk mod blød CTA er en af Mojos fire testtemaer.',
      items: [],
      spendAtStake: 0,
      lever: 'ctr',
    }),
  );

  // Separate creative for strangers and warm audiences.
  const warmCreatives = new Set(spending.filter((v) => isWarm(v.stage)).map((v) => v.ad.creative?.id).filter(Boolean));
  const shared = spending.filter((v) => !isWarm(v.stage) && warmCreatives.has(v.ad.creative?.id));
  const stages = new Set(spending.map((v) => FRIEND[v.stage]));
  checks.push(
    check({
      id: 'funnel_creative',
      ruleId: 'three_friends',
      title: 'Eget budskab til fremmede, bekendte og kunder',
      status: !spending.length ? 'unknown' : shared.length ? 'warn' : stages.size < 2 ? 'warn' : 'pass',
      detail: shared.length
        ? `${n(shared.length, 'annonce', 'annoncer')} bruger samme creative til både fremmede og varme målgrupper.`
        : stages.size < 2
          ? `Al trafik går til én gruppe (${[...stages].map((x) => ({ strangers: 'fremmede', acquaintances: 'bekendte', bffs: 'kunder' })[x]).join(', ')}). Der mangler ${stages.has('strangers') ? 'retargeting af bekendte og kunder' : 'prospektering af nye'}.`
          : 'Fremmede og varme målgrupper får hver deres annoncer.',
      items: shared.map((v) => ({ id: v.ad.id, name: v.ad.name })),
      spendAtStake: sp(shared),
      lever: 'conversion',
    }),
  );

  // Audiences: 1 % lookalike and site visitors.
  const aud = s.audiences;
  const used = new Set(liveSets.flatMap((a) => a.targeting.customAudiences.map((x) => x.id)));
  const lal = aud?.filter((a) => a.subtype === 'LOOKALIKE') ?? [];
  const lal1 = lal.filter((a) => (a.lookalikeRatio ?? 1) <= 0.011);
  checks.push(
    check({
      id: 'lookalike_1pct',
      ruleId: 'lookalike_1pct',
      title: '1 % lookalike af de bedste kunder',
      status: aud === null ? 'unknown' : lal1.some((a) => used.has(a.id)) ? 'pass' : lal1.length ? 'warn' : 'fail',
      detail: aud === null ? 'Målgrupperne kunne ikke læses med dette token.' : lal1.some((a) => used.has(a.id)) ? 'En 1 % lookalike er i brug.' : lal1.length ? 'Der findes en 1 % lookalike, men den bruges ikke i et aktivt annoncesæt.' : lal.length ? `Der er ${lal.length} lookalikes, men ingen på 1 %.` : 'Ingen lookalike-målgrupper.',
      items: lal.map((a) => ({ id: a.id, name: a.name, note: a.lookalikeRatio !== undefined ? `${Math.round(a.lookalikeRatio * 100)} %` : undefined })),
      spendAtStake: 0,
      lever: 'reach',
    }),
  );
  const site = aud?.filter((a) => a.subtype === 'WEBSITE') ?? [];
  checks.push(
    check({
      id: 'site_visitors_audience',
      ruleId: 'custom_audiences',
      title: 'Målgruppe af websitebesøgende i brug',
      status: aud === null ? 'unknown' : site.some((a) => used.has(a.id)) ? 'pass' : site.length ? 'warn' : 'fail',
      detail: aud === null ? 'Målgrupperne kunne ikke læses med dette token.' : site.some((a) => used.has(a.id)) ? 'Websitebesøgende retargetes.' : site.length ? 'Der findes målgrupper af besøgende, men ingen bruges i et aktivt annoncesæt.' : 'Ingen målgruppe af websitebesøgende (fx 90 dage, kurv-forladere).',
      items: site.map((a) => ({ id: a.id, name: a.name, note: a.retentionDays ? `${a.retentionDays} dage` : undefined })),
      spendAtStake: 0,
      lever: 'conversion',
    }),
  );

  // Prospecting that also reaches buyers.
  const subtypeOf = new Map((aud ?? []).map((x) => [x.id, x.subtype]));
  const strangerSets = liveSets.filter((a) => FRIEND[stageOf(a, aud, s.campaigns.find((c) => c.id === a.campaignId))] === 'strangers');
  const noExclusion = strangerSets.filter((a) => !a.targeting.excludedAudiences.some((x) => /k[øo]b(er|t)?|kunde|customer|purchas|buyer/i.test(x.name) || ['CUSTOM', 'OFFLINE_CONVERSION'].includes(subtypeOf.get(x.id) ?? '')));
  checks.push(
    check({
      id: 'exclude_buyers',
      ruleId: 'exclude_buyers',
      title: 'Købere udelukket fra prospektering',
      status: !strangerSets.length ? 'unknown' : noExclusion.length ? 'warn' : 'pass',
      detail: !strangerSets.length ? 'Ingen aktive prospekterings-annoncesæt.' : noExclusion.length ? `${n(noExclusion.length, 'prospekterings-annoncesæt', 'prospekterings-annoncesæt')} udelukker ikke købere/kunder – I betaler for at vise "kom og køb" til dem, der lige har købt.` : 'Prospektering udelukker købere.',
      items: noExclusion.map((a) => ({ id: a.id, name: a.name })),
      spendAtStake: noExclusion.reduce((t, a) => t + metricsOfAdset(s, a.id).spend, 0) * 0.05,
      lever: 'efficiency',
    }),
  );

  // Budget tiers.
  const tiers = tierSplit(s);
  checks.push(
    check({
      id: 'budget_tiers',
      ruleId: 'tiers_70_20_10',
      title: 'Budget fordelt 70/20/10',
      status: tiers.total === 0 ? 'unknown' : tiers.off ? 'warn' : 'pass',
      detail:
        tiers.total === 0
          ? 'Intet forbrug i perioden.'
          : `Kerne ${Math.round(tiers.share.core * 100)} %, test ${Math.round(tiers.share.test * 100)} %, eksperiment ${Math.round(tiers.share.experiment * 100)} % (mål 70/20/10). Kampagner med "test" eller "eksperiment" i navnet tælles som test/eksperiment.`,
      items: [],
      spendAtStake: tiers.off ? tiers.total * 0.1 : 0,
      lever: 'efficiency',
    }),
  );

  // Learning phase and the budget for it.
  const limited = liveSets.filter((a) => a.learningStatus === 'FAIL');
  const learning = liveSets.filter((a) => a.learningStatus === 'LEARNING');
  checks.push(
    check({
      id: 'learning_phase',
      ruleId: 'learning_phase',
      title: 'Læringsfasen',
      status: limited.length ? 'fail' : learning.length ? 'warn' : liveSets.some((a) => a.learningStatus) ? 'pass' : 'unknown',
      detail: limited.length || learning.length ? `${limited.length} med begrænset læring, ${learning.length} i læringsfasen – lad dem være, eller saml dem.` : 'De aktive annoncesæt er ude af læringsfasen.',
      items: [...limited, ...learning].map((a) => ({ id: a.id, name: a.name, note: a.learningStatus === 'FAIL' ? 'Begrænset læring' : `I læring${a.learningConversions !== undefined ? ` (${a.learningConversions} hændelser)` : ''}` })),
      spendAtStake: limited.reduce((t, a) => t + metricsOfAdset(s, a.id).spend, 0),
      lever: 'efficiency',
    }),
  );
  const under = liveSets.map((a) => ({ a, l: learningOf(s, a) })).filter((x) => x.l.underfunded);
  checks.push(
    check({
      id: 'learning_budget',
      ruleId: 'learning_budget',
      title: 'Budget nok til 50 køb om ugen',
      status: !liveSets.length ? 'unknown' : under.length ? 'warn' : 'pass',
      detail: under.length ? `${n(under.length, 'annoncesæt', 'annoncesæt')} har for lidt budget til ca. 50 køb på 7 dage ved deres nuværende CPA – saml dem, eller hæv budgettet.` : 'Annoncesættene har budget nok til at lære (eller har ingen køb endnu).',
      items: under.map(({ a, l }) => ({ id: a.id, name: a.name, note: `${Math.round(l.daily ?? 0)} pr. dag – behøver ca. ${Math.round(l.neededDaily ?? 0)}` })),
      spendAtStake: under.reduce((t, x) => t + metricsOfAdset(s, x.a.id).spend, 0) * 0.3,
      lever: 'efficiency',
    }),
  );

  // Catalog: volume and video.
  const catalogLive = live.filter((v) => v.ad.creative?.format === 'catalog');
  checks.push(
    check({
      id: 'catalog_volume',
      ruleId: 'more_live_catalog_ads',
      title: 'Mange levende katalogannoncer',
      status: !catalogLive.length ? 'warn' : catalogLive.length >= 10 ? 'pass' : 'warn',
      detail: catalogLive.length ? `${n(catalogLive.length, 'aktiv katalogannonce', 'aktive katalogannoncer')}. Topannoncører har i snit 67 (bundannoncører 39) – flere designs/sæt fra samme feed giver flere chancer uden produktion.` : 'Ingen aktive katalogannoncer – Qwestyon målte +23 % ROAS og −37 % CPA mod statiske billeder.',
      items: [],
      spendAtStake: catalogLive.length ? 0 : total.spend * 0.1,
      lever: 'conversion',
    }),
  );
  const videoLive = live.some((v) => v.ad.creative?.format === 'video') || live.some((v) => v.ad.creative?.format === 'catalog' && /video/i.test(v.ad.name));
  checks.push(
    check({
      id: 'catalog_video',
      ruleId: 'catalog_video',
      title: 'Video ved siden af de statiske',
      status: videoLive ? 'pass' : 'warn',
      detail: videoLive ? 'Der kører video.' : 'Ingen aktive videoannoncer. Et skabelonbaseret videosæt fra kataloget: −50 % pris pr. køb i Qwestyons data.',
      items: [],
      spendAtStake: videoLive ? 0 : total.spend * 0.05,
      lever: 'ctr',
    }),
  );

  // Tracking.
  const noValue = total.purchases > 0 && total.revenue === 0;
  const noPurchases = total.spend > 500 && total.purchases === 0;
  checks.push(
    check({
      id: 'tracking',
      ruleId: 'pixel_capi',
      title: 'Køb og værdi spores',
      status: noPurchases ? 'fail' : noValue ? 'fail' : total.spend > 0 ? 'pass' : 'unknown',
      detail: noPurchases ? 'Der er brugt penge, men Meta ser ingen køb – tjek pixel og Conversions API.' : noValue ? 'Meta ser køb, men ingen værdi – Meta kan ikke optimere efter ROAS.' : 'Køb og konverteringsværdi kommer igennem.',
      items: [],
      spendAtStake: noPurchases || noValue ? total.spend : 0,
      lever: 'efficiency',
    }),
  );

  // Relevance diagnostics.
  const weak = spending.filter((v) => v.flags.belowAverage.length);
  checks.push(
    check({
      id: 'relevance',
      ruleId: 'relevance_diagnostics',
      title: 'Relevansdiagnoser',
      status: weak.length ? 'warn' : spending.some((v) => v.ad.now.qualityRanking) ? 'pass' : 'unknown',
      detail: weak.length ? `${n(weak.length, 'annonce', 'annoncer')} ligger under gennemsnittet hos Meta (kvalitet = creative, konvertering = tilbud/landingsside).` : 'Ingen annoncer under gennemsnittet (eller for få visninger til en vurdering).',
      items: weak.map((v) => ({ id: v.ad.id, name: v.ad.name, note: `under gennemsnittet: ${v.flags.belowAverage.join(', ')}` })),
      spendAtStake: sp(weak),
      lever: 'ctr',
    }),
  );

  // Feed (only with a sample).
  if (feed) {
    const n = feed.products.length || 1;
    const withSale = feed.products.filter((p) => p.salePrice).length;
    const withBrand = feed.products.filter((p) => p.brand).length;
    const badLinks = feed.products.filter((p) => isCategoryUrl(p.url));
    checks.push(
      check({ id: 'feed_sale_price', ruleId: 'show_saving', title: 'sale_price i feedet', status: withSale ? 'pass' : 'warn', detail: `${withSale} af ${feed.products.length} produkter i stikprøven har en tilbudspris. Uden sale_price kan katalogannoncen ikke vise besparelsen.`, items: [], spendAtStake: 0, lever: 'conversion' }),
      check({ id: 'feed_brand', ruleId: 'brand_field', title: 'brand i feedet', status: withBrand / n >= 0.9 ? 'pass' : withBrand / n >= 0.5 ? 'warn' : 'fail', detail: `${withBrand} af ${feed.products.length} produkter har brand.`, items: [], spendAtStake: 0, lever: 'ctr' }),
      check({ id: 'feed_links', ruleId: 'product_page', title: 'Feedets links går til produktsider', status: badLinks.length ? 'fail' : 'pass', detail: badLinks.length ? `${badLinks.length} produkter linker til en kategori- eller søgeside.` : 'Alle links i stikprøven går til produktsider.', items: badLinks.slice(0, 20).map((p) => ({ id: p.id, name: p.name, note: p.url })), spendAtStake: 0, lever: 'conversion' }),
    );
  }

  // Score: pass = 1, warn = 0.5, fail = 0; unknown counts not.
  const known = checks.filter((c) => c.status !== 'unknown');
  const score = known.length ? Math.round((known.reduce((t, c) => t + (c.status === 'pass' ? 1 : c.status === 'warn' ? 0.5 : 0), 0) / known.length) * 100) : 0;

  // The weakest number (Mojo: pick the tactics that address it). Benchmarks are practice, not from the guides.
  const ctr = linkCtr(total);
  const conv = cvr(total);
  const weekFreq = total.reach > 0 ? (total.impressions / total.reach) * Math.min(1, 7 / periodDays(s)) : null;
  const scores = [
    { lever: 'ctr' as const, gap: ctr === null ? 0 : Math.max(0, 1 - ctr / 0.01), label: 'Klikrate', why: ctr === null ? '' : `link-CTR ${(ctr * 100).toFixed(2).replace('.', ',')} % (tommelfingerregel: ca. 1 %)` },
    { lever: 'conversion' as const, gap: conv === null ? 0 : Math.max(0, 1 - conv / 0.02), label: 'Konvertering', why: conv === null ? '' : `${(conv * 100).toFixed(1).replace('.', ',')} % af klikkene køber (tommelfingerregel: ca. 2 %)` },
    { lever: 'reach' as const, gap: weekFreq === null ? 0 : Math.max(0, weekFreq / 3 - 1), label: 'Rækkevidde', why: weekFreq === null ? '' : `frekvens ${weekFreq.toFixed(1).replace('.', ',')} pr. uge – de samme ser annoncerne igen og igen` },
  ].sort((a, b) => b.gap - a.gap);
  const weakest = total.spend > 0 && scores[0]!.gap > 0.15 ? { lever: scores[0]!.lever, label: scores[0]!.label, why: scores[0]!.why } : null;

  const order = (c: Check) => (c.status === 'fail' ? 2 : c.status === 'warn' ? 1 : 0) * 1e9 + (weakest && c.lever === weakest.lever ? 1e8 : 0) + c.spendAtStake;
  const top = checks.filter((c) => c.status === 'fail' || c.status === 'warn').sort((a, b) => order(b) - order(a)).slice(0, 3);

  // The funnel.
  const funnelMap = new Map<FunnelStage, { adsets: Set<string>; metrics: MetaMetricsLite[] }>();
  for (const v of views) {
    const f = funnelMap.get(v.stage) ?? { adsets: new Set<string>(), metrics: [] };
    f.adsets.add(v.ad.adsetId);
    f.metrics.push(v.ad.now);
    funnelMap.set(v.stage, f);
  }
  const funnel = (['advantage', 'cold', 'lookalike', 'warm', 'customers'] as FunnelStage[])
    .filter((st) => funnelMap.has(st))
    .map((st) => {
      const m = sumMetrics(funnelMap.get(st)!.metrics);
      return { stage: st, label: STAGE_LABEL[st], adsets: funnelMap.get(st)!.adsets.size, metrics: m, share: total.spend > 0 ? m.spend / total.spend : 0 };
    });

  return { score, checks, weakest, top, funnel, tiers, total };
}

/* ---------------------------------------------- A/B test ---------------------------------------------- */

/** Two-sided p-value of a two-proportion z-test. */
export function twoProportionP(x1: number, n1: number, x2: number, n2: number): number | null {
  if (n1 <= 0 || n2 <= 0) return null;
  const p = (x1 + x2) / (n1 + n2);
  const se = Math.sqrt(p * (1 - p) * (1 / n1 + 1 / n2));
  if (se === 0) return null;
  const z = Math.abs(x1 / n1 - x2 / n2) / se;
  // Normal CDF via erf approximation (Abramowitz–Stegun 7.1.26).
  const t = 1 / (1 + 0.3275911 * (z / Math.SQRT2));
  const erf = 1 - (((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t) * Math.exp(-((z / Math.SQRT2) ** 2));
  return Math.max(0, Math.min(1, 1 - erf));
}

export interface AbResult {
  metric: 'ctr' | 'cvr';
  a: { rate: number | null; roas: number | null; cpa: number | null };
  b: { rate: number | null; roas: number | null; cpa: number | null };
  pValue: number | null;
  winner: 'a' | 'b' | null;
  /** Enough time (≈ two weeks) and events to call it. */
  enough: boolean;
  verdict: string;
}

/** Mojo: one variable at a time, about two weeks before judging. Click-through on impressions; purchases on link clicks. */
export function abTest(a: MetaAdMetrics, b: MetaAdMetrics, days: number, metric: 'ctr' | 'cvr' = 'cvr'): AbResult {
  const [xa, na, xb, nb] = metric === 'ctr' ? [a.linkClicks, a.impressions, b.linkClicks, b.impressions] : [a.purchases, a.linkClicks, b.purchases, b.linkClicks];
  const p = twoProportionP(xa, na, xb, nb);
  const rate = (x: number, n: number) => (n > 0 ? x / n : null);
  const ra = rate(xa, na);
  const rb = rate(xb, nb);
  const enoughEvents = metric === 'ctr' ? xa + xb >= 100 : xa + xb >= 30;
  const winner = p !== null && p < 0.05 && ra !== null && rb !== null && ra !== rb ? (ra > rb ? 'a' : 'b') : null;
  const verdict =
    days < 14 && !winner
      ? `For tidligt: testen har kørt ${days} dage – Mojo anbefaler ca. to uger, før I dømmer.`
      : !enoughEvents
        ? `For få ${metric === 'ctr' ? 'klik' : 'køb'} til en sikker vinder (${xa + xb} i alt).`
        : winner
          ? `${winner === 'a' ? 'A' : 'B'} vinder på ${metric === 'ctr' ? 'klikrate' : 'konverteringsrate'} (p = ${p!.toFixed(3).replace('.', ',')}).${days < 14 ? ' Lad den køre de to uger ud for at være sikker.' : ''}`
          : `Ingen sikker forskel (p = ${p === null ? '–' : p.toFixed(2).replace('.', ',')}). Lad den køre, eller test en større forskel.`;
  return { metric, a: { rate: ra, roas: roas(a), cpa: cpa(a) }, b: { rate: rb, roas: roas(b), cpa: cpa(b) }, pValue: p, winner, enough: days >= 14 && enoughEvents, verdict };
}
