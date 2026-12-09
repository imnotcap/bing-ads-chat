/**
 * Writing a month into the report sheet: the campaign report for the month's days from
 * Microsoft (the account the sheet is set up for), as rows, to the Worker – and, while the
 * app is open, last month on its own (months.ts → autoDue).
 */
import { useEffect } from 'react';
import { getBackend } from '@/bing/backend';
import { toast } from '@/components/notifications/toast';
import { today } from '@/lib/format';
import { useAccount } from '@/stores/account';
import { useConnection } from '@/stores/connection';
import { useSettings } from '@/stores/settings';
import { claimAgentRun, writeReportMonth } from '@/workspace/shared';
import type { ReportMonthResult } from '@/workspace/types';
import { autoDue, autoMonth, monthLabel, monthRange, sheetRows } from './months';

/** The account the sheet reports on: the one it was set up for, else the one in use. */
export function reportAccountId(): string | null {
  return useAccount.getState().workspace?.reportsheet?.accountId ?? useConnection.getState().accountId;
}

/** Fetches the month from Microsoft and writes it. Never with demo data. */
export async function updateMonth(month: string, opts: { auto?: boolean } = {}): Promise<ReportMonthResult> {
  if (useConnection.getState().mode !== 'live') throw new Error('Appen viser demodata – forbind Microsoft Ads, før rapportarket opdateres.');
  const accountId = reportAccountId();
  if (!accountId) throw new Error('Vælg en Microsoft Ads-konto først.');
  const range = monthRange(month, today());
  if (!range) throw new Error(`${monthLabel(month)} har ingen hele dage endnu.`);
  const backend = await getBackend();
  const report = await backend.runReport(accountId, { kind: 'campaign', range, aggregation: 'Summary' });
  const rows = sheetRows(report, useSettings.getState().brandCampaigns[accountId]);
  if (!rows.length) throw new Error(`Microsoft har ingen kampagner med data i ${monthLabel(month)}.`);
  return writeReportMonth({ month, through: range.to, accountId, rows, ...(opts.auto ? { auto: true } : {}) });
}

const CHECK_MS = 60 * 60_000;
let running = false;

/** Last month, when it is due: one app in the team does it per day (the Worker's claim). */
export async function runReportAuto(): Promise<void> {
  const ws = useAccount.getState().workspace?.reportsheet;
  if (running || !ws?.connected || !ws.auto || useConnection.getState().mode !== 'live') return;
  const day = today();
  const month = autoMonth(day);
  if (!autoDue(month, ws.written[month], Date.now())) return;
  running = true;
  try {
    const accountId = reportAccountId();
    if (!accountId || !(await claimAgentRun(`reportsheet:${accountId}:${month}:${day}`))) return;
    const r = await updateMonth(month, { auto: true });
    if (!r.skipped) toast.info(`Rapportarket er opdateret: ${r.title}`, { description: `${r.rows} kampagner${r.created ? ' – fanen er oprettet' : ''}.${r.overview ? ` ${r.overview}` : ''}` });
  } catch (e) {
    console.warn('Rapportarket blev ikke opdateret', e);
  } finally {
    running = false;
  }
}

/** Keeps last month's tab up to date while the app is open (checks every hour). */
export function useReportSheetAuto() {
  const mode = useConnection((s) => s.mode);
  const on = useAccount((s) => !!s.workspace?.reportsheet?.connected && !!s.workspace.reportsheet.auto);
  useEffect(() => {
    if (mode !== 'live' || !on) return;
    const run = () => void runReportAuto();
    const first = setTimeout(run, 60_000);
    const t = setInterval(run, CHECK_MS);
    return () => {
      clearTimeout(first);
      clearInterval(t);
    };
  }, [mode, on]);
}
