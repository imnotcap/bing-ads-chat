/**
 * The monthly report sheet, from the app's side: which days a month covers, the campaign
 * rows Microsoft reports for it (as the sheet wants them), and which month the app keeps
 * up to date on its own.
 *
 * A month's rows are the campaigns that ran in that month – the report asks Microsoft for
 * the month's dates on the whole account, so a campaign that was on in November but paused
 * or deleted since (a Black Week campaign, say) is in November's tab, and one that only
 * started in December is not.
 */
import type { ReportRow } from '@/bing/types';
import type { ReportSheetWrite } from '@/workspace/types';

export const MONTHS_DA = ['januar', 'februar', 'marts', 'april', 'maj', 'juni', 'juli', 'august', 'september', 'oktober', 'november', 'december'] as const;

/** "2026-11" → "November 26" – the tab's name. */
export function monthTitle(month: string): string {
  const [y, m] = month.split('-').map(Number);
  const name = MONTHS_DA[(m ?? 1) - 1]!;
  return `${name[0]!.toUpperCase()}${name.slice(1)} ${String(y).slice(-2)}`;
}

/** "2026-11" → "november 2026". */
export function monthLabel(month: string): string {
  const [y, m] = month.split('-').map(Number);
  return `${MONTHS_DA[(m ?? 1) - 1]} ${y}`;
}

export function shiftMonth(month: string, by: number): string {
  const [y, m] = month.split('-').map(Number);
  return new Date(Date.UTC(y!, m! - 1 + by, 1)).toISOString().slice(0, 7);
}

export function lastDayOf(month: string): string {
  const [y, m] = month.split('-').map(Number);
  return new Date(Date.UTC(y!, m!, 0)).toISOString().slice(0, 10);
}

const dayBefore = (iso: string) => new Date(Date.parse(`${iso}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);

/**
 * The days to report for a month: all of it once it is over, else the 1st up to yesterday
 * (today is not done). Null for a month that has no finished day yet.
 */
export function monthRange(month: string, today: string): { from: string; to: string } | null {
  const from = `${month}-01`;
  const end = lastDayOf(month);
  const to = end < today ? end : dayBefore(today);
  return to < from ? null : { from, to };
}

export interface SheetRow {
  campaign: string;
  brand: boolean;
  impressions: number;
  clicks: number;
  spend: number;
  conversions: number;
  revenue: number;
}

/**
 * The report's rows as the sheet's rows: one per campaign (a campaign whose status changed
 * during the month can come back as two rows – they are added up), marked brand when the
 * user chose it as brand – or, when nothing was chosen, when "brand" is in its name.
 */
export function sheetRows(rows: ReportRow[], chosenBrand: string[] | undefined): SheetRow[] {
  const by = new Map<string, SheetRow>();
  for (const r of rows) {
    const name = (r.campaignName ?? '').trim();
    const id = r.campaignId ?? `name:${name}`;
    if (!name && !r.campaignId) continue;
    const brand = chosenBrand ? !!r.campaignId && chosenBrand.includes(r.campaignId) : /brand/i.test(name);
    const had = by.get(id) ?? { campaign: name || `Kampagne ${r.campaignId}`, brand, impressions: 0, clicks: 0, spend: 0, conversions: 0, revenue: 0 };
    by.set(id, {
      ...had,
      impressions: had.impressions + (r.impressions ?? 0),
      clicks: had.clicks + (r.clicks ?? 0),
      spend: had.spend + (r.spend ?? 0),
      conversions: had.conversions + (r.conversions ?? 0),
      revenue: had.revenue + (r.revenue ?? 0),
    });
  }
  return [...by.values()].filter((r) => r.impressions > 0 || r.clicks > 0 || r.spend > 0 || r.conversions > 0 || r.revenue > 0);
}

/** How long after a month the app keeps refreshing it (conversions keep coming in). */
export const REFRESH_DAYS = 15;

/**
 * Whether the app should write last month now on its own: when it has no tab yet, when the
 * last write did not cover the whole month, and once a day until the 15th of the month after
 * (conversions are attributed to the day of the click, so the month keeps growing a while).
 */
export function autoDue(month: string, written: ReportSheetWrite | undefined, nowMs: number): boolean {
  if (!written) return true;
  if (written.through < lastDayOf(month)) return true;
  const stopAt = Date.parse(`${lastDayOf(month)}T00:00:00Z`) + (REFRESH_DAYS + 1) * 86_400_000;
  return written.at < stopAt && nowMs - written.at > 20 * 3600_000;
}

/** The month the app keeps up to date on its own: the one before today's. */
export function autoMonth(today: string): string {
  return shiftMonth(today.slice(0, 7), -1);
}
