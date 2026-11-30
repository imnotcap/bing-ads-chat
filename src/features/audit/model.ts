/**
 * What the audit page and its sidebar show: every Microsoft Advertising campaign with its
 * audit (from the workspace), the Google Ads campaign it is matched with – or the one
 * suggested – and its progress.
 */
import { useMemo } from 'react';
import { useCampaigns, type CampaignRow } from '@/hooks/useAdsData';
import { today } from '@/lib/format';
import { useAccount } from '@/stores/account';
import { auditRange, useAuditUi, useAudits, useGoogleCampaigns, type AuditSort, type GoogleCampaign } from './data';
import { suggestMatch, type Suggestion } from './match';
import { progressOf, type CampaignAudit, type Progress } from './steps';

export interface AuditRow {
  bing: CampaignRow;
  audit: CampaignAudit | undefined;
  /** The confirmed Google counterpart (null: confirmed that there is none). */
  google: GoogleCampaign | null;
  /** A suggested counterpart, while the match is not decided. */
  suggestion: (Suggestion & { campaign: GoogleCampaign }) | null;
  progress: Progress;
  finished: boolean;
}

const isActive = (status: string) => status === 'Active';

/** The most finished first: finished campaigns, then by share of steps done; ties keep their order (spend). */
export function byProgress(rows: AuditRow[]): AuditRow[] {
  const share = (r: AuditRow) => (r.progress.total ? r.progress.done / r.progress.total : 0);
  return [...rows].sort((a, b) => Number(b.finished) - Number(a.finished) || share(b) - share(a));
}

/** The Google campaign a row is held up against: the confirmed counterpart, else the suggested one. */
export const googleOf = (r: AuditRow): GoogleCampaign | null => r.google ?? r.suggestion?.campaign ?? null;

const googleRevenue = (r: AuditRow) => googleOf(r)?.metrics.revenue ?? 0;
const googleRoas = (r: AuditRow) => {
  const m = googleOf(r)?.metrics;
  return m && m.spend > 0 && m.revenue > 0 ? m.revenue / m.spend : null;
};

/**
 * The audit list in the chosen order (the incoming order – Microsoft spend – breaks ties):
 * - googleRevenue: the Google counterpart's conversion value, largest first;
 * - googleRoas: Google ROAS, best first – only campaigns with revenue, the rest after (a ROAS
 *   on one sale says little);
 * - priority: what to take first – active and not finished, by Google revenue; then active
 *   without a Google counterpart; then finished; paused last.
 */
export function sortRows(rows: AuditRow[], sort: AuditSort): AuditRow[] {
  if (sort === 'progress') return byProgress(rows);
  if (sort === 'googleRevenue') return [...rows].sort((a, b) => googleRevenue(b) - googleRevenue(a));
  if (sort === 'googleRoas') return [...rows].sort((a, b) => Number(googleRoas(b) !== null) - Number(googleRoas(a) !== null) || (googleRoas(b) ?? 0) - (googleRoas(a) ?? 0) || googleRevenue(b) - googleRevenue(a));
  if (sort === 'priority') {
    const rank = (r: AuditRow) => (!isActive(r.bing.status) ? 3 : r.finished ? 2 : googleRevenue(r) > 0 ? 0 : 1);
    return [...rows].sort((a, b) => rank(a) - rank(b) || googleRevenue(b) - googleRevenue(a));
  }
  return rows;
}

export type AuditGroup = 'started' | 'todo' | 'finished' | 'paused';

/**
 * The sidebar's groups: running campaigns by how far the audit is (I gang, Ikke startet,
 * Færdige), and the paused ones on their own – whatever their progress.
 */
export function groupOf(row: AuditRow): AuditGroup {
  if (!isActive(row.bing.status)) return 'paused';
  if (row.finished) return 'finished';
  return row.progress.done > 0 ? 'started' : 'todo';
}

export function useAuditModel() {
  const period = useAuditUi((s) => s.period);
  const range = auditRange(period, today());
  const googleConnected = useAccount((s) => !!s.workspace?.google?.connected);
  const bing = useCampaigns(range);
  const google = useGoogleCampaigns(range, googleConnected);
  const audits = useAudits();

  // Matching names against every Google campaign is the costly part – it does not depend on
  // the checklist, so ticking a step must not redo it.
  const suggestions = useMemo(() => {
    const googleList = google.data?.campaigns ?? [];
    return new Map((bing.data ?? []).map((c) => [c.id, suggestMatch(c, googleList)]));
  }, [bing.data, google.data]);

  const rows = useMemo((): AuditRow[] => {
    const googleList = google.data?.campaigns ?? [];
    const googleById = new Map(googleList.map((g) => [g.id, g]));
    return (bing.data ?? [])
      .filter((c) => c.status !== 'Deleted')
      .map((c) => {
        const audit = audits.data?.get(c.id);
        const decided = audit?.googleId !== undefined;
        const s = decided ? null : (suggestions.get(c.id) ?? null);
        const progress = progressOf(audit, c.type);
        return {
          bing: c,
          audit,
          google: audit?.googleId ? (googleById.get(audit.googleId) ?? null) : null,
          suggestion: s ? { ...s, campaign: googleById.get(s.googleId)! } : null,
          progress,
          finished: progress.total > 0 && progress.done === progress.total,
        };
      })
      // Running campaigns first, then by spend.
      .sort((a, b) => Number(isActive(b.bing.status)) - Number(isActive(a.bing.status)) || (b.bing.metrics?.spend ?? 0) - (a.bing.metrics?.spend ?? 0));
  }, [bing.data, google.data, audits.data, suggestions]);

  const totals = useMemo(() => {
    let done = 0;
    let total = 0;
    for (const r of rows) {
      done += r.progress.done;
      total += r.progress.total;
    }
    return { finished: rows.filter((r) => r.finished).length, campaigns: rows.length, done, total };
  }, [rows]);

  return { range, rows, totals, bing, google, audits, googleConnected };
}
