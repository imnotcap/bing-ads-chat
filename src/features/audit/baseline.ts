/**
 * The audit's baseline: before Microsoft's numbers are held up against Google's, are the two
 * accounts measured the same way? The same shape for both sides – Google read by the Worker
 * (cloudflare/src/googleAds.ts → readGoogleBaseline), Microsoft by the app (bingBaseline.ts) –
 * and the comparisons here:
 *
 * 1. Normalise the baseline: time zone, conversion actions (what counts, the click and view
 *    windows, counting, attribution, value), the ad schedule and the hours ads actually ran.
 * 2. Partner and audience networks: how much of the spend is not on the search engine itself,
 *    and the Microsoft publishers (placements) that cost without converting.
 * 3. Unit economics: impression share (lost to budget / rank), quality score, ad strength.
 * 4. Each platform as itself: the device mix before moving budget, and whether there is data
 *    enough to conclude anything.
 *
 * What cannot be made equal is collected as caveats (`Finding.caveat`), to be read with the numbers.
 *
 * Shared by the app and the Worker, so: no imports through the app's alias.
 */
import { nameScore } from './match';

/* ------------------------------------ the shape ------------------------------------ */

export interface SegMetrics {
  impressions: number;
  clicks: number;
  spend: number;
  conversions: number;
  revenue: number;
}

export const EMPTY_SEG: SegMetrics = { impressions: 0, clicks: 0, spend: 0, conversions: 0, revenue: 0 };

export function addSeg(a: SegMetrics | undefined, b: Partial<SegMetrics>): SegMetrics {
  const x = a ?? EMPTY_SEG;
  return {
    impressions: x.impressions + (b.impressions ?? 0),
    clicks: x.clicks + (b.clicks ?? 0),
    spend: x.spend + (b.spend ?? 0),
    conversions: x.conversions + (b.conversions ?? 0),
    revenue: x.revenue + (b.revenue ?? 0),
  };
}

/** Where the ads ran: the search engine itself, its search partners, the audience/display network, or mixed (PMax). */
export type NetworkKey = 'search' | 'partners' | 'audience' | 'other';
export type DeviceKey = 'computer' | 'mobile' | 'tablet' | 'other';
export type WeekDay = 'monday' | 'tuesday' | 'wednesday' | 'thursday' | 'friday' | 'saturday' | 'sunday';
export const WEEK_DAYS: WeekDay[] = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'];

/** One ad schedule window: hours as decimals (8.25 = 08:15), the bid adjustment in percent (+20 = 20 % higher). */
export interface ScheduleSlot {
  day: WeekDay;
  from: number;
  to: number;
  adjustment: number;
}

/** The hours of the day (0–23, the account's own time zone): clicks, spend and conversions. */
export interface HourCurve {
  clicks: number[];
  spend: number[];
  conversions: number[];
}

export interface ImpressionShare {
  /** Fractions (0.42 = 42 %); null when the platform did not report it. */
  share: number | null;
  lostBudget: number | null;
  lostRank: number | null;
}

export interface CampaignBaseline {
  id: string;
  networks: Partial<Record<NetworkKey, SegMetrics>>;
  devices: Partial<Record<DeviceKey, SegMetrics>>;
  hours?: HourCurve | null;
  impressionShare?: ImpressionShare | null;
  /** Impression-weighted average quality score (1–10) of the keywords that showed. */
  qualityScore?: number | null;
  /** Google's responsive search ads by ad strength (EXCELLENT, GOOD, AVERAGE, POOR, PENDING …). */
  adStrength?: Record<string, number> | null;
  /** Where the campaign may show (Google: its network settings; Microsoft: its ad groups' network). */
  settings?: { partners: boolean | null; audience: boolean | null } | null;
  /** Empty: all day, every day. Null: not read. */
  schedule?: ScheduleSlot[] | null;
  /** Device bid adjustments in percent (-100 = excluded). */
  deviceAdjust?: Partial<Record<DeviceKey, number>> | null;
}

export type CountType = 'all' | 'unique';
export type ValueType = 'fixed' | 'variable' | 'none';

/** A conversion action (Google) or conversion goal (Microsoft). */
export interface ConversionDef {
  name: string;
  active: boolean;
  category: string;
  /** Counted in the "Konverteringer" column and used by the bid strategy. */
  counted: boolean;
  countType: CountType | null;
  clickWindowDays: number | null;
  viewWindowDays: number | null;
  /** Google: DATA_DRIVEN, LAST_CLICK …; Microsoft: LastClick, LastTouch. */
  attribution: string | null;
  value: ValueType | null;
  defaultValue: number | null;
  /** Microsoft's tracking status (RecordingConversions, NoRecentConversions, TagUnverified …); Google: null. */
  tracking: string | null;
  /** Conversions recorded in the period (Google; null when not read). */
  recent: number | null;
}

export interface PlatformBaseline {
  timeZone: string;
  currency: string;
  conversions: ConversionDef[];
  /** Microsoft's UET tags and their status (Active, Unverified, Inactive). */
  tags?: { name: string; status: string }[];
  campaigns: CampaignBaseline[];
  /** What could not be read (a part the platform refused) – shown, never hidden. */
  missing?: string[];
}

/** A Microsoft publisher (where an ad ran in the partner/audience network). */
export interface Placement extends SegMetrics {
  campaignId: string;
  publisher: string;
}

/* ------------------------------------ findings ------------------------------------ */

export type FindingLevel = 'ok' | 'info' | 'warn' | 'issue';

export interface Finding {
  level: FindingLevel;
  title: string;
  detail?: string;
  /** Cannot be made equal: read the numbers with this in mind. */
  caveat?: boolean;
}

/** A number with a Danish decimal comma (1,17), as the tables show it. */
export const dec = (v: number, digits: number) => v.toFixed(digits).replace('.', ',');

/* ------------------------------------ time zones ------------------------------------ */

/** Microsoft's time zone names → an IANA zone that keeps the same clock (the ones a European account uses, and the big ones). */
const MS_ZONES: Record<string, string> = {
  BrusselsCopenhagenMadridParis: 'Europe/Copenhagen',
  AmsterdamBerlinBernRomeStockholmVienna: 'Europe/Berlin',
  BelgradeBratislavaBudapestLjubljanaPrague: 'Europe/Prague',
  SarajevoSkopjeWarsawZagreb: 'Europe/Warsaw',
  GreenwichMeanTimeDublinEdinburghLisbonLondon: 'Europe/London',
  HelsinkiKyivRigaSofiaTallinnVilnius: 'Europe/Helsinki',
  AthensBuckarestIstanbul: 'Europe/Athens',
  AthensBucharestIstanbul: 'Europe/Athens',
  EasternTimeUSCanada: 'America/New_York',
  CentralTimeUSCanada: 'America/Chicago',
  MountainTimeUSCanada: 'America/Denver',
  PacificTimeUSCanadaTijuana: 'America/Los_Angeles',
  Coordinated_Universal_Time: 'UTC',
  CoordinatedUniversalTime: 'UTC',
};

/** Minutes ahead of UTC in a zone on a day (null: not a zone the runtime knows). */
function offsetMinutes(zone: string, utcMs: number): number | null {
  try {
    const parts = Object.fromEntries(
      new Intl.DateTimeFormat('en-US', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
        .formatToParts(new Date(utcMs))
        .map((p) => [p.type, p.value]),
    );
    const local = Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day), Number(parts.hour), Number(parts.minute));
    return Math.round((local - utcMs) / 60_000);
  } catch {
    return null;
  }
}

/** Do the two accounts keep the same clock (winter and summer)? */
export function compareTimeZones(microsoft: string, google: string, year = 2026): Finding {
  const ms = MS_ZONES[microsoft] ?? (microsoft.includes('/') ? microsoft : null);
  if (!microsoft || !google) return { level: 'info', title: 'Tidszonen kunne ikke læses på begge sider', detail: `Microsoft: ${microsoft || 'ukendt'} · Google: ${google || 'ukendt'}` };
  if (!ms) return { level: 'info', title: 'Tidszonerne skal tjekkes i hånden', detail: `Microsoft: ${microsoft} · Google: ${google}` };
  const days = [Date.UTC(year, 0, 15, 12), Date.UTC(year, 6, 15, 12)];
  const same = days.every((d) => {
    const a = offsetMinutes(ms, d);
    const b = offsetMinutes(google, d);
    return a !== null && a === b;
  });
  return same
    ? { level: 'ok', title: 'Samme tidszone', detail: `Microsoft: ${microsoft} · Google: ${google}` }
    : {
        level: 'issue',
        title: 'Kontiene har forskellig tidszone',
        detail: `Microsoft: ${microsoft} · Google: ${google}. Dage og timer er ikke de samme på de to sider, og annonceplanen gælder ikke de samme klokkeslæt. Tidszonen kan ikke ændres efter oprettelse – læs dag- og timetal med forbehold.`,
        caveat: true,
      };
}

/* ------------------------------------ conversions ------------------------------------ */

const ATTRIBUTION_WORD: Record<string, string> = {
  DATA_DRIVEN: 'datadrevet',
  GOOGLE_SEARCH_ATTRIBUTION_DATA_DRIVEN: 'datadrevet',
  LAST_CLICK: 'sidste klik',
  GOOGLE_ADS_LAST_CLICK: 'sidste klik',
  FIRST_CLICK: 'første klik',
  GOOGLE_SEARCH_ATTRIBUTION_FIRST_CLICK: 'første klik',
  LINEAR: 'lineær',
  GOOGLE_SEARCH_ATTRIBUTION_LINEAR: 'lineær',
  TIME_DECAY: 'tidsforfald',
  GOOGLE_SEARCH_ATTRIBUTION_TIME_DECAY: 'tidsforfald',
  POSITION_BASED: 'positionsbaseret',
  GOOGLE_SEARCH_ATTRIBUTION_POSITION_BASED: 'positionsbaseret',
  LastClick: 'sidste klik',
  LastTouch: 'sidste berøring',
};

export const attributionWord = (a: string | null) => (a ? (ATTRIBUTION_WORD[a] ?? a.toLowerCase().replace(/_/g, ' ')) : '–');
/**
 * The attribution model as a family: Google's last click and Microsoft's last touch (its
 * default) are the same model; data-driven is its own; the rest by name (linear, time decay …).
 */
export function attributionFamily(a: string | null): string {
  if (!a) return '';
  if (/last_?(click|touch)|^default$/i.test(a)) return 'last';
  if (/data_?driven/i.test(a)) return 'datadriven';
  return attributionWord(a);
}

const TRACKING_OK = new Set(['RecordingConversions']);
const TRACKING_WORD: Record<string, string> = {
  RecordingConversions: 'registrerer konverteringer',
  NoRecentConversions: 'ingen konverteringer de seneste 7 dage',
  TagUnverified: 'UET-tagget er ikke bekræftet',
  TagInactive: 'UET-tagget er inaktivt',
  InactiveDueToTagUnavailable: 'inaktiv – UET-tagget findes ikke',
};
export const trackingWord = (t: string | null) => (t ? (TRACKING_WORD[t] ?? t) : '–');

export interface ConversionPair {
  microsoft: ConversionDef | null;
  google: ConversionDef | null;
  findings: Finding[];
}

export interface ConversionComparison {
  pairs: ConversionPair[];
  /** Account-wide findings (what counts on each side, tags). */
  findings: Finding[];
}

/** Pairs the counted actions by name (the most alike first), then compares each pair's settings. */
export function compareConversions(microsoft: ConversionDef[], google: ConversionDef[], tags: { name: string; status: string }[] = []): ConversionComparison {
  const ms = microsoft.filter((c) => c.active);
  const gs = google.filter((c) => c.active);
  const left = new Set(ms);
  const pairs: ConversionPair[] = [];
  // Counted Google actions first: they are what Google's numbers (and bidding) are made of.
  for (const g of [...gs].sort((a, b) => Number(b.counted) - Number(a.counted))) {
    let best: ConversionDef | null = null;
    let score = 0.5;
    for (const m of left) {
      const s = m.name.trim().toLowerCase() === g.name.trim().toLowerCase() ? 2 : nameScore(g.name, m.name) + (m.category && m.category.toLowerCase() === g.category.toLowerCase() ? 0.25 : 0);
      if (s >= score) [best, score] = [m, s];
    }
    if (best) left.delete(best);
    if (best || g.counted) pairs.push({ microsoft: best, google: g, findings: [] });
  }
  for (const m of left) pairs.push({ microsoft: m, google: null, findings: [] });

  for (const p of pairs) {
    const { microsoft: m, google: g } = p;
    const f = p.findings;
    if (m && !g) {
      if (m.counted) f.push({ level: 'warn', title: `"${m.name}" tæller kun i Microsoft`, detail: 'Google har ingen tilsvarende handling, der tæller med – Microsofts konverteringer er ikke de samme som Googles.', caveat: true });
      continue;
    }
    if (g && !m) {
      f.push({ level: 'issue', title: `"${g.name}" måles ikke i Microsoft`, detail: 'Google tæller den med, men Microsoft har intet tilsvarende mål – opret det (UET), ellers mangler de konverteringer på Microsoft-siden.' });
      continue;
    }
    if (!m || !g) continue;
    if (m.counted !== g.counted)
      f.push({
        level: 'issue',
        title: 'Tæller ikke med begge steder',
        detail: `Google: ${g.counted ? 'tæller med (primær)' : 'tæller ikke med (sekundær)'} · Microsoft: ${m.counted ? 'tæller med i budgivningen' : 'udelukket fra budgivningen'}.`,
      });
    if (m.clickWindowDays !== null && g.clickWindowDays !== null && m.clickWindowDays !== g.clickWindowDays)
      f.push({ level: 'warn', title: 'Forskelligt klikvindue', detail: `Microsoft ${m.clickWindowDays} dage · Google ${g.clickWindowDays} dage. Et længere vindue tæller flere sene køb med.`, caveat: true });
    if (m.viewWindowDays !== null && g.viewWindowDays !== null && m.viewWindowDays !== g.viewWindowDays)
      f.push({ level: 'info', title: 'Forskelligt visningsvindue', detail: `Microsoft ${m.viewWindowDays} dage · Google ${g.viewWindowDays} dage.` });
    if (m.countType && g.countType && m.countType !== g.countType)
      f.push({ level: 'warn', title: 'Tælles forskelligt', detail: `Microsoft: ${m.countType === 'all' ? 'alle' : 'unikke'} · Google: ${g.countType === 'all' ? 'alle (hver)' : 'én pr. klik'}.` });
    if (m.attribution && g.attribution && attributionFamily(m.attribution) !== attributionFamily(g.attribution))
      f.push({ level: 'info', title: 'Forskellig attribution', detail: `Microsoft: ${attributionWord(m.attribution)} · Google: ${attributionWord(g.attribution)}. Konverteringer fordeles forskelligt på kampagner – kan ikke gøres ens.`, caveat: true });
    if (m.value && g.value && m.value !== g.value)
      f.push({
        level: 'warn',
        title: 'Værdien sættes forskelligt',
        detail: `Microsoft: ${m.value === 'variable' ? 'varierende (fra ordren)' : m.value === 'fixed' ? `fast (${m.defaultValue ?? '?'})` : 'ingen værdi'} · Google: ${g.value === 'variable' ? 'varierende' : g.value === 'fixed' ? `fast (${g.defaultValue ?? '?'})` : 'ingen værdi'}. ROAS kan ikke sammenlignes direkte.`,
      });
    if (m.tracking && !TRACKING_OK.has(m.tracking)) f.push({ level: m.counted ? 'issue' : 'warn', title: 'Sporingen i Microsoft', detail: `Status: ${trackingWord(m.tracking)}.` });
    if (g.counted && g.recent === 0) f.push({ level: 'warn', title: 'Ingen konverteringer i Google i perioden', detail: 'Tjek, at Googles tag stadig sender.' });
    if (!f.length) f.push({ level: 'ok', title: 'Ens opsætning' });
  }

  const findings: Finding[] = [];
  const msCounted = ms.filter((c) => c.counted).length;
  const gCounted = gs.filter((c) => c.counted).length;
  if (!msCounted) findings.push({ level: 'issue', title: 'Microsoft har intet aktivt konverteringsmål, der tæller med', detail: 'Uden det kan Microsoft ikke måle eller byde efter salg.' });
  if (!gCounted) findings.push({ level: 'warn', title: 'Google har ingen primær konverteringshandling' });
  for (const t of tags) if (t.status && t.status !== 'Active') findings.push({ level: 'issue', title: `UET-tagget "${t.name}" er ${t.status === 'Unverified' ? 'ikke bekræftet' : 'inaktivt'}`, detail: 'Tjek, at tagget er på alle sider (også kvitteringssiden).' });
  if (msCounted && gCounted && msCounted !== gCounted)
    findings.push({ level: 'info', title: 'Forskelligt antal handlinger tæller med', detail: `Microsoft: ${msCounted} · Google: ${gCounted}. Sammenlign konverteringer og ROAS med forbehold.`, caveat: true });
  return { pairs, findings };
}

/* ------------------------------------ networks ------------------------------------ */

export const NETWORK_WORD: Record<NetworkKey, string> = { search: 'Søgemaskinen selv', partners: 'Søgepartnere', audience: 'Audience/Display', other: 'Blandet (PMax m.m.)' };

const total = (parts: Partial<Record<string, SegMetrics>>): SegMetrics => Object.values(parts).reduce<SegMetrics>((a, b) => addSeg(a, b ?? {}), EMPTY_SEG);
const roas = (m: SegMetrics | undefined) => (m && m.spend > 0 ? m.revenue / m.spend : null);

/** The share of a campaign's spend (and conversions) outside the search engine itself. */
export function outsideSearch(c: CampaignBaseline | undefined): { spendShare: number; convShare: number; spend: number } | null {
  if (!c) return null;
  const all = total(c.networks);
  if (all.spend <= 0) return null;
  const out = addSeg(c.networks.partners, c.networks.audience ?? {});
  return { spendShare: out.spend / all.spend, convShare: all.conversions > 0 ? out.conversions / all.conversions : 0, spend: out.spend };
}

/** Partner and audience traffic: is it on, how much does it cost, and does it pay off – on both sides. */
export function compareNetworks(microsoft: CampaignBaseline | undefined, google: CampaignBaseline | undefined): Finding[] {
  const out: Finding[] = [];
  const side = (name: string, c: CampaignBaseline | undefined) => {
    if (!c) return;
    const o = outsideSearch(c);
    const search = c.networks.search;
    const partners = addSeg(c.networks.partners, c.networks.audience ?? {});
    if (o && o.spend > 0) {
      const r = roas(partners);
      const rs = roas(search);
      const worse = r !== null && rs !== null && r < rs * 0.7;
      out.push({
        level: o.spendShare >= 0.1 && worse ? 'warn' : 'info',
        title: `${name}: ${Math.round(o.spendShare * 100)} % af omkostningen er uden for søgemaskinen`,
        detail: `Søgepartnere/audience: ROAS ${r === null ? '–' : dec(r, 2)} mod ${rs === null ? '–' : dec(rs, 2)} på søgemaskinen selv. Sammenlign søgemaskinen med søgemaskinen – læs totalerne med forbehold.${worse ? ' Overvej at slå partnerne fra.' : ''}`,
        caveat: o.spendShare >= 0.1,
      });
    }
  };
  side('Microsoft', microsoft);
  side('Google', google);
  const mp = microsoft?.settings?.partners;
  const gp = google?.settings?.partners;
  if (mp != null && gp != null && mp !== gp)
    out.push({ level: 'warn', title: 'Søgepartnere er ikke slået ens til', detail: `Microsoft: ${mp ? 'til' : 'fra'} · Google: ${gp ? 'til' : 'fra'}.` });
  if (google?.settings?.audience) out.push({ level: 'info', title: 'Google viser også på Display-netværket', detail: 'Søgekampagnen kører med Display-udvidelse i Google – den trafik har en anden intention.', caveat: true });
  return out;
}

/** Publishers that cost money without a conversion – the ones to exclude first. */
export function wastedPlacements(list: Placement[], opts: { minSpend?: number; limit?: number } = {}): Placement[] {
  const min = opts.minSpend ?? 50;
  return list
    .filter((p) => p.spend >= min && p.conversions === 0)
    .sort((a, b) => b.spend - a.spend)
    .slice(0, opts.limit ?? 25);
}

/* ------------------------------------ devices ------------------------------------ */

export const DEVICE_WORD: Record<DeviceKey, string> = { computer: 'Computer', mobile: 'Mobil', tablet: 'Tablet', other: 'Andet' };

export interface DeviceRow {
  device: DeviceKey;
  microsoft: { clickShare: number | null; spendShare: number | null; roas: number | null; adjust: number | null };
  google: { clickShare: number | null; spendShare: number | null; roas: number | null; adjust: number | null };
}

export function deviceMix(microsoft: CampaignBaseline | undefined, google: CampaignBaseline | undefined): { rows: DeviceRow[]; findings: Finding[] } {
  const side = (c: CampaignBaseline | undefined, d: DeviceKey) => {
    if (!c) return { clickShare: null, spendShare: null, roas: null, adjust: null };
    const all = total(c.devices);
    const m = c.devices[d];
    return {
      clickShare: all.clicks > 0 ? (m?.clicks ?? 0) / all.clicks : null,
      spendShare: all.spend > 0 ? (m?.spend ?? 0) / all.spend : null,
      roas: roas(m),
      adjust: c.deviceAdjust?.[d] ?? null,
    };
  };
  const devices: DeviceKey[] = ['computer', 'mobile', 'tablet'];
  const rows = devices.map((d) => ({ device: d, microsoft: side(microsoft, d), google: side(google, d) }));
  const findings: Finding[] = [];
  const mc = rows[0]!.microsoft.clickShare;
  const gc = rows[0]!.google.clickShare;
  if (mc !== null && gc !== null && mc - gc >= 0.15)
    findings.push({
      level: 'info',
      title: `Microsoft er mere computer-tung (${Math.round(mc * 100)} % mod ${Math.round(gc * 100)} % af klikkene)`,
      detail: 'Det er normalt for Microsoft. Sammenlign pr. enhed, før budget flyttes – en samlet ROAS blander to forskellige trafiktyper.',
      caveat: true,
    });
  for (const r of rows) {
    const ma = r.microsoft.adjust;
    const ga = r.google.adjust;
    if (ma === -100 && ga !== -100 && (r.google.clickShare ?? 0) > 0.05) findings.push({ level: 'warn', title: `${DEVICE_WORD[r.device]} er udelukket i Microsoft, men ikke i Google` });
    if (ga === -100 && ma !== -100 && (r.microsoft.spendShare ?? 0) > 0) findings.push({ level: 'warn', title: `${DEVICE_WORD[r.device]} er udelukket i Google, men får trafik i Microsoft` });
    // A device that clearly does worse in Microsoft, with spend enough to matter.
    if (r.microsoft.roas !== null && r.google.roas !== null && (r.microsoft.spendShare ?? 0) >= 0.15 && r.microsoft.roas < r.google.roas * 0.5)
      findings.push({ level: 'warn', title: `${DEVICE_WORD[r.device]}: ROAS ${dec(r.microsoft.roas, 2)} i Microsoft mod ${dec(r.google.roas, 2)} i Google`, detail: 'Overvej en budjustering for enheden – ikke for hele kampagnen.' });
  }
  return { rows, findings };
}

/* ------------------------------------ schedule and hours ------------------------------------ */

const DAY_WORD: Record<WeekDay, string> = { monday: 'mandag', tuesday: 'tirsdag', wednesday: 'onsdag', thursday: 'torsdag', friday: 'fredag', saturday: 'lørdag', sunday: 'søndag' };
const hhmm = (h: number) => `${String(Math.floor(h)).padStart(2, '0')}:${String(Math.round((h % 1) * 60)).padStart(2, '0')}`;

/** Each day's quarter hours (96) when the ads may show; an empty schedule = always. */
function coverage(slots: ScheduleSlot[]): Record<WeekDay, boolean[]> {
  const out = Object.fromEntries(WEEK_DAYS.map((d) => [d, Array.from({ length: 96 }, () => !slots.length)])) as Record<WeekDay, boolean[]>;
  for (const s of slots) for (let q = Math.round(s.from * 4); q < Math.round(s.to * 4) && q < 96; q++) out[s.day][q] = true;
  return out;
}

/** "08:00–22:00" from a day's quarter hours. */
function spans(qs: boolean[]): string {
  const out: string[] = [];
  for (let q = 0; q < 96; q++) {
    if (!qs[q]) continue;
    let e = q;
    while (e + 1 < 96 && qs[e + 1]) e++;
    out.push(`${hhmm(q / 4)}–${hhmm((e + 1) / 4)}`);
    q = e;
  }
  return out.join(', ') || 'ingen';
}

/** Where the two schedules let ads show at different times (per day). */
export function compareSchedules(microsoft: ScheduleSlot[] | null | undefined, google: ScheduleSlot[] | null | undefined): Finding[] {
  if (!microsoft || !google) return [];
  const m = coverage(microsoft);
  const g = coverage(google);
  const out: Finding[] = [];
  for (const d of WEEK_DAYS) {
    if (m[d].every((v, i) => v === g[d][i])) continue;
    out.push({ level: 'warn', title: `Annonceplanen er ikke ens ${DAY_WORD[d]}`, detail: `Microsoft: ${spans(m[d])} · Google: ${spans(g[d])}.` });
  }
  if (!out.length) out.push({ level: 'ok', title: microsoft.length || google.length ? 'Samme annonceplan' : 'Ingen annonceplan på nogen af siderne (viser hele døgnet)' });
  const adj = (s: ScheduleSlot[]) => s.filter((x) => x.adjustment !== 0).length;
  if (adj(microsoft) !== adj(google)) out.push({ level: 'info', title: 'Budjusteringer i annonceplanen er ikke ens', detail: `Microsoft: ${adj(microsoft)} vinduer med justering · Google: ${adj(google)}.` });
  return out;
}

/** The hours ads actually ran: Google converts in hours where Microsoft gets (almost) no clicks. */
export function compareHours(microsoft: HourCurve | null | undefined, google: HourCurve | null | undefined): Finding[] {
  if (!microsoft || !google) return [];
  const sum = (a: number[]) => a.reduce((x, y) => x + y, 0);
  const mc = sum(microsoft.clicks);
  const gconv = sum(google.conversions);
  if (mc < 50 || gconv < 5) return [];
  const gaps: number[] = [];
  for (let h = 0; h < 24; h++) {
    const gShare = (google.conversions[h] ?? 0) / gconv;
    const mShare = (microsoft.clicks[h] ?? 0) / mc;
    if (gShare >= 0.04 && mShare < 0.005) gaps.push(h);
  }
  if (!gaps.length) return [{ level: 'ok', title: 'Microsoft leverer i de timer, Google konverterer' }];
  return [
    {
      level: 'warn',
      title: `Microsoft får næsten ingen klik kl. ${gaps.map((h) => String(h).padStart(2, '0')).join(', ')}`,
      detail: 'Google konverterer i de timer. Tjek annonceplan, budget (løber det tør tidligt på dagen?) og bud.',
    },
  ];
}

/* ------------------------------------ economics ------------------------------------ */

const pct = (v: number | null) => (v === null ? '–' : `${Math.round(v * 100)} %`);

/** Impression share and why it is lost – is the cost competition or relevance? */
export function compareImpressionShare(microsoft: ImpressionShare | null | undefined, google: ImpressionShare | null | undefined): Finding[] {
  const out: Finding[] = [];
  if (microsoft?.lostBudget != null && microsoft.lostBudget >= 0.1)
    out.push({ level: 'warn', title: `Microsoft mister ${pct(microsoft.lostBudget)} af visningerne på budget`, detail: 'Budgettet løber tør – mere budget giver flere visninger til samme effektivitet.' });
  if (microsoft?.lostRank != null && microsoft.lostRank >= 0.3)
    out.push({ level: 'warn', title: `Microsoft mister ${pct(microsoft.lostRank)} af visningerne på rangering`, detail: 'For lave bud eller for lav kvalitet (annoncerelevans, landingsside, forventet CTR).' });
  if (microsoft?.share != null && google?.share != null && google.share - microsoft.share >= 0.2)
    out.push({ level: 'info', title: `Lavere visningsandel i Microsoft (${pct(microsoft.share)} mod ${pct(google.share)})` });
  return out;
}

export function compareQuality(microsoft: number | null | undefined, google: number | null | undefined, adStrength?: Record<string, number> | null): Finding[] {
  const out: Finding[] = [];
  if (microsoft != null && google != null && google - microsoft >= 1.5)
    out.push({ level: 'warn', title: `Lavere kvalitetsscore i Microsoft (${dec(microsoft, 1)} mod ${dec(google, 1)})`, detail: 'Højere klikpriser kan skyldes relevans frem for konkurrence – se annoncer og landingssider.' });
  else if (microsoft != null && microsoft < 5) out.push({ level: 'warn', title: `Lav kvalitetsscore i Microsoft (${dec(microsoft, 1)})` });
  const poor = (adStrength?.POOR ?? 0) + (adStrength?.AVERAGE ?? 0);
  if (poor) out.push({ level: 'info', title: `${poor} af Googles annoncer har svag annoncestyrke`, detail: 'De er ikke den bedste skabelon at kopiere til Microsoft.' });
  return out;
}

/** Enough data to compare? Fewer than 100 clicks or 15 conversions on a side: direction only. */
export function sampleSize(microsoft: SegMetrics | null | undefined, google: SegMetrics | null | undefined): Finding | null {
  const weak: string[] = [];
  if (microsoft && microsoft.clicks < 100) weak.push(`Microsoft har ${Math.round(microsoft.clicks)} klik`);
  else if (microsoft && microsoft.conversions < 15) weak.push(`Microsoft har ${dec(microsoft.conversions, 1)} konverteringer`);
  if (google && google.clicks < 100) weak.push(`Google har ${Math.round(google.clicks)} klik`);
  else if (google && google.conversions < 15) weak.push(`Google har ${dec(google.conversions, 1)} konverteringer`);
  if (!weak.length) return null;
  return {
    level: 'warn',
    title: 'For lidt data til at konkludere',
    detail: `${weak.join(' og ')} i perioden. Sammenlign retning, ikke tal – vælg en længere periode, eller vent med store budgetflytninger.`,
    caveat: true,
  };
}

/* ------------------------------------ cadence ------------------------------------ */

const DAY_MS = 86_400_000;

/** When the campaign's audit was finished, and when the monthly check and the quarterly deep audit are due. */
export function cadence(steps: Record<string, { at: number } | undefined>, finished: boolean, nowMs: number): { finishedAt: number; monthly: number; quarterly: number; monthlyDue: boolean; quarterlyDue: boolean } | null {
  if (!finished) return null;
  const at = Math.max(0, ...Object.values(steps).map((s) => s?.at ?? 0));
  if (!at) return null;
  const monthly = at + 30 * DAY_MS;
  const quarterly = at + 91 * DAY_MS;
  return { finishedAt: at, monthly, quarterly, monthlyDue: nowMs >= monthly, quarterlyDue: nowMs >= quarterly };
}

/* ------------------------------------ helpers for the readers ------------------------------------ */

export function googleNetwork(v: unknown): NetworkKey {
  const s = String(v ?? '');
  if (s === 'SEARCH') return 'search';
  if (s === 'SEARCH_PARTNERS') return 'partners';
  if (/CONTENT|YOUTUBE|GOOGLE_TV|DISCOVER|GMAIL/.test(s)) return 'audience';
  return 'other';
}

export function bingNetwork(v: unknown): NetworkKey {
  const s = String(v ?? '');
  if (/syndicat|partner/i.test(s)) return 'partners';
  if (/audience|native|display/i.test(s)) return 'audience';
  if (/microsoft sites|owned|bing|search/i.test(s)) return 'search';
  return 'other';
}

export function googleDevice(v: unknown): DeviceKey {
  const s = String(v ?? '');
  return s === 'DESKTOP' ? 'computer' : s === 'MOBILE' ? 'mobile' : s === 'TABLET' ? 'tablet' : 'other';
}

export function bingDevice(v: unknown): DeviceKey {
  const s = String(v ?? '').toLowerCase();
  return s.startsWith('computer') ? 'computer' : s.startsWith('smartphone') || s.startsWith('mobile') ? 'mobile' : s.startsWith('tablet') ? 'tablet' : 'other';
}

export const emptyHours = (): HourCurve => ({ clicks: Array(24).fill(0), spend: Array(24).fill(0), conversions: Array(24).fill(0) });

/** The findings that are caveats, without repeats. */
export function caveatsOf(findings: Finding[]): Finding[] {
  const seen = new Set<string>();
  return findings.filter((f) => f.caveat && !seen.has(f.title) && seen.add(f.title));
}

/** The account as one campaign: networks, devices and hours added up (for the account-wide view). */
export function mergeCampaigns(list: CampaignBaseline[], id = 'account'): CampaignBaseline {
  const out: CampaignBaseline = { id, networks: {}, devices: {} };
  for (const c of list) {
    for (const [k, m] of Object.entries(c.networks) as [NetworkKey, SegMetrics][]) out.networks[k] = addSeg(out.networks[k], m);
    for (const [k, m] of Object.entries(c.devices) as [DeviceKey, SegMetrics][]) out.devices[k] = addSeg(out.devices[k], m);
    if (c.hours) {
      out.hours ??= emptyHours();
      for (let h = 0; h < 24; h++) {
        out.hours.clicks[h]! += c.hours.clicks[h] ?? 0;
        out.hours.spend[h]! += c.hours.spend[h] ?? 0;
        out.hours.conversions[h]! += c.hours.conversions[h] ?? 0;
      }
    }
  }
  return out;
}

const GOOGLE_ONLY: Record<string, string> = { VIDEO: 'YouTube/Video', DEMAND_GEN: 'Demand Gen', DISCOVERY: 'Discovery', DISPLAY: 'Display', MULTI_CHANNEL: 'App' };

/**
 * Google campaign kinds Microsoft has no like of (YouTube, Demand Gen …): their spend and
 * conversions are not something Microsoft can be held to – a caveat, not a gap to close.
 */
export function googleOnlyChannels(campaigns: { channel: string; status: string; metrics: { spend: number; conversions: number } }[]): Finding[] {
  const by = new Map<string, { n: number; spend: number; conversions: number }>();
  for (const c of campaigns) {
    const word = GOOGLE_ONLY[c.channel];
    if (!word || (c.status !== 'ENABLED' && !c.metrics.spend)) continue;
    const x = by.get(word) ?? { n: 0, spend: 0, conversions: 0 };
    by.set(word, { n: x.n + 1, spend: x.spend + c.metrics.spend, conversions: x.conversions + c.metrics.conversions });
  }
  return [...by].map(([word, x]) => ({
    level: 'info',
    title: `Google har ${x.n} ${word}-kampagne${x.n === 1 ? '' : 'r'}, som Microsoft ikke har en pendant til`,
    detail: `${Math.round(x.spend)} i omkostning og ${dec(x.conversions, 1)} konverteringer i perioden. Hold dem uden for sammenligningen – og brug Microsofts egne muligheder (fx LinkedIn-profilmålretning) i stedet for at kopiere.`,
    caveat: true,
  }));
}

/** The worst level among findings (for a section's badge). */
export function worstLevel(findings: Finding[]): FindingLevel {
  const order: FindingLevel[] = ['ok', 'info', 'warn', 'issue'];
  return findings.reduce<FindingLevel>((a, f) => (order.indexOf(f.level) > order.indexOf(a) ? f.level : a), 'ok');
}
