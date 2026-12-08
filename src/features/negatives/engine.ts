/**
 * Negative søgeord – the rules, as pure functions (tested in src/test/negatives.test.ts).
 * One run takes every search term of the account's active campaigns and picks out the ones
 * that should be negative – without the assistant reading thousands of rows.
 *
 * How Microsoft Advertising treats negatives (Microsoft's help, "About negative keywords"):
 * - only Exact ([…]) and Phrase ("…") – there is no broad negative;
 * - negatives do NOT match close variants: a plural or misspelling needs its own negative;
 * - campaign negatives (and the lists the campaign uses) apply to every ad group; ad group
 *   negatives only to that ad group; a keyword is at most 100 characters and 10 words.
 *
 * The rules:
 * 1. Proof, per campaign and search term (summed over its ad groups): no conversion after so
 *    many clicks that a term converting like the campaign would almost surely (95 %) have
 *    converted once: P(0 in n clicks) = (1 − p)^n ≤ 5 %  ⇔  n ≥ ln 0.05 / ln(1 − p) ≈ 3 / p
 *    ("rule of three"). p is the ad group's conversion rate, else the campaign's, else the
 *    account's – the first with enough data. → Exact negative ("Sikker").
 *    Fewer clicks, but it has cost at least what a conversion normally costs → "Sandsynlig".
 *    It converts, but at least 3× as expensive per conversion (and ROAS a third) → "Vurdér".
 * 2. N-grams: the 1–3-word parts of the campaign's terms. A part that occurs in at least two
 *    terms, none of them converting, and passes the same proof on the sum → Phrase negative
 *    on the campaign. A longer part is dropped when a shorter part of it is already a
 *    candidate (the shorter blocks everything the longer does).
 * 3. Intent words (jobs, free, used, DIY, information …) in terms that never converted in
 *    the campaign → Phrase negative of the word. Jobs ticked; the rest to be judged (a shop
 *    may sell used goods, or "gratis fragt" may sell).
 * Never: a negative that would block one of the campaign's own active keywords (conflict),
 * a protected word (brand, own products), a term already stopped by a negative, or a part
 * that occurs in any search term that converted in the campaign.
 */

export type Confidence = 'sure' | 'likely' | 'review';
export type CandidateKind = 'term' | 'ngram' | 'intent' | 'cost';
export type NegMatch = 'Exact' | 'Phrase';

export interface TermInput {
  campaignId: string;
  campaignName: string;
  adGroupId: string;
  adGroupName: string;
  term: string;
  impressions: number;
  clicks: number;
  spend: number;
  conversions: number;
  revenue: number;
}

export interface CampaignInput {
  id: string;
  name: string;
  /** Search, Shopping, PerformanceMax, Audience … */
  type: string;
}

export interface Rule {
  text: string;
  matchType: NegMatch;
}

export interface Context {
  campaigns: CampaignInput[];
  /** Active keywords per campaign: [adGroupId, keyword text]. */
  keywords: Map<string, { adGroupId: string; text: string }[]>;
  /** Negatives on the campaign itself and in the lists it uses. */
  campaignNegatives: Map<string, Rule[]>;
  /** Negatives per ad group. */
  adGroupNegatives: Map<string, Rule[]>;
}

export interface Settings {
  /** Words never to make negative (brand, own products) – also not as part of a phrase. */
  protect: string[];
  /** Fewest clicks before anything is said about a term (default 5). */
  minClicks?: number;
  /** Confidence for the proof (default 0.95). */
  confidence?: number;
  /** Most candidates returned (default 2000). */
  limit?: number;
  /** Shown after amounts in the reasons, e.g. "DKK". */
  currency?: string;
}

export interface Candidate {
  id: string;
  kind: CandidateKind;
  confidence: Confidence;
  campaignId: string;
  campaignName: string;
  campaignType: string;
  /** Set: the negative goes on this ad group; unset: on the campaign. */
  adGroupId?: string;
  adGroupName?: string;
  text: string;
  matchType: NegMatch;
  /** One line in Danish: why. */
  reason: string;
  /** The search terms it blocks in the period, most spend first (all of them – `examples` shows a few). */
  blocked: string[];
  examples: string[];
  terms: number;
  clicks: number;
  spend: number;
  conversions: number;
  revenue: number;
  /** Clicks a term converting like the campaign would need before no conversion is proof. */
  needClicks: number | null;
  /** Another candidate (a phrase) already blocks everything this one blocks. */
  coveredBy?: string;
  /** Ticked to start with. */
  picked: boolean;
}

export interface Skipped {
  campaignName: string;
  text: string;
  why: string;
}

export interface RunResult {
  candidates: Candidate[];
  /** Clicks and spend per campaign and search term (`${campaignId}|${term}`), for the savings. */
  termStats: Record<string, { clicks: number; spend: number }>;
  skipped: Skipped[];
  /** Terms that cost money without converting but that no rule could prove (most spend first) – for a human or the assistant to judge by meaning. */
  unproven: { campaignId: string; campaignName: string; adGroupId?: string; adGroupName: string; term: string; clicks: number; spend: number }[];
  stats: {
    campaigns: number;
    terms: number;
    spend: number;
    /** Spend on terms without any conversion. */
    spendWithoutConversions: number;
    /** Terms left out because a negative already stops them. */
    alreadyBlocked: number;
    accountConvRate: number | null;
  };
}

/* ------------------------------------ text ------------------------------------ */

/** As Microsoft compares keywords: lower case, accents and case alike, punctuation as space. */
export function norm(text: string): string {
  return text
    .toLowerCase()
    .normalize('NFKC')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export const words = (text: string) => (text ? text.split(' ') : []);

/** Does a negative stop this search term? (Exact: the same words; Phrase: the words in order, anywhere.) */
export function blocks(n: Rule, term: string): boolean {
  const t = norm(term);
  const x = norm(n.text);
  if (!x || !t) return false;
  return n.matchType === 'Exact' ? t === x : ` ${t} `.includes(` ${x} `);
}

/** Microsoft's limits for a keyword: 100 characters and 10 words. */
export const validKeyword = (text: string) => !!text && text.length <= 100 && words(text).length <= 10;

/** Words that carry no meaning on their own – never a negative, never the edge of a phrase. */
export const STOP_WORDS = new Set(
  'og i til med for på af en et de den det der som er at om fra eller ved hos min mit mine din dit sin sit hvad hvor hvem kan vil skal nye ny nyt bedste billig billige billigt køb købe pris priser tilbud online dk the a an and or of to for in on with at by from is best buy cheap price online near me'.split(' '),
);

/** Intent words (Danish and English) and how sure a negative on them is. */
export const INTENT: { group: string; confidence: Confidence; words: string[] }[] = [
  {
    group: 'Jobsøgning',
    confidence: 'likely',
    words: ['job', 'jobs', 'stilling', 'stillinger', 'ledig stilling', 'ledige stillinger', 'jobopslag', 'ansøgning', 'karriere', 'praktikplads', 'elevplads', 'studiejob', 'løn', 'lønniveau', 'career', 'careers', 'salary', 'vacancy', 'vacancies', 'internship', 'hiring'],
  },
  {
    group: 'Gratis',
    confidence: 'review',
    words: ['gratis', 'free', 'freeware', 'gives væk', 'foræres'],
  },
  {
    group: 'Brugt/genbrug',
    confidence: 'review',
    words: ['brugt', 'brugte', 'genbrug', 'second hand', 'secondhand', 'used', 'dba', 'guloggratis', 'reshopper', 'facebook marketplace'],
  },
  {
    group: 'Leje',
    confidence: 'review',
    words: ['leje', 'lejes', 'udlejning', 'rent', 'rental'],
  },
  {
    group: 'Gør det selv',
    confidence: 'review',
    words: ['gør det selv', 'diy', 'selvbyg', 'byg selv', 'lav selv', 'how to', 'hvordan', 'tutorial', 'opskrift', 'tegning', 'tegninger'],
  },
  {
    group: 'Information',
    confidence: 'review',
    words: ['wiki', 'wikipedia', 'definition', 'betydning', 'synonym', 'oversættelse', 'pdf', 'manual', 'vejledning', 'brugsanvisning', 'opgave', 'kursus', 'uddannelse', 'test af', 'anmeldelse', 'anmeldelser', 'trustpilot'],
  },
  {
    group: 'Billeder',
    confidence: 'review',
    words: ['billede', 'billeder', 'images', 'wallpaper', 'clipart', 'png', 'svg', 'tegneserie'],
  },
];

/** The 1–3-word parts of a term, without parts that begin or end with a stop word, or that are noise. */
export function ngrams(term: string, max = 3): string[] {
  const w = words(norm(term));
  const out = new Set<string>();
  for (let n = 1; n <= max; n++)
    for (let i = 0; i + n <= w.length; i++) {
      const part = w.slice(i, i + n);
      if (STOP_WORDS.has(part[0]!) || STOP_WORDS.has(part[n - 1]!)) continue;
      if (n === 1 && (part[0]!.length < 3 || /^\d+$/.test(part[0]!))) continue;
      out.add(part.join(' '));
    }
  return [...out];
}

/* ------------------------------------ the proof ------------------------------------ */

/** Clicks after which no conversion means "not like the rest" with this confidence: ln(1 − c) / ln(1 − p). */
export function clicksForProof(p: number | null, confidence = 0.95): number | null {
  if (p === null || !(p > 0)) return null;
  if (p >= 1) return 1;
  return Math.ceil(Math.log(1 - confidence) / Math.log(1 - p));
}

interface Base {
  clicks: number;
  spend: number;
  conversions: number;
  revenue: number;
}
const add = (a: Base, b: Base): Base => ({ clicks: a.clicks + b.clicks, spend: a.spend + b.spend, conversions: a.conversions + b.conversions, revenue: a.revenue + b.revenue });
const ZERO: Base = { clicks: 0, spend: 0, conversions: 0, revenue: 0 };

/** Enough data for a conversion rate of its own: 300 clicks and 10 conversions. */
const trusted = (b: Base | undefined) => !!b && b.clicks >= 300 && b.conversions >= 10;
const rate = (b: Base) => (b.clicks > 0 ? b.conversions / b.clicks : 0);
const cpaOf = (b: Base) => (b.conversions > 0 ? b.spend / b.conversions : null);
const roasOf = (b: Base) => (b.spend > 0 && b.revenue > 0 ? b.revenue / b.spend : null);

const fmt = (v: number, d = 0) => v.toLocaleString('da-DK', { minimumFractionDigits: d, maximumFractionDigits: d });

/* ------------------------------------ the run ------------------------------------ */

interface Agg extends Base {
  term: string;
  impressions: number;
  /** Ad group id → its share. */
  groups: Map<string, { name: string } & Base>;
}

export function findNegatives(rows: TermInput[], ctx: Context, settings: Settings): RunResult {
  const confidence = settings.confidence ?? 0.95;
  const minClicks = settings.minClicks ?? 5;
  const protect = settings.protect.map(norm).filter(Boolean);
  const isProtected = (text: string) => protect.some((p) => ` ${text} `.includes(` ${p} `) || ` ${p} `.includes(` ${text} `));
  const campaigns = new Map(ctx.campaigns.map((c) => [c.id, c]));
  const skipped: Skipped[] = [];
  const candidates: Candidate[] = [];

  // Baselines: account, campaign, ad group.
  let account = ZERO;
  const byCampaign = new Map<string, Base>();
  const byGroup = new Map<string, Base>();
  // One row per campaign and term (Microsoft splits a term by the keyword it matched).
  const terms = new Map<string, Map<string, Agg>>();
  let spendTotal = 0;
  let spendWithout = 0;
  for (const r of rows) {
    if (!campaigns.has(r.campaignId)) continue;
    const t = norm(r.term);
    if (!t) continue;
    const m: Base = { clicks: r.clicks, spend: r.spend, conversions: r.conversions, revenue: r.revenue };
    account = add(account, m);
    byCampaign.set(r.campaignId, add(byCampaign.get(r.campaignId) ?? ZERO, m));
    byGroup.set(r.adGroupId, add(byGroup.get(r.adGroupId) ?? ZERO, m));
    const list = terms.get(r.campaignId) ?? new Map<string, Agg>();
    const a = list.get(t) ?? { term: t, impressions: 0, ...ZERO, groups: new Map() };
    Object.assign(a, add(a, m));
    a.impressions += r.impressions;
    const g = a.groups.get(r.adGroupId) ?? { name: r.adGroupName, ...ZERO };
    a.groups.set(r.adGroupId, { name: g.name, ...add(g, m) });
    list.set(t, a);
    terms.set(r.campaignId, list);
  }
  for (const list of terms.values())
    for (const a of list.values()) {
      spendTotal += a.spend;
      if (!a.conversions) spendWithout += a.spend;
    }

  /** The conversion rate a term is held up against: its ad group's, else its campaign's, else the account's – the first with enough data. */
  const levelOf = (campaignId: string, adGroupId?: string): { p: number | null; level: string } => {
    const g = adGroupId ? byGroup.get(adGroupId) : undefined;
    if (trusted(g)) return { p: rate(g!), level: 'annoncegruppens' };
    const c = byCampaign.get(campaignId);
    if (trusted(c)) return { p: rate(c!), level: 'kampagnens' };
    return { p: account.conversions > 0 ? rate(account) : null, level: 'kontoens' };
  };
  const pOf = (campaignId: string, adGroupId?: string) => levelOf(campaignId, adGroupId).p;
  const unit = settings.currency === 'DKK' ? 'kr.' : settings.currency;
  const money = (v: number) => `${fmt(v)}${unit ? ` ${unit}` : ''}`;
  const cpaBase = (campaignId: string) => {
    const c = byCampaign.get(campaignId);
    return (trusted(c) ? cpaOf(c!) : null) ?? cpaOf(account);
  };

  let alreadyBlocked = 0;
  let n = 0;
  const nextId = () => `n${++n}`;

  for (const [campaignId, list] of terms) {
    const c = campaigns.get(campaignId)!;
    const base = byCampaign.get(campaignId) ?? ZERO;
    const own = ctx.keywords.get(campaignId) ?? [];
    const campNeg = ctx.campaignNegatives.get(campaignId) ?? [];
    const stopped = (a: Agg) => campNeg.some((x) => blocks(x, a.term)) || [...a.groups.keys()].every((g) => (ctx.adGroupNegatives.get(g) ?? []).some((x) => blocks(x, a.term)));
    const live = [...list.values()].filter((a) => {
      if (stopped(a)) {
        alreadyBlocked++;
        return false;
      }
      return true;
    });
    // Terms that converted in the period – also ones a negative stops now: a phrase in any of them could cost sales.
    const converting = [...list.values()].filter((a) => a.conversions > 0).map((a) => ` ${a.term} `);
    const sells = (part: string) => converting.some((t) => t.includes(` ${part} `));
    const conflict = (rule: Rule, adGroupId?: string) => own.filter((k) => (!adGroupId || k.adGroupId === adGroupId) && blocks(rule, k.text)).map((k) => k.text);
    const existing = (rule: Rule, adGroupId?: string) =>
      [...campNeg, ...(adGroupId ? (ctx.adGroupNegatives.get(adGroupId) ?? []) : [])].some((x) => x.matchType === rule.matchType && norm(x.text) === norm(rule.text));
    const pCamp = pOf(campaignId);
    const need = clicksForProof(pCamp, confidence);
    const cpa = cpaBase(campaignId);
    const roasBase = roasOf(base) ?? roasOf(account);

    /* 1. terms */
    for (const a of live) {
      if (a.clicks < minClicks) continue;
      const groups = [...a.groups.entries()];
      const single = groups.length === 1 ? groups[0]! : null;
      const { p, level } = levelOf(campaignId, single?.[0]);
      const needT = clicksForProof(p, confidence);
      let conf: Confidence | null = null;
      let kind: CandidateKind = 'term';
      let reason = '';
      if (!a.conversions) {
        if (needT !== null && a.clicks >= needT) {
          conf = 'sure';
          reason = `${fmt(a.clicks)} klik uden konvertering – ved ${level} konverteringsrate (${fmt((p ?? 0) * 100, 1)} %) burde den have konverteret (${fmt(confidence * 100)} % sikkerhed fra ${fmt(needT)} klik)`;
        } else if (cpa !== null && a.spend >= cpa && (needT === null || a.clicks >= Math.ceil(needT / 3))) {
          conf = 'likely';
          reason = `Har kostet ${money(a.spend)} uden konvertering – mere end en konvertering normalt koster (${money(cpa)})`;
        }
      } else if (needT !== null && a.clicks >= needT && cpa !== null) {
        const tCpa = cpaOf(a)!;
        const tRoas = roasOf(a);
        if (tCpa >= cpa * 3 && (tRoas === null || roasBase === null || tRoas <= roasBase / 3)) {
          conf = 'review';
          kind = 'cost';
          reason = `Konverterer, men pris pr. konvertering er ${money(tCpa)} – ${fmt(tCpa / cpa, 1)}× kampagnens${tRoas !== null && roasBase !== null ? ` (ROAS ${fmt(tRoas, 2)} mod ${fmt(roasBase, 2)})` : ''}`;
        }
      }
      if (!conf) continue;
      const rule: Rule = { text: a.term, matchType: 'Exact' };
      if (!validKeyword(a.term)) {
        skipped.push({ campaignName: c.name, text: a.term, why: 'Over 100 tegn eller 10 ord – for lang til et negativt søgeord' });
        continue;
      }
      if (isProtected(a.term)) {
        skipped.push({ campaignName: c.name, text: a.term, why: 'Indeholder et beskyttet ord' });
        continue;
      }
      const hits = conflict(rule, single?.[0]);
      if (hits.length) {
        skipped.push({ campaignName: c.name, text: a.term, why: `Er jeres eget aktive søgeord (${hits.slice(0, 2).join(', ')}) – sænk buddet eller pause søgeordet i stedet` });
        continue;
      }
      if (existing(rule, single?.[0])) continue;
      candidates.push({
        id: nextId(),
        kind,
        confidence: conf,
        campaignId,
        campaignName: c.name,
        campaignType: c.type,
        ...(single && c.type !== 'PerformanceMax' ? { adGroupId: single[0], adGroupName: single[1].name } : {}),
        text: a.term,
        matchType: 'Exact',
        reason,
        blocked: [a.term],
        examples: [a.term],
        terms: 1,
        clicks: a.clicks,
        spend: a.spend,
        conversions: a.conversions,
        revenue: a.revenue,
        needClicks: needT,
        picked: conf !== 'review',
      });
    }

    /* 2. n-grams and 3. intent words – phrase negatives on the campaign */
    const parts = new Map<string, Base & { terms: Agg[] }>();
    for (const a of live)
      for (const g of ngrams(a.term)) {
        const x = parts.get(g) ?? { ...ZERO, terms: [] };
        Object.assign(x, add(x, a));
        x.terms.push(a);
        parts.set(g, x);
      }
    const phraseOk = (text: string): string | null => {
      if (sells(text)) return 'Indgår i søgetermer, der har konverteret';
      if (isProtected(text)) return 'Beskyttet ord';
      const hits = conflict({ text, matchType: 'Phrase' });
      if (hits.length) return `Ville stoppe jeres aktive søgeord ${hits.slice(0, 2).map((h) => `"${h}"`).join(', ')}${hits.length > 2 ? ` og ${hits.length - 2} flere` : ''}`;
      return null;
    };

    const grams: Candidate[] = [];
    for (const [text, x] of parts) {
      if (x.terms.length < 2 || x.conversions > 0 || x.clicks < minClicks) continue;
      let conf: Confidence | null = null;
      let reason = '';
      if (need !== null && x.clicks >= need) {
        conf = 'sure';
        reason = `Indgår i ${x.terms.length} søgetermer med i alt ${fmt(x.clicks)} klik og ${money(x.spend)} i forbrug – ingen konverterede (${fmt(confidence * 100)} % sikkerhed fra ${fmt(need)} klik)`;
      } else if (cpa !== null && x.spend >= cpa && (need === null || x.clicks >= Math.ceil(need / 3))) {
        conf = 'likely';
        reason = `Indgår i ${x.terms.length} søgetermer, der tilsammen har kostet ${money(x.spend)} uden konvertering`;
      }
      if (!conf) continue;
      if (!validKeyword(text)) continue;
      const why = phraseOk(text);
      if (why) {
        // Only worth a word when it would have been a sure one.
        if (conf === 'sure' && !why.startsWith('Indgår')) skipped.push({ campaignName: c.name, text: `"${text}"`, why });
        continue;
      }
      if (existing({ text, matchType: 'Phrase' })) continue;
      grams.push({
        id: nextId(),
        kind: 'ngram',
        confidence: conf,
        campaignId,
        campaignName: c.name,
        campaignType: c.type,
        text,
        matchType: 'Phrase',
        reason,
        blocked: x.terms.sort((a, b) => b.spend - a.spend).map((a) => a.term),
        examples: x.terms.slice(0, 5).map((a) => a.term),
        terms: x.terms.length,
        clicks: x.clicks,
        spend: x.spend,
        conversions: 0,
        revenue: x.revenue,
        needClicks: need,
        picked: conf === 'sure',
      });
    }
    // A shorter part blocks everything a longer part containing it blocks – the longer one goes, unless it is the surer of the two.
    const rank: Record<Confidence, number> = { sure: 0, likely: 1, review: 2 };
    const gramConf = new Map(grams.map((g) => [g.text, g.confidence]));
    const keptGrams = grams.filter((g) => !ngrams(g.text).some((sub) => sub !== g.text && gramConf.has(sub) && rank[gramConf.get(sub)!] <= rank[g.confidence]));

    const intents: Candidate[] = [];
    for (const group of INTENT)
      for (const w of group.words) {
        const text = norm(w);
        const hit = live.filter((a) => ` ${a.term} `.includes(` ${text} `));
        if (!hit.length) continue;
        const x = hit.reduce<Base>((s, a) => add(s, a), ZERO);
        if (x.conversions > 0 || x.spend <= 0) continue;
        if (keptGrams.some((g) => g.text === text)) continue;
        const why = phraseOk(text);
        if (why) {
          skipped.push({ campaignName: c.name, text: `"${text}"`, why });
          continue;
        }
        if (existing({ text, matchType: 'Phrase' })) continue;
        intents.push({
          id: nextId(),
          kind: 'intent',
          confidence: group.confidence,
          campaignId,
          campaignName: c.name,
          campaignType: c.type,
          text,
          matchType: 'Phrase',
          reason: `${group.group}: ${hit.length} søgeterm${hit.length === 1 ? '' : 'er'}, ${fmt(x.clicks)} klik, ${money(x.spend)} i forbrug, ingen konverteringer`,
          blocked: hit.sort((a, b) => b.spend - a.spend).map((a) => a.term),
          examples: hit.slice(0, 5).map((a) => a.term),
          terms: hit.length,
          clicks: x.clicks,
          spend: x.spend,
          conversions: 0,
          revenue: x.revenue,
          needClicks: need,
          picked: group.confidence !== 'review',
        });
      }

    // Terms a picked phrase already blocks: no need for their own exact negative.
    const phrases = [...keptGrams, ...intents];
    for (const t of candidates.filter((x) => x.campaignId === campaignId && x.kind === 'term')) {
      const by = phrases.find((p) => p.picked && blocks(p, t.text));
      if (by) {
        t.coveredBy = by.id;
        t.picked = false;
      }
    }
    candidates.push(...phrases);
  }

  const covered = new Set(candidates.flatMap((c) => c.blocked.map((t) => `${c.campaignId}|${t}`)));
  const unproven: RunResult['unproven'] = [];
  for (const [campaignId, list] of terms) {
    const c = campaigns.get(campaignId)!;
    const campNeg = ctx.campaignNegatives.get(campaignId) ?? [];
    for (const a of list.values()) {
      if (a.conversions > 0 || a.spend <= 0 || covered.has(`${campaignId}|${a.term}`)) continue;
      if (campNeg.some((x) => blocks(x, a.term)) || [...a.groups.keys()].every((g) => (ctx.adGroupNegatives.get(g) ?? []).some((x) => blocks(x, a.term)))) continue;
      const top = [...a.groups.values()].sort((x, y) => y.spend - x.spend)[0];
      unproven.push({ campaignId, campaignName: c.name, ...(a.groups.size === 1 && c.type !== 'PerformanceMax' ? { adGroupId: [...a.groups.keys()][0] } : {}), adGroupName: a.groups.size > 1 ? `${top?.name ?? ''} (+${a.groups.size - 1})` : (top?.name ?? ''), term: a.term, clicks: a.clicks, spend: a.spend });
    }
  }
  unproven.sort((a, b) => b.spend - a.spend);

  const termStats: RunResult['termStats'] = {};
  for (const [campaignId, list] of terms) for (const a of list.values()) termStats[`${campaignId}|${a.term}`] = { clicks: a.clicks, spend: a.spend };
  const order: Record<Confidence, number> = { sure: 0, likely: 1, review: 2 };
  candidates.sort((a, b) => order[a.confidence] - order[b.confidence] || b.spend - a.spend);
  return {
    candidates: candidates.slice(0, settings.limit ?? 2000),
    termStats,
    skipped,
    unproven: unproven.slice(0, 3000),
    stats: {
      campaigns: terms.size,
      terms: [...terms.values()].reduce((s, l) => s + l.size, 0),
      spend: spendTotal,
      spendWithoutConversions: spendWithout,
      alreadyBlocked,
      accountConvRate: account.clicks > 0 ? rate(account) : null,
    },
  };
}

/** What the picked negatives would have stopped in the period – each search term counted once, however many negatives block it. */
export function savings(result: Pick<RunResult, 'candidates' | 'termStats'>, picked: Set<string>): { negatives: number; terms: number; spend: number; clicks: number } {
  const seen = new Set<string>();
  let negatives = 0;
  for (const c of result.candidates) {
    if (!picked.has(c.id)) continue;
    negatives++;
    for (const t of c.blocked) seen.add(`${c.campaignId}|${t}`);
  }
  let spend = 0;
  let clicks = 0;
  for (const k of seen) {
    spend += result.termStats[k]?.spend ?? 0;
    clicks += result.termStats[k]?.clicks ?? 0;
  }
  return { negatives, terms: seen.size, spend, clicks };
}
