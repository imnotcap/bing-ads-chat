import { describe, expect, it } from 'vitest';
import { parseServiceAccountKey } from '../../cloudflare/src/googleAds';
import {
  assertReportCall,
  checkMonthInput,
  cleanMonthRow,
  connectReportSheet,
  formulaSeparator,
  heatmapTitle,
  layoutMonth,
  monthTitle,
  overviewCells,
  parseMonthTitle,
  rangeTitle,
  recentlyWritten,
  resizeRequest,
  writeMonth,
  type MonthRowInput,
  type ReportScope,
  type ReportSheet,
} from '../../cloudflare/src/reportsheet';

const ID = '1oBrhoUhBeGIQfU6Quc3lvBDy6L8XOitfn3Ffk6gjoJM';
const BASE = `https://sheets.googleapis.com/v4/spreadsheets/${ID}`;

async function makeKey() {
  const pair = (await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify'])) as CryptoKeyPair;
  const der = Buffer.from(await crypto.subtle.exportKey('pkcs8', pair.privateKey)).toString('base64');
  const pem = `-----BEGIN PRIVATE KEY-----\n${der.match(/.{1,64}/g)!.join('\n')}\n-----END PRIVATE KEY-----\n`;
  return parseServiceAccountKey(JSON.stringify({ type: 'service_account', project_id: 'search-console-mcp-505407', private_key_id: 'k1', private_key: pem, client_email: 'gsc-chat@search-console-mcp-505407.iam.gserviceaccount.com' }));
}

const row = (campaign: string, spend: number, extra: Partial<MonthRowInput> = {}): MonthRowInput => ({ campaign, brand: false, impressions: 1000, clicks: 50, spend, conversions: 2, revenue: spend * 5, ...extra });

const HEAD = ['Kampagne', 'Eksp', 'Klik', 'CTR', 'Gns. CPC', 'Pris', 'Konv.værdi', 'Konv.', 'Konv.rate', 'CPA', 'ROAS', 'Sidste tjek', 'Kommentarer'];

/** A month tab as read with valueRenderOption=FORMULA: title, headings, campaigns, three totals. */
function tabValues(campaigns: [string, unknown?, unknown?][]): unknown[][] {
  const last = 2 + campaigns.length;
  return [
    ['ROAS Heatmap (01.10 - 31.10.2026)'],
    HEAD,
    ...campaigns.map(([n, l, m]) => [n, 1, 1, 0, 0, 1, 1, 1, 0, 0, 0, ...(l !== undefined || m !== undefined ? [l ?? '', m ?? ''] : [])]),
    ['Total (Ex. Brand)', `=B${last + 3}-B${last + 2}`],
    ['Total (Brand)', '=B9'],
    ['Total (Bing Ads)', `=SUM(B5:B${last})`],
  ];
}

describe('the report sheet – month tabs', () => {
  it('names the tabs as the team does', () => {
    expect(monthTitle('2026-11')).toBe('November 26');
    expect(monthTitle('2027-01')).toBe('Januar 27');
    expect(parseMonthTitle('Oktober 26')).toBe('2026-10');
    expect(parseMonthTitle('marts 25')).toBe('2025-03');
    expect(parseMonthTitle('November 26 (backup 03-12-26)')).toBeNull();
    expect(parseMonthTitle('Oversigt')).toBeNull();
    expect(parseMonthTitle('2024')).toBeNull();
    expect(heatmapTitle('2026-11', '2026-11-30')).toBe('ROAS Heatmap (01.11 - 30.11.2026)');
    expect(heatmapTitle('2026-12', '2026-12-06')).toBe('ROAS Heatmap (01.12 - 06.12.2026)');
  });

  it('checks the month and its last day', () => {
    expect(checkMonthInput({ month: '2026-11' }, '2026-12-07')).toEqual({ month: '2026-11', through: '2026-11-30' });
    expect(checkMonthInput({ month: '2026-12', through: '2026-12-06' }, '2026-12-07')).toEqual({ month: '2026-12', through: '2026-12-06' });
    expect(() => checkMonthInput({ month: '2027-01' }, '2026-12-07')).toThrow(/ikke begyndt/);
    expect(() => checkMonthInput({ month: '2026-11', through: '2026-12-01' }, '2026-12-07')).toThrow(/ikke i måneden/);
    expect(() => checkMonthInput({ month: '26-11' }, '2026-12-07')).toThrow(/ÅÅÅÅ-MM/);
  });

  it('cleans the rows from the app', () => {
    expect(cleanMonthRow({ campaign: ' Brand ', brand: true, impressions: 5, clicks: -1, spend: 'x', conversions: 1.5, revenue: 10 })).toEqual({
      campaign: 'Brand',
      brand: true,
      impressions: 5,
      clicks: 0,
      spend: 0,
      conversions: 1.5,
      revenue: 10,
    });
    expect(cleanMonthRow({ campaign: '' })).toBeNull();
    expect(cleanMonthRow(null)).toBeNull();
  });
});

describe('the report sheet – the gate', () => {
  const scope: ReportScope = { titles: new Set(['November 26', 'Oversigt']), sheetIds: new Set([877060107]) };
  const post = (body: unknown) => ({ method: 'POST', body: JSON.stringify(body) });

  it('reads the connected sheet only', () => {
    expect(() => assertReportCall(ID, `${BASE}?fields=sheets.properties`, undefined, scope)).not.toThrow();
    expect(() => assertReportCall(ID, `${BASE}/values/Oversigt!A1:Z400?valueRenderOption=FORMULA`, undefined, scope)).not.toThrow();
    expect(() => assertReportCall(ID, 'https://sheets.googleapis.com/v4/spreadsheets/anotherSheetId12345678901/values/A1', undefined, scope)).toThrow(/Blokeret/);
  });

  it('lets through a duplicate under the month name, rows in the month tab, and cells in the month tab and Oversigt', () => {
    expect(() => assertReportCall(ID, `${BASE}:batchUpdate`, post({ requests: [{ duplicateSheet: { sourceSheetId: 360499197, newSheetName: 'November 26' } }] }), scope)).not.toThrow();
    expect(() => assertReportCall(ID, `${BASE}:batchUpdate`, post({ requests: [{ insertDimension: { range: { sheetId: 877060107, dimension: 'ROWS', startIndex: 5, endIndex: 7 } } }] }), scope)).not.toThrow();
    expect(() => assertReportCall(ID, `${BASE}:batchUpdate`, post({ requests: [{ deleteDimension: { range: { sheetId: 877060107, dimension: 'ROWS', startIndex: 5, endIndex: 7 } } }] }), scope)).not.toThrow();
    expect(() =>
      assertReportCall(ID, `${BASE}/values:batchUpdate`, post({ valueInputOption: 'USER_ENTERED', data: [{ range: "'November 26'!A3:M5" }, { range: 'Oversigt!M14' }] }), scope),
    ).not.toThrow();
  });

  it('refuses everything else', () => {
    const refused = [
      [`${BASE}:batchUpdate`, post({ requests: [{ deleteSheet: { sheetId: 877060107 } }] })],
      [`${BASE}:batchUpdate`, post({ requests: [{ duplicateSheet: { sourceSheetId: 1, newSheetName: 'Andet' } }] })],
      [`${BASE}:batchUpdate`, post({ requests: [{ deleteDimension: { range: { sheetId: 0, dimension: 'ROWS', startIndex: 0, endIndex: 9 } } }] })],
      [`${BASE}:batchUpdate`, post({ requests: [{ deleteDimension: { range: { sheetId: 877060107, dimension: 'COLUMNS', startIndex: 0, endIndex: 1 } } }] })],
      [`${BASE}:batchUpdate`, post({ requests: [{ updateCells: {} }] })],
      [`${BASE}:batchUpdate`, post({ requests: [] })],
      [`${BASE}/values:batchUpdate`, post({ valueInputOption: 'RAW', data: [{ range: 'Oversigt!A1' }] })],
      [`${BASE}/values:batchUpdate`, post({ valueInputOption: 'USER_ENTERED', data: [{ range: "'Oktober 26'!A1" }] })],
      [`${BASE}/values:batchClear`, post({ ranges: ['Oversigt!A1'] })],
      [`${BASE}/values/Oversigt!A1?valueInputOption=USER_ENTERED`, { method: 'PUT', body: '{}' }],
    ] as const;
    for (const [url, init] of refused) expect(() => assertReportCall(ID, url, init, scope), url + init.body).toThrow(/Blokeret/);
  });

  it('reads the tab out of a range', () => {
    expect(rangeTitle("'November 26'!A1")).toBe('November 26');
    expect(rangeTitle("'Bob''s'!A1")).toBe("Bob's");
    expect(rangeTitle('Oversigt!B4')).toBe('Oversigt');
    expect(rangeTitle('A1:B2')).toBeNull();
  });
});

describe('the report sheet – laying out a month', () => {
  it('sorts by spend, keeps the team’s notes by name and points the totals at the new rows', () => {
    const existing = tabValues([['Search | A', 46000, 'Tjek budget'], ['Brand | Search | Inventarland'], ['Shopping | Gammel', '', 'væk']]);
    const rows = [row('Search | A', 100), row('Brand | Search | Inventarland', 300, { brand: true }), row('Shopping | Ny', 200), row('PMax | B', 50)];
    const l = layoutMonth(existing, rows, true);
    expect(l.headerIdx).toBe(1);
    expect(l.current).toBe(3);
    expect(l.diff).toBe(1);
    expect(l.firstRow).toBe(3);
    expect(l.values.map((v) => v[0])).toEqual(['Brand | Search | Inventarland', 'Shopping | Ny', 'Search | A', 'PMax | B', 'Total (Ex. Brand)', 'Total (Brand)', 'Total (Bing Ads)']);
    // The notes follow the campaign, not the row.
    expect(l.values[2]!.slice(11)).toEqual([46000, 'Tjek budget']);
    expect(l.values[1]!.slice(11)).toEqual(['', '']);
    // The numbers: CTR and conv. rate as fractions, CPC/CPA/ROAS worked out.
    expect(l.values[2]!.slice(1, 11)).toEqual([1000, 50, 0.05, 2, 100, 500, 2, 0.04, 50, 5]);
    expect(l.totals).toEqual({ exBrand: 7, brand: 8, all: 9 });
    const [ex, brand, all] = l.values.slice(-3);
    expect(ex!.slice(0, 11)).toEqual(['Total (Ex. Brand)', '=B9-B8', '=C9-C8', '=C7/B7', '=F7/C7', '=F9-F8', '=G9-G8', '=H9-H8', '=H7/C7', '=F7/H7', '=G7/F7']);
    expect(brand![1]).toBe('=SUMIF($A$3:$A$6;"Brand | Search | Inventarland";B3:B6)');
    expect(brand![5]).toBe('=SUMIF($A$3:$A$6;"Brand | Search | Inventarland";F3:F6)');
    expect(all!.slice(0, 3)).toEqual(['Total (Bing Ads)', '=SUM(B3:B6)', '=SUM(C3:C6)']);
    expect(all![6]).toBe('=SUM(G3:G6)');
    expect(l.values.every((v) => v.length === 13)).toBe(true);
  });

  it('starts a new tab without the template month’s notes, and sums several brand campaigns', () => {
    const existing = tabValues([['Search | A', 1, 'gammel note']]);
    const l = layoutMonth(existing, [row('Search | A', 10), row('Brand*', 5, { brand: true }), row('Brand "2"', 4, { brand: true })], false);
    expect(l.values[0]!.slice(11)).toEqual(['', '']);
    expect(l.values.at(-2)![1]).toBe('=SUMIF($A$3:$A$5;"Brand~*";B3:B5)+SUMIF($A$3:$A$5;"Brand ""2""";B3:B5)');
  });

  it('writes 0 for the brand when there is none, and keeps a formula-looking name as text', () => {
    const l = layoutMonth(tabValues([['X']]), [row('=Hack', 1)], true);
    expect(l.values[0]![0]).toBe("'=Hack");
    expect(l.values.at(-2)![1]).toBe('=0');
  });

  it('uses the separator the sheet’s formulas use', () => {
    expect(formulaSeparator([['=SUMIF($A$3:$A$9;"x";B3:B9)']], 'en_US')).toBe(';');
    expect(formulaSeparator([['=SUM(B3:B9)'], ['=SUMIF(A3:A9,"x",B3:B9)']], 'da_DK')).toBe(',');
    expect(formulaSeparator([['=B9-B8']], 'en_US')).toBe(',');
    expect(formulaSeparator([], 'da_DK')).toBe(';');
    expect(formulaSeparator([])).toBe(';');
  });

  it('refuses a tab it does not recognise', () => {
    expect(() => layoutMonth([['Noget andet']], [row('A', 1)], true)).toThrow(/Kampagne/);
    expect(() => layoutMonth([['t'], HEAD, ['A']], [row('A', 1)], true)).toThrow(/Total-rækkerne/);
    expect(() => layoutMonth([['t'], HEAD, ['A'], ['Total (Bing Ads)']], [row('A', 1)], true)).toThrow(/1 Total-rækker/);
  });

  it('adds rows inside the table and removes them from its bottom', () => {
    expect(resizeRequest(9, { headerIdx: 1, current: 3, diff: 2 })).toEqual({ insertDimension: { range: { sheetId: 9, dimension: 'ROWS', startIndex: 4, endIndex: 6 }, inheritFromBefore: true } });
    expect(resizeRequest(9, { headerIdx: 1, current: 1, diff: 2 })).toEqual({ insertDimension: { range: { sheetId: 9, dimension: 'ROWS', startIndex: 2, endIndex: 4 }, inheritFromBefore: false } });
    expect(resizeRequest(9, { headerIdx: 1, current: 5, diff: -2 })).toEqual({ deleteDimension: { range: { sheetId: 9, dimension: 'ROWS', startIndex: 5, endIndex: 7 } } });
    expect(resizeRequest(9, { headerIdx: 1, current: 5, diff: 0 })).toBeNull();
  });
});

/** Oversigt as read with formulas: the 2027 and 2026 blocks and "Senest opdateret". */
function overview(): unknown[][] {
  const months = ['januar', 'februar', 'marts', 'april', 'maj', 'juni', 'juli', 'august', 'september', 'oktober', 'november', 'december'];
  const v: unknown[][] = [['', 'Bing Ads · Performanceoversigt'], [], [], ['', 2027], ['', 'Bing Ads Total - 2027', ...months, 'Total'], ['', 'Omsætning'], ['', 'Spend'], ['', 'Konv.'], ['', 'ROAS'], [], [], ['', 2026]];
  v.push(['', 'Bing Ads Total - 2026', ...months, 'Total'], ['', 'Omsætning'], ['', 'Spend'], ['', 'Konv.'], ['', 'ROAS'], ['', 'Oms. vs. sidste år']);
  while (v.length < 57) v.push([]);
  v.push(['', 'Senest opdateret d. 02-11-2026']);
  return v;
}

describe('the report sheet – the overview', () => {
  it('points the month column of the right year at the tab’s Bing Ads total and dates the update', () => {
    const { cells, missing } = overviewCells(overview(), '2026-11', 'November 26', 104, '2026-12-07');
    expect(missing).toBeNull();
    expect(cells).toEqual([
      { a1: 'M14', value: "='November 26'!G104" },
      { a1: 'M15', value: "='November 26'!F104" },
      { a1: 'M16', value: "='November 26'!H104" },
      { a1: 'B58', value: 'Senest opdateret d. 07-12-2026' },
    ]);
    expect(overviewCells(overview(), '2026-10', 'Oktober 26', 97, '2026-12-07').cells[0]).toEqual({ a1: 'L14', value: "='Oktober 26'!G97" });
    expect(overviewCells(overview(), '2027-01', 'Januar 27', 50, '2027-02-01').cells[0]).toEqual({ a1: 'C6', value: "='Januar 27'!G50" });
  });

  it('says so when the year has no block', () => {
    const { cells, missing } = overviewCells(overview(), '2028-01', 'Januar 28', 50, '2028-02-01');
    expect(missing).toMatch(/ingen blok for 2028/);
    expect(cells).toEqual([{ a1: 'B58', value: 'Senest opdateret d. 01-02-2028' }]);
  });
});

/** Google, faked: the sheet's tabs, a month tab's values and the overview – and every call recorded. */
function fakeGoogle(tabs: { sheetId: number; title: string; index: number }[], monthValues: Record<number, unknown[][]>) {
  const calls: { url: string; method: string; body?: unknown }[] = [];
  let sheets = [...tabs];
  const fetchFn = async (url: string, init?: RequestInit) => {
    const method = (init?.method ?? 'GET').toUpperCase();
    const body = init?.body && !url.includes('oauth2') ? JSON.parse(String(init.body)) : undefined;
    calls.push({ url, method, body });
    const ok = (b: unknown) => new Response(JSON.stringify(b), { status: 200 });
    if (url.startsWith('https://oauth2.googleapis.com/token')) return ok({ access_token: 't', expires_in: 3600 });
    if (url.endsWith(':batchUpdate') && !url.includes('/values')) {
      const dup = body.requests[0].duplicateSheet;
      if (dup) {
        const id = 4242;
        sheets = [...sheets.map((s) => (s.index >= dup.insertSheetIndex ? { ...s, index: s.index + 1 } : s)), { sheetId: id, title: dup.newSheetName, index: dup.insertSheetIndex }];
        monthValues[id] = monthValues[dup.sourceSheetId]!;
        return ok({ replies: [{ duplicateSheet: { properties: { sheetId: id } } }] });
      }
      return ok({ replies: [{}] });
    }
    if (url.includes('/values:batchUpdate')) return ok({});
    if (url.includes('/values/')) {
      const range = decodeURIComponent(url.split('/values/')[1]!.split('?')[0]!);
      if (range.startsWith("'Oversigt'")) return ok({ values: overview() });
      const t = sheets.find((s) => range.startsWith(`'${s.title}'`));
      return ok({ values: monthValues[t!.sheetId] ?? [] });
    }
    return ok({ properties: { title: 'Bing Ads | Central', locale: 'da_DK' }, sheets: sheets.map((s) => ({ properties: { ...s, gridProperties: { rowCount: 1000 } } })) });
  };
  return { calls, fetchFn };
}

const TABS = [
  { sheetId: 0, title: 'Oversigt', index: 0 },
  { sheetId: 360499197, title: 'Oktober 26', index: 36 },
  { sheetId: 877060107, title: 'November 26', index: 37 },
  { sheetId: 990002, title: 'November 26 (backup 03-12-26)', index: 39 },
];

describe('the report sheet – writing a month', () => {
  it('connects: the month tabs (not the backups) and the overview', async () => {
    const key = await makeKey();
    const g = fakeGoogle(TABS, {});
    const s = await connectReportSheet(g.fetchFn, key, `https://docs.google.com/spreadsheets/d/${ID}/edit?gid=877060107#gid=877060107`, 1, 'Casper', { id: '180', name: 'Inventarland' });
    expect(s.tabs.map((t) => t.title)).toEqual(['Oktober 26', 'November 26']);
    expect(s.overview).toEqual({ sheetId: 0, title: 'Oversigt' });
    expect(s.auto).toBe(true);
    expect(s.accountId).toBe('180');
    expect(g.calls.every((c) => c.method === 'GET' || c.url.includes('oauth2'))).toBe(true);
  });

  it('rewrites an existing month: fits the rows, keeps the notes, fixes the totals and updates Oversigt', async () => {
    const key = await makeKey();
    const g = fakeGoogle(TABS, { 877060107: tabValues([['Search | A', 46000, 'ok'], ['Search | B'], ['Search | C'], ['Search | D']]) });
    const sheet = await connectReportSheet(g.fetchFn, key, `https://docs.google.com/spreadsheets/d/${ID}/edit`, 1, 'Casper', { id: '180' });
    g.calls.length = 0;
    const { sheet: after, result } = await writeMonth(
      g.fetchFn,
      key,
      sheet,
      { month: '2026-11', through: '2026-11-30', rows: [row('Search | A', 10), row('Search | B', 20), row('Tom', 0, { impressions: 0, clicks: 0, conversions: 0, revenue: 0 })] },
      'Casper',
      Date.UTC(2026, 11, 7, 9),
    );
    expect(result).toEqual({ month: '2026-11', title: 'November 26', created: false, rows: 2, through: '2026-11-30', overview: null });
    const resize = g.calls.find((c) => c.url.endsWith(':batchUpdate') && !c.url.includes('/values'))!;
    expect(resize.body).toEqual({ requests: [{ deleteDimension: { range: { sheetId: 877060107, dimension: 'ROWS', startIndex: 4, endIndex: 6 } } }] });
    const write = g.calls.find((c) => c.url.includes('/values:batchUpdate'))!.body as { data: { range: string; values: unknown[][] }[] };
    expect(write.data[0]).toEqual({ range: "'November 26'!A1", values: [['ROAS Heatmap (01.11 - 30.11.2026)']] });
    expect(write.data[1]!.range).toBe("'November 26'!A3:M7");
    expect(write.data[1]!.values[1]!.slice(11)).toEqual([46000, 'ok']);
    expect(write.data.slice(2).map((d) => [d.range, d.values[0]![0]])).toEqual([
      ["'Oversigt'!M14", "='November 26'!G7"],
      ["'Oversigt'!M15", "='November 26'!F7"],
      ["'Oversigt'!M16", "='November 26'!H7"],
      ["'Oversigt'!B58", 'Senest opdateret d. 07-12-2026'],
    ]);
    expect(after.written['2026-11']).toMatchObject({ by: 'Casper', rows: 2, through: '2026-11-30' });
    expect(recentlyWritten(after, '2026-11', Date.UTC(2026, 11, 7, 20))).toBe(true);
    expect(recentlyWritten(after, '2026-11', Date.UTC(2026, 11, 8, 9))).toBe(false);
  });

  it('makes the new month’s tab from the newest month, right after it, without its notes', async () => {
    const key = await makeKey();
    const g = fakeGoogle(TABS, { 877060107: tabValues([['Search | A', 46000, 'november-note'], ['Search | B']]) });
    const sheet = await connectReportSheet(g.fetchFn, key, `https://docs.google.com/spreadsheets/d/${ID}/edit`, 1, 'Casper', { id: '180' });
    g.calls.length = 0;
    const { sheet: after, result } = await writeMonth(g.fetchFn, key, sheet, { month: '2026-12', through: '2026-12-06', rows: [row('Search | A', 10), row('Search | B', 20), row('Search | C', 5)], auto: true }, 'Casper (automatisk)', Date.UTC(2026, 11, 7));
    expect(result.created).toBe(true);
    expect(result.title).toBe('December 26');
    const dup = g.calls.find((c) => c.url.endsWith(':batchUpdate') && !c.url.includes('/values'))!;
    expect(dup.body).toEqual({ requests: [{ duplicateSheet: { sourceSheetId: 877060107, insertSheetIndex: 38, newSheetName: 'December 26' } }] });
    const insert = g.calls.filter((c) => c.url.endsWith(':batchUpdate') && !c.url.includes('/values'))[1]!;
    expect(insert.body).toEqual({ requests: [{ insertDimension: { range: { sheetId: 4242, dimension: 'ROWS', startIndex: 3, endIndex: 4 }, inheritFromBefore: true } }] });
    const write = g.calls.find((c) => c.url.includes('/values:batchUpdate'))!.body as { data: { range: string; values: unknown[][] }[] };
    expect(write.data[0]!.values[0]![0]).toBe('ROAS Heatmap (01.12 - 06.12.2026)');
    expect(write.data[1]!.values.slice(0, 3).map((v) => v[12])).toEqual(['', '', '']);
    expect(write.data.find((d) => d.range === "'Oversigt'!N14")!.values[0]![0]).toBe("='December 26'!G8");
    expect(after.tabs.map((t) => t.title)).toEqual(['Oktober 26', 'November 26', 'December 26']);
    expect(after.written['2026-12']).toMatchObject({ auto: true, created: true });
  });

  it('refuses a month without data', async () => {
    const key = await makeKey();
    const g = fakeGoogle(TABS, {});
    const sheet = { spreadsheetId: ID, written: {}, tabs: [] } as unknown as ReportSheet;
    await expect(writeMonth(g.fetchFn, key, sheet, { month: '2026-11', through: '2026-11-30', rows: [row('Tom', 0, { impressions: 0, clicks: 0, conversions: 0, revenue: 0 })] }, 'C', 0)).rejects.toThrow(/ingen kampagner med data/);
    expect(g.calls).toHaveLength(0);
  });
});
