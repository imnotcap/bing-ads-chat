/**
 * Bing varegrupper: the team's mapping sheet ("Varegrupper - Inddeling Bing": campaign →
 * product group, ad type and margin) and the monthly report ("Bing Ads - Varegrupper"), laid
 * out 1:1 like the Google Ads report, with Microsoft's numbers. The Worker reads and writes the
 * sheets (cloudflare/src/vgsheet.ts); the numbers are Microsoft's campaign report for the month.
 */
import { z } from 'zod';
import { fmtMoney, fmtNumber, today } from '@/lib/format';
import { buildMonth, monthRange, monthTitle, monthTotals, parseMonth, rangeLabel, sheetUrl, VG_MAPPING_ID, VG_MAPPING_NAME, VG_REPORT_ID, VG_REPORT_NAME, type CampaignNumbers } from '@/sheets/varegrupper';
import type { ChangeLine } from '@/stores/activity';
import { getVgMapping, getVgReport, writeVgMonth } from '@/workspace/shared';
import { compact, defineRead, defineWrite, getCampaigns, getReport, type ToolContext } from './context';

const MONTH_HELP = 'The month, e.g. "november 2026", "2026-11" or "november" (latest November that has begun).';

function monthOf(input: string): string {
  const m = parseMonth(input, today());
  if (!m) throw new Error(`Forstod ikke måneden "${input}" – skriv fx "november 2026" eller "2026-11".`);
  if (`${m}-01` > today()) throw new Error(`${monthTitle(m)} er ikke begyndt endnu.`);
  return m;
}

/** Microsoft's numbers per campaign for the month (all campaigns, with their type). */
async function monthNumbers(ctx: ToolContext, month: string): Promise<{ range: { from: string; to: string }; numbers: CampaignNumbers[] }> {
  const range = monthRange(month, today());
  const [rows, campaigns] = await Promise.all([getReport(ctx, { kind: 'campaign', range, aggregation: 'Summary' }), getCampaigns(ctx).catch(() => [])]);
  const types = new Map(campaigns.map((c) => [String(c.id), c.type as string]));
  const by = new Map<string, CampaignNumbers>();
  for (const r of rows) {
    const id = String(r.campaignId ?? '');
    if (!id) continue;
    const n = by.get(id) ?? { campaignId: id, campaignName: r.campaignName ?? id, type: types.get(id), spend: 0, revenue: 0, conversions: 0 };
    n.spend += r.spend ?? 0;
    n.revenue += r.revenue ?? 0;
    n.conversions += r.conversions ?? 0;
    by.set(id, n);
  }
  return { range, numbers: [...by.values()] };
}

const kr = (v: number) => fmtMoney(v, 'DKK', 0);
const roas = (v: number) => fmtNumber(v, 2);

export const varegruppeTools = [
  defineRead({
    name: 'get_varegrupper',
    kind: 'read',
    description: `Read the team's Bing product group mapping ("${VG_MAPPING_NAME}": each Microsoft campaign's varegruppe (VG), VG-navn, ad type and DG = margin) and the monthly report ("${VG_REPORT_NAME}": its month tabs; with month, that tab's summary per VG-navn – spend, revenue, conversions, ROAS, indtjening). Use it for questions about varegrupper, DG/avance per product group, which campaigns belong where, or a month already in the report. To make or update a month tab use write_varegruppe_month.`,
    schema: z.object({
      month: z.string().max(40).optional().describe(`${MONTH_HELP} Only for the report's summary of that month.`),
    }),
    label: () => 'Læser varegruppe-arkene',
    async run(input) {
      const month = input.month ? monthOf(input.month) : undefined;
      const [mapping, report] = await Promise.all([getVgMapping(), getVgReport(month)]);
      const groups = new Map<string, { vg: string; vgName: string; campaigns: number; dg: Set<string> }>();
      for (const r of mapping.rows) {
        const g = groups.get(r.vgName) ?? { vg: r.vg, vgName: r.vgName, campaigns: 0, dg: new Set<string>() };
        g.campaigns += 1;
        if (r.dg !== null) g.dg.add(`${Math.round(r.dg * 1000) / 10}%`);
        groups.set(r.vgName, g);
      }
      return {
        result: {
          mapping: {
            sheet: mapping.name,
            url: mapping.url,
            tab: mapping.tab,
            groups: [...groups.values()].map((g) => ({ vg: g.vg, vgName: g.vgName, campaigns: g.campaigns, dg: [...g.dg].join(', ') })),
            campaigns: mapping.rows.map((r) => compact({ vg: r.vg, vgName: r.vgName, adType: r.adType, campaign: r.campaign, campaignId: r.campaignId, dg: r.dg, freight: r.freight, note: r.note })),
          },
          report: {
            sheet: report.name,
            url: report.url,
            tabs: report.tabs.map((t) => t.title),
            ...(month ? { month: report.month ? { tab: report.month.title, url: report.month.url, summary: report.month.summary } : `Fanen "${monthTitle(month)}" findes ikke endnu – lav den med write_varegruppe_month.` } : {}),
          },
        },
        summary: `${mapping.rows.length} kampagner i ${groups.size} varegrupper${month ? (report.month ? ` · ${report.month.title} læst` : ` · ${monthTitle(month)} findes ikke`) : ''}`,
      };
    },
  }),

  defineWrite({
    name: 'write_varegruppe_month',
    kind: 'write',
    description: `Make (or make again) a month tab in the team's "${VG_REPORT_NAME}" Google Sheet – laid out 1:1 like the Google Ads varegruppe report: per VG-navn and ad type spend, revenue, conversions, ROAS, DB (= revenue × DG − freight × conversions − spend) and DB %, sums ex. brand / brand / total, the summary per VG-navn, and every campaign with its numbers. Microsoft's campaign report for the month is joined with "${VG_MAPPING_NAME}" (by campaign ID, then name); campaigns not in the mapping are shown as "Ikke allokeret". A month in progress runs to today. Use it when the user asks for the Bing varegrupper / varegruppe-rapport for a month. The card shows the numbers before anything is written; only that month's tab (and its cells in Overblik) is written.`,
    schema: z.object({
      month: z.string().min(3).max(40).describe(MONTH_HELP),
      reason: z.string().describe('Why, in Danish – shown on the card.'),
    }),
    label: (input) => `Bygger varegrupper for ${input.month}`,
    async plan(input, ctx) {
      const month = monthOf(input.month);
      const [mapping, report, { range, numbers }] = await Promise.all([getVgMapping(true), getVgReport(), monthNumbers(ctx, month)]);
      const data = buildMonth(mapping.rows, numbers, month, range);
      const t = monthTotals(data);
      const title = monthTitle(month);
      const exists = report.tabs.some((x) => x.title.trim().toLowerCase() === title.toLowerCase());
      const lines: ChangeLine[] = data.names.map((name) => {
        const g = data.groups.filter((x) => x.vgName === name);
        const spend = g.reduce((a, x) => a + x.spend, 0);
        const revenue = g.reduce((a, x) => a + x.revenue, 0);
        const db = g.reduce((a, x) => a + x.db, 0);
        return { entity: name, field: 'Forbrug · omsætning · ROAS · DB', after: `${kr(spend)} · ${kr(revenue)} · ${roas(spend ? revenue / spend : 0)} · ${kr(db)}` };
      });
      lines.push(
        { entity: 'Ex. Brand', field: 'Forbrug · omsætning · ROAS · DB', after: `${kr(t.exBrand.spend)} · ${kr(t.exBrand.revenue)} · ${roas(t.exBrand.roas)} · ${kr(t.exBrand.db)}` },
        { entity: 'Brand', field: 'Forbrug · omsætning · ROAS · DB', after: `${kr(t.brand.spend)} · ${kr(t.brand.revenue)} · ${roas(t.brand.roas)} · ${kr(t.brand.db)}` },
        { entity: 'Total', field: 'Forbrug · omsætning · ROAS · DB', after: `${kr(t.total.spend)} · ${kr(t.total.revenue)} · ${roas(t.total.roas)} · ${kr(t.total.db)}` },
      );
      for (const c of data.unallocated) lines.push({ entity: c.campaign, entityId: c.campaignId, field: 'Ikke allokeret (mangler i inddelingen)', after: `${kr(c.spend)} · ${kr(c.revenue)}` });
      const dgMissing = data.campaigns.filter((c) => c.dgFrom);
      const freightMissing = data.campaigns.filter((c) => c.freightNote && (c.spend || c.conversions));
      const notes = [
        `${rangeLabel(range)} – Microsoft Advertising, ${numbers.length} kampagner med tal.`,
        'DB = Omsætning × DG − Fragt × Konverteringer − Ad spend (DG og fragt pr. konvertering fra inddelingen).',
        `Fanen "${title}" ${exists ? 'findes og laves forfra' : 'oprettes'} i ${VG_REPORT_NAME}; Overblik får månedens tal. Intet andet ændres, og ${VG_MAPPING_NAME} læses kun.`,
        ...(dgMissing.length ? [`${dgMissing.length} kampagne(r) mangler DG i inddelingen – den mest brugte DG i varegruppen er brugt (står som note i arket).`] : []),
        ...(freightMissing.length ? [`${freightMissing.length} kampagne(r) mangler fragt i inddelingen – regnet som 0 kr.`] : []),
        ...(data.unallocated.length ? [`${data.unallocated.length} kampagne(r) med forbrug står ikke i inddelingen og vises som "Ikke allokeret". Tilføj dem i ${VG_MAPPING_NAME} og lav måneden igen.`] : []),
      ];
      return {
        plan: {
          kind: 'update',
          title: `Bing varegrupper · ${title}`,
          reason: input.reason,
          changes: lines,
          dailyBudgetDelta: 0,
          increasesSpend: false,
          campaignIds: [],
          notes,
          approvalReasons: [`Fanen skrives i jeres fælles Google Sheet "${VG_REPORT_NAME}".`],
        },
        execute: async () => {
          const now = new Date();
          const fetchedAt = `${today().split('-').reverse().join('-')} kl. ${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
          const res = await writeVgMonth({ month, campaigns: numbers, fetchedAt });
          return {
            result: { outcome: 'written', tab: res.tab, url: res.url, range: res.range, totals: res.totals, unallocated: res.unallocated, mapping: sheetUrl(VG_MAPPING_ID), report: sheetUrl(VG_REPORT_ID) },
            summary: `Fanen "${res.tab}" skrevet`,
          };
        },
      };
    },
  }),
];
