/**
 * The team's "varegrupper" report for Microsoft Advertising, built like the Google Ads one
 * ("Google Ads - Varegrupper", one tab per month): spend, revenue, conversions, ROAS and
 * earnings (DB) per product group (varegruppe) and ad type, a summary per product group on
 * the right, and Ex. Brand / Brand / Total.
 *
 * Two sheets:
 * - "Varegrupper - Inddeling Bing" (MAPPING): which product group, ad type and margin (DG)
 *   each Microsoft campaign belongs to. Only ever read.
 * - "Bing Ads - Varegrupper" (REPORT): one tab per month ("November 2026") and "Overblik".
 *
 * Everything here is pure: it turns the mapping and a month's campaign numbers into the
 * tab's cells (values, formulas and formatting) as Sheets batchUpdate requests. The Worker
 * reads and writes (cloudflare/src/vgsheet.ts); the app fetches the numbers and shows the
 * card (ai/tools/varegrupper.ts).
 *
 * The numbers per product group are formulas over the campaign rows further down the tab, so
 * every figure can be traced to the campaigns it comes from. DB per campaign = revenue × DG −
 * spend, as in the Google Ads sheet.
 *
 * Styled like "Bing Ads | Central": Figtree, a lilac header row, thin grey lines and no
 * gridlines.
 */

export const VG_MAPPING_ID = '13Y5F27MPcXamPPXQB0yE29WYpK9nox91xYwbtKRNxSw';
export const VG_REPORT_ID = '1rLHDqY89kGvahdHGR5KWDMh1iMuZxaok3Ss_5sdLaow';
export const VG_MAPPING_NAME = 'Varegrupper - Inddeling Bing';
export const VG_REPORT_NAME = 'Bing Ads - Varegrupper';
export const sheetUrl = (id: string, gid?: number) => `https://docs.google.com/spreadsheets/d/${id}/edit${gid !== undefined ? `#gid=${gid}` : ''}`;

/* ------------------------------------------------------------------ the mapping */

export interface VgMapping {
  vg: string;
  vgName: string;
  /** As written in the mapping: Søgning, Shopping, Performance Max … */
  adType: string;
  campaign: string;
  campaignId: string;
  /** Margin as a fraction (0.55), null when the cell is empty. */
  dg: number | null;
  freight: number | null;
  note: string;
}

const HEADINGS = {
  vg: ['vg', 'varegruppe nr', 'vg nr'],
  vgName: ['vg-navn', 'vg navn', 'varegruppe'],
  adType: ['annoncetype', 'type'],
  campaign: ['kampagne', 'kampagnenavn'],
  campaignId: ['kampagne id', 'kampagne-id', 'kampagneid', 'campaign id'],
  dg: ['dg', 'dækningsgrad'],
  freight: ['fragt'],
  note: ['bemærkninger', 'bemærkning', 'note'],
} as const;
type Field = keyof typeof HEADINGS;

const norm = (v: unknown) => String(v ?? '').trim().toLowerCase();

/** A percentage as a fraction: "55%", "55 %", "0,55", 0.55 or 55 → 0.55. Empty → null. */
export function parseDg(v: unknown): number | null {
  if (v === null || v === undefined || v === '') return null;
  if (typeof v === 'number') return Number.isFinite(v) ? (Math.abs(v) > 1 ? v / 100 : v) : null;
  const s = String(v).trim();
  if (!s) return null;
  const n = Number(s.replace('%', '').replace(/\s/g, '').replace(/\.(?=\d{3}\b)/g, '').replace(',', '.'));
  if (!Number.isFinite(n)) return null;
  return s.includes('%') || Math.abs(n) > 1 ? n / 100 : n;
}

const parseNum = (v: unknown): number | null => {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  const s = String(v ?? '').trim();
  if (!s) return null;
  const n = Number(s.replace(/[^\d,.-]/g, '').replace(/\.(?=\d{3}\b)/g, '').replace(',', '.'));
  return Number.isFinite(n) ? n : null;
};

/** The mapping's rows, found by their headings within the first rows (a title row above them is fine). */
export function parseMapping(rows: unknown[][]): VgMapping[] {
  let header = -1;
  let cols: Partial<Record<Field, number>> = {};
  for (let r = 0; r < Math.min(rows.length, 10); r++) {
    const cells = (rows[r] ?? []).map(norm);
    const found: Partial<Record<Field, number>> = {};
    for (const f of Object.keys(HEADINGS) as Field[]) {
      const i = cells.findIndex((c) => (HEADINGS[f] as readonly string[]).includes(c));
      if (i >= 0) found[f] = i;
    }
    if (found.vgName !== undefined && found.campaign !== undefined) {
      header = r;
      cols = found;
      break;
    }
  }
  if (header < 0) throw new Error(`Fandt ikke overskrifterne (VG-navn … Kampagne) i "${VG_MAPPING_NAME}".`);
  const at = (row: unknown[], f: Field) => (cols[f] === undefined ? '' : row[cols[f]!]);
  const out: VgMapping[] = [];
  for (const row of rows.slice(header + 1)) {
    const vgName = String(at(row, 'vgName') ?? '').trim();
    const campaign = String(at(row, 'campaign') ?? '').trim();
    if (!vgName || !campaign) continue;
    out.push({
      vg: String(at(row, 'vg') ?? '').trim(),
      vgName,
      adType: String(at(row, 'adType') ?? '').trim(),
      campaign,
      campaignId: String(at(row, 'campaignId') ?? '').replace(/\D/g, ''),
      dg: parseDg(at(row, 'dg')),
      freight: parseNum(at(row, 'freight')),
      note: String(at(row, 'note') ?? '').trim(),
    });
  }
  return out;
}

/** The ad type as the report names it (like the Google Ads sheet): Søgning → Search, the brand group → Brand. */
export function reportType(vgName: string, adType: string): string {
  if (norm(vgName) === 'brand') return 'Brand';
  const t = norm(adType);
  if (t === 'søgning' || t === 'search' || t === 'soegning') return 'Search';
  if (t === 'shopping') return 'Shopping';
  if (t.replace(/\s/g, '') === 'performancemax' || t === 'pmax') return 'Performance Max';
  if (t === 'display' || t === 'audience' || t === 'målgruppe') return 'Display';
  return adType.trim() || 'Andet';
}

/** Microsoft's campaign type in the report's words – for campaigns that are not in the mapping. */
export function typeOfCampaign(type: string | undefined): string {
  switch (type) {
    case 'Search':
    case 'DynamicSearchAds':
      return 'Search';
    case 'Shopping':
      return 'Shopping';
    case 'PerformanceMax':
      return 'Performance Max';
    case 'Audience':
      return 'Display';
    default:
      return type || 'Andet';
  }
}

/* ------------------------------------------------------------------ the month */

export interface CampaignNumbers {
  campaignId: string;
  campaignName: string;
  /** Microsoft's campaign type (Search, Shopping, PerformanceMax …), for campaigns not in the mapping. */
  type?: string;
  spend: number;
  revenue: number;
  conversions: number;
}

export const UNALLOCATED = 'Ikke allokeret';

export interface CampaignLine {
  vg: string;
  vgName: string;
  type: string;
  campaign: string;
  campaignId: string;
  spend: number;
  revenue: number;
  conversions: number;
  dg: number | null;
  /** Where the DG came from when the mapping had none for the campaign. */
  dgFrom?: string;
  /** Freight per conversion (kr), from the mapping; 0 when it has none. */
  freight: number;
  freightNote?: string;
  /** DB = revenue × DG − freight × conversions − spend (like the Google Ads report). */
  db: number;
}

export interface GroupLine {
  vg: string;
  vgName: string;
  type: string;
  spend: number;
  revenue: number;
  conversions: number;
  db: number;
}

export interface MonthData {
  month: string; // YYYY-MM
  range: { from: string; to: string };
  campaigns: CampaignLine[];
  groups: GroupLine[];
  /** Product group names in the summary (Brand left out), sorted. */
  names: string[];
  unallocated: CampaignLine[];
}

const DA_MONTHS = ['januar', 'februar', 'marts', 'april', 'maj', 'juni', 'juli', 'august', 'september', 'oktober', 'november', 'december'];
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** "November 2026" – the tab's name, like the Google Ads sheet's. */
export function monthTitle(month: string): string {
  const [y, m] = month.split('-').map(Number);
  return `${cap(DA_MONTHS[(m ?? 1) - 1]!)} ${y}`;
}

/** "2026-11" from "November 2026", "november 26", "2026-11", "11-2026" or "11/2026". */
export function parseMonth(input: string, today = new Date().toISOString().slice(0, 10)): string | null {
  const s = input.trim().toLowerCase();
  let m = /^(\d{4})-(\d{1,2})$/.exec(s) ?? null;
  if (m) return valid(Number(m[1]), Number(m[2]));
  m = /^(\d{1,2})[-/.](\d{2}|\d{4})$/.exec(s);
  if (m) return valid(year(m[2]!), Number(m[1]));
  const name = /^([a-zæøå]+)\.?\s*(\d{2}|\d{4})?$/.exec(s);
  if (name) {
    const i = DA_MONTHS.findIndex((d) => d.startsWith(name[1]!.slice(0, 3)) && name[1]!.length >= 3);
    const en = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'].indexOf(name[1]!.slice(0, 3));
    const idx = i >= 0 ? i : en;
    if (idx < 0) return null;
    const ty = Number(today.slice(0, 4));
    const tm = Number(today.slice(5, 7));
    // Without a year: the latest such month that has begun.
    const y = name[2] ? year(name[2]) : idx + 1 <= tm ? ty : ty - 1;
    return valid(y, idx + 1);
  }
  return null;
  function year(v: string) {
    return v.length === 2 ? 2000 + Number(v) : Number(v);
  }
  function valid(y: number, mo: number) {
    return y >= 2015 && y <= 2100 && mo >= 1 && mo <= 12 ? `${y}-${String(mo).padStart(2, '0')}` : null;
  }
}

/** The month's first and last day – the last no later than `today` (a month in progress). */
export function monthRange(month: string, today: string): { from: string; to: string } {
  const [y, m] = month.split('-').map(Number) as [number, number];
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const from = `${month}-01`;
  const end = `${month}-${String(last).padStart(2, '0')}`;
  return { from, to: end > today ? today : end };
}

/** "Tidsinterval: 1. - 30. november 2026". */
export function rangeLabel(range: { from: string; to: string }): string {
  const [fy, fm, fd] = range.from.split('-').map(Number) as [number, number, number];
  const [ty, tm, td] = range.to.split('-').map(Number) as [number, number, number];
  if (fy === ty && fm === tm) return `Tidsinterval: ${fd}. - ${td}. ${DA_MONTHS[tm - 1]} ${ty}`;
  return `Tidsinterval: ${fd}. ${DA_MONTHS[fm - 1]} ${fy} - ${td}. ${DA_MONTHS[tm - 1]} ${ty}`;
}

const TYPE_ORDER = ['Brand', 'Performance Max', 'Search', 'Shopping', 'Display'];
const byName = (a: string, b: string) => a.localeCompare(b, 'da', { sensitivity: 'base' });
const byType = (a: string, b: string) => {
  const ia = TYPE_ORDER.indexOf(a);
  const ib = TYPE_ORDER.indexOf(b);
  return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib) || byName(a, b);
};
const round2 = (n: number) => Math.round(n * 100) / 100;

/**
 * The month's numbers: every campaign joined to its product group (by id, else by its exact
 * name), the margin it uses, and the sums per product group and ad type. Every product group
 * and ad type in the mapping gets a row, also without spend, like the Google Ads sheet.
 * Campaigns that are not in the mapping are "Ikke allokeret".
 */
export function buildMonth(mapping: VgMapping[], numbers: CampaignNumbers[], month: string, range: { from: string; to: string }): MonthData {
  const byId = new Map(mapping.filter((m) => m.campaignId).map((m) => [m.campaignId, m]));
  const byCampaignName = new Map(mapping.map((m) => [norm(m.campaign), m]));
  // The margin used where a campaign has none in the mapping: the most used DG in its product group.
  const usual = new Map<string, number>();
  {
    const counts = new Map<string, Map<number, number>>();
    for (const m of mapping) {
      if (m.dg === null) continue;
      const c = counts.get(m.vgName) ?? new Map<number, number>();
      c.set(m.dg, (c.get(m.dg) ?? 0) + 1);
      counts.set(m.vgName, c);
    }
    for (const [name, c] of counts) usual.set(name, [...c].sort((a, b) => b[1] - a[1] || b[0] - a[0])[0]![0]);
  }

  const campaigns: CampaignLine[] = [];
  const unallocated: CampaignLine[] = [];
  const seen = new Set<string>();
  for (const n of numbers) {
    const m = byId.get(String(n.campaignId)) ?? byCampaignName.get(norm(n.campaignName));
    if (!m) {
      if (!n.spend && !n.revenue && !n.conversions) continue;
      unallocated.push({
        vg: '',
        vgName: UNALLOCATED,
        type: typeOfCampaign(n.type),
        campaign: n.campaignName,
        campaignId: String(n.campaignId),
        spend: round2(n.spend),
        revenue: round2(n.revenue),
        conversions: round2(n.conversions),
        dg: null,
        freight: 0,
        db: 0,
      });
      continue;
    }
    seen.add(m.campaign);
    const dg = m.dg ?? usual.get(m.vgName) ?? null;
    campaigns.push({
      vg: m.vg,
      vgName: m.vgName,
      type: reportType(m.vgName, m.adType),
      campaign: n.campaignName || m.campaign,
      campaignId: String(n.campaignId || m.campaignId),
      spend: round2(n.spend),
      revenue: round2(n.revenue),
      conversions: round2(n.conversions),
      dg,
      ...(m.dg === null ? { dgFrom: dg === null ? 'DG mangler i inddelingen' : `DG mangler i inddelingen – brugt ${Math.round(dg * 100)}% (den mest brugte i ${m.vgName})` } : {}),
      freight: m.freight ?? 0,
      ...(m.freight === null ? { freightNote: 'Fragt mangler i inddelingen – regnet som 0 kr.' } : {}),
      db: dbOf(n.revenue, dg, m.freight ?? 0, n.conversions, n.spend),
    });
  }
  // Campaigns in the mapping without numbers this month: a row with zeros, so the mapping is complete.
  for (const m of mapping) {
    if (seen.has(m.campaign)) continue;
    seen.add(m.campaign);
    const dg = m.dg ?? usual.get(m.vgName) ?? null;
    campaigns.push({ vg: m.vg, vgName: m.vgName, type: reportType(m.vgName, m.adType), campaign: m.campaign, campaignId: m.campaignId, spend: 0, revenue: 0, conversions: 0, dg, freight: m.freight ?? 0, db: 0 });
  }
  campaigns.sort((a, b) => byName(a.vgName, b.vgName) || byType(a.type, b.type) || byName(a.campaign, b.campaign));
  unallocated.sort((a, b) => b.spend - a.spend || byName(a.campaign, b.campaign));

  const groups = new Map<string, GroupLine>();
  for (const c of campaigns) {
    const key = `${c.vgName}\u0000${c.type}`;
    const g = groups.get(key) ?? { vg: c.vg, vgName: c.vgName, type: c.type, spend: 0, revenue: 0, conversions: 0, db: 0 };
    g.spend += c.spend;
    g.revenue += c.revenue;
    g.conversions += c.conversions;
    g.db += c.db;
    groups.set(key, g);
  }
  const list = [...groups.values()].map((g) => ({ ...g, spend: round2(g.spend), revenue: round2(g.revenue), conversions: round2(g.conversions), db: round2(g.db) }));
  list.sort((a, b) => byName(a.vgName, b.vgName) || byType(a.type, b.type));
  const names = [...new Set(list.map((g) => g.vgName))].filter((n) => norm(n) !== 'brand').sort(byName);
  return { month, range, campaigns, groups: list, names, unallocated };
}

/** DB like the Google Ads report: DG × conversion value − freight × conversions − ad spend. */
export function dbOf(revenue: number, dg: number | null, freight: number, conversions: number, spend: number): number {
  return round2(revenue * (dg ?? 0) - freight * conversions - spend);
}

/** The month in numbers, for the card and the assistant: totals ex. brand, brand and all. */
export function monthTotals(d: MonthData) {
  const sum = (rows: { spend: number; revenue: number; conversions: number; db: number }[]) => {
    const s = rows.reduce((a, r) => ({ spend: a.spend + r.spend, revenue: a.revenue + r.revenue, conversions: a.conversions + r.conversions, db: a.db + r.db }), { spend: 0, revenue: 0, conversions: 0, db: 0 });
    return { spend: round2(s.spend), revenue: round2(s.revenue), conversions: round2(s.conversions), db: round2(s.db), roas: s.spend ? round2(s.revenue / s.spend) : 0 };
  };
  const brand = d.groups.filter((g) => g.type === 'Brand');
  const exBrand = d.groups.filter((g) => g.type !== 'Brand');
  return { exBrand: sum(exBrand), brand: sum(brand), total: sum(d.groups), unallocated: sum(d.unallocated.map((c) => ({ ...c, db: 0 }))) };
}

/* ------------------------------------------------------------------ the theme */

type Rgb = { red: number; green: number; blue: number };
const hex = (h: string): Rgb => ({ red: parseInt(h.slice(1, 3), 16) / 255, green: parseInt(h.slice(3, 5), 16) / 255, blue: parseInt(h.slice(5, 7), 16) / 255 });

/** The colours and fonts of "Bing Ads | Central". */
export const THEME = {
  font: 'Figtree',
  title: '#0b0b0e',
  text: '#393940',
  muted: '#6d6d76',
  header: '#f0eefd',
  line: '#ebebef',
  white: '#ffffff',
  negative: '#d93025',
  roasLow: '#f16f6a',
  roasMid: '#f4c455',
  roasHigh: '#37aa66',
} as const;

export const FORMATS = {
  money: '[$kr-406]\\ #,##0.00',
  number: '#,##0.00',
  roas: '#,##0.00',
  percent: '0.00%',
  integer: '0',
} as const;

type Fmt = keyof typeof FORMATS;
interface Style {
  bold?: boolean;
  size?: number;
  color?: string;
  bg?: string;
  align?: 'LEFT' | 'CENTER' | 'RIGHT';
  format?: Fmt;
  border?: boolean;
  italic?: boolean;
}

/** A cell: a value or a formula (English function names, as the API stores them) with its style. */
export interface Cell {
  v?: string | number | null;
  f?: string;
  s?: Style;
  note?: string;
}

const round4 = (n: number) => Math.round(n * 10000) / 10000;
const rgb = (h: string) => {
  const c = hex(h);
  return { rgbColor: { red: round4(c.red), green: round4(c.green), blue: round4(c.blue) } };
};
const line = (color: string) => ({ style: 'SOLID', width: 1, colorStyle: rgb(color) });

/** A cell's text and fill (a repeatCell with these replaces the whole format; off and white are the defaults, so left out). */
function textFormatOf(s: Style): Record<string, unknown> {
  return {
    textFormat: { fontFamily: THEME.font, fontSize: s.size ?? 10, ...(s.bold ? { bold: true } : {}), ...(s.italic ? { italic: true } : {}), foregroundColorStyle: rgb(s.color ?? THEME.text) },
    ...(s.bg && s.bg !== THEME.white ? { backgroundColorStyle: rgb(s.bg) } : {}),
    verticalAlignment: 'MIDDLE',
  };
}
const alignOf = (s: Style) => s.align ?? (s.format ? 'RIGHT' : 'LEFT');

const styleKey = (s: Style) => JSON.stringify([s.bold, s.size, s.color, s.bg, s.border, s.italic, s.format, alignOf(s)]);
const textKey = (s: Style) => JSON.stringify([!!s.bold, s.size ?? 10, s.color ?? THEME.text, s.bg ?? THEME.white, !!s.italic]);
/** Number format and alignment – none for plain left-aligned text (the default). */
const numberKey = (s: Style) => (s.format || alignOf(s) !== 'LEFT' ? JSON.stringify([s.format ?? '', alignOf(s)]) : '');

interface Rect {
  r0: number;
  r1: number; // exclusive
  c0: number;
  c1: number; // exclusive
  s: Style;
}

/**
 * The grid's styles as rectangles: runs of the same style along a row, joined with the same
 * run in the rows under it. A table of 100 campaigns is a handful of rectangles, not 1.700 cells.
 */
export function styleRects(grid: (Cell | undefined)[][], width: number, keyOf: (s: Style) => string = styleKey): Rect[] {
  const done: Rect[] = [];
  let open: Rect[] = [];
  grid.forEach((row, r) => {
    const runs: Rect[] = [];
    for (let c = 0; c < width; c++) {
      const s = row[c]?.s;
      if (!s || !keyOf(s)) continue;
      const last = runs[runs.length - 1];
      if (last && last.c1 === c && keyOf(last.s) === keyOf(s)) last.c1 = c + 1;
      else runs.push({ r0: r, r1: r + 1, c0: c, c1: c + 1, s });
    }
    const next: Rect[] = [];
    for (const run of runs) {
      const i = open.findIndex((o) => o.c0 === run.c0 && o.c1 === run.c1 && keyOf(o.s) === keyOf(run.s));
      if (i >= 0) {
        const o = open.splice(i, 1)[0]!;
        o.r1 = r + 1;
        next.push(o);
      } else next.push(run);
    }
    done.push(...open);
    open = next;
  });
  return [...done, ...open];
}

/**
 * The formatting of a grid: a plain base over the whole area (clearing what was there), each
 * styled rectangle, thin grey lines around and inside the bordered ones, and the notes.
 */
export function gridFormatRequests(sheetId: number, grid: (Cell | undefined)[][], width: number): Record<string, unknown>[] {
  const range = (r: Rect) => ({ sheetId, startRowIndex: r.r0, endRowIndex: r.r1, startColumnIndex: r.c0, endColumnIndex: r.c1 });
  const reqs: Record<string, unknown>[] = [
    { repeatCell: { range: range({ r0: 0, r1: grid.length, c0: 0, c1: width, s: {} }), cell: { userEnteredFormat: textFormatOf({}) }, fields: 'userEnteredFormat,note' } },
  ];
  // Text and fill first (replacing the format), then number formats and alignment on top.
  for (const r of styleRects(grid, width, textKey)) reqs.push({ repeatCell: { range: range(r), cell: { userEnteredFormat: textFormatOf(r.s) }, fields: 'userEnteredFormat' } });
  for (const r of styleRects(grid, width, numberKey))
    reqs.push({
      repeatCell: {
        range: range(r),
        cell: { userEnteredFormat: { horizontalAlignment: alignOf(r.s), ...(r.s.format ? { numberFormat: { type: 'NUMBER', pattern: FORMATS[r.s.format] } } : {}) } },
        fields: 'userEnteredFormat.numberFormat,userEnteredFormat.horizontalAlignment',
      },
    });
  const l = line(THEME.line);
  // Lines over whole tables at once: rectangles of bordered cells, whatever their style.
  for (const r of styleRects(grid, width, (x) => (x.border ? 'b' : ''))) reqs.push({ updateBorders: { range: range(r), top: l, bottom: l, left: l, right: l, innerHorizontal: l, innerVertical: l } });
  grid.forEach((row, r) =>
    row.forEach((cell, c) => {
      if (cell?.note) reqs.push({ updateCells: { range: range({ r0: r, r1: r + 1, c0: c, c1: c + 1, s: {} }), rows: [{ values: [{ note: cell.note }] }], fields: 'note' } });
    }),
  );
  return reqs;
}

/** Text that Sheets would read as a number, date or formula keeps a leading apostrophe. */
const asText = (v: string) => (/^[=+\-@']/.test(v) || /^[\d\s.,:/%-]+$/.test(v) ? `'${v}` : v);

/**
 * The separator between a formula's arguments in the sheet's locale. Sheets reads formulas the
 * way they are typed in that locale – also through the API – so in a Danish sheet (decimal
 * comma) "=IF(A1=0,0,1)" is an error and "=IF(A1=0;0;1)" is right. Function names stay English.
 */
export function argSeparator(locale: string | undefined): ',' | ';' {
  return /^(da|de|fr|es|it|nl|sv|nb|nn|no|fi|pt|pl|ru|cs|sk|hu|tr|el|ro|bg|hr|sl|lt|lv|et|uk|id|vi|is|sr|ca|eu|gl)(_|$)/i.test(locale ?? '') ? ';' : ',';
}

/** The formula with its argument commas (those outside quoted text) as the locale wants them. */
export function localFormula(f: string, sep: ',' | ';'): string {
  if (sep === ',') return f;
  let out = '';
  let quoted = false;
  for (const ch of f) {
    if (ch === '"') quoted = !quoted;
    out += ch === ',' && !quoted ? ';' : ch;
  }
  return out;
}

/** The grid's values for the values API (USER_ENTERED): formulas, numbers and text; '' clears a cell. */
export function gridValues(grid: (Cell | undefined)[][], width: number, sep: ',' | ';' = ','): (string | number)[][] {
  return grid.map((row) =>
    Array.from({ length: width }, (_, c) => {
      const cell = row[c];
      if (cell?.f) return localFormula(cell.f, sep);
      if (typeof cell?.v === 'number') return cell.v;
      if (typeof cell?.v === 'string' && cell.v) return asText(cell.v);
      return '';
    }),
  );
}

const HEAD: Style = { bold: true, size: 9, bg: THEME.header, border: true };
const BODY: Style = { border: true };
const TOTAL: Style = { bold: true, border: true };
const col = (i: number) => String.fromCharCode(65 + i);
/** VG as a number when it is one (0, 13 …), else as written. */
const vgCell = (vg: string) => (/^\d+$/.test(vg) ? Number(vg) : vg);

/* ------------------------------------------------------------------ the month tab */

export interface MonthTab {
  title: string;
  grid: (Cell | undefined)[][];
  width: number;
  /** 0-based rows of the parts, for formatting and tests. */
  rows: { groupsFrom: number; groupsTo: number; totals: number; summaryFrom: number; summaryTo: number; summaryEnd: number; campaignsFrom: number; campaignsTo: number };
  merges: { r: number; c0: number; c1: number }[];
}

/**
 * The tab, laid out like "Google Ads - Varegrupper" → "November 2026":
 * A–I the product groups per ad type (VG, VG-navn, Annoncetype, Ad spend, Omsætning,
 * Konverteringer, ROAS, DB, DG) with Ex. Brand, Brand and Total under them; K–Q the summary
 * per product group; and under it all the campaigns the numbers come from.
 */
export function monthTab(d: MonthData, opts: { by: string; madeOn: string; fetchedAt: string }): MonthTab {
  const W = 17; // A–Q
  const grid: (Cell | undefined)[][] = [];
  const put = (r: number, c: number, cell: Cell) => {
    while (grid.length <= r) grid.push([]);
    grid[r]![c] = cell;
  };
  const title = `Bing Ads - ${monthTitle(d.month)}`;
  const merges: MonthTab['merges'] = [];

  // Rows 1–3: titles and headings.
  put(0, 0, { v: title, s: { bold: true, size: 20, color: THEME.title } });
  put(0, 10, { v: title, s: { bold: true, size: 20, color: THEME.title } });
  merges.push({ r: 0, c0: 0, c1: 9 }, { r: 0, c0: 10, c1: 17 });
  put(1, 0, { v: rangeLabel(d.range), s: { color: THEME.muted } });
  merges.push({ r: 1, c0: 0, c1: 3 });
  put(1, 3, { v: 'Bing Ads data', s: { ...HEAD, align: 'CENTER' } });
  for (let c = 4; c <= 6; c++) put(1, c, { s: HEAD });
  merges.push({ r: 1, c0: 3, c1: 7 });
  put(1, 7, { v: 'Indtjening', s: { ...HEAD, align: 'CENTER' } });
  put(1, 8, { s: HEAD });
  merges.push({ r: 1, c0: 7, c1: 9 });
  ['VG', 'VG-navn', 'Annoncetype', 'Ad spend', 'Omsætning', 'Konverteringer', 'ROAS', 'DB', 'DG'].forEach((h, c) => put(2, c, { v: h, s: { ...HEAD, align: c >= 3 ? 'RIGHT' : 'LEFT' } }));
  ['Varegruppe', 'Ad spend', 'Omsætning', 'Konv.', 'ROAS', 'Indtjening (DKK)', 'Indtjening (%)'].forEach((h, i) => put(1, 10 + i, { v: h, s: { ...HEAD, align: i ? 'RIGHT' : 'LEFT' } }));

  // The campaign rows' place is known up front: after the groups, totals and the signature.
  const g0 = 3;
  const g1 = g0 + d.groups.length - 1;
  const totals = g1 + 1;
  const signature = totals + 4;
  const campTitle = signature + 2;
  const campHead = campTitle + 1;
  const c0 = campHead + 1;
  const allCampaigns = [...d.campaigns, ...d.unallocated];
  const c1 = c0 + Math.max(allCampaigns.length, 1) - 1;
  const R = (r: number) => r + 1; // 1-based in formulas
  const camp = (c: number) => `$${col(c)}$${R(c0)}:$${col(c)}$${R(c1)}`;

  // A–I: one row per product group and ad type – sums of its campaigns below.
  d.groups.forEach((g, i) => {
    const r = g0 + i;
    const sumOf = (c: number) => `=SUMIFS(${camp(c)},${camp(1)},$B${R(r)},${camp(2)},$C${R(r)})`;
    put(r, 0, { v: vgCell(g.vg), s: { ...BODY, align: 'LEFT' } });
    put(r, 1, { v: g.vgName, s: BODY });
    put(r, 2, { v: g.type, s: BODY });
    put(r, 3, { f: sumOf(3), s: { ...BODY, format: 'money' } });
    put(r, 4, { f: sumOf(4), s: { ...BODY, format: 'money' } });
    put(r, 5, { f: sumOf(5), s: { ...BODY, format: 'number' } });
    put(r, 6, { f: `=IF(D${R(r)}=0,0,E${R(r)}/D${R(r)})`, s: { ...BODY, format: 'roas' } });
    put(r, 7, { f: sumOf(7), s: { ...BODY, format: 'money' } });
    put(r, 8, { f: `=IF(E${R(r)}=0,0,H${R(r)}/E${R(r)})`, s: { ...BODY, format: 'percent' } });
  });
  const gRange = (c: number) => `${col(c)}$${R(g0)}:${col(c)}$${R(g1)}`;
  const typeRange = `$C$${R(g0)}:$C$${R(g1)}`;
  // Ex. Brand, Brand, Total under the groups (column C, like the Google Ads sheet).
  const totalRows: [string, (c: number) => string][] = [
    ['Ex. Brand', (c) => `=SUMIFS(${gRange(c)},${typeRange},"<>Brand")`],
    ['Brand', (c) => `=SUMIFS(${gRange(c)},${typeRange},"Brand")`],
    ['Total', (c) => `=${col(c)}${R(totals)}+${col(c)}${R(totals + 1)}`],
  ];
  totalRows.forEach(([label, f], i) => {
    const r = totals + i;
    const s: Style = { ...TOTAL, ...(label === 'Total' ? { bg: THEME.header } : {}) };
    put(r, 0, { s });
    put(r, 1, { s });
    put(r, 2, { v: label, s });
    put(r, 3, { f: f(3), s: { ...s, format: 'money' } });
    put(r, 4, { f: f(4), s: { ...s, format: 'money' } });
    put(r, 5, { f: f(5), s: { ...s, format: 'number' } });
    put(r, 6, { f: `=IF(D${R(r)}=0,0,E${R(r)}/D${R(r)})`, s: { ...s, format: 'roas' } });
    put(r, 7, { f: f(7), s: { ...s, format: 'money' } });
    put(r, 8, { f: `=IF(E${R(r)}=0,0,H${R(r)}/E${R(r)})`, s: { ...s, format: 'percent' } });
  });
  put(signature, 1, { v: `Udarbejdet af ${opts.by} d. ${opts.madeOn}`, s: { color: THEME.muted, italic: true } });

  // K–Q: the summary per product group (brand left out), then Ex. Brand, Brand, Total.
  const s0 = 2;
  const nameRange = `$B$${R(g0)}:$B$${R(g1)}`;
  const sumByName = (c: number, r: number) => `=SUMIFS(${col(c)}$${R(g0)}:${col(c)}$${R(g1)},${nameRange},$K${R(r)})`;
  d.names.forEach((name, i) => {
    const r = s0 + i;
    put(r, 10, { v: name, s: BODY });
    put(r, 11, { f: sumByName(3, r), s: { ...BODY, format: 'money' } });
    put(r, 12, { f: sumByName(4, r), s: { ...BODY, format: 'money' } });
    put(r, 13, { f: sumByName(5, r), s: { ...BODY, format: 'number' } });
    put(r, 14, { f: `=IF(L${R(r)}=0,0,M${R(r)}/L${R(r)})`, s: { ...BODY, format: 'roas' } });
    put(r, 15, { f: sumByName(7, r), s: { ...BODY, format: 'money' } });
    put(r, 16, { f: `=IF(M${R(r)}=0,0,P${R(r)}/M${R(r)})`, s: { ...BODY, format: 'percent' } });
  });
  const s1 = s0 + Math.max(d.names.length, 1) - 1;
  const sx = s1 + 2; // Ex. Brand
  const sumLine = (r: number, label: string, f: (c: number) => string, style: Style) => {
    put(r, 10, { v: label, s: style });
    put(r, 11, { f: f(3), s: { ...style, format: 'money' } });
    put(r, 12, { f: f(4), s: { ...style, format: 'money' } });
    put(r, 13, { f: f(5), s: { ...style, format: 'number' } });
    put(r, 14, { f: `=IF(L${R(r)}=0,0,M${R(r)}/L${R(r)})`, s: { ...style, format: 'roas' } });
    put(r, 15, { f: f(7), s: { ...style, format: 'money' } });
    put(r, 16, { f: `=IF(M${R(r)}=0,0,P${R(r)}/M${R(r)})`, s: { ...style, format: 'percent' } });
  };
  const sCol = (c: number) => col(c + 8); // D→L, E→M, F→N, H→P
  sumLine(sx, 'Ex. Brand', (c) => `=SUM(${sCol(c)}${R(s0)}:${sCol(c)}${R(s1)})`, TOTAL);
  sumLine(sx + 1, 'Brand', (c) => `=${col(c)}${R(totals + 1)}`, TOTAL);
  sumLine(sx + 2, 'Total', (c) => `=${sCol(c)}${R(sx)}+${sCol(c)}${R(sx + 1)}`, { ...TOTAL, bg: THEME.header });
  // Campaigns that are not in the mapping (brand left out – it is in the mapping).
  const su = sx + 4;
  const unRange = (c: number) => `=SUMIFS(${camp(c)},${camp(1)},"${UNALLOCATED}")`;
  put(su, 10, { v: `${UNALLOCATED} (Ex. Brand)`, s: BODY, note: 'Kampagner med tal i måneden, som ikke står i "Varegrupper - Inddeling Bing". De står nederst blandt kampagnerne. Tilføj dem i inddelingen for at få dem med i en varegruppe.' });
  put(su, 11, { f: unRange(3), s: { ...BODY, format: 'money' } });
  put(su, 12, { f: unRange(4), s: { ...BODY, format: 'money' } });
  put(su, 13, { f: unRange(5), s: { ...BODY, format: 'number' } });
  put(su, 14, { f: `=IF(L${R(su)}=0,0,M${R(su)}/L${R(su)})`, s: { ...BODY, format: 'roas' } });
  put(su, 15, { v: '-', s: { ...BODY, align: 'RIGHT' } });
  put(su, 16, { v: '-', s: { ...BODY, align: 'RIGHT' } });
  const si = su + 1;
  put(si, 10, { v: 'Ex. Brand inkl. ikke allokeret', s: TOTAL });
  put(si, 11, { f: `=L${R(sx)}+L${R(su)}`, s: { ...TOTAL, format: 'money' } });
  put(si, 12, { f: `=M${R(sx)}+M${R(su)}`, s: { ...TOTAL, format: 'money' } });
  put(si, 13, { f: `=N${R(sx)}+N${R(su)}`, s: { ...TOTAL, format: 'number' } });
  put(si, 14, { f: `=IF(L${R(si)}=0,0,M${R(si)}/L${R(si)})`, s: { ...TOTAL, format: 'roas' } });
  put(si, 15, { v: '-', s: { ...TOTAL, align: 'RIGHT' } });
  put(si, 16, { v: '-', s: { ...TOTAL, align: 'RIGHT' } });

  // The campaigns: the source of every number above.
  put(campTitle, 0, { v: 'Kampagner', s: { bold: true, size: 14, color: THEME.title } });
  const heads = ['VG', 'VG-navn', 'Annoncetype', 'Ad spend', 'Omsætning', 'Konverteringer', 'ROAS', 'DB', 'DG', '', 'Kampagne', 'Kampagne ID', 'Fragt pr. konv.'];
  heads.forEach((h, c) => {
    if (c === 9) return;
    put(campHead, c, {
      v: h,
      s: { ...HEAD, align: (c >= 3 && c <= 8) || c === 12 ? 'RIGHT' : 'LEFT' },
      ...(c === 0
        ? {
            note: `Kilde: Microsoft Advertising (kampagnerapport, ${allCampaigns.length} kampagner), ${d.range.from} til ${d.range.to}, hentet ${opts.fetchedAt} af XavierOS. VG, VG-navn, annoncetype og DG fra "${VG_MAPPING_NAME}". DB = Omsætning × DG − Fragt × Konverteringer − Ad spend. Fragt er pr. konvertering.`,
          }
        : {}),
    });
  });
  allCampaigns.forEach((c, i) => {
    const r = c0 + i;
    put(r, 0, { v: vgCell(c.vg), s: { ...BODY, align: 'LEFT' } });
    put(r, 1, { v: c.vgName, s: BODY });
    put(r, 2, { v: c.type, s: BODY });
    put(r, 3, { v: c.spend, s: { ...BODY, format: 'money' } });
    put(r, 4, { v: c.revenue, s: { ...BODY, format: 'money' } });
    put(r, 5, { v: c.conversions, s: { ...BODY, format: 'number' } });
    put(r, 6, { f: `=IF(D${R(r)}=0,0,E${R(r)}/D${R(r)})`, s: { ...BODY, format: 'roas' } });
    put(r, 7, c.vgName === UNALLOCATED ? { v: '', s: { ...BODY, format: 'money' } } : { f: `=E${R(r)}*I${R(r)}-F${R(r)}*M${R(r)}-D${R(r)}`, s: { ...BODY, format: 'money' } });
    put(r, 8, { v: c.dg ?? '', s: { ...BODY, format: 'percent' }, ...(c.dgFrom ? { note: c.dgFrom } : {}) });
    put(r, 10, { v: c.campaign, s: BODY });
    put(r, 11, { v: c.campaignId, s: { ...BODY, align: 'LEFT' } });
    put(r, 12, c.vgName === UNALLOCATED ? { v: '', s: { ...BODY, format: 'money' } } : { v: c.freight, s: { ...BODY, format: 'money' }, ...(c.freightNote ? { note: c.freightNote } : {}) });
  });
  if (!allCampaigns.length) put(c0, 1, { v: 'Ingen kampagner i inddelingen.', s: { ...BODY, color: THEME.muted } });

  // Every row as wide as the tab, so the update clears what was there.
  while (grid.length <= c1 + 1) grid.push([]);
  return { title: monthTitle(d.month), grid, width: W, rows: { groupsFrom: g0, groupsTo: g1, totals, summaryFrom: s0, summaryTo: s1, summaryEnd: si, campaignsFrom: c0, campaignsTo: c1 }, merges };
}

/** Everything else the month tab needs: merges, sizes, frozen rows, no gridlines, ROAS colours, red negative DB. */
export function monthFormatRequests(sheetId: number, t: MonthTab): Record<string, unknown>[] {
  const range = (r0: number, r1: number, c0: number, c1: number) => ({ sheetId, startRowIndex: r0, endRowIndex: r1, startColumnIndex: c0, endColumnIndex: c1 });
  const widths: [number, number, number][] = [
    [0, 1, 60],
    [1, 2, 200],
    [2, 3, 130],
    [3, 9, 115],
    [9, 10, 24],
    [10, 11, 240],
    [11, 17, 115],
  ];
  const { groupsFrom, totals, summaryFrom, summaryEnd, campaignsFrom, campaignsTo } = t.rows;
  const roasRanges = [range(groupsFrom, totals + 3, 6, 7), range(summaryFrom, summaryEnd + 1, 14, 15), range(campaignsFrom, campaignsTo + 1, 6, 7)];
  const dbRanges = [range(groupsFrom, totals + 3, 7, 8), range(summaryFrom, summaryEnd + 1, 15, 16), range(campaignsFrom, campaignsTo + 1, 7, 8)];
  return [
    {
      updateSheetProperties: {
        properties: { sheetId, gridProperties: { frozenRowCount: 3, hideGridlines: true } },
        fields: 'gridProperties.frozenRowCount,gridProperties.hideGridlines',
      },
    },
    ...t.merges.map((m) => ({ mergeCells: { range: range(m.r, m.r + 1, m.c0, m.c1), mergeType: 'MERGE_ALL' } })),
    ...widths.map(([s, e, px]) => ({ updateDimensionProperties: { range: { sheetId, dimension: 'COLUMNS', startIndex: s, endIndex: e }, properties: { pixelSize: px }, fields: 'pixelSize' } })),
    { updateDimensionProperties: { range: { sheetId, dimension: 'ROWS', startIndex: 0, endIndex: 1 }, properties: { pixelSize: 56 }, fields: 'pixelSize' } },
    { updateDimensionProperties: { range: { sheetId, dimension: 'ROWS', startIndex: 1, endIndex: 3 }, properties: { pixelSize: 36 }, fields: 'pixelSize' } },
    { updateDimensionProperties: { range: { sheetId, dimension: 'ROWS', startIndex: 3, endIndex: t.grid.length }, properties: { pixelSize: 30 }, fields: 'pixelSize' } },
    {
      addConditionalFormatRule: {
        index: 0,
        rule: {
          ranges: roasRanges,
          gradientRule: {
            minpoint: { colorStyle: rgb(THEME.roasLow), type: 'NUMBER', value: '2' },
            midpoint: { colorStyle: rgb(THEME.roasMid), type: 'NUMBER', value: '3' },
            maxpoint: { colorStyle: rgb(THEME.roasHigh), type: 'NUMBER', value: '4' },
          },
        },
      },
    },
    {
      addConditionalFormatRule: {
        index: 1,
        rule: {
          ranges: dbRanges,
          booleanRule: { condition: { type: 'NUMBER_LESS', values: [{ userEnteredValue: '0' }] }, format: { textFormat: { foregroundColorStyle: rgb(THEME.negative) } } },
        },
      },
    },
    // Keep the ROAS gradient off rows with no spend (ROAS 0 would show red).
    {
      addConditionalFormatRule: {
        index: 0,
        rule: {
          ranges: roasRanges,
          booleanRule: { condition: { type: 'NUMBER_EQ', values: [{ userEnteredValue: '0' }] }, format: { backgroundColorStyle: rgb(THEME.white), textFormat: { foregroundColorStyle: rgb(THEME.muted) } } },
        },
      },
    },
  ];
}

/* ------------------------------------------------------------------ Overblik */

export const OVERVIEW_TITLE = 'Overblik';
export const OVERVIEW_YEARS = [2024, 2025, 2026, 2027];
const OVERVIEW_FIRST_ROW = 4; // 0-based row of January's "Ex. Brand"
const KINDS = ['Ex. Brand', 'Brand', 'Total'] as const;

/** The overview's layout: earnings (DB) per month and year, ex. brand, brand and total – filled month by month. */
export function overviewTab(): { grid: (Cell | undefined)[][]; width: number; merges: MonthTab['merges'] } {
  const grid: (Cell | undefined)[][] = [];
  const put = (r: number, c: number, cell: Cell) => {
    while (grid.length <= r) grid.push([]);
    grid[r]![c] = cell;
  };
  const width = 3 + OVERVIEW_YEARS.length;
  put(0, 1, { v: 'Bing Ads · Indtjening pr. varegruppe-måned', s: { bold: true, size: 26, color: THEME.title } });
  put(1, 1, { v: 'Indtjening (DB) fra månedsfanerne: ex. brand, brand og total. En måned udfyldes, når dens fane laves.', s: { size: 11, color: THEME.muted } });
  put(3, 1, { v: 'Måned', s: HEAD });
  put(3, 2, { v: '', s: HEAD });
  OVERVIEW_YEARS.forEach((y, i) => put(3, 3 + i, { v: String(y), s: { ...HEAD, align: 'RIGHT' } }));
  const last = OVERVIEW_FIRST_ROW + 12 * 3 - 1;
  for (let m = 0; m < 12; m++) {
    KINDS.forEach((k, j) => {
      const r = OVERVIEW_FIRST_ROW + m * 3 + j;
      const s: Style = k === 'Total' ? TOTAL : BODY;
      put(r, 1, { v: j === 0 ? cap(DA_MONTHS[m]!) : '', s: TOTAL });
      put(r, 2, { v: k, s });
      OVERVIEW_YEARS.forEach((_, i) => {
        const c = 3 + i;
        put(r, c, k === 'Total' ? { f: `=IF(COUNT(${col(c)}${r - 1}:${col(c)}${r})=0,"",SUM(${col(c)}${r - 1}:${col(c)}${r}))`, s: { ...BODY, format: 'money' } } : { s: { ...BODY, format: 'money' } });
      });
    });
  }
  KINDS.forEach((k, j) => {
    const r = last + 1 + j;
    const s: Style = { ...TOTAL, bg: THEME.header };
    put(r, 1, { v: j === 0 ? 'Hele året' : '', s });
    put(r, 2, { v: k, s });
    OVERVIEW_YEARS.forEach((_, i) => {
      const c = 3 + i;
      put(r, c, { f: `=SUMIFS(${col(c)}$${OVERVIEW_FIRST_ROW + 1}:${col(c)}$${last + 1},$C$${OVERVIEW_FIRST_ROW + 1}:$C$${last + 1},"${k}")`, s: { ...s, format: 'money' } });
    });
  });
  return { grid, width, merges: [{ r: 0, c0: 1, c1: width + 4 }, { r: 1, c0: 1, c1: width + 4 }] };
}

export function overviewFormatRequests(sheetId: number, rows: number): Record<string, unknown>[] {
  return [
    { updateSheetProperties: { properties: { sheetId, gridProperties: { frozenRowCount: 4, hideGridlines: true } }, fields: 'gridProperties.frozenRowCount,gridProperties.hideGridlines' } },
    ...overviewTab().merges.map((m) => ({ mergeCells: { range: { sheetId, startRowIndex: m.r, endRowIndex: m.r + 1, startColumnIndex: m.c0, endColumnIndex: m.c1 }, mergeType: 'MERGE_ALL' } })),
    { updateDimensionProperties: { range: { sheetId, dimension: 'COLUMNS', startIndex: 0, endIndex: 1 }, properties: { pixelSize: 24 }, fields: 'pixelSize' } },
    { updateDimensionProperties: { range: { sheetId, dimension: 'COLUMNS', startIndex: 1, endIndex: 2 }, properties: { pixelSize: 140 }, fields: 'pixelSize' } },
    { updateDimensionProperties: { range: { sheetId, dimension: 'COLUMNS', startIndex: 2, endIndex: 3 }, properties: { pixelSize: 110 }, fields: 'pixelSize' } },
    { updateDimensionProperties: { range: { sheetId, dimension: 'COLUMNS', startIndex: 3, endIndex: 3 + OVERVIEW_YEARS.length }, properties: { pixelSize: 140 }, fields: 'pixelSize' } },
    { updateDimensionProperties: { range: { sheetId, dimension: 'ROWS', startIndex: 0, endIndex: 1 }, properties: { pixelSize: 56 }, fields: 'pixelSize' } },
    { updateDimensionProperties: { range: { sheetId, dimension: 'ROWS', startIndex: 3, endIndex: rows }, properties: { pixelSize: 30 }, fields: 'pixelSize' } },
    {
      addConditionalFormatRule: {
        index: 0,
        rule: {
          ranges: [{ sheetId, startRowIndex: OVERVIEW_FIRST_ROW, endRowIndex: rows, startColumnIndex: 3, endColumnIndex: 3 + OVERVIEW_YEARS.length }],
          booleanRule: { condition: { type: 'NUMBER_LESS', values: [{ userEnteredValue: '0' }] }, format: { textFormat: { foregroundColorStyle: rgb(THEME.negative) } } },
        },
      },
    },
    {
      // Each month's Total row in bold (no separators in the formula, so it reads the same in every locale).
      addConditionalFormatRule: {
        index: 1,
        rule: {
          ranges: [{ sheetId, startRowIndex: OVERVIEW_FIRST_ROW, endRowIndex: OVERVIEW_FIRST_ROW + 36, startColumnIndex: 2, endColumnIndex: 3 + OVERVIEW_YEARS.length }],
          booleanRule: { condition: { type: 'CUSTOM_FORMULA', values: [{ userEnteredValue: `=$C${OVERVIEW_FIRST_ROW + 1}="Total"` }] }, format: { textFormat: { bold: true } } },
        },
      },
    },
  ];
}

/** The A1 range of a tab and area, quoted for the values API. */
export const a1 = (title: string, range: string) => `'${title.replace(/'/g, "''")}'!${range}`;

/**
 * The month's cells in the overview (Ex. Brand and Brand – Total adds them up): formulas that
 * find them in the month tab's summary, so they follow the tab if it is changed by hand.
 * Null when the year has no column.
 */
export function overviewCells(month: string, sep: ',' | ';' = ','): { range: string; values: string[][] } | null {
  const [y, m] = month.split('-').map(Number) as [number, number];
  const c = OVERVIEW_YEARS.indexOf(y);
  if (c < 0) return null;
  const tab = `'${monthTitle(month).replace(/'/g, "''")}'`;
  const row = OVERVIEW_FIRST_ROW + (m - 1) * 3 + 1; // 1-based
  const cl = col(3 + c);
  return {
    range: a1(OVERVIEW_TITLE, `${cl}${row}:${cl}${row + 1}`),
    values: KINDS.slice(0, 2).map((k) => [localFormula(`=IFERROR(INDEX(${tab}!$P:$P,MATCH("${k}",${tab}!$K:$K,0)),"")`, sep)]),
  };
}

/* ------------------------------------------------------------------ the whole write */

/** The month tab's sheet id: 202611 for November 2026 – the same every time, so links to it keep working. */
export const monthSheetId = (month: string) => Number(month.replace('-', ''));
export const OVERVIEW_SHEET_ID = 1;

export interface ExistingTab {
  sheetId: number;
  title: string;
  index: number;
}

export interface MonthWrite {
  /** One batchUpdate: the tab made again from scratch (deleted first if it is there), its formatting, the overview made if missing. */
  requests: Record<string, unknown>[];
  /** Then one values:batchUpdate (USER_ENTERED): the tab's values and formulas, and the overview's. */
  data: { range: string; values: (string | number)[][] }[];
  sheetId: number;
}

/** Everything for writing a month. */
export function monthWrite(existing: ExistingTab[], tab: MonthTab, month: string, locale?: string): MonthWrite {
  const sep = argSeparator(locale);
  const id = monthSheetId(month);
  const requests: Record<string, unknown>[] = [];
  const data: MonthWrite['data'] = [];
  const same = existing.find((t) => t.title.trim().toLowerCase() === tab.title.toLowerCase() || t.sheetId === id);
  const overview = existing.find((t) => t.title === OVERVIEW_TITLE);
  // Month tabs in date order after the overview.
  const months = existing.filter((t) => t !== same && /^\d{6}$/.test(String(t.sheetId))).sort((a, b) => a.index - b.index);
  const before = months.filter((t) => t.sheetId < id);
  let index = before.length ? before[before.length - 1]!.index + 1 : overview ? overview.index + 1 : 0;
  if (same) {
    requests.push({ deleteSheet: { sheetId: same.sheetId } });
    if (same.index < index) index--;
  }
  requests.push({ addSheet: { properties: { sheetId: id, title: tab.title, index, gridProperties: { rowCount: Math.max(tab.grid.length + 20, 200), columnCount: 20 } } } });
  requests.push(...gridFormatRequests(id, tab.grid, tab.width), ...monthFormatRequests(id, tab));
  data.push({ range: a1(tab.title, `A1:${col(tab.width - 1)}${tab.grid.length}`), values: gridValues(tab.grid, tab.width, sep) });
  if (!overview) {
    const oid = existing.some((t) => t.sheetId === OVERVIEW_SHEET_ID) ? 2 : OVERVIEW_SHEET_ID;
    const o = overviewTab();
    requests.push({ addSheet: { properties: { sheetId: oid, title: OVERVIEW_TITLE, index: 0, gridProperties: { rowCount: o.grid.length + 10, columnCount: 12 } } } });
    requests.push(...gridFormatRequests(oid, o.grid, o.width), ...overviewFormatRequests(oid, o.grid.length));
    data.push({ range: a1(OVERVIEW_TITLE, `A1:${col(o.width - 1)}${o.grid.length}`), values: gridValues(o.grid, o.width, sep) });
  }
  const cells = overviewCells(month, sep);
  if (cells) data.push(cells);
  return { requests, data, sheetId: id };
}

/** The summary of a month tab read back (K–Q): product group → numbers. For the assistant. */
export function readSummary(values: unknown[][]): { name: string; spend: string; revenue: string; conversions: string; roas: string; earnings: string; earningsPct: string }[] {
  const out: ReturnType<typeof readSummary> = [];
  for (const row of values.slice(2)) {
    const name = String(row?.[10] ?? '').trim();
    if (!name) continue;
    out.push({
      name,
      spend: String(row[11] ?? ''),
      revenue: String(row[12] ?? ''),
      conversions: String(row[13] ?? ''),
      roas: String(row[14] ?? ''),
      earnings: String(row[15] ?? ''),
      earningsPct: String(row[16] ?? ''),
    });
    if (name === 'Ex. Brand inkl. ikke allokeret') break;
  }
  return out;
}
