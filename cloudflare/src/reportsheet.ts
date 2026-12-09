/**
 * The team's monthly report sheet ("Bing Ads | Central"): one tab per month ("November 26")
 * with a row per campaign – Kampagne, Eksp, Klik, CTR, Gns. CPC, Pris, Konv.værdi, Konv.,
 * Konv.rate, CPA, ROAS, then the team's own Sidste tjek and Kommentarer – sorted by spend,
 * and three totals under it: Total (Ex. Brand), Total (Brand) and Total (Bing Ads). The
 * "Oversigt" tab picks each month's totals up in its year block.
 *
 * The app fetches the month from Microsoft (a campaign report) and sends the rows; this file
 * writes them. A month without a tab gets one: the newest month tab is duplicated (so the
 * layout, colours, filter and conditional formats come along) and filled in. A tab that
 * exists keeps the team's Sidste tjek and Kommentarer, matched by campaign name.
 *
 * Every request passes `assertReportCall` first: the one spreadsheet that was connected,
 * reading it, duplicating a tab under the month's own name, adding or removing rows in
 * the month tab being written, and writing cells in that tab and in Oversigt. Never
 * clearing, deleting a tab, or touching any other tab.
 */
import type { FetchLike, ServiceAccountKey } from './googleAds';
import { API, SheetError, call, colName, danishNow, parseSheetUrl, quote, safe, sheetsToken } from './notesheet';

/* ----------------------------------- the months ----------------------------------- */

export const MONTHS_DA = ['Januar', 'Februar', 'Marts', 'April', 'Maj', 'Juni', 'Juli', 'August', 'September', 'Oktober', 'November', 'December'] as const;

/** "2026-11" → "November 26" – how the team names the tabs. */
export function monthTitle(month: string): string {
  const [y, m] = month.split('-').map(Number);
  return `${MONTHS_DA[(m ?? 1) - 1]} ${String(y).slice(-2)}`;
}

/** "November 26" → "2026-11"; anything else (backups, Oversigt, "2024") → null. */
export function parseMonthTitle(title: string): string | null {
  const m = /^([A-Za-zæøåÆØÅ]+) (\d{2})$/.exec(title.trim());
  if (!m) return null;
  const i = MONTHS_DA.findIndex((n) => n.toLowerCase() === m[1]!.toLowerCase());
  return i < 0 ? null : `20${m[2]}-${String(i + 1).padStart(2, '0')}`;
}

const isMonth = (v: unknown): v is string => typeof v === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(v);
const lastDay = (month: string) => {
  const [y, m] = month.split('-').map(Number);
  return new Date(Date.UTC(y!, m!, 0)).toISOString().slice(0, 10);
};

/* ----------------------------------- the stored sheet ----------------------------------- */

export interface ReportTab {
  month: string;
  title: string;
  sheetId: number;
  hidden?: boolean;
}

export interface ReportWrite {
  at: number;
  by: string;
  rows: number;
  /** The last day the numbers cover (the month's last day once it is over). */
  through: string;
  auto?: boolean;
  created?: boolean;
}

export interface ReportSheet {
  spreadsheetId: string;
  name: string;
  /** The overview tab ("Oversigt"), when the sheet has one. */
  overview: { sheetId: number; title: string } | null;
  locale?: string;
  /** The month tabs, as last read. */
  tabs: ReportTab[];
  tabsAt: number;
  /** The Microsoft Advertising account the sheet reports on. */
  accountId: string | null;
  accountName?: string | null;
  /** Create last month's tab and refresh it while conversions trail in (the app does it while open). */
  auto: boolean;
  written: Record<string, ReportWrite>;
  connectedBy: string;
  connectedAt: number;
  error?: string | null;
}

/** One campaign's month, as the app sends it. */
export interface MonthRowInput {
  campaign: string;
  brand: boolean;
  impressions: number;
  clicks: number;
  spend: number;
  conversions: number;
  revenue: number;
}

/** Checks a row from the app: a name and five numbers. */
export function cleanMonthRow(v: unknown): MonthRowInput | null {
  if (!v || typeof v !== 'object') return null;
  const r = v as Record<string, unknown>;
  const campaign = typeof r.campaign === 'string' ? r.campaign.trim().slice(0, 300) : '';
  if (!campaign) return null;
  const num = (x: unknown) => (typeof x === 'number' && Number.isFinite(x) && x >= 0 ? x : 0);
  return { campaign, brand: r.brand === true, impressions: num(r.impressions), clicks: num(r.clicks), spend: num(r.spend), conversions: num(r.conversions), revenue: num(r.revenue) };
}

/* --------------------------------- the one gate --------------------------------- */

/** What one write may touch: these tab titles (cells) and these tab ids (rows). Grows when a tab is duplicated. */
export interface ReportScope {
  titles: Set<string>;
  sheetIds: Set<number>;
}

/** The tab a range is on: "'November 26'!A1:M3" → "November 26". */
export function rangeTitle(range: string): string | null {
  if (range.startsWith("'")) {
    const m = /^'((?:[^']|'')*)'!/.exec(range);
    return m ? m[1]!.replace(/''/g, "'") : null;
  }
  const i = range.indexOf('!');
  return i > 0 ? range.slice(0, i) : null;
}

const blocked = (what: string) => new SheetError(`Blokeret: rapportarket må kun læses og have månedens fane skrevet (${what}).`, 'blocked');

/**
 * Every request to Google from here. Reading the connected spreadsheet is fine; changing it
 * only as `scope` allows: duplicating a tab under one of its titles, adding or removing
 * whole rows in one of its tabs, writing cells in one of its tabs.
 */
export function assertReportCall(spreadsheetId: string, url: string, init: RequestInit | undefined, scope: ReportScope): void {
  const method = (init?.method ?? 'GET').toUpperCase();
  if (url === 'https://oauth2.googleapis.com/token' && method === 'POST') return;
  const base = API + spreadsheetId;
  if (method === 'GET' && (url.startsWith(`${base}?`) || url.startsWith(`${base}/values/`) || url.startsWith(`${base}/values:batchGet?`))) return;
  let body: Record<string, unknown> = {};
  try {
    body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
  } catch {
    throw blocked('ulæselig forespørgsel');
  }
  if (method === 'POST' && url === `${base}:batchUpdate`) {
    const requests = Array.isArray(body.requests) ? (body.requests as Record<string, unknown>[]) : [];
    if (!requests.length) throw blocked('tom batchUpdate');
    for (const r of requests) {
      const keys = Object.keys(r ?? {});
      if (keys.length !== 1) throw blocked('flere ændringer i én');
      const kind = keys[0]!;
      const v = r[kind] as Record<string, unknown>;
      if (kind === 'duplicateSheet') {
        if (typeof v?.newSheetName !== 'string' || !scope.titles.has(v.newSheetName)) throw blocked(`ny fane "${String(v?.newSheetName)}"`);
        continue;
      }
      if (kind === 'insertDimension' || kind === 'deleteDimension') {
        const range = v?.range as { sheetId?: number; dimension?: string } | undefined;
        if (range?.dimension !== 'ROWS' || typeof range.sheetId !== 'number' || !scope.sheetIds.has(range.sheetId)) throw blocked(`${kind} i fane ${String(range?.sheetId)}`);
        continue;
      }
      throw blocked(kind);
    }
    return;
  }
  if (method === 'POST' && url === `${base}/values:batchUpdate`) {
    if (body.valueInputOption !== 'USER_ENTERED') throw blocked('valueInputOption');
    const data = Array.isArray(body.data) ? (body.data as { range?: unknown }[]) : [];
    if (!data.length) throw blocked('ingen celler');
    for (const d of data) {
      const title = typeof d?.range === 'string' ? rangeTitle(d.range) : null;
      if (!title || !scope.titles.has(title)) throw blocked(`celler i "${String(title ?? d?.range)}"`);
    }
    return;
  }
  throw blocked(`${method} ${url.split('?')[0]}`);
}

function reportFetch(fetchFn: FetchLike, spreadsheetId: string, scope: ReportScope): FetchLike {
  return async (url, init) => {
    assertReportCall(spreadsheetId, url, init, scope);
    return fetchFn(url, init);
  };
}

/* ----------------------------------- the layout ----------------------------------- */

interface Meta {
  properties?: { title?: string; locale?: string };
  sheets?: { properties?: { sheetId?: number; title?: string; index?: number; hidden?: boolean; gridProperties?: { rowCount?: number } } }[];
}

const META_FIELDS = 'properties(title,locale),sheets.properties(sheetId,title,index,hidden,gridProperties.rowCount)';

function tabsOf(meta: Meta): ReportTab[] {
  return (meta.sheets ?? [])
    .map((s) => s.properties ?? {})
    .flatMap((p) => {
      const month = p.title ? parseMonthTitle(p.title) : null;
      return month && typeof p.sheetId === 'number' ? [{ month, title: p.title!, sheetId: p.sheetId, ...(p.hidden ? { hidden: true } : {}) }] : [];
    })
    .sort((a, b) => a.month.localeCompare(b.month));
}

function overviewOf(meta: Meta): ReportSheet['overview'] {
  const p = (meta.sheets ?? []).map((s) => s.properties ?? {}).find((t) => t.title?.trim().toLowerCase() === 'oversigt');
  return p && typeof p.sheetId === 'number' ? { sheetId: p.sheetId, title: p.title! } : null;
}

async function readMeta(f: FetchLike, token: string, id: string, who: string): Promise<Meta> {
  return call<Meta>(f, token, `${API}${id}?fields=${encodeURIComponent(META_FIELDS)}`, {}, who);
}

/** Reads the sheet's month tabs and overview: what is needed to connect it. */
export async function connectReportSheet(
  fetchFn: FetchLike,
  key: ServiceAccountKey,
  url: string,
  nowMs: number,
  by: string,
  account: { id: string | null; name?: string | null },
  old?: ReportSheet | null,
): Promise<ReportSheet> {
  const { id } = parseSheetUrl(url);
  const f = reportFetch(fetchFn, id, { titles: new Set(), sheetIds: new Set() });
  const token = (await sheetsToken(f, key, nowMs)).value;
  const meta = await readMeta(f, token, id, key.clientEmail);
  const tabs = tabsOf(meta);
  if (!tabs.length) throw new SheetError('Fandt ingen månedsfaner (som "November 26") i arket. Vælg linket til rapportarket.', 'api');
  const same = old?.spreadsheetId === id;
  return {
    spreadsheetId: id,
    name: meta.properties?.title ?? '',
    overview: overviewOf(meta),
    locale: meta.properties?.locale,
    tabs,
    tabsAt: nowMs,
    accountId: account.id,
    accountName: account.name ?? null,
    auto: same ? old!.auto : true,
    written: same ? old!.written : {},
    connectedBy: by,
    connectedAt: nowMs,
    error: null,
  };
}

/* ----------------------------------- one month ----------------------------------- */

const norm = (v: unknown) => String(v ?? '').trim().toLowerCase();
const round = (v: number, d: number) => Math.round(v * 10 ** d) / 10 ** d;
const ratio = (a: number, b: number, d: number) => (b > 0 ? round(a / b, d) : 0);

/** A name as a SUMIF criterion: quotes doubled, wildcards (* ? ~) escaped. */
const criterion = (name: string) => `"${name.replace(/[~*?]/g, '~$&').replace(/"/g, '""')}"`;

export interface MonthLayout {
  /** 0-based row of the headings ("Kampagne"). */
  headerIdx: number;
  /** Campaign rows in the tab now. */
  current: number;
  /** Rows to add (> 0) or remove (< 0) before writing. */
  diff: number;
  /** The rows to write from A{firstRow}: campaigns, then the three totals. */
  firstRow: number;
  values: (string | number)[][];
  /** 1-based rows of the totals once written. */
  totals: { exBrand: number; brand: number; all: number };
}

/**
 * Works out how the month tab is laid out now (from its values, read as formulas) and what
 * to write: the campaigns sorted by spend, the team's Sidste tjek / Kommentarer carried over
 * by name, and the totals pointing at the new rows.
 */
export function layoutMonth(existing: unknown[][], rows: MonthRowInput[], keepNotes: boolean, sep = ';'): MonthLayout {
  const headerIdx = existing.slice(0, 10).findIndex((r) => norm(r?.[0]) === 'kampagne');
  if (headerIdx < 0) throw new SheetError('Fandt ikke overskriften "Kampagne" i kolonne A øverst i fanen.', 'api');
  let totalsIdx = -1;
  for (let i = headerIdx + 1; i < existing.length; i++)
    if (norm(existing[i]?.[0]).startsWith('total')) {
      totalsIdx = i;
      break;
    }
  if (totalsIdx < 0) throw new SheetError('Fandt ikke Total-rækkerne under kampagnerne i fanen.', 'api');
  const totalRows = existing.slice(totalsIdx, totalsIdx + 4).filter((r) => norm(r?.[0]).startsWith('total')).length;
  if (totalRows !== 3) throw new SheetError(`Fanen har ${totalRows} Total-rækker – forventede tre (Ex. Brand, Brand, Bing Ads).`, 'api');
  const current = totalsIdx - headerIdx - 1;

  const notes = new Map<string, [unknown, unknown]>();
  if (keepNotes)
    for (const r of existing.slice(headerIdx + 1, totalsIdx)) {
      const name = norm(r?.[0]);
      if (name && (r?.[11] !== undefined || r?.[12] !== undefined) && !notes.has(name)) notes.set(name, [r?.[11] ?? '', r?.[12] ?? '']);
    }

  const sorted = [...rows].sort((a, b) => b.spend - a.spend || b.impressions - a.impressions || a.campaign.localeCompare(b.campaign, 'da'));
  const n = sorted.length;
  const firstRow = headerIdx + 2;
  const lastRow = firstRow + n - 1;
  const exBrand = lastRow + 1;
  const brand = lastRow + 2;
  const all = lastRow + 3;

  const cell = (v: unknown): string | number => (typeof v === 'number' ? v : typeof v === 'string' ? v : '');
  const values: (string | number)[][] = sorted.map((r) => {
    const kept = notes.get(norm(r.campaign));
    return [
      safe(r.campaign),
      Math.round(r.impressions),
      Math.round(r.clicks),
      ratio(r.clicks, r.impressions, 4),
      ratio(r.spend, r.clicks, 2),
      round(r.spend, 2),
      round(r.revenue, 2),
      round(r.conversions, 2),
      ratio(r.conversions, r.clicks, 4),
      ratio(r.spend, r.conversions, 2),
      ratio(r.revenue, r.spend, 2),
      kept ? cell(kept[0]) : '',
      kept ? cell(kept[1]) : '',
    ];
  });

  const names = [...new Set(sorted.filter((r) => r.brand).map((r) => r.campaign))];
  const span = (c: string) => `${c}${firstRow}:${c}${lastRow}`;
  const brandSum = (c: string) => (names.length ? `=${names.map((nm) => `SUMIF($A$${firstRow}:$A$${lastRow}${sep}${criterion(nm)}${sep}${span(c)})`).join('+')}` : '=0');
  const ratios = (row: number): string[] => [`=C${row}/B${row}`, `=F${row}/C${row}`];
  const tail = (row: number): string[] => [`=H${row}/C${row}`, `=F${row}/H${row}`, `=G${row}/F${row}`, '', ''];
  values.push(['Total (Ex. Brand)', `=B${all}-B${brand}`, `=C${all}-C${brand}`, ...ratios(exBrand), `=F${all}-F${brand}`, `=G${all}-G${brand}`, `=H${all}-H${brand}`, ...tail(exBrand)]);
  values.push(['Total (Brand)', brandSum('B'), brandSum('C'), ...ratios(brand), brandSum('F'), brandSum('G'), brandSum('H'), ...tail(brand)]);
  values.push(['Total (Bing Ads)', `=SUM(${span('B')})`, `=SUM(${span('C')})`, ...ratios(all), `=SUM(${span('F')})`, `=SUM(${span('G')})`, `=SUM(${span('H')})`, ...tail(all)]);

  return { headerIdx, current, diff: n - current, firstRow, values, totals: { exBrand, brand, all } };
}

/** The rows to add or remove so the tab has room for exactly the campaigns – inside the table, so formats, filter and colours follow. */
export function resizeRequest(sheetId: number, l: Pick<MonthLayout, 'headerIdx' | 'current' | 'diff'>): Record<string, unknown> | null {
  const first = l.headerIdx + 1;
  if (l.diff > 0) {
    // Before the last campaign row, copying the row above (or, with one row, the row itself).
    const start = l.current > 0 ? first + l.current - 1 : first;
    return { insertDimension: { range: { sheetId, dimension: 'ROWS', startIndex: start, endIndex: start + l.diff }, inheritFromBefore: l.current >= 2 } };
  }
  if (l.diff < 0) return { deleteDimension: { range: { sheetId, dimension: 'ROWS', startIndex: first + l.current + l.diff, endIndex: first + l.current } } };
  return null;
}

/** "ROAS Heatmap (01.11 - 30.11.2026)". */
export function heatmapTitle(month: string, through: string): string {
  const [y, m] = month.split('-');
  const [, , d] = through.split('-');
  return `ROAS Heatmap (01.${m} - ${d}.${m}.${y})`;
}

/** The overview's cells for the month: its year block's Omsætning, Spend and Konv. in the month's column, and "Senest opdateret". */
export function overviewCells(values: unknown[][], month: string, tabTitle: string, totalRow: number, today: string): { cells: { a1: string; value: string }[]; missing: string | null } {
  const [y, m] = month.split('-').map(Number);
  const cells: { a1: string; value: string }[] = [];
  let missing: string | null = null;
  let found = false;
  for (let r = 0; r < values.length && !found; r++) {
    const row = values[r] ?? [];
    for (let c = 0; c < row.length; c++) {
      if (norm(row[c]) !== `bing ads total - ${y}`) continue;
      found = true;
      const want = MONTHS_DA[m! - 1]!.toLowerCase();
      const mc = row.findIndex((v, i) => i > c && norm(v) === want);
      if (mc < 0) {
        missing = `Oversigten har ingen kolonne for ${want} ${y}.`;
        break;
      }
      const ref = (col: string) => `=${quote(tabTitle)}!${col}${totalRow}`;
      const lines: [string, string][] = [
        ['omsætning', 'G'],
        ['spend', 'F'],
        ['konv.', 'H'],
      ];
      for (const [label, col] of lines) {
        const lr = values.slice(r + 1, r + 9).findIndex((x) => norm(x?.[c]) === label);
        if (lr >= 0) cells.push({ a1: `${colName(mc)}${r + 2 + lr}`, value: ref(col) });
      }
      if (!cells.length) missing = `Fandt ikke rækkerne Omsætning/Spend/Konv. under "Bing Ads Total - ${y}".`;
      break;
    }
  }
  if (!found) missing = `Oversigten har ingen blok for ${y} ("Bing Ads Total - ${y}") – tilføj den, så kommer måneden med.`;
  for (let r = 0; r < values.length; r++)
    (values[r] ?? []).forEach((v, c) => {
      if (norm(v).startsWith('senest opdateret')) {
        const [yy, mm, dd] = today.split('-');
        cells.push({ a1: `${colName(c)}${r + 1}`, value: `Senest opdateret d. ${dd}-${mm}-${yy}` });
      }
    });
  return { cells, missing };
}

/**
 * The argument separator the sheet's formulas use (";" in a Danish sheet, "," in an English
 * one): the one its own formulas already have, else the locale's.
 */
export function formulaSeparator(values: unknown[][], locale?: string): ';' | ',' {
  for (const v of values.flat())
    if (typeof v === 'string' && /^=\w+\(/.test(v)) {
      if (v.includes(';')) return ';';
      if (v.includes(',')) return ',';
    }
  return locale && /^(en|ja|ko|zh|th|he|iw)(_|$)/.test(locale) ? ',' : ';';
}

export interface MonthInput {
  month: string;
  /** The last day the rows cover. */
  through: string;
  rows: MonthRowInput[];
  auto?: boolean;
}

export interface MonthResult {
  month: string;
  title: string;
  created: boolean;
  rows: number;
  through: string;
  /** Why the overview was not updated, when it was not. */
  overview: string | null;
}

/** Checks the month and its last day. */
export function checkMonthInput(body: { month?: unknown; through?: unknown }, today: string): { month: string; through: string } {
  if (!isMonth(body.month)) throw new SheetError('Måneden skal være på formen ÅÅÅÅ-MM.', 'blocked');
  const month = body.month;
  if (month > today.slice(0, 7)) throw new SheetError('Måneden er ikke begyndt endnu.', 'blocked');
  const end = lastDay(month);
  let through = typeof body.through === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(body.through) ? body.through : end;
  if (!through.startsWith(month)) throw new SheetError('Slutdatoen ligger ikke i måneden.', 'blocked');
  if (through > end) through = end;
  return { month, through };
}

/** Writes one month: finds or makes its tab, fits the rows, writes them and the totals, and points the overview at them. */
export async function writeMonth(
  fetchFn: FetchLike,
  key: ServiceAccountKey,
  sheet: ReportSheet,
  input: MonthInput,
  by: string,
  nowMs: number,
): Promise<{ sheet: ReportSheet; result: MonthResult }> {
  const rows = input.rows.filter((r) => r.impressions > 0 || r.clicks > 0 || r.spend > 0 || r.conversions > 0 || r.revenue > 0);
  if (!rows.length) throw new SheetError(`Microsoft har ingen kampagner med data i ${monthTitle(input.month).toLowerCase()}.`, 'api');
  const id = sheet.spreadsheetId;
  const title = monthTitle(input.month);
  const scope: ReportScope = { titles: new Set([title]), sheetIds: new Set() };
  const f = reportFetch(fetchFn, id, scope);
  const who = key.clientEmail;
  const token = (await sheetsToken(f, key, nowMs)).value;
  let meta = await readMeta(f, token, id, who);
  let tabs = tabsOf(meta);
  const overview = overviewOf(meta);
  if (overview) scope.titles.add(overview.title);

  let tab = tabs.find((t) => t.month === input.month);
  const created = !tab;
  if (!tab) {
    // The newest month before this one is the template (else the newest there is), and the new tab goes right after it.
    const before = tabs.filter((t) => t.month < input.month);
    const template = before.at(-1) ?? tabs.at(-1);
    if (!template) throw new SheetError('Arket har ingen månedsfane at bruge som skabelon.', 'api');
    const props = (meta.sheets ?? []).map((s) => s.properties ?? {});
    const index = before.length ? (props.find((p) => p.sheetId === before.at(-1)!.sheetId)?.index ?? 0) + 1 : (props.find((p) => p.sheetId === tabs[0]!.sheetId)?.index ?? 0);
    const res = await call<{ replies?: { duplicateSheet?: { properties?: { sheetId?: number } } }[] }>(
      f,
      token,
      `${API}${id}:batchUpdate`,
      { method: 'POST', body: JSON.stringify({ requests: [{ duplicateSheet: { sourceSheetId: template.sheetId, insertSheetIndex: index, newSheetName: title } }] }) },
      who,
    );
    const newId = res.replies?.[0]?.duplicateSheet?.properties?.sheetId;
    if (typeof newId !== 'number') throw new SheetError('Google oprettede ikke den nye fane.', 'api');
    meta = await readMeta(f, token, id, who);
    tabs = tabsOf(meta);
    tab = tabs.find((t) => t.sheetId === newId) ?? { month: input.month, title, sheetId: newId };
  }
  scope.sheetIds.add(tab.sheetId);

  const rowCount = (meta.sheets ?? []).find((s) => s.properties?.sheetId === tab!.sheetId)?.properties?.gridProperties?.rowCount ?? 1000;
  const read = await call<{ values?: unknown[][] }>(
    f,
    token,
    `${API}${id}/values/${encodeURIComponent(`${quote(tab.title)}!A1:M${Math.min(Math.max(rowCount, 10), 5000)}`)}?valueRenderOption=FORMULA`,
    {},
    who,
  );
  const existing = read.values ?? [];
  const sep = formulaSeparator(existing, sheet.locale);
  const layout = layoutMonth(existing, rows, !created, sep);
  const resize = resizeRequest(tab.sheetId, layout);
  if (resize) await call(f, token, `${API}${id}:batchUpdate`, { method: 'POST', body: JSON.stringify({ requests: [resize] }) }, who);

  const data: { range: string; values: (string | number)[][] }[] = [
    { range: `${quote(tab.title)}!A1`, values: [[heatmapTitle(input.month, input.through)]] },
    { range: `${quote(tab.title)}!A${layout.firstRow}:M${layout.firstRow + layout.values.length - 1}`, values: layout.values },
  ];

  let overviewNote: string | null = overview ? null : 'Arket har ingen fane, der hedder Oversigt.';
  if (overview) {
    const ov = await call<{ values?: unknown[][] }>(f, token, `${API}${id}/values/${encodeURIComponent(`${quote(overview.title)}!A1:Z400`)}?valueRenderOption=FORMULA`, {}, who);
    const { cells, missing } = overviewCells(ov.values ?? [], input.month, tab.title, layout.totals.all, danishNow(nowMs).date);
    overviewNote = missing;
    for (const c of cells) data.push({ range: `${quote(overview.title)}!${c.a1}`, values: [[c.value]] });
  }
  await call(f, token, `${API}${id}/values:batchUpdate`, { method: 'POST', body: JSON.stringify({ valueInputOption: 'USER_ENTERED', data }) }, who);

  const write: ReportWrite = { at: nowMs, by, rows: rows.length, through: input.through, ...(input.auto ? { auto: true } : {}), ...(created ? { created: true } : {}) };
  return {
    sheet: { ...sheet, overview, tabs, tabsAt: nowMs, written: { ...sheet.written, [input.month]: write }, error: null },
    result: { month: input.month, title: tab.title, created, rows: rows.length, through: input.through, overview: overviewNote },
  };
}

/** Whether an automatic write of the month should be skipped: written in the last 20 hours. */
export function recentlyWritten(sheet: ReportSheet, month: string, nowMs: number): boolean {
  const w = sheet.written[month];
  return !!w && nowMs - w.at < 20 * 3600_000;
}
