/**
 * The audit's data: the checklist from the workspace (shared by the team) and Google's
 * campaigns – read only, fetched by the workspace and kept there for a day.
 */
import { useQuery } from '@tanstack/react-query';
import { create } from 'zustand';
import { api } from '@/workspace/api';
import { queryClient } from '@/lib/queryClient';
import { addDays, type DateRange } from '@/lib/format';
import { getBackend } from '@/bing/backend';
import { useAccount } from '@/stores/account';
import { useConnection } from '@/stores/connection';
import { bingAds, bingNegatives, bingProducts, bingSearchTerms, bingShownItems, bingStructure } from './bingDetail';
import { bingBaseline, bingCampaignSetup, bingPlacements } from './bingBaseline';
import type { PlatformBaseline } from './baseline';
import type { DetailData, DetailPart } from './detail';
import { applyOp, type AuditOp } from './ops';
import type { CampaignAudit } from './steps';

/* --------------------------------- checklist --------------------------------- */

const AUDIT_KEY = ['audit'] as const;

export function useAudits() {
  return useQuery({
    queryKey: AUDIT_KEY,
    queryFn: async () => new Map((await api<{ audits: CampaignAudit[] }>('/workspace/audit')).audits.map((a) => [a.bingId, a])),
    // Someone else may have ticked steps since – the checklist is cheap to fetch.
    staleTime: 30_000,
    refetchOnMount: true,
    refetchOnWindowFocus: true,
  });
}

/** The same steps marked the same way, the same match and the same note text. */
function sameMarks(a: CampaignAudit, b: CampaignAudit): boolean {
  const marks = (x: CampaignAudit) => JSON.stringify(Object.entries(x.steps).map(([k, m]) => [k, m?.status]).sort());
  const caveats = (x: CampaignAudit) => JSON.stringify((x.caveats ?? []).map((c) => [c.id, c.text]));
  return a.googleId === b.googleId && (a.note?.text ?? '') === (b.note?.text ?? '') && marks(a) === marks(b) && caveats(a) === caveats(b);
}

/** Applies a change at once, then stores it; on a failure the checklist is fetched again. */
export async function changeAudit(op: AuditOp) {
  const by = useAccount.getState().user?.name ?? '';
  await queryClient.cancelQueries({ queryKey: AUDIT_KEY });
  queryClient.setQueryData<Map<string, CampaignAudit>>(AUDIT_KEY, (old) => {
    const next = new Map(old);
    next.set(op.bingId, applyOp(old?.get(op.bingId), op, by, Date.now()));
    return next;
  });
  try {
    const { audit } = await api<{ audit: CampaignAudit }>('/workspace/audit', { method: 'POST', body: JSON.stringify(op) });
    // The workspace's copy only differs in the time stamp and who – if it shows the same, don't redraw the page for it.
    const shown = queryClient.getQueryData<Map<string, CampaignAudit>>(AUDIT_KEY)?.get(audit.bingId);
    if (!shown || !sameMarks(shown, audit)) queryClient.setQueryData<Map<string, CampaignAudit>>(AUDIT_KEY, (old) => new Map(old).set(audit.bingId, audit));
  } catch (e) {
    void queryClient.invalidateQueries({ queryKey: AUDIT_KEY });
    throw e;
  }
}

/* ---------------------------------- Google ---------------------------------- */

export interface GoogleMetrics {
  impressions: number;
  clicks: number;
  spend: number;
  conversions: number;
  revenue: number;
}

export interface GoogleCampaign {
  id: string;
  name: string;
  status: string;
  channel: string;
  dailyBudget: number | null;
  sharedBudget: boolean;
  bidStrategy: string;
  portfolio: boolean;
  targetRoas: number | null;
  targetCpa: number | null;
  metrics: GoogleMetrics;
}

export interface GoogleCampaigns {
  fetchedAt: number;
  account: { customerId: string; name: string; currency: string; timeZone: string };
  campaigns: GoogleCampaign[];
  /** Set when Google did not answer and this is the last stored copy. */
  error?: string;
}

const googleKey = (range: DateRange) => ['google-campaigns', range.from, range.to] as const;

export function useGoogleCampaigns(range: DateRange, enabled: boolean) {
  return useQuery({
    queryKey: googleKey(range),
    enabled,
    queryFn: () => api<GoogleCampaigns>(`/workspace/google/campaigns?from=${range.from}&to=${range.to}`),
    retry: false,
  });
}

/** Opdatér: reads Google again (the workspace allows it once every 10 minutes). */
export async function refreshGoogle(range: DateRange) {
  const fresh = await api<GoogleCampaigns>(`/workspace/google/campaigns?from=${range.from}&to=${range.to}&refresh=1`);
  queryClient.setQueryData(googleKey(range), fresh);
}

/* ------------------------------- one campaign's insides ------------------------------- */

const dated = (part: DetailPart) => part === 'structure' || part === 'searchterms';

const googleDetailKey = (googleId: string, part: DetailPart, range: DateRange, pmax: boolean) =>
  ['google-detail', googleId, part, pmax, ...(dated(part) ? [range.from, range.to] : [])] as const;

/** One part of a Google campaign (read only; the workspace keeps it for a day). */
export function useGoogleDetail<P extends DetailPart>(googleId: string | null | undefined, part: P, range: DateRange, pmax: boolean, enabled: boolean) {
  return useQuery({
    queryKey: googleDetailKey(googleId ?? '', part, range, pmax),
    enabled: enabled && !!googleId,
    retry: false,
    queryFn: () =>
      api<{ fetchedAt: number; data: DetailData[P]; error?: string }>(
        `/workspace/google/campaign?id=${googleId}&part=${part}&from=${range.from}&to=${range.to}${pmax ? '&pmax=1' : ''}`,
      ),
  });
}

/** One part of the Microsoft campaign, read with the app's own connection. */
export function useBingDetail<P extends DetailPart>(campaignId: string, part: P, range: DateRange, pmax: boolean, enabled: boolean) {
  const accountId = useConnection((s) => s.accountId);
  const mode = useConnection((s) => s.mode);
  return useQuery({
    queryKey: ['bing-detail', mode, accountId, campaignId, part, pmax, ...(dated(part) ? [range.from, range.to] : [])],
    enabled: enabled && !!accountId,
    retry: false,
    queryFn: async (): Promise<DetailData[P]> => {
      const id = accountId!;
      const load: { [K in DetailPart]: () => Promise<DetailData[K]> } = {
        structure: () => bingStructure(id, campaignId),
        negatives: () => bingNegatives(id, campaignId),
        products: () => bingProducts(id, campaignId, pmax),
        searchterms: () => bingSearchTerms(id, campaignId, range),
        ads: () => bingAds(id, campaignId),
      };
      return load[part]();
    },
  });
}

/** The products the Microsoft campaign showed over the last 90 days (one report; kept an hour). */
export function useBingShown(campaignId: string, enabled: boolean) {
  const accountId = useConnection((s) => s.accountId);
  const mode = useConnection((s) => s.mode);
  return useQuery({
    queryKey: ['bing-shown', mode, accountId, campaignId],
    enabled: enabled && !!accountId,
    retry: false,
    staleTime: 3_600_000,
    queryFn: () => bingShownItems(accountId!, campaignId),
  });
}

/** The Microsoft campaign's ad groups – also those without product groups or keywords. */
export function useBingAdGroups(campaignId: string, enabled: boolean) {
  const accountId = useConnection((s) => s.accountId);
  const mode = useConnection((s) => s.mode);
  return useQuery({
    queryKey: ['bing-adgroups', mode, accountId, campaignId],
    enabled: enabled && !!accountId,
    retry: false,
    staleTime: 300_000,
    queryFn: async () => (await (await getBackend()).listAdGroups(accountId!, campaignId)).filter((g) => g.status !== 'Deleted'),
  });
}

/** Opdatér for one campaign: both sides read again (Google at most every 10 minutes). */
export async function refreshDetail(googleId: string | null | undefined, campaignId: string, part: DetailPart, range: DateRange, pmax: boolean) {
  await Promise.all([
    googleId
      ? api<unknown>(`/workspace/google/campaign?id=${googleId}&part=${part}&from=${range.from}&to=${range.to}${pmax ? '&pmax=1' : ''}&refresh=1`).then((fresh) =>
          queryClient.setQueryData(googleDetailKey(googleId, part, range, pmax), fresh),
        )
      : null,
    queryClient.invalidateQueries({ queryKey: ['bing-detail'], predicate: (q) => q.queryKey.includes(campaignId) && q.queryKey.includes(part) }),
  ]);
}

/* ---------------------------------- baseline ---------------------------------- */

const googleBaselineKey = (range: DateRange) => ['google-baseline', range.from, range.to] as const;

/** Google's side of the baseline for the period (read only; the workspace keeps it for a day). */
export function useGoogleBaseline(range: DateRange, enabled: boolean) {
  return useQuery({
    queryKey: googleBaselineKey(range),
    enabled,
    retry: false,
    queryFn: () => api<{ fetchedAt: number; data: PlatformBaseline; error?: string }>(`/workspace/google/baseline?from=${range.from}&to=${range.to}`),
  });
}

/** Microsoft's side: a handful of reports for the whole account (kept 30 minutes). */
export function useBingBaseline(range: DateRange, enabled = true) {
  const accountId = useConnection((s) => s.accountId);
  const mode = useConnection((s) => s.mode);
  return useQuery({
    queryKey: ['bing-baseline', mode, accountId, range.from, range.to],
    enabled: enabled && !!accountId,
    retry: false,
    staleTime: 1_800_000,
    queryFn: () => bingBaseline(accountId!, range),
  });
}

/** Microsoft's publishers (partner and audience placements) for the period. */
export function useBingPlacements(range: DateRange, enabled = true) {
  const accountId = useConnection((s) => s.accountId);
  const mode = useConnection((s) => s.mode);
  return useQuery({
    queryKey: ['bing-placements', mode, accountId, range.from, range.to],
    enabled: enabled && !!accountId,
    retry: false,
    staleTime: 1_800_000,
    queryFn: () => bingPlacements(accountId!, range),
  });
}

/** One Microsoft campaign's network setting, ad schedule and device adjustments. */
export function useBingCampaignSetup(campaignId: string, enabled = true) {
  const accountId = useConnection((s) => s.accountId);
  const mode = useConnection((s) => s.mode);
  return useQuery({
    queryKey: ['bing-campaign-setup', mode, accountId, campaignId],
    enabled: enabled && !!accountId,
    retry: false,
    staleTime: 300_000,
    queryFn: () => bingCampaignSetup(accountId!, campaignId),
  });
}

/** Opdatér for the baseline: both sides read again (Google at most every 10 minutes). */
export async function refreshBaseline(range: DateRange, google: boolean) {
  await Promise.all([
    google ? api<unknown>(`/workspace/google/baseline?from=${range.from}&to=${range.to}&refresh=1`).then((fresh) => queryClient.setQueryData(googleBaselineKey(range), fresh)) : null,
    queryClient.invalidateQueries({ queryKey: ['bing-baseline'] }),
    queryClient.invalidateQueries({ queryKey: ['bing-placements'] }),
    queryClient.invalidateQueries({ queryKey: ['bing-campaign-setup'] }),
  ]);
}

/* ---------------------------------- period ---------------------------------- */

export type AuditPeriod = '30' | '90' | 'year';

export const PERIOD_LABELS: Record<AuditPeriod, string> = { '30': 'Seneste 30 dage', '90': 'Seneste 90 dage', year: 'År til dato' };

/** Complete days only (up to yesterday), the same on both sides. */
export function auditRange(period: AuditPeriod, today: string): DateRange {
  const to = addDays(today, -1);
  if (period === 'year') {
    const jan1 = `${today.slice(0, 4)}-01-01`;
    return { from: jan1 > to ? to : jan1, to };
  }
  return { from: addDays(today, -Number(period)), to };
}

/* ---------------------------------- page state ---------------------------------- */

export type CompareTab = 'products' | 'negatives' | 'keywords' | 'searchterms' | 'ads';

/** "Alle kampagner": running campaigns by spend (as in the sidebar), or the most finished first. */
/**
 * How the audit's campaigns are ordered: Microsoft spend, progress, the Google counterpart's
 * revenue or ROAS, or priority (active, not finished, biggest Google revenue first).
 */
export type AuditSort = 'spend' | 'progress' | 'googleRevenue' | 'googleRoas' | 'priority';

export const useAuditUi = create<{
  selected: string | null;
  period: AuditPeriod;
  /** The comparison open on the campaign page. */
  tab: CompareTab | null;
  /** How "Alle kampagner" is ordered. */
  sort: AuditSort;
  /** The baseline (comparison basis) folded out – it reads a handful of reports, so only when asked. */
  baselineOpen: boolean;
  setBaselineOpen: (v: boolean) => void;
  select: (id: string | null) => void;
  setSort: (s: AuditSort) => void;
  setPeriod: (p: AuditPeriod) => void;
  setTab: (t: CompareTab | null) => void;
}>((set) => ({
  selected: null,
  period: '30',
  tab: null,
  // What to take first: active, not finished, biggest Google revenue.
  sort: 'priority',
  baselineOpen: false,
  setBaselineOpen: (baselineOpen) => set({ baselineOpen }),
  select: (selected) => set({ selected }),
  setSort: (sort) => set({ sort }),
  setPeriod: (period) => set({ period }),
  setTab: (tab) => set({ tab }),
}));
