/**
 * Negative søgeord – one run over the account: every search term of the active Search,
 * Shopping and Performance Max campaigns in one report, the rules in engine.ts, and only
 * then – for the campaigns that have candidates – their keywords and negatives (to never
 * propose a negative that blocks your own keywords, or one that is already there).
 *
 * Adding: one call per campaign or ad group, each logged in Aktivitet with "Fortryd".
 */
import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import type { AdsBackend, Campaign, MutationResult, NegativeKeyword, ReportRow } from '@/bing/types';
import { addDays, type DateRange } from '@/lib/format';
import { errorMessage } from '@/lib/utils';
import { useActivity, type ChangeLine } from '@/stores/activity';
import { findNegatives, norm, type Candidate, type Context, type Rule, type RunResult, type TermInput } from './engine';

/** Campaign kinds with search terms. */
const WITH_TERMS = new Set(['Search', 'Shopping', 'PerformanceMax', 'DynamicSearchAds']);

export interface RunOptions {
  days: number;
  /** Leave out the newest days: their conversions may not have come in yet. */
  skipRecent: number;
  protect: string[];
  /** Shown after amounts in the reasons. */
  currency?: string;
  /** Only these campaigns (default: every active one with search terms). */
  campaignIds?: string[];
  /** Gets the raw report (the assistant keeps it so its proposals show clicks and spend). */
  onReport?: (rows: ReportRow[]) => void;
}

export function runRange(today: string, days: number, skipRecent: number): DateRange {
  const to = addDays(today, -1 - Math.max(0, skipRecent));
  return { from: addDays(to, -(days - 1)), to };
}

/** Runs `fn` over `items`, at most `limit` at a time. */
async function pool<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) {
        const i = next++;
        out[i] = await fn(items[i]!);
      }
    }),
  );
  return out;
}

export interface NegativesRun extends RunResult {
  at: number;
  accountId: string;
  range: DateRange;
  /** What could not be read (shown, never hidden). */
  warnings: string[];
}

export async function runNegatives(
  backend: AdsBackend,
  accountId: string,
  today: string,
  opts: RunOptions,
  progress: (text: string) => void = () => {},
): Promise<NegativesRun> {
  const range = runRange(today, opts.days, opts.skipRecent);
  progress('Henter kampagner …');
  const all: Campaign[] = await (backend.listCampaignsCached ? backend.listCampaignsCached(accountId) : backend.listCampaigns(accountId));
  const campaigns = all.filter((c) => c.status === 'Active' && WITH_TERMS.has(c.type) && (!opts.campaignIds || opts.campaignIds.includes(c.id)));
  if (!campaigns.length) throw new Error('Ingen aktive søge-, Shopping- eller PMax-kampagner.');

  progress(`Henter alle søgetermer for ${campaigns.length} kampagner …`);
  const report = await backend.runReport(accountId, { kind: 'searchterm', range, aggregation: 'Summary', campaignIds: campaigns.map((c) => c.id) });
  opts.onReport?.(report);
  const rows: TermInput[] = report
    .filter((r) => r.searchTerm && r.campaignId)
    .map((r) => ({
      campaignId: r.campaignId!,
      campaignName: r.campaignName ?? '',
      adGroupId: r.adGroupId ?? '',
      adGroupName: r.adGroupName ?? '',
      term: r.searchTerm!,
      impressions: r.impressions ?? 0,
      clicks: r.clicks ?? 0,
      spend: r.spend ?? 0,
      conversions: r.conversions ?? 0,
      revenue: r.revenue ?? 0,
    }));
  const base = { campaigns: campaigns.map((c) => ({ id: c.id, name: c.name, type: c.type })) };
  const settings = { protect: opts.protect, ...(opts.currency ? { currency: opts.currency } : {}) };

  // First without keywords and negatives: only candidates can drop out once they are read.
  const rough = findNegatives(rows, { ...base, keywords: new Map(), campaignNegatives: new Map(), adGroupNegatives: new Map() }, settings);
  const involved = [...new Set(rough.candidates.map((c) => c.campaignId))];
  const ctx: Context = { ...base, keywords: new Map(), campaignNegatives: new Map(), adGroupNegatives: new Map() };
  const warnings: string[] = [];
  let done = 0;
  await pool(involved, 4, async (campaignId) => {
    const name = campaigns.find((c) => c.id === campaignId)?.name ?? campaignId;
    try {
      const groupsInTerms = [...new Set(rows.filter((r) => r.campaignId === campaignId && r.adGroupId).map((r) => r.adGroupId))];
      const type = campaigns.find((c) => c.id === campaignId)?.type;
      // Performance Max has asset groups, not ad groups; Shopping has product groups, not keywords.
      const [groups, own, lists] = await Promise.all([
        type === 'PerformanceMax' ? Promise.resolve([]) : backend.listAdGroups(accountId, campaignId),
        backend.listNegativeKeywords(accountId, 'Campaign', campaignId, campaignId),
        backend.listNegativeKeywordLists ? backend.listNegativeKeywordLists(accountId, campaignId).catch(() => []) : Promise.resolve([]),
      ]);
      ctx.campaignNegatives.set(campaignId, [...own, ...lists.flatMap((l) => l.keywords)].map(rule));
      const active = type === 'Search' || type === 'DynamicSearchAds' ? groups.filter((g) => g.status === 'Active') : [];
      const kws = await pool(active, 4, (g) => backend.listKeywords(accountId, g.id).then((list) => list.filter((k) => k.status === 'Active').map((k) => ({ adGroupId: g.id, text: k.text }))));
      ctx.keywords.set(campaignId, kws.flat());
      if (type !== 'PerformanceMax') await pool(groupsInTerms, 4, async (g) => ctx.adGroupNegatives.set(g, (await backend.listNegativeKeywords(accountId, 'AdGroup', g, campaignId).catch(() => [])).map(rule)));
    } catch (e) {
      // Without them the campaign cannot be checked for conflicts – its candidates are left out.
      warnings.push(`${name}: søgeord og negative kunne ikke læses (${errorMessage(e)}) – kampagnen er sprunget over.`);
      ctx.campaigns = ctx.campaigns.filter((c) => c.id !== campaignId);
    }
    progress(`Tjekker søgeord og eksisterende negative … ${++done}/${involved.length}`);
  });

  const result = findNegatives(rows, ctx, settings);
  return { ...result, at: Date.now(), accountId, range, warnings };
}

const rule = (n: NegativeKeyword): Rule => ({ text: n.text, matchType: n.matchType });

/* ---------------------------------- adding ---------------------------------- */

const MATCH_WORD = { Exact: 'Eksakt', Phrase: 'Sætning' } as const;
const CHUNK = 500;

export interface AddOutcome {
  added: number;
  skipped: number;
  failed: string[];
  /** Candidates that are not there afterwards (kept in the list to try again). */
  failedIds: string[];
}

/** Adds the picked negatives: one call per campaign or ad group (500 at a time), each logged with "Fortryd". */
export async function addNegatives(backend: AdsBackend, accountId: string, mode: 'demo' | 'live', picked: Candidate[]): Promise<AddOutcome> {
  const targets = new Map<string, Candidate[]>();
  for (const c of picked) {
    const k = c.adGroupId ? `AdGroup|${c.adGroupId}|${c.campaignId}` : `Campaign|${c.campaignId}|${c.campaignId}`;
    targets.set(k, [...(targets.get(k) ?? []), c]);
  }
  const out: AddOutcome = { added: 0, skipped: 0, failed: [], failedIds: [] };
  for (const [k, list] of targets) {
    const [type, entityId, campaignId] = k.split('|') as ['Campaign' | 'AdGroup', string, string];
    const first = list[0]!;
    const where = type === 'AdGroup' ? `${first.campaignName} › ${first.adGroupName}` : first.campaignName;
    try {
      // Read again just before: someone may have added some since the run.
      const have = new Set((await backend.listNegativeKeywords(accountId, type, entityId, campaignId)).map((n) => `${norm(n.text)}|${n.matchType}`));
      const seen = new Set<string>();
      const send = list.filter((c) => {
        const key = `${norm(c.text)}|${c.matchType}`;
        if (have.has(key) || seen.has(key)) return false;
        seen.add(key);
        return true;
      });
      out.skipped += list.length - send.length;
      for (let i = 0; i < send.length; i += CHUNK) {
        const part = send.slice(i, i + CHUNK);
        let res: MutationResult = {};
        let thrown: unknown = null;
        try {
          res = await backend.addNegativeKeywords(accountId, type, entityId, part.map((c) => ({ text: c.text, matchType: c.matchType })));
        } catch (e) {
          thrown = e;
        }
        // What is really there afterwards decides what counts as added (Microsoft does not always say which item failed).
        const after = new Set((await backend.listNegativeKeywords(accountId, type, entityId, campaignId).catch(() => [])).map((n) => `${norm(n.text)}|${n.matchType}`));
        const ok = part.filter((c) => after.has(`${norm(c.text)}|${c.matchType}`));
        const bad = part.filter((c) => !after.has(`${norm(c.text)}|${c.matchType}`));
        const why = new Map((res.failed ?? []).filter((f) => f.index !== null).map((f) => [part[f.index!]?.id, f.message]));
        const general = thrown ? errorMessage(thrown) : (res.failed ?? []).find((f) => f.index === null)?.message ?? res.partialErrors?.[0] ?? 'Microsoft tilføjede det ikke';
        out.failedIds.push(...bad.map((c) => c.id));
        for (const c of bad) out.failed.push(`${where}: "${c.text}" – ${why.get(c.id) ?? general}`);
        out.added += ok.length;
        if (bad.length) {
          useActivity.getState().add({
            source: 'user',
            mode,
            accountId,
            tool: 'add_negative_keywords',
            summary: `${bad.length} negative søgeord på ${where} blev ikke tilføjet (Negative søgeord-kørsel)`,
            changes: bad.map((c) => ({ entity: 'Negativt søgeord', entityId, field: `Negativt søgeord · ${MATCH_WORD[c.matchType]} · ${where}`, after: c.text })),
            status: 'failed',
            error: why.get(bad[0]!.id) ?? general,
            campaignIds: [campaignId],
          });
        }
        if (!ok.length) continue;
        const changes: ChangeLine[] = ok.map((c) => ({ entity: 'Negativt søgeord', entityId, field: `Negativt søgeord · ${MATCH_WORD[c.matchType]} · ${where}`, after: c.text }));
        useActivity.getState().add({
          source: 'user',
          mode,
          accountId,
          tool: 'add_negative_keywords',
          summary: `${ok.length} negative søgeord på ${where} (Negative søgeord-kørsel)`,
          changes,
          status: 'success',
          campaignIds: [campaignId],
          undo: {
            tool: 'remove_negative_keywords',
            input: { campaignId, ...(type === 'AdGroup' ? { adGroupId: entityId } : {}), keywords: ok.map((c) => ({ text: c.text, matchType: c.matchType })), reason: 'Fortryd' },
          },
        });
      }
    } catch (e) {
      out.failed.push(`${where}: ${errorMessage(e)}`);
      out.failedIds.push(...list.map((c) => c.id));
      useActivity.getState().add({
        source: 'user',
        mode,
        accountId,
        tool: 'add_negative_keywords',
        summary: `Negative søgeord på ${where} (Negative søgeord-kørsel)`,
        changes: list.map((c) => ({ entity: 'Negativt søgeord', entityId, field: `Negativt søgeord · ${MATCH_WORD[c.matchType]} · ${where}`, after: c.text })),
        status: 'failed',
        error: errorMessage(e),
        campaignIds: [campaignId],
      });
    }
  }
  return out;
}

/* ---------------------------------- state ---------------------------------- */

interface NegativesState {
  /** Brand and product words never to make negative (this PC). */
  protect: string[];
  days: number;
  skipRecent: number;
  /** The last run, while the app is open (also the assistant's, so the page shows it). */
  run: NegativesRun | null;
  picked: string[];
  setProtect: (w: string[]) => void;
  setDays: (d: number) => void;
  setSkipRecent: (d: number) => void;
  setRun: (r: NegativesRun | null) => void;
  setPicked: (ids: string[]) => void;
}

export const useNegatives = create<NegativesState>()(
  persist(
    (set) => ({
      protect: [],
      days: 90,
      skipRecent: 7,
      run: null,
      picked: [],
      setProtect: (protect) => set({ protect }),
      setDays: (days) => set({ days }),
      setSkipRecent: (skipRecent) => set({ skipRecent }),
      setRun: (run) => set({ run, picked: run ? run.candidates.filter((c) => c.picked).map((c) => c.id) : [] }),
      setPicked: (picked) => set({ picked }),
    }),
    { name: 'bac.negatives', version: 1, partialize: ({ protect, days, skipRecent }) => ({ protect, days, skipRecent }) },
  ),
);
