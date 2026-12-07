import { describe, expect, it } from 'vitest';
import { autoDue, autoMonth, lastDayOf, monthLabel, monthRange, monthTitle, sheetRows, shiftMonth } from '@/features/reports/months';
import type { ReportRow } from '@/bing/types';

const r = (campaignId: string, campaignName: string, spend: number, extra: Partial<ReportRow> = {}): ReportRow =>
  ({ campaignId, campaignName, impressions: 100, clicks: 10, spend, conversions: 1, revenue: spend * 4, ...extra }) as ReportRow;

describe('report sheet months (app side)', () => {
  it('names months like the tabs', () => {
    expect(monthTitle('2026-10')).toBe('Oktober 26');
    expect(monthTitle('2027-01')).toBe('Januar 27');
    expect(monthLabel('2026-11')).toBe('november 2026');
    expect(shiftMonth('2027-01', -1)).toBe('2026-12');
    expect(shiftMonth('2026-12', 1)).toBe('2027-01');
    expect(lastDayOf('2028-02')).toBe('2028-02-29');
  });

  it('reports a finished month whole, the running month up to yesterday', () => {
    expect(monthRange('2026-10', '2026-12-07')).toEqual({ from: '2026-10-01', to: '2026-10-31' });
    expect(monthRange('2026-11', '2026-12-01')).toEqual({ from: '2026-11-01', to: '2026-11-30' });
    expect(monthRange('2026-12', '2026-12-07')).toEqual({ from: '2026-12-01', to: '2026-12-06' });
    expect(monthRange('2026-12', '2026-12-01')).toBeNull();
  });

  it('takes the campaigns that ran in the month – paused or deleted since included – one row each', () => {
    const rows = sheetRows(
      [
        // Black Week: ran in November, paused in December – still November's row.
        r('1', 'Search | Black Week', 900, { campaignStatus: 'Paused' }),
        r('2', 'Brand | Search | Inventarland', 300),
        // The same campaign twice (its status changed during the month): added up.
        r('3', 'Shopping | Catch All', 100, { campaignStatus: 'Active' }),
        r('3', 'Shopping | Catch All', 50, { campaignStatus: 'Paused' }),
        // Deleted since – still counts for the month it ran in.
        r('4', 'PMax | Gammel', 20, { campaignStatus: 'Deleted' }),
        // No traffic in the month: left out.
        r('5', 'Search | Slukket', 0, { impressions: 0, clicks: 0, conversions: 0, revenue: 0 }),
      ],
      undefined,
    );
    expect(rows.map((x) => x.campaign)).toEqual(['Search | Black Week', 'Brand | Search | Inventarland', 'Shopping | Catch All', 'PMax | Gammel']);
    expect(rows.find((x) => x.campaign === 'Shopping | Catch All')).toMatchObject({ spend: 150, clicks: 20, impressions: 200, conversions: 2, revenue: 600 });
    expect(rows.filter((x) => x.brand).map((x) => x.campaign)).toEqual(['Brand | Search | Inventarland']);
  });

  it('uses the chosen brand campaigns when the user picked them', () => {
    const rows = sheetRows([r('1', 'Brand | Search', 10), r('2', 'Navn', 10)], ['2']);
    expect(rows.map((x) => [x.campaign, x.brand])).toEqual([
      ['Brand | Search', false],
      ['Navn', true],
    ]);
  });

  it('writes last month on its own: when missing, not whole, and daily until the 15th after', () => {
    const h = 3600_000;
    const at = (iso: string) => Date.parse(`${iso}Z`);
    expect(autoMonth('2026-12-07')).toBe('2026-11');
    expect(autoMonth('2027-01-01')).toBe('2026-12');
    expect(autoDue('2026-11', undefined, at('2026-12-01T08:00:00'))).toBe(true);
    expect(autoDue('2026-11', { at: at('2026-11-20T10:00:00'), by: 'C', rows: 50, through: '2026-11-19' }, at('2026-12-01T08:00:00'))).toBe(true);
    const written = { at: at('2026-12-01T08:00:00'), by: 'C', rows: 50, through: '2026-11-30' };
    expect(autoDue('2026-11', written, written.at + 5 * h)).toBe(false);
    expect(autoDue('2026-11', written, written.at + 21 * h)).toBe(true);
    // Written on the 16th or later: done for good.
    const late = { ...written, at: at('2026-12-16T09:00:00') };
    expect(autoDue('2026-11', late, at('2026-12-20T09:00:00'))).toBe(false);
  });
});
