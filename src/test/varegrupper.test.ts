import { describe, expect, it } from 'vitest';
import {
  VG_MAPPING_ID,
  VG_REPORT_ID,
  argSeparator,
  buildMonth,
  dbOf,
  gridValues,
  localFormula,
  monthRange,
  monthFormatRequests,
  monthTab,
  monthTitle,
  monthTotals,
  monthWrite,
  overviewCells,
  parseDg,
  parseMapping,
  parseMonth,
  rangeLabel,
  readSummary,
  reportType,
  type CampaignNumbers,
} from '@/sheets/varegrupper';
import { assertVgCall } from '../../cloudflare/src/vgsheet';

const MAPPING: unknown[][] = [
  ['Varegrupper - Inddeling Bing'],
  [],
  ['VG', 'VG-navn', 'Annoncetype', 'Kampagne', 'Kampagne ID', 'DG', 'Fragt', 'Bemærkninger'],
  [13, 'Akustik', 'Søgning', 'Akustik | Search', 111, '55%', 400, ''],
  [13, 'Akustik', 'Shopping', 'Akustik | Shopping', 112, 0.55, '', ''],
  [13, 'Akustik', 'Performance Max', 'Akustik | PMax', 113, '', '', ''],
  [0, 'Brand', 'Søgning', 'Brand | Exact', 100, 60, '', ''],
  [7, 'Whiteboards', 'Søgning', 'Whiteboards | Search', '', '40%', '', 'ny'],
  ['', '', '', '', '', '', '', ''],
];

const NUMBERS: CampaignNumbers[] = [
  { campaignId: '111', campaignName: 'Akustik | Search', spend: 1000, revenue: 3000, conversions: 3 },
  { campaignId: '113', campaignName: 'Akustik | PMax', spend: 500, revenue: 2000, conversions: 2 },
  { campaignId: '100', campaignName: 'Brand | Exact', spend: 100, revenue: 5000, conversions: 10 },
  // Not in the mapping by id, but by name.
  { campaignId: '999', campaignName: 'whiteboards | search', spend: 200, revenue: 400, conversions: 1 },
  // Not in the mapping at all.
  { campaignId: '555', campaignName: 'Test kampagne', type: 'Shopping', spend: 50, revenue: 0, conversions: 0 },
  { campaignId: '556', campaignName: 'Tom', spend: 0, revenue: 0, conversions: 0 },
];

const RANGE = { from: '2026-11-01', to: '2026-11-30' };

describe('the mapping', () => {
  it('reads margins in every form', () => {
    expect(parseDg('55%')).toBeCloseTo(0.55);
    expect(parseDg('55 %')).toBeCloseTo(0.55);
    expect(parseDg('0,55')).toBeCloseTo(0.55);
    expect(parseDg(0.55)).toBeCloseTo(0.55);
    expect(parseDg(55)).toBeCloseTo(0.55);
    expect(parseDg('')).toBeNull();
    expect(parseDg(null)).toBeNull();
    expect(parseDg('x')).toBeNull();
  });

  it('finds the headings under a title row and skips empty rows', () => {
    const rows = parseMapping(MAPPING);
    expect(rows).toHaveLength(5);
    expect(rows[0]).toMatchObject({ vg: '13', vgName: 'Akustik', adType: 'Søgning', campaign: 'Akustik | Search', campaignId: '111' });
    expect(rows[2]!.dg).toBeNull();
    expect(rows[3]!.dg).toBeCloseTo(0.6);
    expect(rows[4]).toMatchObject({ campaignId: '', note: 'ny' });
  });

  it('says so when the headings are missing', () => {
    expect(() => parseMapping([['a', 'b']])).toThrow(/overskrifterne/);
  });

  it('names the ad types like the Google Ads sheet', () => {
    expect(reportType('Akustik', 'Søgning')).toBe('Search');
    expect(reportType('Brand', 'Søgning')).toBe('Brand');
    expect(reportType('Akustik', 'Performance Max')).toBe('Performance Max');
    expect(reportType('Akustik', 'shopping')).toBe('Shopping');
  });
});

describe('the month', () => {
  const data = buildMonth(parseMapping(MAPPING), NUMBERS, '2026-11', RANGE);

  it('joins by id, then by name, and keeps the mapped campaigns without numbers', () => {
    const names = data.campaigns.map((c) => c.campaign);
    expect(names).toContain('Akustik | Shopping'); // no numbers: a row with zeros
    const wb = data.campaigns.find((c) => c.vgName === 'Whiteboards')!;
    expect(wb).toMatchObject({ spend: 200, revenue: 400, campaignId: '999' });
    expect(data.campaigns).toHaveLength(5);
  });

  it('uses the group\'s usual margin where one is missing – and says so', () => {
    const pmax = data.campaigns.find((c) => c.campaign === 'Akustik | PMax')!;
    expect(pmax.dg).toBeCloseTo(0.55);
    expect(pmax.dgFrom).toMatch(/55%/);
    expect(pmax.db).toBe(600); // 2000 × 0.55 − 500
  });

  it('puts campaigns outside the mapping as unallocated, without empty ones', () => {
    expect(data.unallocated.map((c) => c.campaign)).toEqual(['Test kampagne']);
    expect(data.unallocated[0]!.type).toBe('Shopping');
  });

  it('sums per product group and ad type, brand apart', () => {
    const search = data.groups.find((g) => g.vgName === 'Akustik' && g.type === 'Search')!;
    // 3000 × 55 % − 3 konv. × 400 kr. fragt − 1000
    expect(search).toMatchObject({ spend: 1000, revenue: 3000, db: -550 });
    expect(data.names).toEqual(['Akustik', 'Whiteboards']);
    const t = monthTotals(data);
    expect(t.brand).toMatchObject({ spend: 100, revenue: 5000, db: 2900 });
    expect(data.campaigns.find((c) => c.campaign === 'Akustik | PMax')!.freightNote).toMatch(/Fragt mangler/);
    expect(t.exBrand.spend).toBe(1700);
    expect(t.total.spend).toBe(1800);
    expect(t.unallocated.spend).toBe(50);
  });

  it('reads months the way people write them', () => {
    expect(parseMonth('November 2026', '2026-12-09')).toBe('2026-11');
    expect(parseMonth('nov 26', '2026-12-09')).toBe('2026-11');
    expect(parseMonth('2026-11', '2026-12-09')).toBe('2026-11');
    expect(parseMonth('11/2026', '2026-12-09')).toBe('2026-11');
    expect(parseMonth('december', '2026-12-09')).toBe('2026-12');
    expect(parseMonth('januar', '2026-12-09')).toBe('2026-01');
    expect(parseMonth('maj', '2026-03-01')).toBe('2025-05');
    expect(parseMonth('hej')).toBeNull();
    expect(monthTitle('2026-11')).toBe('November 2026');
  });

  it('stops a month in progress at today', () => {
    expect(monthRange('2026-12', '2026-12-09')).toEqual({ from: '2026-12-01', to: '2026-12-09' });
    expect(monthRange('2026-02', '2026-12-09')).toEqual({ from: '2026-02-01', to: '2026-02-28' });
    expect(rangeLabel(RANGE)).toBe('Tidsinterval: 1. - 30. november 2026');
  });
});

describe('the month tab', () => {
  const data = buildMonth(parseMapping(MAPPING), NUMBERS, '2026-11', RANGE);
  const tab = monthTab(data, { by: 'Sebastian', madeOn: '09-12-2026', fetchedAt: '09-12-2026 kl. 08:00' });
  const cell = (r: number, c: number) => tab.grid[r]?.[c];

  it('has the Google Ads sheet\'s title and headings', () => {
    expect(tab.title).toBe('November 2026');
    expect(cell(0, 0)?.v).toBe('Bing Ads - November 2026');
    expect(cell(2, 3)?.v).toBe('Ad spend');
    expect(cell(1, 10)?.v).toBe('Varegruppe');
  });

  it('sums the groups from the campaign rows with formulas', () => {
    const { groupsFrom: g0, campaignsFrom: c0, campaignsTo: c1 } = tab.rows;
    expect(cell(g0, 3)?.f).toBe(`=SUMIFS($D$${c0 + 1}:$D$${c1 + 1},$B$${c0 + 1}:$B$${c1 + 1},$B${g0 + 1},$C$${c0 + 1}:$C$${c1 + 1},$C${g0 + 1})`);
    expect(cell(g0, 6)?.f).toBe(`=IF(D${g0 + 1}=0,0,E${g0 + 1}/D${g0 + 1})`);
    expect(cell(tab.rows.totals, 2)?.v).toBe('Ex. Brand');
    expect(cell(tab.rows.totals, 3)?.f).toContain('"<>Brand"');
  });

  it('takes freight off DB like the Google Ads report', () => {
    // Arkivering in Google Ads, November 2026: 35.610,40 × 40 % − 5,9 konv. × 400 − 4.798,91 (the sheet: 7.085,44 with 5,8995 konv.)
    expect(dbOf(35610.4, 0.4, 400, 5.9, 4798.91)).toBe(7085.25);
    const row = tab.grid.slice(tab.rows.campaignsFrom).find((r) => r[10]?.v === 'Akustik | Search')!;
    const r = tab.grid.indexOf(row) + 1;
    expect(row[7]?.f).toBe(`=E${r}*I${r}-F${r}*M${r}-D${r}`);
    expect(row[12]?.v).toBe(400);
    expect(tab.grid[tab.rows.campaignsFrom - 1]![12]?.v).toBe('Fragt pr. konv.');
  });

  it('lists every campaign with typed numbers, unallocated last', () => {
    const rows = tab.grid.slice(tab.rows.campaignsFrom, tab.rows.campaignsTo + 1);
    expect(rows).toHaveLength(6);
    expect(rows.at(-1)?.[1]?.v).toBe('Ikke allokeret');
    expect(rows.at(-1)?.[7]?.f).toBeUndefined();
    const pmax = rows.find((r) => r[10]?.v === 'Akustik | PMax')!;
    expect(pmax[3]?.v).toBe(500);
    expect(pmax[8]?.note).toMatch(/DG mangler/);
  });

  it('writes formulas the way a Danish sheet reads them', () => {
    expect(argSeparator('da_DK')).toBe(';');
    expect(argSeparator('en_US')).toBe(',');
    expect(argSeparator(undefined)).toBe(',');
    expect(localFormula('=SUMIFS(A1:A2,B1:B2,"<>Brand, x")', ';')).toBe('=SUMIFS(A1:A2;B1:B2;"<>Brand, x")');
    const values = gridValues(tab.grid, tab.width, ';');
    expect(values[tab.rows.groupsFrom]![6]).toBe(`=IF(D${tab.rows.groupsFrom + 1}=0;0;E${tab.rows.groupsFrom + 1}/D${tab.rows.groupsFrom + 1})`);
    expect(values.every((r) => r.length === tab.width)).toBe(true);
  });

  it('colours the earnings columns, not ROAS', () => {
    const rules = monthFormatRequests(1, tab).filter((r) => 'addConditionalFormatRule' in r) as { addConditionalFormatRule: { rule: { ranges: { startColumnIndex: number; endColumnIndex: number }[]; gradientRule?: unknown } } }[];
    expect(rules).toHaveLength(3);
    expect(rules.every((r) => !r.addConditionalFormatRule.rule.gradientRule)).toBe(true);
    const cols = rules[0]!.addConditionalFormatRule.rule.ranges.map((r) => [r.startColumnIndex, r.endColumnIndex]);
    expect(cols).toEqual([[7, 9], [15, 17], [7, 9]]); // DB + DG % / Indtjening DKK + % / DB + DG %
  });

  it('reads the summary back', () => {
    const values = gridValues(tab.grid, tab.width).map((r) => r.map((v) => (typeof v === 'string' && v.startsWith('=') ? '1' : v)));
    const summary = readSummary(values);
    expect(summary.map((s) => s.name)).toEqual(['Akustik', 'Whiteboards', 'Ex. Brand', 'Brand', 'Total', 'Ikke allokeret (Ex. Brand)', 'Ex. Brand inkl. ikke allokeret']);
  });
});

describe('writing a month', () => {
  const data = buildMonth(parseMapping(MAPPING), NUMBERS, '2026-11', RANGE);
  const tab = monthTab(data, { by: 'S', madeOn: '09-12-2026', fetchedAt: 'x' });

  it('makes the overview and the tab in an empty sheet', () => {
    const w = monthWrite([{ sheetId: 0, title: 'Ark1', index: 0 }], tab, '2026-11', 'da_DK');
    expect(w.sheetId).toBe(202611);
    const adds = w.requests.filter((r) => 'addSheet' in r).map((r) => (r as { addSheet: { properties: { title: string } } }).addSheet.properties.title);
    expect(adds).toEqual(['November 2026', 'Overblik']);
    expect(w.requests.some((r) => 'deleteSheet' in r)).toBe(false);
    expect(w.data.map((d) => d.range)).toEqual(["'November 2026'!A1:Q" + tab.grid.length, "'Overblik'!A1:G" + w.data[1]!.values.length, "'Overblik'!F35:F36"]);
  });

  it('makes a month again in its place, after the months before it', () => {
    const existing = [
      { sheetId: 1, title: 'Overblik', index: 0 },
      { sheetId: 202610, title: 'Oktober 2026', index: 1 },
      { sheetId: 202611, title: 'November 2026', index: 2 },
      { sheetId: 202612, title: 'December 2026', index: 3 },
    ];
    const w = monthWrite(existing, tab, '2026-11');
    expect(w.requests[0]).toEqual({ deleteSheet: { sheetId: 202611 } });
    expect((w.requests[1] as { addSheet: { properties: { index: number } } }).addSheet.properties.index).toBe(2);
    expect(w.requests.filter((r) => 'addSheet' in r)).toHaveLength(1);
  });

  it('points the overview at the month tab\'s summary', () => {
    const c = overviewCells('2026-11', ';')!;
    expect(c.values[0]![0]).toBe(`=IFERROR(INDEX('November 2026'!$P:$P;MATCH("Ex. Brand";'November 2026'!$K:$K;0));"")`);
    expect(overviewCells('2031-01')).toBeNull();
  });
});

describe('the Worker only reaches the two sheets', () => {
  const API = 'https://sheets.googleapis.com/v4/spreadsheets/';
  it('lets the reads and the report writes through', () => {
    expect(() => assertVgCall('https://oauth2.googleapis.com/token', { method: 'POST' })).not.toThrow();
    expect(() => assertVgCall(`${API}${VG_MAPPING_ID}?fields=sheets.properties`)).not.toThrow();
    expect(() => assertVgCall(`${API}${VG_MAPPING_ID}/values/A1%3AL`)).not.toThrow();
    expect(() => assertVgCall(`${API}${VG_REPORT_ID}:batchUpdate`, { method: 'POST' })).not.toThrow();
    expect(() => assertVgCall(`${API}${VG_REPORT_ID}/values:batchUpdate`, { method: 'POST' })).not.toThrow();
  });

  it('never writes in the mapping or any other sheet', () => {
    expect(() => assertVgCall(`${API}${VG_MAPPING_ID}:batchUpdate`, { method: 'POST' })).toThrow(/Blokeret/);
    expect(() => assertVgCall(`${API}${VG_MAPPING_ID}/values:batchUpdate`, { method: 'POST' })).toThrow(/Blokeret/);
    expect(() => assertVgCall(`${API}104NRXDJ7SCsyFoyU6Y91XhsnpXA196uavvYkX-MPtag?fields=x`)).toThrow(/Blokeret/);
    expect(() => assertVgCall(`${API}104NRXDJ7SCsyFoyU6Y91XhsnpXA196uavvYkX-MPtag:batchUpdate`, { method: 'POST' })).toThrow(/Blokeret/);
    expect(() => assertVgCall(`${API}${VG_REPORT_ID}/values/A1:append`, { method: 'POST' })).toThrow(/Blokeret/);
  });
});
