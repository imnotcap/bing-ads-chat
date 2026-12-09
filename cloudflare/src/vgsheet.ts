/**
 * The varegrupper report for Microsoft Advertising (src/sheets/varegrupper.ts):
 * "Varegrupper - Inddeling Bing" is read (which product group, ad type and margin each
 * campaign belongs to), and a month tab is written in "Bing Ads - Varegrupper" – after the
 * user approved it on a card in the app.
 *
 * Signed in with the same service account as the notes sheet (gsc-chat), which must be an
 * editor of the report and may read the mapping. Every request passes `assertVgCall` first:
 * the mapping may only be read; the report may be read and changed with a batchUpdate or a
 * values write, and nothing else – no other spreadsheet, no Drive, no deleting the file.
 */
import { GOOGLE_TOKEN_URL, type FetchLike, type ServiceAccountKey } from './googleAds';
import { SheetError, sheetsError, sheetsToken } from './notesheet';
import {
  VG_MAPPING_ID,
  VG_MAPPING_NAME,
  VG_REPORT_ID,
  VG_REPORT_NAME,
  a1,
  buildMonth,
  monthRange,
  monthTab,
  monthTitle,
  monthTotals,
  monthWrite,
  parseMapping,
  readSummary,
  sheetUrl,
  type CampaignNumbers,
  type ExistingTab,
  type VgMapping,
} from '../../src/sheets/varegrupper';

const API = 'https://sheets.googleapis.com/v4/spreadsheets/';

/* --------------------------------- the one gate --------------------------------- */

export function assertVgCall(url: string, init?: RequestInit): void {
  const method = (init?.method ?? 'GET').toUpperCase();
  if (url === GOOGLE_TOKEN_URL && method === 'POST') return;
  for (const id of [VG_MAPPING_ID, VG_REPORT_ID]) {
    const base = API + id;
    if (method === 'GET' && (url.startsWith(`${base}?`) || url.startsWith(`${base}/values/`))) return;
  }
  const report = API + VG_REPORT_ID;
  if (method === 'POST' && (url === `${report}:batchUpdate` || url.startsWith(`${report}/values:batchUpdate`))) return;
  throw new SheetError(`Blokeret: varegruppe-arkene må kun læses, og kun "${VG_REPORT_NAME}" må skrives i (${method} ${url.split('?')[0]}).`, 'blocked');
}

function gated(fetchFn: FetchLike): FetchLike {
  return async (url, init) => {
    assertVgCall(url, init);
    return fetchFn(url, init);
  };
}

async function call<T>(f: FetchLike, token: string, url: string, who: string, init: RequestInit = {}): Promise<T> {
  const res = await f(url, { ...init, headers: { ...(init.headers ?? {}), Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' } });
  const text = await res.text();
  if (!res.ok) throw sheetsError(res.status, text, who);
  return JSON.parse(text || '{}') as T;
}

interface Meta {
  properties?: { title?: string; locale?: string };
  sheets?: { properties?: { sheetId?: number; title?: string; index?: number } }[];
}

const metaUrl = (id: string) => `${API}${id}?fields=${encodeURIComponent('properties(title,locale),sheets.properties(sheetId,title,index)')}`;

/* ---------------------------------- reading ---------------------------------- */

export interface VgMappingRead {
  rows: VgMapping[];
  name: string;
  url: string;
  tab: string;
}

/** The mapping: every campaign's product group, ad type and margin (the first tab). */
export async function readVgMapping(fetchFn: FetchLike, key: ServiceAccountKey, nowMs: number): Promise<VgMappingRead> {
  const f = gated(fetchFn);
  const token = (await sheetsToken(f, key, nowMs)).value;
  const meta = await call<Meta>(f, token, metaUrl(VG_MAPPING_ID), key.clientEmail);
  const tab = meta.sheets?.[0]?.properties;
  if (!tab?.title) throw new SheetError(`Fandt ingen faner i "${VG_MAPPING_NAME}".`, 'api');
  const res = await call<{ values?: unknown[][] }>(f, token, `${API}${VG_MAPPING_ID}/values/${encodeURIComponent(a1(tab.title, 'A1:L'))}?valueRenderOption=UNFORMATTED_VALUE`, key.clientEmail);
  let rows: VgMapping[];
  try {
    rows = parseMapping(res.values ?? []);
  } catch (e) {
    throw new SheetError((e as Error).message, 'api');
  }
  return { rows, name: meta.properties?.title ?? VG_MAPPING_NAME, url: sheetUrl(VG_MAPPING_ID, tab.sheetId ?? 0), tab: tab.title };
}

export interface VgReportRead {
  name: string;
  url: string;
  tabs: { title: string; url: string }[];
  /** The asked month tab's summary (K–Q), when it exists. */
  month?: { title: string; url: string; summary: ReturnType<typeof readSummary> } | null;
}

/** The report's tabs, and one month's summary when asked for. */
export async function readVgReport(fetchFn: FetchLike, key: ServiceAccountKey, nowMs: number, month?: string): Promise<VgReportRead> {
  const f = gated(fetchFn);
  const token = (await sheetsToken(f, key, nowMs)).value;
  const meta = await call<Meta>(f, token, metaUrl(VG_REPORT_ID), key.clientEmail);
  const tabs = (meta.sheets ?? []).map((s) => s.properties ?? {}).filter((t) => t.title);
  const out: VgReportRead = {
    name: meta.properties?.title ?? VG_REPORT_NAME,
    url: sheetUrl(VG_REPORT_ID),
    tabs: tabs.map((t) => ({ title: t.title!, url: sheetUrl(VG_REPORT_ID, t.sheetId ?? 0) })),
  };
  if (month) {
    const title = monthTitle(month);
    const tab = tabs.find((t) => t.title!.trim().toLowerCase() === title.toLowerCase());
    if (!tab) out.month = null;
    else {
      const res = await call<{ values?: unknown[][] }>(f, token, `${API}${VG_REPORT_ID}/values/${encodeURIComponent(a1(tab.title!, 'A1:Q80'))}`, key.clientEmail);
      out.month = { title: tab.title!, url: sheetUrl(VG_REPORT_ID, tab.sheetId ?? 0), summary: readSummary(res.values ?? []) };
    }
  }
  return out;
}

/* ---------------------------------- writing ---------------------------------- */

export interface VgWriteInput {
  month: string;
  campaigns: CampaignNumbers[];
  /** Who asked (the first name goes on the tab). */
  by: string;
  /** Today in Denmark (YYYY-MM-DD) – the last day of a month in progress. */
  today: string;
  /** When the numbers were fetched, as shown in the source note. */
  fetchedAt: string;
}

/**
 * Writes the month tab (made again if it is there) and its cells in the overview: the
 * mapping read again here, so the tab always follows the mapping as it is now.
 */
export async function writeVgMonth(fetchFn: FetchLike, key: ServiceAccountKey, nowMs: number, input: VgWriteInput) {
  const f = gated(fetchFn);
  const token = (await sheetsToken(f, key, nowMs)).value;
  const mapping = await readVgMapping(fetchFn, key, nowMs);
  const meta = await call<Meta>(f, token, metaUrl(VG_REPORT_ID), key.clientEmail);
  const existing: ExistingTab[] = (meta.sheets ?? []).map((s) => ({ sheetId: s.properties?.sheetId ?? 0, title: s.properties?.title ?? '', index: s.properties?.index ?? 0 }));
  const range = monthRange(input.month, input.today);
  const data = buildMonth(mapping.rows, input.campaigns, input.month, range);
  const [y, m, d] = input.today.split('-');
  const tab = monthTab(data, { by: input.by.trim().split(/\s+/)[0] || 'XavierOS', madeOn: `${d}-${m}-${y}`, fetchedAt: input.fetchedAt });
  const write = monthWrite(existing, tab, input.month, meta.properties?.locale);
  await call(f, token, `${API}${VG_REPORT_ID}:batchUpdate`, key.clientEmail, { method: 'POST', body: JSON.stringify({ requests: write.requests }) });
  await call(f, token, `${API}${VG_REPORT_ID}/values:batchUpdate`, key.clientEmail, {
    method: 'POST',
    body: JSON.stringify({ valueInputOption: 'USER_ENTERED', data: write.data }),
  });
  return {
    tab: tab.title,
    url: sheetUrl(VG_REPORT_ID, write.sheetId),
    groups: data.groups.length,
    campaigns: data.campaigns.length,
    unallocated: data.unallocated.map((c) => ({ campaign: c.campaign, spend: c.spend, revenue: c.revenue })),
    totals: monthTotals(data),
    range,
  };
}
