/**
 * The Meta pages' and tools' second layer of analysis (on top of analysis.ts), pure and tested:
 * - segments: where the money goes by age, gender, placement, device, region or hour – and which
 *   segments waste it or carry the account,
 * - the daily table with or without retargeting, and Meta against Microsoft and the shop,
 * - A/B tests per ad set with Mojo's rules, and which test themes are not being tested,
 * - audiences: where each is used and what it gives, and prospecting that does not exclude buyers,
 * - a budget shift from weak to strong ad sets in steps of at most 20 %,
 * - a copy check against the playbook (length, price, saving, proof, CTA strength),
 * - a season / Black Week checklist (Qwestyon).
 */
import { abTest, budgetOf, FRIEND, isLive, isWarm, learningOf, metricsOfAdset, periodDays, roas, stageOf, sumMetrics, type AbResult, type AdView, type FunnelStage } from './analysis';
import type { MetaAdMetrics, MetaFeedSample, MetaMetricsLite, MetaSnapshot, SnapAudience } from './types';

/* ----------------------------------------------- segments ----------------------------------------------- */

const PLACEMENT_DA: Record<string, string> = {
  'facebook · feed': 'Facebook-feed',
  'facebook · facebook_reels': 'Facebook Reels',
  'facebook · facebook_stories': 'Facebook Stories',
  'facebook · marketplace': 'Marketplace',
  'facebook · video_feeds': 'Facebook-videofeeds',
  'facebook · right_hand_column': 'Højre kolonne',
  'facebook · search': 'Facebook-søgning',
  'facebook · instream_video': 'In-stream video',
  'instagram · feed': 'Instagram-feed',
  'instagram · instagram_stories': 'Instagram Stories',
  'instagram · instagram_reels': 'Instagram Reels',
  'instagram · instagram_explore': 'Instagram Udforsk',
  'instagram · instagram_explore_grid_home': 'Instagram Udforsk',
  'instagram · instagram_profile_feed': 'Instagram-profilfeed',
  'audience_network · classic': 'Audience Network',
  'audience_network · rewarded_video': 'Audience Network (video)',
  'messenger · messenger_inbox': 'Messenger',
  'messenger · messenger_stories': 'Messenger Stories',
  'threads · threads_feed': 'Threads',
};

/** A segment key from Meta in Danish. */
export function segmentLabel(by: string, key: string): string {
  if (by === 'gender') return { male: 'Mænd', female: 'Kvinder', unknown: 'Ukendt' }[key] ?? key;
  if (by === 'age_gender') return key.split(' · ').map((p) => ({ male: 'mænd', female: 'kvinder', unknown: 'ukendt' })[p] ?? p).join(' · ');
  if (by === 'placement') return PLACEMENT_DA[key] ?? key.replace(/_/g, ' ');
  if (by === 'device') return { mobile_app: 'Mobil (app)', mobile_web: 'Mobil (web)', desktop: 'Computer' }[key] ?? key;
  if (by === 'hour') {
    const h = /^(\d{2})/.exec(key)?.[1];
    return h ? `${h}–${String((Number(h) + 1) % 24).padStart(2, '0')}` : key;
  }
  return key;
}

export interface SegmentRow {
  key: string;
  label: string;
  metrics: MetaMetricsLite;
  share: number;
  roas: number | null;
  /** waste: a real share of the money at much lower ROAS; strong: much better than average. */
  verdict: 'waste' | 'strong' | 'ok' | 'small';
}

export function segments(by: string, rows: { key: string; metrics: MetaMetricsLite }[]): { rows: SegmentRow[]; average: number | null } {
  const total = sumMetrics(rows.map((r) => r.metrics));
  const avg = roas(total);
  const cpaAvg = total.purchases > 0 ? total.spend / total.purchases : null;
  return {
    average: avg,
    rows: rows
      .map((r) => {
        const share = total.spend > 0 ? r.metrics.spend / total.spend : 0;
        const ro = roas(r.metrics);
        const noSales = r.metrics.purchases === 0 && cpaAvg !== null && r.metrics.spend >= 2 * cpaAvg;
        const verdict: SegmentRow['verdict'] =
          share < 0.03 && !noSales ? 'small' : noSales || (avg !== null && ro !== null && share >= 0.05 && ro < avg * 0.6) ? 'waste' : avg !== null && ro !== null && ro >= avg * 1.3 ? 'strong' : 'ok';
        return { key: r.key, label: segmentLabel(by, r.key), metrics: r.metrics, share, roas: ro, verdict };
      })
      .sort((a, b) => b.metrics.spend - a.metrics.spend),
  };
}

/* --------------------------------------------- daily & channels --------------------------------------------- */

export interface DayRow {
  date: string;
  spend: number;
  purchases: number;
  revenue: number;
  linkClicks: number;
  impressions: number;
}

/** The account per day – without the retargeting ad sets when asked. */
export function dailyRows(rows: { date: string; adsetId: string; spend: number; purchases: number; revenue: number; linkClicks: number; impressions: number }[], excludeAdsetIds: Set<string>): DayRow[] {
  const byDay = new Map<string, DayRow>();
  for (const r of rows) {
    if (excludeAdsetIds.has(r.adsetId)) continue;
    const d = byDay.get(r.date) ?? { date: r.date, spend: 0, purchases: 0, revenue: 0, linkClicks: 0, impressions: 0 };
    d.spend += r.spend;
    d.purchases += r.purchases;
    d.revenue += r.revenue;
    d.linkClicks += r.linkClicks;
    d.impressions += r.impressions;
    byDay.set(r.date, d);
  }
  return [...byDay.values()].sort((a, b) => a.date.localeCompare(b.date));
}

/** Ad sets aimed at people who know the shop (retargeting and customers). */
export function warmAdsetIds(s: MetaSnapshot): Set<string> {
  return new Set(s.adsets.filter((a) => isWarm(stageOf(a, s.audiences, s.campaigns.find((c) => c.id === a.campaignId)))).map((a) => a.id));
}

export interface ChannelDay {
  date: string;
  metaSpend: number;
  metaRevenue: number;
  msSpend: number;
  msRevenue: number;
  shopRevenue: number | null;
}

/**
 * Meta, Microsoft and the shop's own sales side by side. claimed = what the two channels together
 * credit themselves with, as a share of what the shop actually sold – over 100 % means they count
 * the same orders (each channel's attribution takes the credit).
 */
export function channelDays(meta: { date: string; spend: number; revenue: number }[], ms: { date?: string; spend?: number; revenue?: number }[], shop: { date: string; revenue: number }[] | null) {
  const dates = new Set([...meta.map((d) => d.date), ...ms.map((d) => d.date ?? '').filter(Boolean), ...(shop ?? []).map((d) => d.date)]);
  const rows: ChannelDay[] = [...dates].sort().map((date) => {
    const m = meta.find((d) => d.date === date);
    const b = ms.find((d) => d.date === date);
    const sh = shop?.find((d) => d.date === date);
    return { date, metaSpend: m?.spend ?? 0, metaRevenue: m?.revenue ?? 0, msSpend: b?.spend ?? 0, msRevenue: b?.revenue ?? 0, shopRevenue: shop ? (sh?.revenue ?? 0) : null };
  });
  const t = rows.reduce((a, r) => ({ metaSpend: a.metaSpend + r.metaSpend, metaRevenue: a.metaRevenue + r.metaRevenue, msSpend: a.msSpend + r.msSpend, msRevenue: a.msRevenue + r.msRevenue, shopRevenue: a.shopRevenue + (r.shopRevenue ?? 0) }), { metaSpend: 0, metaRevenue: 0, msSpend: 0, msRevenue: 0, shopRevenue: 0 });
  const spend = t.metaSpend + t.msSpend;
  return {
    rows,
    totals: t,
    /** Advertising cost as a share of the shop's sales (the blended view that does not trust any one channel). */
    costShare: shop && t.shopRevenue > 0 ? spend / t.shopRevenue : null,
    /** Blended ROAS: shop sales per krone on both channels. */
    blendedRoas: shop && spend > 0 ? t.shopRevenue / spend : null,
    claimed: shop && t.shopRevenue > 0 ? (t.metaRevenue + t.msRevenue) / t.shopRevenue : null,
  };
}

/* ------------------------------------------------- tests ------------------------------------------------- */

export interface AbTestView {
  adsetId: string;
  adsetName: string;
  a: { id: string; name: string; metrics: MetaAdMetrics };
  b: { id: string; name: string; metrics: MetaAdMetrics };
  days: number;
  cvr: AbResult;
  ctr: AbResult;
  status: 'early' | 'winner' | 'no_difference';
}

/** Per live ad set with two or more spending ads: the two biggest against each other. */
export function abTests(s: MetaSnapshot): AbTestView[] {
  const out: AbTestView[] = [];
  const end = Date.parse(s.range.to);
  for (const set of s.adsets.filter((x) => isLive(x.effectiveStatus))) {
    const ads = s.ads.filter((a) => a.adsetId === set.id && isLive(a.effectiveStatus) && a.now.spend > 0).sort((x, y) => y.now.spend - x.now.spend);
    if (ads.length < 2) continue;
    const [a, b] = [ads[0]!, ads[1]!];
    const started = Math.max(...[a, b].map((x) => (x.createdTime ? Date.parse(x.createdTime) : Date.parse(s.range.from))));
    const days = Math.max(1, Math.min(periodDays(s), Math.round((end - started) / 86_400_000) + 1));
    const cvr = abTest(a.now, b.now, days, 'cvr');
    const ctr = abTest(a.now, b.now, days, 'ctr');
    out.push({ adsetId: set.id, adsetName: set.name, a: { id: a.id, name: a.name, metrics: a.now }, b: { id: b.id, name: b.name, metrics: b.now }, days, cvr, ctr, status: cvr.winner ? 'winner' : !cvr.enough ? 'early' : 'no_difference' });
  }
  return out.sort((x, y) => y.a.metrics.spend + y.b.metrics.spend - (x.a.metrics.spend + x.b.metrics.spend));
}

export interface TestTheme {
  theme: 'visual' | 'message' | 'targeting' | 'cta';
  label: string;
  tested: boolean;
  evidence: string;
  next: string;
}

/** Mojo's four test themes: which the account already tests, and the next test to run. */
export function testThemes(views: AdView[]): TestTheme[] {
  const live = views.filter((v) => isLive(v.ad.effectiveStatus) && v.ad.now.spend > 0);
  const formats = new Set(live.map((v) => v.ad.creative?.format).filter(Boolean));
  const ctas = new Set(live.map((v) => v.ad.creative?.cta).filter(Boolean));
  const question = live.filter((v) => /\?/.test(v.ad.creative?.body ?? '')).length;
  const stages = new Set(live.map((v) => v.stage));
  const hasVideo = formats.has('video');
  const hasStatic = formats.has('image') || formats.has('carousel') || formats.has('catalog');
  return [
    { theme: 'visual', label: 'Visuelt', tested: hasVideo && hasStatic, evidence: `Formater i brug: ${[...formats].join(', ') || 'ingen'}`, next: hasVideo && hasStatic ? 'Test modeller mod rigtige kunder (UGC), eller farvetema fra produktet (+79 % ROAS hos Sherpa).' : 'Billede mod video: samme produkt og tekst, ét billede mod en kort video.' },
    { theme: 'message', label: 'Budskab', tested: question > 0 && question < live.length, evidence: `${question} af ${live.length} annoncer åbner med et spørgsmål/smertepunkt`, next: 'Problem/løsning ("Ondt i ryggen efter arbejdsdagen?") mod fordel ("10 års garanti, fri fragt").' },
    { theme: 'targeting', label: 'Målretning', tested: stages.has('lookalike') && (stages.has('cold') || stages.has('advantage')), evidence: `Trin i brug: ${[...stages].join(', ') || 'ingen'}`, next: stages.has('lookalike') ? 'Bred/Advantage+ mod 1 % lookalike med samme creative.' : '1 % lookalike af købere mod jeres nuværende interesser.' },
    { theme: 'cta', label: 'Knap (CTA)', tested: ctas.size >= 2, evidence: `Knapper i brug: ${[...ctas].join(', ') || 'ingen'}`, next: 'Stærk ("Køb nu") mod blød ("Læs mere") – eller hast ("kun i dag") mod fordel.' },
  ];
}

/* ----------------------------------------------- audiences ----------------------------------------------- */

const RE_BUYERS = /k[øo]b(er|t)?|kunde|customer|purchas|buyer/i;

export interface AudienceView {
  audience: SnapAudience;
  includedIn: { id: string; name: string; live: boolean }[];
  excludedIn: { id: string; name: string }[];
  metrics: MetaMetricsLite;
  kind: string;
}

const KIND_DA: Record<string, string> = { LOOKALIKE: 'Lookalike', WEBSITE: 'Websitebesøgende', CUSTOM: 'Kundeliste', ENGAGEMENT: 'Engagement', APP: 'App', OFFLINE_CONVERSION: 'Offline-køb', VIDEO: 'Videovisninger', IG_BUSINESS: 'Instagram-engagement', FB_EVENT: 'Begivenhed', LEAD_AD: 'Leads' };

export function audienceViews(s: MetaSnapshot): AudienceView[] {
  return (s.audiences ?? [])
    .map((audience) => {
      const inc = s.adsets.filter((a) => a.targeting.customAudiences.some((x) => x.id === audience.id));
      const exc = s.adsets.filter((a) => a.targeting.excludedAudiences.some((x) => x.id === audience.id));
      return {
        audience,
        includedIn: inc.map((a) => ({ id: a.id, name: a.name, live: isLive(a.effectiveStatus) })),
        excludedIn: exc.map((a) => ({ id: a.id, name: a.name })),
        metrics: sumMetrics(inc.map((a) => metricsOfAdset(s, a.id))),
        kind: KIND_DA[audience.subtype] ?? audience.subtype,
      };
    })
    .sort((a, b) => b.metrics.spend - a.metrics.spend || Number(b.includedIn.some((x) => x.live)) - Number(a.includedIn.some((x) => x.live)));
}

/** Live prospecting ad sets that do not exclude a buyers/customers audience (Mojo/practice). */
export function prospectingWithoutBuyerExclusion(s: MetaSnapshot) {
  const names = new Map((s.audiences ?? []).map((a) => [a.id, a]));
  return s.adsets.filter((a) => {
    if (!isLive(a.effectiveStatus)) return false;
    const st: FunnelStage = stageOf(a, s.audiences, s.campaigns.find((c) => c.id === a.campaignId));
    if (FRIEND[st] !== 'strangers') return false;
    return !a.targeting.excludedAudiences.some((x) => RE_BUYERS.test(x.name) || names.get(x.id)?.subtype === 'CUSTOM' || names.get(x.id)?.subtype === 'OFFLINE_CONVERSION');
  });
}

/* ---------------------------------------------- budget shift ---------------------------------------------- */

export interface BudgetMove {
  from: { id: string; name: string; level: 'adset' | 'campaign'; daily: number; roas: number | null };
  to: { id: string; name: string; level: 'adset' | 'campaign'; daily: number; roas: number | null };
  amount: number;
}

/**
 * From weak to strong: ad sets (or campaign budgets) out of the learning phase, with sales, ranked
 * by ROAS; the bottom ones give, the top ones get – at most `stepPct` of either budget per move
 * (Meta: big jumps restart learning; Click Dream: scale in steps).
 */
export function budgetPlan(s: MetaSnapshot, stepPct = 0.2, minPurchases = 5): { moves: BudgetMove[]; average: number | null; note: string } {
  type Unit = { id: string; name: string; level: 'adset' | 'campaign'; daily: number; m: MetaMetricsLite };
  const units: Unit[] = [];
  const seen = new Set<string>();
  for (const a of s.adsets.filter((x) => isLive(x.effectiveStatus))) {
    const b = budgetOf(s, a);
    if (b.daily === null) continue;
    if (b.level === 'adset') {
      if (learningOf(s, a).status === 'learning') continue;
      units.push({ id: a.id, name: a.name, level: 'adset', daily: b.daily, m: metricsOfAdset(s, a.id) });
    } else if (!seen.has(a.campaignId)) {
      seen.add(a.campaignId);
      const c = s.campaigns.find((x) => x.id === a.campaignId)!;
      const sets = s.adsets.filter((x) => x.campaignId === c.id);
      if (sets.some((x) => isLive(x.effectiveStatus) && learningOf(s, x).status === 'learning')) continue;
      units.push({ id: c.id, name: c.name, level: 'campaign', daily: b.daily, m: sumMetrics(sets.map((x) => metricsOfAdset(s, x.id))) });
    }
  }
  const ready = units.filter((u) => u.m.purchases >= minPurchases);
  const avg = roas(sumMetrics(ready.map((u) => u.m)));
  if (ready.length < 2 || avg === null) return { moves: [], average: avg, note: 'For få annoncesæt med nok køb (og ude af læringsfasen) til at flytte budget med sikkerhed.' };
  const donors = ready.filter((u) => (roas(u.m) ?? 0) < avg * 0.8).sort((a, b) => (roas(a.m) ?? 0) - (roas(b.m) ?? 0));
  const takers = ready.filter((u) => (roas(u.m) ?? 0) >= avg * 1.2).sort((a, b) => (roas(b.m) ?? 0) - (roas(a.m) ?? 0));
  const moves: BudgetMove[] = [];
  for (let i = 0; i < Math.min(donors.length, takers.length); i++) {
    const d = donors[i]!;
    const t = takers[i]!;
    const amount = Math.floor(Math.min(d.daily * stepPct, t.daily * stepPct));
    if (amount < 1) continue;
    moves.push({ from: { id: d.id, name: d.name, level: d.level, daily: d.daily, roas: roas(d.m) }, to: { id: t.id, name: t.name, level: t.level, daily: t.daily, roas: roas(t.m) }, amount });
  }
  return { moves, average: avg, note: moves.length ? `Hvert flyt er højst ${Math.round(stepPct * 100)} % af budgettet – vent 3–4 dage, før næste trin.` : 'Ingen annoncesæt ligger langt nok fra gennemsnittet til et flyt.' };
}

/* ----------------------------------------------- copy check ----------------------------------------------- */

export interface CopyFinding {
  ok: boolean;
  text: string;
}

const STRONG_CTA = new Set(['SHOP_NOW', 'BUY_NOW', 'ORDER_NOW', 'GET_OFFER', 'BOOK_TRAVEL', 'SIGN_UP']);

/**
 * Text against the playbook: what shows before "… mere" (~125 characters), headline ~40 and
 * description ~30 (Meta's recommendations), and the information that pre-qualifies the click
 * (Qwestyon: benefit, price, saving, proof, delivery) – plus pain point and CTA strength (Mojo).
 */
export function copyCheck(c: { body?: string; title?: string; description?: string; cta?: string }, stage?: FunnelStage): CopyFinding[] {
  const body = c.body ?? '';
  const all = `${body} ${c.title ?? ''} ${c.description ?? ''}`;
  const f: CopyFinding[] = [];
  f.push(body.length <= 125 ? { ok: true, text: `Primær tekst er ${body.length} tegn – vises helt i feedet.` } : { ok: false, text: `Primær tekst er ${body.length} tegn – kun de første ca. 125 vises før "… mere". Læg budskabet og tilbuddet forrest.` });
  if (c.title) f.push(c.title.length <= 40 ? { ok: true, text: `Overskrift ${c.title.length} tegn.` } : { ok: false, text: `Overskrift ${c.title.length} tegn – over ca. 40 bliver den skåret af på mobil.` });
  if (c.description) f.push(c.description.length <= 30 ? { ok: true, text: 'Beskrivelsen er kort nok.' } : { ok: false, text: `Beskrivelse ${c.description.length} tegn – Meta anbefaler ca. 30.` });
  const price = /\d[\d.,]*\s?(kr|dkk|,-)|kr\.?\s?\d/i.test(all);
  const saving = /\d+\s?%|spar\b|rabat|tilbud|før\s?\d|nu\s?\d/i.test(all);
  const proof = /⭐|★|stjerner|anmeld|trustpilot|kunder|rating|\d[,.]\d\s?(\/\s?5|af 5)/i.test(all);
  const delivery = /fri fragt|gratis fragt|levering|leveret|på lager|hurtig/i.test(all);
  const pain = /\?/.test(body);
  f.push(price ? { ok: true, text: 'Viser en pris.' } : { ok: false, text: 'Ingen pris – når kunderne sammenligner på pris, løfter prisen i annoncen køb og ROAS, selv om CTR falder (Qwestyon).' });
  f.push(saving ? { ok: true, text: 'Nævner besparelse/tilbud.' } : { ok: false, text: 'Ingen konkret besparelse – vis den præcise besparelse ("Spar 300 kr.", "-40 %") frem for bare "tilbud".' });
  f.push(proof ? { ok: true, text: 'Har social proof.' } : { ok: false, text: 'Ingen social proof – rating eller anmeldelser gav +46 % konvertering (Qwestyon).' });
  f.push(delivery ? { ok: true, text: 'Nævner levering/fragt.' } : { ok: false, text: 'Intet leveringsløfte – "fri fragt" eller levering ved prisen hjælper (Danish Endurance +51 % ROAS).' });
  if (stage && !isWarm(stage)) f.push(pain ? { ok: true, text: 'Åbner med et spørgsmål/smertepunkt.' } : { ok: false, text: 'Til fremmede: prøv at åbne med smertepunktet og vis løsningen (Mojo: problem + løsning = forvandling).' });
  if (c.cta) f.push(STRONG_CTA.has(c.cta) ? { ok: true, text: `Stærk knap (${c.cta}).` } : { ok: !!stage && !isWarm(stage), text: `Blød knap (${c.cta}) – ${stage && isWarm(stage) ? 'til varme målgrupper virker en stærk knap ("Køb nu") ofte bedre' : 'fin til fremmede, men test mod en stærk'}.` });
  return f;
}

/* --------------------------------------------- season checklist --------------------------------------------- */

export interface SeasonItem {
  id: string;
  text: string;
  status: 'done' | 'todo' | 'manual' | 'unknown';
  detail: string;
}

/** Qwestyon's Black Week / season pattern, checked where the data allows. */
export function seasonChecklist(s: MetaSnapshot, views: AdView[], feed: MetaFeedSample | null, season: { start?: string; end?: string }): SeasonItem[] {
  const liveCatalog = views.filter((v) => isLive(v.ad.effectiveStatus) && v.ad.creative?.format === 'catalog').length;
  const noVertical = views.filter((v) => v.flags.noVertical !== null).length;
  const n = feed?.products.length ?? 0;
  const sale = feed ? feed.products.filter((p) => p.salePrice).length : 0;
  const brand = feed ? feed.products.filter((p) => p.brand).length : 0;
  const alwaysOn = s.campaigns.filter((c) => isLive(c.effectiveStatus)).length;
  const dated = !!season.start && !!season.end;
  return [
    { id: 'feed_sale', text: 'sale_price udfyldt for alle nedsatte varer', status: !feed ? 'unknown' : sale > 0 ? 'done' : 'todo', detail: feed ? `${sale} af ${n} varer i stikprøven har tilbudspris` : 'Kræver adgang til kataloget (catalog_management).' },
    { id: 'feed_brand', text: 'brand udfyldt for alle varer, I forhandler', status: !feed ? 'unknown' : brand / Math.max(n, 1) >= 0.9 ? 'done' : 'todo', detail: feed ? `${brand} af ${n} har brand` : 'Kræver adgang til kataloget.' },
    { id: 'card', text: 'Sæsonvariant af et design, der allerede kører: prisen stort, præcis besparelse (badge + overstreget førpris), brandets logo', status: 'manual', detail: 'Laves i katalogdesignet (Ads Manager/feed-værktøj) – ikke som ny kampagne.' },
    { id: 'always_on', text: 'Varianten lægges i de altid-aktive kampagner, så læringen fortsætter', status: alwaysOn ? 'done' : 'todo', detail: `${alwaysOn} aktive kampagner` },
    { id: 'catalog_live', text: 'Katalogannoncer kører (flest mulige designs fra feedet)', status: liveCatalog ? 'done' : 'todo', detail: `${liveCatalog} aktive katalogannoncer` },
    { id: 'vertical', text: '9:16-version til Stories og Reels', status: noVertical ? 'todo' : 'done', detail: noVertical ? `${noVertical} annoncer mangler den` : 'OK' },
    { id: 'urgency', text: 'Hastebudskab byttes ind (fx "Bestil før d. 20. – leveret til jul", "Tilbage på lager")', status: 'manual', detail: 'Samme design, samme kampagne – kun budskabet skiftes.' },
    { id: 'schedule', text: 'Skiftet ind og ud er planlagt', status: dated ? 'done' : 'manual', detail: dated ? `${season.start} → ${season.end}` : 'Sæt start- og slutdato herover.' },
    { id: 'budget', text: 'Budgettet hæves i trin på højst 20 % op til perioden (ikke på dagen)', status: 'manual', detail: 'Store spring nulstiller læringen – start 1–2 uger før.' },
  ];
}
