/**
 * Tools that change the account. Each returns a ChangePlan (evaluated by the
 * spending guardrails and shown on the approval card) plus an execute function.
 *
 * Every tool follows the same three steps:
 *  1. plan    – check that the change can actually work in Microsoft Advertising
 *               (bid strategy, campaign type, shared budget, duplicates …) and refuse it
 *               with an explanation when it cannot, instead of sending something the API
 *               silently ignores;
 *  2. execute – send it and map Microsoft's per-item errors back to the items;
 *  3. verify  – read the entities back and only report what Microsoft now shows.
 */
import { z } from 'zod';
import { issueLines, reviewAd } from '../adCopy';
import { adReviewContext, evidenceSchema } from './adReview';
import { blockedBy } from './searchTerms';
import { presetRange, today } from '@/lib/format';
import { activeDailyBudget } from '@/bing/spend';
import { findOperation, isReadOperation, missingRequired, searchOperations, type MsOperation } from '@/bing/msOperations';
import type { AdGroup, Campaign, NewAdGroup, ItemError, Keyword, MsService, NegativeKeyword, PinPosition, ProductTreeNode } from '@/bing/types';
import { applyTargeting, joinVerified, planTargeting, readTargets, standardFor } from './targeting';
import { useActivity, type ChangeLine } from '@/stores/activity';
import type { ChangePlan } from '../guardrails';
import { researchKeywords } from './research';
import { rawCallLabel } from '../userErrors';
import {
  bidLabel,
  bidsIgnoredReason,
  bidStrategyProblem,
  campaignBlocker,
  CONVERSION_BASED,
  editorialNote,
  failedIndexes,
  accountConversions30,
  last30,
  near,
  readBack,
  report,
  servingBlockers,
  strategyDataCheck,
  verify,
  type LineCheck,
  attempt,
} from './checks';
import { defineWrite, expiredReason, getAdGroup, getAdGroups, getLiveAdGroup, getCampaign, getCampaigns, getKeywords, getReport, statusLabel, type ToolContext } from './context';

export { bidLabel } from './checks';

const reason = z.string().describe('Short explanation (Danish) of why this change is made – shown to the user on the approval card.');
const onOff = z.enum(['Active', 'Paused']);
const acknowledge = z
  .boolean()
  .optional()
  .describe(
    'Set to true ONLY when the user has explicitly confirmed, after you explained the risk, that they want a conversion-based bid strategy although the campaign has too little conversion data. Never set it on your own.',
  );

const bidStrategySchema = z.object({
  type: z
    .enum(['EnhancedCpc', 'ManualCpc', 'MaxClicks', 'MaxConversions', 'TargetCpa', 'MaxConversionValue', 'TargetRoas'])
    .describe('For a target use MaxConversions + targetCpa or MaxConversionValue + targetRoas. TargetCpa/TargetRoas only to adjust a campaign that already uses them. ManualCpc only for Audience campaigns.'),
  targetCpa: z.number().positive().optional().describe('Target CPA in account currency (MaxConversions or TargetCpa).'),
  targetRoas: z.number().positive().optional().describe('Required for TargetRoas, optional for MaxConversionValue (e.g. 4 = 400 %).'),
  maxCpc: z.number().positive().optional().describe('Bid cap – only to change a cap the campaign already has (or on a portfolio strategy): Microsoft refuses a NEW Max CPC on MaxClicks, MaxConversions, MaxConversionValue, TargetCpa and TargetRoas (error 611274).'),
});

/** YYYY-MM-DD → 16-11-2026 (the team's format). */
const dkDate = (iso: string) => iso.split('-').reverse().map((x, i) => (i < 2 ? String(Number(x)) : x)).join('-');

const PRIORITY_LABEL = { low: 'Lav', medium: 'Mellem', high: 'Høj' } as const;
const PRIORITY_VALUE = { low: 0, medium: 1, high: 2 } as const;

const MATCH_LABELS: Record<string, string> = { Exact: 'eksakt', Phrase: 'udtryk', Broad: 'bred' };

/**
 * Characters that count against an ad text limit: Microsoft counts the final text, so
 * dynamic text such as {KeyWord:Kontorstole} counts as its default text.
 */
export function finalLength(text: string): number {
  return text
    .replace(/\{[^{}:]+:([^{}]*)\}/g, '$1')
    .replace(/\{[^{}]*\}/g, '')
    .trim().length;
}

const adText = (max: number, what: string) =>
  z
    .string()
    .trim()
    .min(1)
    .max(1000)
    .refine((t) => /[\p{L}\p{N}]/u.test(t), `${what} skal indeholde mindst ét ord`)
    .refine((t) => finalLength(t) <= max, `${what} må højst være ${max} tegn (dynamisk tekst tæller som sin standardtekst)`);

function isActive(status: string | undefined) {
  return status === 'Active';
}

/** Paused in any form (Microsoft keeps "budget + manual" as its own status). */
function isPausedState(status: string | undefined) {
  return status === 'Paused' || status === 'BudgetAndManualPaused';
}

function pct(before: number | null | undefined, after: number) {
  return before ? (after - before) / before : null;
}

/** Microsoft treats keywords that only differ in case, accents or punctuation as duplicates. */
export function normalizeKeyword(text: string): string {
  return text
    .toLowerCase()
    .normalize('NFKC')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Would this negative keyword stop the (positive) keyword's own search term from matching? */
export function negativeBlocks(neg: NegativeKeyword, keywordText: string): boolean {
  const n = normalizeKeyword(neg.text);
  const k = normalizeKeyword(keywordText);
  if (!n || !k) return false;
  if (neg.matchType === 'Exact') return n === k;
  return ` ${k} `.includes(` ${n} `);
}

const money = (v: number | null | undefined, cur: string) => (v == null ? '–' : `${v.toLocaleString('da-DK', { maximumFractionDigits: 2 })} ${cur}`);

function statusMatches(requested: 'Active' | 'Paused', actual: string | undefined) {
  return requested === 'Active' ? actual === 'Active' : isPausedState(actual);
}

/**
 * A bid strategy changed through the app within the last 14 days means the campaign is
 * most likely still learning – budget, target and strategy changes then reset it.
 */
function learningNote(ctx: ToolContext, c: Campaign): string | null {
  const since = Date.now() - 14 * 86_400_000;
  const hit = useActivity
    .getState()
    .entries.find((e) => e.accountId === ctx.accountId && e.status === 'success' && !e.undone && e.ts >= since && e.changes.some((l) => l.entityId === c.id && l.field.endsWith('budstrategi')));
  if (!hit) return null;
  return `"${c.name}" fik ny budstrategi ${new Date(hit.ts).toLocaleDateString('da-DK')} og er sandsynligvis stadig i læringsfase (~2 uger). Ændringer i budget, mål eller strategi nu forstyrrer læringen – vent hellere.`;
}

/** Fresh read of a list (the per-turn cache is cleared first). */
function fresh(ctx: ToolContext) {
  ctx.memo.clear();
  ctx.backend.campaignsChanged?.();
}

export const writeTools = [
  /* ------------------------------------------------------------------ campaigns */
  defineWrite({
    name: 'update_campaigns',
    kind: 'write',
    description: `Change one or more campaigns: status (Active/Paused), daily budget, name and/or bid strategy. Batch all campaign changes into one call.
The tool checks feasibility first and refuses changes Microsoft would ignore or reject: shared budgets, experiment campaigns, Manual CPC outside Audience campaigns (Microsoft silently turns it into Enhanced CPC), unsupported strategies for Performance Max, portfolio bid strategies, and conversion-based strategies without enough conversion data (<5 conversions/30 days). After sending, it reads the campaigns back and reports only what Microsoft confirms.`,
    schema: z.object({
      changes: z
        .array(
          z.object({
            campaignId: z.string(),
            status: onOff.optional(),
            dailyBudget: z.number().positive().optional().describe('New daily budget in account currency'),
            name: z.string().min(1).max(128).optional(),
            bidStrategy: bidStrategySchema.optional(),
          }),
        )
        .min(1),
      acknowledgeLowConversionData: acknowledge,
      reason,
    }),
    label: (i) => (i.changes.length === 1 ? 'Ændrer kampagne' : `Ændrer ${i.changes.length} kampagner`),
    async plan(input, ctx) {
      const campaigns = await getCampaigns(ctx);
      const lines: ChangeLine[] = [];
      const checks: LineCheck<Campaign[]>[] = [];
      const notes: string[] = [];
      const approvalReasons: string[] = [];
      const problems: string[] = [];
      let delta = 0;
      let increases = false;
      let maxInc: number | null = null;
      const newBudgets: number[] = [];
      const newBids: number[] = [];
      const undo = new Map<number, Record<string, unknown>>();
      const seen = new Set<string>();

      for (const [index, ch] of input.changes.entries()) {
        const c = campaigns.find((x) => x.id === String(ch.campaignId));
        if (!c) throw new Error(`Kampagne ${ch.campaignId} findes ikke på kontoen. Brug list_campaigns for at finde det rigtige id.`);
        if (seen.has(c.id)) throw new Error(`Kampagne ${c.id} står flere gange i samme kald – saml ændringerne for den i ét element.`);
        seen.add(c.id);
        const find = (list: Campaign[]) => list.find((x) => x.id === c.id);
        const inverse: Record<string, unknown> = { campaignId: c.id };
        const wasActive = isActive(c.status);
        const willBeActive = ch.status ? ch.status === 'Active' : wasActive;
        const before = c.dailyBudget ?? 0;
        const after = ch.dailyBudget ?? before;

        if (c.experimentId && (ch.status || ch.dailyBudget !== undefined)) {
          throw new Error(`"${c.name}" er en eksperimentkampagne – dens status og budget følger altid basiskampagnen og kan ikke ændres her.`);
        }

        if (ch.status && !statusMatches(ch.status, c.status)) {
          if (ch.status === 'Active' && c.status === 'Suspended') throw new Error(`"${c.name}" er suspenderet af Microsoft og kan ikke aktiveres herfra – kontakt Microsoft Advertising support.`);
          if (ch.status === 'Active' && (c.status === 'BudgetPaused' || c.status === 'BudgetAndManualPaused')) {
            notes.push(`"${c.name}" er stoppet af Microsoft, fordi budgettet er brugt. Den kører igen, når budgettet er fyldt op (næste dag/måned) eller hæves.`);
          }
          if (ch.status === 'Active') {
            const groups = await getAdGroups(ctx, c.id).catch(() => null);
            if (groups && !groups.some((g) => isActive(g.status))) notes.push(`"${c.name}" har ingen aktive annoncegrupper – den viser ingen annoncer, selvom den aktiveres.`);
          }
          const line: ChangeLine = { entity: 'Kampagne', entityId: c.id, field: `${c.name} · status`, before: statusLabel(c.status), after: statusLabel(ch.status) };
          lines.push(line);
          checks.push({ line, index, verify: (s) => (statusMatches(ch.status!, find(s)?.status) ? null : statusLabel(find(s)?.status ?? 'findes ikke')) });
          inverse.status = wasActive ? 'Active' : 'Paused';
          if (ch.status === 'Active') increases = true;
        }

        if (ch.dailyBudget !== undefined && !near(ch.dailyBudget, c.dailyBudget)) {
          if (c.sharedBudgetId) throw new Error(`"${c.name}" bruger et delt budget – dagsbudgettet kan ikke ændres for kampagnen alene (det skal ændres på det delte budget, via microsoft_ads_api 'Budgets').`);
          const line: ChangeLine = { entity: 'Kampagne', entityId: c.id, field: `${c.name} · dagsbudget`, before: c.dailyBudget, after: ch.dailyBudget };
          lines.push(line);
          checks.push({ line, index, verify: (s) => (near(find(s)?.dailyBudget, ch.dailyBudget) ? null : money(find(s)?.dailyBudget, ctx.currency)) });
          inverse.dailyBudget = c.dailyBudget ?? undefined;
          newBudgets.push(ch.dailyBudget);
          const inc = pct(c.dailyBudget, ch.dailyBudget);
          if (inc !== null && inc > 0) {
            increases = true;
            maxInc = Math.max(maxInc ?? 0, inc);
          }
        }

        if (ch.name && ch.name !== c.name) {
          if (campaigns.some((x) => x.id !== c.id && x.name.toLowerCase() === ch.name!.toLowerCase())) throw new Error(`Der findes allerede en kampagne med navnet "${ch.name}".`);
          const line: ChangeLine = { entity: 'Kampagne', entityId: c.id, field: 'Kampagnenavn', before: c.name, after: ch.name, edit: { path: ['changes', index, 'name'], maxLength: 128 } };
          lines.push(line);
          checks.push({ line, index, verify: (s) => (find(s)?.name === ch.name ? null : (find(s)?.name ?? 'findes ikke')) });
          inverse.name = c.name;
        }

        const b = ch.bidStrategy;
        const sameStrategy =
          b && b.type === c.bidStrategy.type && near(b.targetCpa ?? 0, c.bidStrategy.targetCpa ?? 0) && near(b.targetRoas ?? 0, c.bidStrategy.targetRoas ?? 0) && near(b.maxCpc ?? 0, c.bidStrategy.maxCpc ?? 0);
        if (b && !sameStrategy) {
          const problem = bidStrategyProblem(c, b);
          if (problem) throw new Error(problem);
          if (c.portfolioBidStrategyId) {
            throw new Error(`"${c.name}" bruger en porteføljebudstrategi (delt med andre kampagner, id ${c.portfolioBidStrategyId}). Den skal ændres på porteføljen, ikke på kampagnen alene.`);
          }
          if (CONVERSION_BASED.has(b.type) || b.targetCpa || b.targetRoas) {
            const check = strategyDataCheck(c, b, await last30(ctx, c.id), ctx.currency, await accountConversions30(ctx).catch(() => null));
            problems.push(...check.problems);
            notes.push(...check.warnings);
          }
          if (b.type !== c.bidStrategy.type) approvalReasons.push('Skift af budstrategi ændrer, hvordan Microsoft byder – tjek det, før det gemmes.');
          // Target steps: about ±15 % per change, one per conversion cycle (Microsoft).
          for (const [now, next, name] of [[c.bidStrategy.targetCpa, b.targetCpa, 'Mål-CPA'], [c.bidStrategy.targetRoas, b.targetRoas, 'Mål-ROAS']] as const) {
            if (b.type === c.bidStrategy.type && now && next && Math.abs(next / now - 1) > 0.15 + 1e-9)
              approvalReasons.push(`${name} flyttes ${Math.round(Math.abs(next / now - 1) * 100)} % (${now} → ${next}) – Microsoft anbefaler ca. ±15 % pr. ændring og én ændring pr. konverteringscyklus.`);
          }
          if (b.maxCpc && CONVERSION_BASED.has(b.type) && !c.bidStrategy.maxCpc)
            notes.push('Et maks. CPC-loft arbejder imod mål-CPA/-ROAS (Microsoft fraråder det), og det kan ikke sættes på nye kampagner uden portefølje siden 1. oktober 2026.');
          const line: ChangeLine = { entity: 'Kampagne', entityId: c.id, field: `${c.name} · budstrategi`, before: bidLabel(c.bidStrategy), after: bidLabel(b) };
          lines.push(line);
          checks.push({
            line,
            index,
            verify: (s) => {
              const now = find(s)?.bidStrategy;
              if (!now) return 'kampagnen findes ikke';
              const ok = now.type === b.type && (b.type !== 'TargetCpa' || near(now.targetCpa, b.targetCpa)) && (b.type !== 'TargetRoas' || near(now.targetRoas, b.targetRoas));
              return ok ? null : bidLabel(now);
            },
          });
          inverse.bidStrategy = c.bidStrategy;
          if (b.maxCpc) newBids.push(b.maxCpc);
          increases = true;
        }
        if (inverse.dailyBudget !== undefined || inverse.bidStrategy) {
          const learning = learningNote(ctx, c);
          if (learning) {
            notes.push(learning);
            approvalReasons.push('Kampagnen er sandsynligvis i læringsfase.');
          }
        }
        delta += (willBeActive ? after : 0) - (wasActive ? before : 0);
        if (Object.keys(inverse).length > 1) undo.set(index, inverse);
      }

      if (!lines.length) throw new Error('Ingen ændringer – værdierne er allerede som foreslået.');
      if (problems.length && !input.acknowledgeLowConversionData) {
        throw new Error(
          `Ikke sendt – budstrategien kan ikke forventes at virke: ${problems.join(' ')} Forklar det for brugeren og anbefal et alternativ (fx Forbedret CPC eller Maksimér klik, indtil der er nok konverteringer). Kun hvis brugeren udtrykkeligt vil fortsætte alligevel, må du kalde igen med acknowledgeLowConversionData: true.`,
        );
      }
      if (problems.length) {
        notes.push(...problems);
        approvalReasons.push('Kampagnen har for lidt konverteringsdata til den valgte budstrategi.');
      }

      const plan: ChangePlan = {
        kind: 'update',
        title: input.changes.length === 1 ? 'Ændring af kampagne' : `Ændring af ${input.changes.length} kampagner`,
        reason: input.reason,
        changes: lines,
        dailyBudgetDelta: delta,
        increasesSpend: increases || delta > 0,
        campaignIds: input.changes.map((c) => String(c.campaignId)),
        maxBudgetIncrease: maxInc,
        newDailyBudgets: newBudgets,
        newBids,
        notes: [...new Set(notes)],
        approvalReasons: [...new Set(approvalReasons)],
        undo: undo.size ? { tool: 'update_campaigns', input: { changes: [...undo.values()], reason: 'Fortryd tidligere ændring' } } : undefined,
      };
      return {
        plan,
        execute: async () => {
          const res = await attempt(() => ctx.backend.updateCampaigns(
            ctx.accountId,
            input.changes.map((c) => ({ ...c, campaignId: String(c.campaignId) })),
          ));
          fresh(ctx);
          const state = await readBack(() => ctx.backend.listCampaigns(ctx.accountId), checks, failedIndexes(res), res);
          const v = verify(checks, res, state);
          const applied = [...undo.entries()].filter(([i]) => v.appliedIndexes.has(i)).map(([, inv]) => inv);
          return report(v, {
            noun: ['ændring', 'ændringer'],
            warnings: plan.notes,
            undo: applied.length ? { tool: 'update_campaigns', input: { changes: applied, reason: 'Fortryd tidligere ændring' } } : undefined,
          });
        },
      };
    },
  }),

  defineWrite({
    name: 'create_campaign',
    kind: 'write',
    description:
      `Create a new Search or Shopping campaign (always with an ad language – Danish unless told otherwise). Shopping: uses the Microsoft Merchant Center store (storeId when the customer has more than one) and products sold in Denmark; bid strategy Enhanced CPC, Maximize clicks or Maximize conversion value (with targetRoas for a target ROAS); priority high/medium/low when several Shopping campaigns sell the same products. (Performance Max and Audience campaigns need asset/audience settings – use microsoft_ads_api for those.)
The team standard is set in the same card: mobile and tablet -90 %, the standard ad schedule and Denmark with its five regions.
A campaign shows no ads until it has ad groups: follow up with create_ad_group (Search: then add_keywords and create_responsive_search_ad). If the spending rules say new entities start paused, it is created paused. The tool reads the campaign back and reports what Microsoft actually saved.`,
    schema: z.object({
      name: z.string().min(1).max(128),
      type: z.enum(['Search', 'Shopping', 'Audience', 'PerformanceMax']).optional().describe('Search (default) or Shopping – the others are not supported by this tool.'),
      storeId: z.string().optional().describe('Shopping: the Merchant Center store id – only needed when the customer has more than one store.'),
      priority: z.enum(['low', 'medium', 'high']).optional().describe('Shopping: campaign priority when several Shopping campaigns sell the same products (default low; "høj prioritet" = high).'),
      dailyBudget: z.number().positive(),
      bidStrategy: bidStrategySchema,
      languages: z.array(z.string()).optional().describe("Ad languages, e.g. ['Danish'] (default) or ['All']"),
      status: onOff.optional().describe('Default Paused'),
      acknowledgeLowConversionData: acknowledge,
      reason,
    }),
    label: (i) => `Opretter kampagne "${i.name}"`,
    async plan(input, ctx) {
      const type = input.type ?? 'Search';
      if (type !== 'Search' && type !== 'Shopping') {
        throw new Error(`${type}-kampagner kræver ekstra indstillinger (asset groups eller målgrupper), som dette værktøj ikke sætter. Opret den med microsoft_ads_api (slå felterne op med find_api_operation) – med Languages ['Danish'] – og læs den tilbage bagefter. Sæt derefter standarden med set_campaign_targeting (standard: true).`);
      }
      // Shopping: the Merchant Center store the products come from (Microsoft: ShoppingSetting.StoreId).
      let store: { id: string; name: string } | null = null;
      if (type === 'Shopping') {
        if (!ctx.backend.listStores) throw new Error('Shopping-kampagner kan ikke oprettes på denne konto.');
        const stores = await ctx.backend.listStores(ctx.accountId);
        store = input.storeId ? (stores.find((x) => x.id === input.storeId) ?? null) : stores.length === 1 ? stores[0]! : null;
        if (!store) {
          throw new Error(
            !stores.length
              ? 'Kunden har ingen Microsoft Merchant Center-butik – opret og forbind butikken i Microsoft Advertising først.'
              : input.storeId
                ? `Butikken ${input.storeId} findes ikke. Butikker: ${stores.map((x) => `${x.name} (${x.id})`).join(', ')}.`
                : `Kunden har flere butikker – spørg hvilken, og kald igen med storeId: ${stores.map((x) => `${x.name} (${x.id})`).join(', ')}.`,
          );
        }
      }
      const problem = bidStrategyProblem({ name: input.name, type }, input.bidStrategy);
      if (problem) throw new Error(problem);
      const campaigns = await getCampaigns(ctx);
      if (campaigns.some((c) => c.name.toLowerCase() === input.name.toLowerCase())) throw new Error(`Der findes allerede en kampagne med navnet "${input.name}" – Microsoft tillader ikke to med samme navn.`);

      const notes: string[] = [];
      const approvalReasons: string[] = [];
      if (CONVERSION_BASED.has(input.bidStrategy.type)) {
        // A new campaign has no history: look at the whole account to see whether conversions are tracked at all.
        const rows = await getReport(ctx, { kind: 'account', range: presetRange('last30'), aggregation: 'Summary' });
        const conversions = rows.reduce((s, r) => s + (r.conversions ?? 0), 0);
        if (conversions === 0) {
          const msg = 'Kontoen har 0 konverteringer de sidste 30 dage – konverteringssporingen (UET-tag og konverteringsmål) ser ikke ud til at virke, så en konverteringsbaseret budstrategi har intet at lære af.';
          if (!input.acknowledgeLowConversionData) {
            throw new Error(`Ikke oprettet: ${msg} Anbefal Forbedret CPC eller Maksimér klik i starten. Kun hvis brugeren udtrykkeligt vil alligevel, må du kalde igen med acknowledgeLowConversionData: true.`);
          }
          notes.push(msg);
          approvalReasons.push('Konverteringsbaseret budstrategi uden konverteringsdata.');
        } else notes.push(`En ny kampagne har ingen egen historik – ${bidLabel(input.bidStrategy)} er typisk 1–2 uger om at lære. Forvent udsving i starten.`);
      }
      const status = ctx.rules.newEntitiesPaused ? 'Paused' : (input.status ?? 'Paused');
      if (ctx.rules.newEntitiesPaused && input.status === 'Active') notes.push('Oprettes som pauset (forbrugsregel: nye kampagner starter pauset).');
      notes.push(
        type === 'Shopping'
          ? 'Kampagnen viser ingen annoncer, før den har en annoncegruppe (opret dem med create_ad_group – de får "Alle produkter" og en produktannonce).'
          : 'Kampagnen viser ingen annoncer, før den har en annoncegruppe med søgeord og en godkendt annonce.',
      );
      const languages = input.languages?.length ? input.languages : ['Danish'];
      // The team standard, set right after the campaign is created.
      const wanted = standardFor({ devices: [], schedule: [], locations: [] });
      const targeting = await planTargeting(ctx, wanted, { devices: [], schedule: [], locations: [] }, 'Kampagne · ');
      notes.push(...targeting.notes);
      const plan: ChangePlan = {
        kind: 'create',
        title: 'Ny kampagne',
        reason: input.reason,
        changes: [
          { entity: 'Kampagne', field: 'Kampagnenavn', after: input.name, edit: { path: ['name'], maxLength: 128 } },
          { entity: 'Kampagne', field: 'type', after: type },
          { entity: 'Kampagne', field: 'dagsbudget', after: input.dailyBudget },
          { entity: 'Kampagne', field: 'budstrategi', after: bidLabel(input.bidStrategy) },
          { entity: 'Kampagne', field: 'status', after: statusLabel(status) },
          { entity: 'Kampagne', field: 'sprog', after: languages.join(', ') },
          { entity: 'Kampagne', field: 'tidszone', after: 'København (dato og annonceplan følger dansk tid)' },
          ...(store ? [{ entity: 'Kampagne', field: 'butik', after: `${store.name} (${store.id}) · Danmark` }] : []),
          ...(store ? [{ entity: 'Kampagne', field: 'prioritet', after: PRIORITY_LABEL[input.priority ?? 'low'] }] : []),
          ...targeting.lines,
        ],
        dailyBudgetDelta: status === 'Active' ? input.dailyBudget : 0,
        increasesSpend: status === 'Active',
        campaignIds: [],
        newDailyBudgets: [input.dailyBudget],
        newBids: input.bidStrategy.maxCpc ? [input.bidStrategy.maxCpc] : [],
        notes,
        approvalReasons,
      };
      return {
        plan,
        execute: async () => {
          const res = await ctx.backend.createCampaign(ctx.accountId, {
            name: input.name,
            type,
            dailyBudget: input.dailyBudget,
            bidStrategy: input.bidStrategy,
            languages,
            status,
            ...(store ? { shopping: { storeId: store.id, salesCountryCode: 'DK', priority: PRIORITY_VALUE[input.priority ?? 'low'] } } : {}),
          });
          const id = res.ids?.[0];
          fresh(ctx);
          const find = (s: Campaign[]) => s.find((c) => c.id === id);
          const checks: LineCheck<Campaign[]>[] = [
            { line: plan.changes[0]!, index: 0, verify: (s) => (find(s) ? null : 'kampagnen blev ikke fundet ved genlæsning') },
            { line: plan.changes[2]!, index: 0, verify: (s) => (near(find(s)?.dailyBudget, input.dailyBudget) ? null : money(find(s)?.dailyBudget, ctx.currency)) },
            { line: plan.changes[3]!, index: 0, verify: (s) => (find(s)?.bidStrategy.type === input.bidStrategy.type ? null : bidLabel(find(s)?.bidStrategy)) },
            { line: plan.changes[4]!, index: 0, verify: (s) => (statusMatches(status, find(s)?.status) ? null : statusLabel(find(s)?.status)) },
            {
              line: plan.changes[5]!,
              index: 0,
              verify: (s) => {
                const saved = (find(s)?.languages ?? []).map((l) => l.toLowerCase());
                return languages.every((l) => saved.includes(l.toLowerCase())) ? null : saved.join(', ') || 'intet sprog';
              },
            },
            ...(type === 'Shopping' ? [{ line: plan.changes[1]!, index: 0, verify: (s: Campaign[]) => (find(s)?.type === 'Shopping' ? null : String(find(s)?.type ?? '–')) }] : []),
          ];
          const state = await readBack(() => ctx.backend.listCampaigns(ctx.accountId), checks, failedIndexes(res), res);
          const v = verify(checks, res, state);
          const standard = id && find(state) && targeting.lines.length ? await applyTargeting(ctx, id, wanted, targeting) : null;
          return report(standard ? joinVerified(v, standard) : v, {
            noun: ['felt', 'felter'],
            warnings: notes,
            extra: { campaignId: id, status: find(state)?.status },
            undo: id ? { tool: 'update_campaigns', input: { changes: [{ campaignId: id, status: 'Paused' }], reason: 'Fortryd: sæt ny kampagne på pause' } } : undefined,
          });
        },
      };
    },
  }),

  defineWrite({
    name: 'delete_campaigns',
    kind: 'write',
    description: 'Permanently delete campaigns (cannot be undone, the history is kept in reports). Prefer pausing (update_campaigns) unless the user explicitly wants deletion.',
    schema: z.object({ campaignIds: z.array(z.string()).min(1), reason }),
    label: (i) => `Sletter ${i.campaignIds.length} kampagne${i.campaignIds.length === 1 ? '' : 'r'}`,
    async plan(input, ctx) {
      const campaigns = await Promise.all([...new Set(input.campaignIds.map(String))].map((id) => getCampaign(ctx, id)));
      const delta = -campaigns.filter((c) => isActive(c.status)).reduce((s, c) => s + (c.dailyBudget ?? 0), 0);
      const lines: ChangeLine[] = campaigns.map((c) => ({ entity: 'Kampagne', entityId: c.id, field: c.name, before: statusLabel(c.status), after: 'Slettet' }));
      const checks: LineCheck<Campaign[]>[] = campaigns.map((c, index) => ({
        line: lines[index]!,
        index,
        verify: (s) => (s.some((x) => x.id === c.id) ? `findes stadig (${statusLabel(s.find((x) => x.id === c.id)?.status)})` : null),
      }));
      return {
        plan: {
          kind: 'delete',
          title: 'Sletning af kampagner',
          reason: input.reason,
          changes: lines,
          dailyBudgetDelta: delta,
          increasesSpend: false,
          campaignIds: campaigns.map((c) => c.id),
          notes: ['Sletning kan ikke fortrydes. Pause er normalt det sikre valg.'],
        },
        execute: async () => {
          const res = await attempt(() => ctx.backend.deleteCampaigns(ctx.accountId, campaigns.map((c) => c.id)));
          fresh(ctx);
          const state = await readBack(() => ctx.backend.listCampaigns(ctx.accountId), checks, failedIndexes(res), res);
          return report(verify(checks, res, state), { noun: ['kampagne slettet', 'kampagner slettet'] });
        },
      };
    },
  }),

  /* ------------------------------------------------------------------ ad groups */
  defineWrite({
    name: 'create_ad_group',
    kind: 'write',
    description: `Create one or more ad groups in ONE Search or Shopping campaign – all on one approval card (e.g. nine ad groups with their bids in one call). cpcBid per group is required when bids are used (Enhanced/Manual CPC, and Shopping under Enhanced CPC) – under automated bidding Search groups take none and Shopping product groups get a placeholder bid by themselves – and is not allowed under automated bid strategies in Search campaigns. The bid is the user's choice: when they haven't given one for a group, ASK them before calling (list the groups missing a bid) – never pick or estimate a bid yourself. Under automated bidding don't ask.
Shopping: each ad group gets a product ad, and its product groups are "Alle produkter" split by item id – the item ids in \`items\` are bid on with the group's cpcBid, and "alt andet" (everything else) is ALWAYS excluded, so only those items show. Without items nothing shows until item ids are added with edit_product_groups (include). Put the user's item ids for each group in \`items\`.
When the campaign has no language, each ad group gets Danish (Microsoft requires a language on one of them).
The team standard is set on the campaign in the same card where it is missing: mobile and tablet -90 %, the standard ad schedule (if the campaign has none) and Denmark with its five regions (if the campaign has no locations).`,
    schema: z.object({
      campaignId: z.string(),
      adGroups: z
        .array(
          z.object({
            name: z.string().min(1).max(256),
            cpcBid: z.number().positive().optional().describe('CPC bid (Shopping: the bid on the item ids, also those added later).'),
            items: z.array(z.string().min(1).max(100)).max(1000).optional().describe('Shopping: item ids (varenumre) to bid on in this group – everything else is excluded.'),
          }),
        )
        .min(1)
        .max(50),
      status: onOff.optional().describe('Default Active (the campaign status still applies)'),
      startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe('First day the ad groups may show ads (YYYY-MM-DD) – a campaign period set at birth (e.g. Black Week).'),
      endDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe('Last day they may show ads (YYYY-MM-DD), included.'),
      searchPartners: z.boolean().optional().describe('Search: false = Microsoft\'s own sites only (no search partners); default: Microsoft\'s default (with partners).'),
      skipStandardTargeting: z.boolean().optional().describe('true when the user gives their own devices/schedule/locations in the same request (put those in set_campaign_targeting with standard: true) or says the campaign must keep its own.'),
      reason,
    }),
    label: (i) => (i.adGroups?.length > 1 ? `Opretter ${i.adGroups.length} annoncegrupper` : i.adGroups?.[0]?.name ? `Opretter annoncegruppe "${i.adGroups[0].name}"` : 'Opretter annoncegrupper'),
    async plan(input, ctx) {
      const c = await getCampaign(ctx, input.campaignId);
      if (c.type === 'PerformanceMax') throw new Error(`"${c.name}" er Performance Max – den bruger asset groups, ikke annoncegrupper.`);
      if (c.type === 'Audience') throw new Error(`"${c.name}" er en Audience-kampagne – opret annoncegrupper til den i Microsoft Advertising.`);
      const shopping = c.type === 'Shopping';
      const ignored = bidsIgnoredReason(c);
      for (const g of input.adGroups) {
        if (!shopping && ignored && g.cpcBid) throw new Error(`Ikke sendt: ${ignored} Opret annoncegrupperne uden cpcBid.`);
        if (shopping && ignored && !g.cpcBid) continue; // a placeholder bid is set below – the strategy bids itself
        if ((shopping || !ignored) && !g.cpcBid) {
          throw new Error(`Ikke sendt: "${g.name}" mangler et CPC-bud, og ${shopping ? 'i Shopping får varenumrene buddet' : `"${c.name}" bruger ${bidLabel(c.bidStrategy)}, så buddet bruges`}. Spørg brugeren om CPC-buddet for ${input.adGroups.filter((x) => !x.cpcBid).map((x) => `"${x.name}"`).join(', ')} – find ikke selv på et bud – og kald så igen med buddene.`);
        }
        if (!shopping && g.items?.length) throw new Error(`Varenumre hører til Shopping – "${c.name}" er en ${c.type}-kampagne.`);
        const dup = (g.items ?? []).map((x) => x.trim().toLowerCase()).find((x, i, all) => all.indexOf(x) !== i);
        if (dup) throw new Error(`Varenummeret ${dup} står flere gange i "${g.name}".`);
      }
      if (input.startDate && input.endDate && input.startDate > input.endDate) throw new Error('Startdatoen ligger efter slutdatoen.');
      if (input.endDate && input.endDate < today()) throw new Error('Slutdatoen er passeret.');
      if (shopping && input.searchPartners !== undefined) throw new Error('Søgepartnere vælges ikke pr. annoncegruppe i Shopping – lad searchPartners være.');
      // Shopping under automated bidding: Microsoft still wants a bid on the product groups, but doesn't use it.
      const placeholder = shopping && ignored ? (ctx.rules.minCpcBid ?? 1) : null;
      const names = input.adGroups.map((g) => g.name.trim().toLowerCase());
      const twice = names.filter((n, i) => names.indexOf(n) !== i);
      if (twice.length) throw new Error(`Navnet "${twice[0]}" står flere gange.`);
      const groups = await getAdGroups(ctx, c.id);
      const taken = input.adGroups.filter((g) => groups.some((x) => x.name.toLowerCase() === g.name.trim().toLowerCase()));
      if (taken.length) throw new Error(`Der findes allerede annoncegrupper med navnet ${taken.map((g) => `"${g.name}"`).join(', ')} i "${c.name}".`);
      // New ad groups in a running campaign start paused when the rule is on.
      const status = ctx.rules.newEntitiesPaused && isActive(c.status) ? 'Paused' : (input.status ?? 'Active');
      // Microsoft needs a language on the campaign or on each ad group (CampaignServiceMissingLanguage).
      const language = c.languages?.length ? undefined : 'Danish';
      const notes = [...(await servingBlockers(ctx, c))];
      if (language) notes.push('Kampagnen har intet sprog, så annoncegrupperne får sproget dansk.');
      notes.push(
        shopping
          ? 'Hver annoncegruppe får en produktannonce, og "Alle produkter" deles op: de angivne varenumre får buddet, og "alt andet" udelukkes – så vises kun de varenumre.'
          : 'Annoncegrupperne viser først annoncer, når de har søgeord og en godkendt annonce.',
      );
      if (status === 'Paused' && input.status !== 'Paused') notes.push('Oprettes på pause (forbrugsregel: nye ting starter på pause).');
      const start = input.startDate && input.startDate > today() ? input.startDate : undefined;
      if (input.startDate && !start) notes.push('Startdatoen er i dag eller passeret – annoncerne kan køre fra nu.');
      if (start || input.endDate) notes.push('Microsoft viser kun annoncerne mellem datoerne – også når appen er lukket.');
      if (placeholder) notes.push(`${bidLabel(c.bidStrategy)} byder selv; produktgrupperne får et pladsholder-bud på ${money(placeholder, ctx.currency)}, som Microsoft kræver, men ikke bruger.`);

      const lines: ChangeLine[] = [];
      if (start || input.endDate) lines.push({ entity: 'Annoncegruppe', field: 'Periode (alle nye grupper)', after: `${start ? dkDate(start) : 'nu'} – ${input.endDate ? dkDate(input.endDate) : 'ingen slut'}` });
      if (input.searchPartners !== undefined) lines.push({ entity: 'Annoncegruppe', field: 'Netværk (alle nye grupper)', after: input.searchPartners ? 'Microsoft + søgepartnere' : 'Kun Microsofts egne sider (ingen søgepartnere)' });
      const rows = input.adGroups.map((g, i) => {
        const name = lines.push({ entity: 'Annoncegruppe', field: 'Annoncegruppe', after: g.name, edit: { path: ['adGroups', i, 'name'], maxLength: 256 } }) - 1;
        const bid = g.cpcBid ? lines.push({ entity: 'Annoncegruppe', field: `${shopping ? 'Bud på varenumre' : 'CPC-bud'} · ${g.name}`, after: g.cpcBid, edit: { path: ['adGroups', i, 'cpcBid'], kind: 'money' as const } }) - 1 : null;
        const items = (g.items ?? []).map((x) => x.trim()).filter(Boolean);
        const products = shopping
          ? lines.push({
              entity: 'Annoncegruppe',
              field: `Produktgrupper · ${g.name}`,
              after: items.length
                ? `${items.length === 1 ? `Varenummer ${items[0]}` : `${items.length} varenumre (${items.slice(0, 5).join(', ')}${items.length > 5 ? ' …' : ''})`} · alt andet udelukket`
                : 'Alle produkter udelukket – tilføj varenumre bagefter',
            }) - 1
          : null;
        return { name, bid, products, items };
      });

      // The team standard on the campaign, where it is missing.
      const current = input.skipStandardTargeting ? null : await readTargets(ctx, c.id).catch(() => null);
      const wanted = current ? standardFor(current) : {};
      const targeting = current ? await planTargeting(ctx, wanted, current, 'Kampagne · ') : { lines: [], notes: [], places: [] };
      lines.push(...targeting.lines);
      notes.push(...targeting.notes);

      return {
        plan: {
          kind: 'create',
          title: input.adGroups.length > 1 ? `${input.adGroups.length} nye annoncegrupper · ${c.name}` : `Ny annoncegruppe · ${c.name}`,
          reason: input.reason,
          changes: lines,
          dailyBudgetDelta: 0,
          increasesSpend: isActive(c.status) && status === 'Active',
          campaignIds: [c.id],
          newBids: input.adGroups.flatMap((g) => (g.cpcBid ? [g.cpcBid] : [])),
          notes,
        },
        execute: async () => {
          const failed: ItemError[] = [];
          const created = new Map<number, string>();
          const productAds = new Set<string>();
          for (const [i, g] of input.adGroups.entries()) {
            const row = rows[i]!;
            let id: string | undefined;
            try {
              // Shopping: the ad group bid is only a fallback – "Alle produkter" carries the real one.
              const res = await ctx.backend.createAdGroup(ctx.accountId, {
                campaignId: c.id,
                name: g.name,
                cpcBid: shopping || !ignored ? (g.cpcBid ?? placeholder ?? undefined) : undefined,
                status,
                language,
                ...(start ? { startDate: start } : {}),
                ...(input.endDate ? { endDate: input.endDate } : {}),
                ...(input.searchPartners !== undefined ? { network: input.searchPartners ? 'OwnedAndOperatedAndSyndicatedSearch' : 'OwnedAndOperatedOnly' } : {}),
              } as NewAdGroup);
              id = res.ids?.[0];
              if (!id) throw new Error(res.failed?.[0]?.message ?? 'Microsoft Advertising returnerede intet id.');
            } catch (e) {
              const message = e instanceof Error ? e.message : String(e);
              failed.push({ index: row.name, message }, ...(row.bid !== null ? [{ index: row.bid, message }] : []));
              continue;
            }
            created.set(i, id);
            if (!shopping) continue;
            if (ctx.backend.applyProductPartitionActions) {
              // Microsoft's root must stay biddable: "Alle produkter" is split by item id – the items bid on, "alt andet" excluded.
              try {
                await ctx.backend.applyProductPartitionActions(ctx.accountId, [
                  { action: 'Add', adGroupId: id, tempId: -1, parentId: null, kind: 'subdivision', operand: 'All', attribute: null, excluded: false },
                  ...row.items.map((item) => ({ action: 'Add' as const, adGroupId: id, parentId: -1, kind: 'unit' as const, operand: 'Id', attribute: item, excluded: false, bid: g.cpcBid ?? placeholder ?? null })),
                  { action: 'Add', adGroupId: id, parentId: -1, kind: 'unit', operand: 'Id', attribute: null, excluded: true },
                ]);
              } catch (e) {
                if (row.products !== null) failed.push({ index: row.products, message: e instanceof Error ? e.message : String(e) });
              }
            }
            if (ctx.backend.createProductAd) {
              try {
                const ad = await ctx.backend.createProductAd(ctx.accountId, id);
                if (ad.ids?.[0]) productAds.add(id);
                else failed.push({ index: row.name, message: `Produktannoncen: ${ad.failed?.[0]?.message ?? 'intet id'}` });
              } catch (e) {
                failed.push({ index: row.name, message: `Produktannoncen: ${e instanceof Error ? e.message : String(e)}` });
              }
            }
          }
          fresh(ctx);
          interface State {
            groups: AdGroup[];
            trees: Map<string, ProductTreeNode[]>;
            ads: Map<string, boolean>;
          }
          const read = async (): Promise<State> => {
            const groups = await ctx.backend.listAdGroups(ctx.accountId, c.id);
            const trees = new Map<string, ProductTreeNode[]>();
            const ads = new Map<string, boolean>();
            if (shopping) {
              for (const [i, id] of created) {
                const name = input.adGroups[i]!.name;
                if (ctx.backend.listProductPartitions) trees.set(id, await ctx.backend.listProductPartitions(ctx.accountId, id, name).catch(() => []));
                if (ctx.backend.createProductAd) ads.set(id, (await ctx.backend.listAds(ctx.accountId, id).catch(() => [])).some((a) => a.type === 'Product'));
              }
            }
            return { groups, trees, ads };
          };
          const checks: LineCheck<State>[] = input.adGroups.flatMap((g, i) => {
            const row = rows[i]!;
            const find = (s: State) => s.groups.find((x) => x.id === created.get(i));
            const out: LineCheck<State>[] = [
              {
                line: lines[row.name]!,
                index: row.name,
                verify: (s) => {
                  const found = find(s);
                  if (!found) return 'annoncegruppen blev ikke fundet ved genlæsning';
                  if (!statusMatches(status, found.status)) return statusLabel(found.status);
                  if (shopping && ctx.backend.createProductAd && !s.ads.get(found.id)) return 'ingen produktannonce';
                  if ((start && found.startDate !== start) || (input.endDate && found.endDate !== input.endDate)) return `periode ${found.startDate ?? 'nu'} – ${found.endDate ?? 'ingen slut'}`;
                  return null;
                },
              },
            ];
            if (row.bid !== null) {
              out.push({
                line: lines[row.bid]!,
                index: row.bid,
                verify: (s) => {
                  const found = find(s);
                  if (!found) return 'annoncegruppen findes ikke';
                  if (shopping && ctx.backend.listProductPartitions && row.items.length) {
                    const units = (s.trees.get(found.id) ?? []).filter((n) => n.parentId && !n.excluded && n.attribute);
                    const off = units.find((n) => !near(n.bid, g.cpcBid));
                    return off ? `${off.attribute}: ${money(off.bid, ctx.currency)}` : null;
                  }
                  return near(found.cpcBid, g.cpcBid) ? null : money(found.cpcBid, ctx.currency);
                },
              });
            }
            if (row.products !== null && ctx.backend.listProductPartitions) {
              out.push({
                line: lines[row.products]!,
                index: row.products,
                verify: (s) => {
                  const found = find(s);
                  if (!found) return 'annoncegruppen findes ikke';
                  const tree = s.trees.get(found.id) ?? [];
                  const root = tree.find((n) => !n.parentId);
                  if (!root) return 'ingen produktgrupper';
                  if (root.unit) return root.excluded ? 'Alle produkter udelukket' : 'byder på alle produkter';
                  const children = tree.filter((n) => n.parentId === root.id);
                  const other = children.find((n) => !n.attribute);
                  if (!other?.excluded) return 'alt andet bydes på';
                  const shown = new Set(children.filter((n) => n.attribute && !n.excluded).map((n) => n.attribute.toLowerCase()));
                  const missing = row.items.filter((x) => !shown.has(x.toLowerCase()));
                  return missing.length ? `mangler ${missing.slice(0, 5).join(', ')}` : null;
                },
              });
            }
            return out;
          });
          const res = { ids: [...created.values()], failed };
          const state = await readBack(read, checks, failedIndexes(res), res);
          const verified = verify(checks, res, state);
          // The campaign's standard targeting once the ad groups are there.
          const standard = created.size && targeting.lines.length ? await applyTargeting(ctx, c.id, wanted, targeting) : null;
          const ids = [...created.values()];
          return report(standard ? joinVerified(verified, standard) : verified, {
            noun: ['felt', 'felter'],
            warnings: notes,
            extra: { adGroupIds: Object.fromEntries([...created].map(([i, id]) => [input.adGroups[i]!.name, id])) },
            undo: ids.length ? { tool: 'update_ad_groups', input: { campaignId: c.id, changes: ids.map((adGroupId) => ({ adGroupId, status: 'Paused' })), reason: 'Fortryd: sæt de nye annoncegrupper på pause' } } : undefined,
          });
        },
      };
    },
  }),

  defineWrite({
    name: 'update_ad_groups',
    kind: 'write',
    description:
      'Change status, default CPC bid and/or name of ad groups in one campaign. CPC bids can only be changed when the campaign uses Enhanced/Manual CPC – under automated bid strategies Microsoft ignores them, so the tool refuses and you should change the campaign target or budget instead. Reads the ad groups back and reports only confirmed changes.',
    schema: z.object({
      campaignId: z.string(),
      changes: z
        .array(z.object({ adGroupId: z.string(), status: onOff.optional(), cpcBid: z.number().positive().optional(), name: z.string().min(1).max(256).optional() }))
        .min(1),
      reason,
    }),
    label: (i) => `Ændrer ${i.changes.length} annoncegruppe${i.changes.length === 1 ? '' : 'r'}`,
    async plan(input, ctx) {
      const c = await getCampaign(ctx, input.campaignId);
      const groups = await getAdGroups(ctx, c.id);
      const ignored = bidsIgnoredReason(c);
      if (ignored && input.changes.some((ch) => ch.cpcBid !== undefined)) throw new Error(`Ikke sendt: ${ignored}`);
      const lines: ChangeLine[] = [];
      const checks: LineCheck<AdGroup[]>[] = [];
      const notes: string[] = [];
      const undo = new Map<number, Record<string, unknown>>();
      const bids: number[] = [];
      let increases = false;
      for (const [index, ch] of input.changes.entries()) {
        const g = groups.find((x) => x.id === String(ch.adGroupId));
        if (!g) throw new Error(`Annoncegruppe ${ch.adGroupId} findes ikke i kampagne ${c.id}. Brug list_ad_groups for at finde det rigtige id.`);
        const find = (s: AdGroup[]) => s.find((x) => x.id === g.id);
        const inv: Record<string, unknown> = { adGroupId: g.id };
        const expired = expiredReason(g);
        if (expired && !(ch.status === 'Active' && g.status === 'Expired')) throw new Error(`Ikke sendt: ${expired}`);
        if (ch.status && !statusMatches(ch.status, g.status)) {
          if (ch.status === 'Active' && g.status === 'Expired') throw new Error(`"${g.name}" er udløbet (slutdatoen er passeret). Den kan kun aktiveres ved at forlænge eller fjerne slutdatoen (set_campaign_period med adGroupIds).`);
          if (ch.status === 'Active') {
            const blocker = campaignBlocker(c);
            if (blocker) notes.push(`${blocker} Annoncegruppen viser derfor ikke annoncer, selvom den aktiveres.`);
          }
          const line: ChangeLine = { entity: 'Annoncegruppe', entityId: g.id, field: `${g.name} · status`, before: statusLabel(g.status), after: statusLabel(ch.status) };
          lines.push(line);
          checks.push({ line, index, verify: (s) => (statusMatches(ch.status!, find(s)?.status) ? null : statusLabel(find(s)?.status ?? 'findes ikke')) });
          inv.status = isActive(g.status) ? 'Active' : 'Paused';
          if (ch.status === 'Active') increases = true;
        }
        if (ch.cpcBid !== undefined && !near(ch.cpcBid, g.cpcBid)) {
          const line: ChangeLine = { entity: 'Annoncegruppe', entityId: g.id, field: `${g.name} · CPC-bud`, before: g.cpcBid, after: ch.cpcBid, edit: { path: ['changes', index, 'cpcBid'], kind: 'money' } };
          lines.push(line);
          checks.push({ line, index, verify: (s) => (near(find(s)?.cpcBid, ch.cpcBid) ? null : money(find(s)?.cpcBid, ctx.currency)) });
          if (g.cpcBid) inv.cpcBid = g.cpcBid;
          bids.push(ch.cpcBid);
          if (!g.cpcBid || ch.cpcBid > g.cpcBid) increases = true;
          if (g.cpcBid && Math.abs(ch.cpcBid - g.cpcBid) / g.cpcBid > 0.5) notes.push(`Buddet på "${g.name}" ændres med over 50 % på én gang – store spring gør det svært at aflæse effekten.`);
        }
        if (ch.name && ch.name !== g.name) {
          if (groups.some((x) => x.id !== g.id && x.name.toLowerCase() === ch.name!.toLowerCase())) throw new Error(`Der findes allerede en annoncegruppe med navnet "${ch.name}" i kampagnen.`);
          const line: ChangeLine = { entity: 'Annoncegruppe', entityId: g.id, field: 'Annoncegruppenavn', before: g.name, after: ch.name, edit: { path: ['changes', index, 'name'], maxLength: 256 } };
          lines.push(line);
          checks.push({ line, index, verify: (s) => (find(s)?.name === ch.name ? null : (find(s)?.name ?? 'findes ikke')) });
          inv.name = g.name;
        }
        if (Object.keys(inv).length > 1) undo.set(index, inv);
      }
      if (!lines.length) throw new Error('Ingen ændringer – værdierne er allerede som foreslået.');
      return {
        plan: {
          kind: 'update',
          title: `Ændring af annoncegrupper i ${c.name}`,
          reason: input.reason,
          changes: lines,
          dailyBudgetDelta: 0,
          increasesSpend: increases,
          campaignIds: [c.id],
          newBids: bids,
          notes: [...new Set(notes)],
          undo: undo.size ? { tool: 'update_ad_groups', input: { campaignId: c.id, changes: [...undo.values()], reason: 'Fortryd tidligere ændring' } } : undefined,
        },
        execute: async () => {
          const res = await attempt(() => ctx.backend.updateAdGroups(ctx.accountId, c.id, input.changes.map((x) => ({ ...x, adGroupId: String(x.adGroupId) }))));
          fresh(ctx);
          const state = await readBack(() => ctx.backend.listAdGroups(ctx.accountId, c.id), checks, failedIndexes(res), res);
          const v = verify(checks, res, state);
          const applied = [...undo.entries()].filter(([i]) => v.appliedIndexes.has(i)).map(([, inv]) => inv);
          return report(v, {
            noun: ['ændring', 'ændringer'],
            warnings: notes,
            undo: applied.length ? { tool: 'update_ad_groups', input: { campaignId: c.id, changes: applied, reason: 'Fortryd tidligere ændring' } } : undefined,
          });
        },
      };
    },
  }),

  defineWrite({
    name: 'set_campaign_period',
    kind: 'write',
    description:
      'Make a campaign run only in a period (Black Week, a birthday sale, a season): sets the start and end date on its ad groups, and Microsoft then starts and stops the ads by itself on those days – also when the app is closed. Dates are YYYY-MM-DD in the campaign\'s time zone; the end date is included. A start date that is today or has passed is not sent (the ads run from now when the campaign is active). Expired ad groups become eligible again with a new end date. end "none" removes the end date. Microsoft cannot move the start date of an ad group that has already started (error 1216) – the tool leaves those at "from now" and says so. Does not change campaign status or budget: when the campaign is paused, also call update_campaigns to activate it (the start date holds the ads back until the day) – after the user says yes. Reads the ad groups back and reports only confirmed dates.',
    schema: z.object({
      campaignId: z.string(),
      start: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe('First day ads may show (YYYY-MM-DD). Leave out to start now.'),
      end: z.string().regex(/^(\d{4}-\d{2}-\d{2}|none)$/).describe('Last day ads may show (YYYY-MM-DD), included – or "none" to remove the end date.'),
      adGroupIds: z.array(z.string()).max(1000).optional().describe('Only these ad groups (default: all in the campaign).'),
      reason,
    }),
    label: (i) => (i.end === 'none' ? 'Fjerner kampagnens slutdato' : `Sætter kampagneperiode til ${i.end}`),
    async plan(input, ctx) {
      const c = await getCampaign(ctx, input.campaignId);
      const all = (await getAdGroups(ctx, c.id)).filter((g) => g.status !== 'Deleted');
      const only = input.adGroupIds?.length ? new Set(input.adGroupIds.map(String)) : null;
      const groups = all.filter((g) => !only || only.has(g.id));
      if (!groups.length) throw new Error(only ? 'Ingen af de nævnte annoncegrupper findes i kampagnen.' : `"${c.name}" har ingen annoncegrupper – opret dem først (create_ad_group), så perioden kan sættes på dem.`);
      const now = today();
      const dk = (iso: string | null | undefined) => (iso ? iso.split('-').reverse().map((x, i) => (i < 2 ? String(Number(x)) : x)).join('-') : '');
      const end = input.end === 'none' ? null : input.end;
      if (end && end < now) throw new Error(`Slutdatoen ${dk(end)} er passeret.`);
      if (input.start && end && input.start > end) throw new Error(`Startdatoen ${dk(input.start)} ligger efter slutdatoen ${dk(input.end)}.`);
      // Microsoft cannot hold back ads that already may run: a start today or earlier is just "from now".
      const start = input.start && input.start > now ? input.start : undefined;
      const span = (a: string | null | undefined, b: string | null | undefined) => (a || b ? `${a ? dk(a) : 'nu'} – ${b ? dk(b) : 'ingen slut'}` : 'Ingen periode');
      const lines: ChangeLine[] = [];
      const checks: LineCheck<AdGroup[]>[] = [];
      const patches: { adGroupId: string; startDate?: string; endDate: string | null }[] = [];
      const undo: { adGroupId: string; endDate: string }[] = [];
      // Microsoft refuses a new start date once the start has arrived, i.e. once the ad group
      // has been submitted as active (1216). Without a start date an active group has started.
      const started = groups.filter((g) => (g.startDate ? g.startDate <= now : g.status !== 'Paused'));
      for (const g of groups) {
        const ownStart = start && !started.includes(g) ? start : undefined;
        const sameStart = !ownStart || g.startDate === ownStart;
        if (sameStart && (g.endDate ?? null) === end) continue;
        const index = patches.length;
        patches.push({ adGroupId: g.id, ...(ownStart ? { startDate: ownStart } : {}), endDate: end });
        if (g.endDate && g.endDate >= now) undo.push({ adGroupId: g.id, endDate: g.endDate });
        const line: ChangeLine = { entity: 'Annoncegruppe', entityId: g.id, field: `${g.name} · periode`, before: span(g.startDate, g.endDate), after: span(ownStart ?? (g.startDate && g.startDate > now ? g.startDate : null), end) };
        lines.push(line);
        checks.push({
          line,
          index,
          verify: (state) => {
            const x = state.find((y) => y.id === g.id);
            if (!x) return 'findes ikke';
            return (x.endDate ?? null) === end && (!ownStart || x.startDate === ownStart) ? null : span(x.startDate, x.endDate);
          },
        });
      }
      if (!lines.length) throw new Error(`Perioden er allerede ${span(start, end)} på ${groups.length === 1 ? 'annoncegruppen' : 'alle annoncegrupperne'}.`);
      const notes: string[] = [
        end
          ? `Microsoft starter og stopper selv annoncerne på datoerne (kampagnens tidszone) – også når appen er lukket. ${dk(end)} er med; annoncerne stopper ved midnat efter.`
          : 'Slutdatoen fjernes – annoncerne kører, til de sættes på pause.',
      ];
      const held = start ? started : [];
      if (held.length) notes.push(`${held.length === 1 ? `"${held[0]!.name}" er` : `${held.length} annoncegrupper er`} allerede startet, og Microsoft kan ikke flytte startdatoen på en startet annoncegruppe – de kører fra nu. Skal de holdes tilbage til ${dk(start!)}, så sæt dem på pause og aktivér dem den dag.`);
      if (input.start && !start) notes.push(`Startdatoen ${dk(input.start)} er i dag eller passeret – annoncerne kører fra nu, når kampagnen er aktiv.`);
      if (!isActive(c.status)) notes.push(`Kampagnen er ${statusLabel(c.status).toLowerCase()}. Den kører først, når den aktiveres – ${start ? `startdatoen holder annoncerne tilbage til ${dk(start)}, så den kan trygt aktiveres nu.` : 'aktiveres den nu, kører annoncerne med det samme.'}`);
      const paused = groups.filter((g) => g.status === 'Paused');
      if (paused.length) notes.push(`${paused.length === 1 ? `Annoncegruppen "${paused[0]!.name}" er` : `${paused.length} annoncegrupper er`} pauset og kører ikke i perioden, før de aktiveres.`);
      const expired = groups.filter((g) => g.status === 'Expired');
      if (expired.length) notes.push(`${expired.length} udløbne annoncegrupper bliver aktive igen med den nye slutdato.`);
      if (only && all.length > groups.length) notes.push(`${all.length - groups.length} andre annoncegrupper i kampagnen får ikke perioden og kører som hidtil.`);
      return {
        plan: {
          kind: 'update',
          title: `Periode ${span(start, end)} · ${c.name}`,
          reason: input.reason,
          changes: lines,
          dailyBudgetDelta: 0,
          increasesSpend: expired.length > 0 || (!end && groups.some((g) => g.endDate)),
          campaignIds: [c.id],
          notes,
        },
        execute: async () => {
          const res = await attempt(() => ctx.backend.updateAdGroups(ctx.accountId, c.id, patches));
          fresh(ctx);
          const state = await readBack(() => ctx.backend.listAdGroups(ctx.accountId, c.id), checks, failedIndexes(res), res);
          const v = verify(checks, res, state);
          // Undo: back to the earlier end date – only when the ad groups had one and the same.
          const applied = undo.filter((u) => v.appliedIndexes.has(patches.findIndex((p) => p.adGroupId === u.adGroupId)));
          const oneEnd = applied.length && applied.every((u) => u.endDate === applied[0]!.endDate);
          return report(v, {
            noun: ['annoncegruppe', 'annoncegrupper'],
            warnings: notes.slice(1),
            undo: oneEnd ? { tool: 'set_campaign_period', input: { campaignId: c.id, end: applied[0]!.endDate, adGroupIds: applied.map((u) => u.adGroupId), reason: 'Fortryd: tidligere slutdato' } } : undefined,
          });
        },
      };
    },
  }),

  /* ------------------------------------------------------------------- keywords */
  defineWrite({
    name: 'add_keywords',
    kind: 'write',
    description:
      'Add keywords to an ad group in a Search campaign. Match types: Exact, Phrase, Broad. A keyword bid is only allowed when the campaign uses Enhanced/Manual CPC (otherwise the ad group/automated bidding is used). The tool refuses duplicates (Microsoft ignores case, accents and punctuation), warns when an existing negative keyword would block a new keyword, and reads the keywords back – new keywords usually wait for editorial review before they serve.',
    schema: z.object({
      campaignId: z.string(),
      adGroupId: z.string(),
      keywords: z
        .array(z.object({ text: z.string().min(1).max(100), matchType: z.enum(['Exact', 'Phrase', 'Broad']), bid: z.number().positive().optional() }))
        .min(1)
        .max(200),
      reason,
    }),
    label: (i) => `Tilføjer ${i.keywords.length} søgeord`,
    async plan(input, ctx) {
      const c = await getCampaign(ctx, input.campaignId);
      if (c.type !== 'Search') throw new Error(`"${c.name}" er en ${c.type}-kampagne – søgeord bruges kun i søgekampagner.`);
      const g = await getLiveAdGroup(ctx, c.id, input.adGroupId);
      const ignored = bidsIgnoredReason(c);
      if (ignored && input.keywords.some((k) => k.bid)) throw new Error(`Ikke sendt: ${ignored} Tilføj søgeordene uden bud.`);
      const tooLong = input.keywords.filter((k) => normalizeKeyword(k.text).split(' ').length > 10);
      if (tooLong.length) throw new Error(`Søgeord må højst have 10 ord: ${tooLong.map((k) => `"${k.text}"`).join(', ')}.`);

      const existing = await getKeywords(ctx, g.id);
      const key = (text: string, match: string) => `${normalizeKeyword(text)}|${match}`;
      const have = new Set(existing.map((k) => key(k.text, k.matchType)));
      const dupes = input.keywords.filter((k) => have.has(key(k.text, k.matchType)));
      if (dupes.length) {
        throw new Error(`Findes allerede i "${g.name}" (Microsoft ser bort fra store/små bogstaver og tegnsætning): ${dupes.map((k) => `"${k.text}" (${MATCH_LABELS[k.matchType]})`).join(', ')}. Fjern dem fra kaldet.`);
      }
      const inRequest = new Set<string>();
      for (const k of input.keywords) {
        const id = key(k.text, k.matchType);
        if (inRequest.has(id)) throw new Error(`"${k.text}" (${MATCH_LABELS[k.matchType]}) står to gange i kaldet.`);
        inRequest.add(id);
      }

      const notes = await servingBlockers(ctx, c, g);
      const negatives = [
        ...(await ctx.backend.listNegativeKeywords(ctx.accountId, 'Campaign', c.id, c.id).catch(() => [])),
        ...(await ctx.backend.listNegativeKeywords(ctx.accountId, 'AdGroup', g.id, c.id).catch(() => [])),
      ];
      for (const k of input.keywords) {
        const block = negatives.find((n) => negativeBlocks(n, k.text));
        if (block) notes.push(`"${k.text}" blokeres af det negative søgeord "${block.text}" (${MATCH_LABELS[block.matchType]}) og vil ikke få visninger, før det negative fjernes.`);
      }
      // The evidence for each keyword goes on the card: Microsoft's search counts, the
      // account's own search terms and a verdict – weak keywords are named.
      const research = await researchKeywords(ctx, input.keywords, { campaignId: c.id, adGroupId: g.id }).catch(() => null);
      const fmt = (n: number) => n.toLocaleString('da-DK');
      for (const r of research?.rows ?? []) {
        if (r.verdict === 'Lav volumen' || r.verdict === 'Dyr' || r.verdict === 'Ingen data' || r.verdict === 'Findes allerede' || r.verdict === 'Ikke dansk') notes.push(`"${r.keyword}": ${r.verdict.toLowerCase()} – ${r.why}`);
      }
      const lines: ChangeLine[] = input.keywords.map((k, i) => {
        const r = research?.rows[i];
        const evidence = r
          ? [r.volume ? `~${fmt(r.volume.avgMonthly)} søgn./md.` : null, r.evidence.conversions ? `${fmt(r.evidence.conversions)} konv. i søgetermer` : r.evidence.clicks ? `${fmt(r.evidence.clicks)} klik i søgetermer` : null, r.verdict]
              .filter(Boolean)
              .join(' · ')
          : '';
        return {
          entity: 'Søgeord',
          field: `Søgeord · ${MATCH_LABELS[k.matchType]}${k.bid ? ` · bud ${k.bid}` : ''}${evidence ? ` · ${evidence}` : ''}`,
          after: k.text,
          edit: { path: ['keywords', i, 'text'], maxLength: 100 },
        };
      });
      return {
        plan: {
          kind: 'create',
          title: `Nye søgeord i ${g.name}`,
          reason: input.reason,
          changes: lines,
          dailyBudgetDelta: 0,
          increasesSpend: isActive(c.status) && isActive(g.status),
          campaignIds: [c.id],
          newBids: input.keywords.flatMap((k) => (k.bid ? [k.bid] : [])),
          notes,
        },
        execute: async () => {
          const res = await attempt(() => ctx.backend.addKeywords(ctx.accountId, g.id, input.keywords));
          fresh(ctx);
          const find = (s: Keyword[], i: number) => s.find((x) => key(x.text, x.matchType) === key(input.keywords[i]!.text, input.keywords[i]!.matchType));
          const checks: LineCheck<Keyword[]>[] = input.keywords.map((_, index) => ({ line: lines[index]!, index, verify: (s) => (find(s, index) ? null : 'søgeordet blev ikke fundet ved genlæsning') }));
          const state = await readBack(() => ctx.backend.listKeywords(ctx.accountId, g.id), checks, failedIndexes(res), res);
          const v = verify(checks, res, state);
          const created = input.keywords.map((_, i) => (v.appliedIndexes.has(i) ? find(state, i) : undefined)).filter((k): k is Keyword => !!k);
          const editorial = created.flatMap((k) => editorialNote(k.editorialStatus, `Søgeordet "${k.text}"`) ?? []);
          const ids = created.map((k) => k.id);
          return report(v, {
            noun: 'søgeord',
            warnings: [...notes, ...editorial],
            extra: { keywordIds: ids, editorialStatus: Object.fromEntries(created.map((k) => [k.text, k.editorialStatus ?? 'ukendt'])) },
            undo: ids.length ? { tool: 'update_keywords', input: { campaignId: c.id, adGroupId: g.id, changes: ids.map((id) => ({ keywordId: id, status: 'Paused' })), reason: 'Fortryd: sæt nye søgeord på pause' } } : undefined,
          });
        },
      };
    },
  }),

  defineWrite({
    name: 'update_keywords',
    kind: 'write',
    description:
      'Change status (Active/Paused) and/or bid of keywords in one ad group. Bids can only be changed when the campaign uses Enhanced/Manual CPC – under automated bid strategies Microsoft ignores keyword bids, so the tool refuses. Reads the keywords back and reports only confirmed changes (a keyword under editorial review shows as Inactive).',
    schema: z.object({
      campaignId: z.string(),
      adGroupId: z.string(),
      changes: z.array(z.object({ keywordId: z.string(), status: onOff.optional(), bid: z.number().positive().optional() })).min(1),
      reason,
    }),
    label: (i) => `Ændrer ${i.changes.length} søgeord`,
    async plan(input, ctx) {
      const c = await getCampaign(ctx, input.campaignId);
      const g = await getLiveAdGroup(ctx, c.id, input.adGroupId);
      const ignored = bidsIgnoredReason(c);
      if (ignored && input.changes.some((ch) => ch.bid !== undefined)) throw new Error(`Ikke sendt: ${ignored}`);
      const keywords = await getKeywords(ctx, g.id);
      const lines: ChangeLine[] = [];
      const checks: LineCheck<Keyword[]>[] = [];
      const notes: string[] = [];
      const undo = new Map<number, Record<string, unknown>>();
      const bids: number[] = [];
      let increases = false;
      let activates = false;
      for (const [index, ch] of input.changes.entries()) {
        const k = keywords.find((x) => x.id === String(ch.keywordId));
        if (!k) throw new Error(`Søgeord ${ch.keywordId} findes ikke i annoncegruppe ${g.id}. Brug list_keywords for at finde det rigtige id.`);
        const find = (s: Keyword[]) => s.find((x) => x.id === k.id);
        const inv: Record<string, unknown> = { keywordId: k.id };
        const label = `${k.text} (${MATCH_LABELS[k.matchType] ?? k.matchType})`;
        if (ch.status && !statusMatches(ch.status, k.status)) {
          if (ch.status === 'Active') {
            activates = true;
            const ed = editorialNote(k.editorialStatus, `"${k.text}"`);
            if (ed) notes.push(ed);
          }
          const line: ChangeLine = { entity: 'Søgeord', entityId: k.id, field: `${label} · status`, before: statusLabel(k.status), after: statusLabel(ch.status) };
          lines.push(line);
          checks.push({
            line,
            index,
            verify: (s) => {
              const now = find(s);
              if (statusMatches(ch.status!, now?.status)) return null;
              return now?.status === 'Inactive' ? `Inaktiv (redaktionel status: ${now.editorialStatus ?? 'ukendt'})` : statusLabel(now?.status ?? 'findes ikke');
            },
          });
          inv.status = isActive(k.status) ? 'Active' : 'Paused';
          if (ch.status === 'Active') increases = true;
        }
        if (ch.bid !== undefined && !near(ch.bid, k.bid ?? g.cpcBid)) {
          const prev = k.bid ?? g.cpcBid;
          const line: ChangeLine = { entity: 'Søgeord', entityId: k.id, field: `${label} · bud`, before: prev, after: ch.bid, edit: { path: ['changes', index, 'bid'], kind: 'money' } };
          lines.push(line);
          checks.push({ line, index, verify: (s) => (near(find(s)?.bid, ch.bid) ? null : money(find(s)?.bid ?? null, ctx.currency)) });
          if (prev) inv.bid = prev;
          bids.push(ch.bid);
          if (!prev || ch.bid > prev) increases = true;
          if (prev && Math.abs(ch.bid - prev) / prev > 0.5) notes.push(`Buddet på "${k.text}" ændres med over 50 % på én gang – store spring gør det svært at aflæse effekten.`);
        }
        if (Object.keys(inv).length > 1) undo.set(index, inv);
      }
      if (!lines.length) throw new Error('Ingen ændringer – værdierne er allerede som foreslået.');
      if (activates) notes.push(...(await servingBlockers(ctx, c, g)));
      return {
        plan: {
          kind: 'update',
          title: `Søgeord i ${g.name}`,
          reason: input.reason,
          changes: lines,
          dailyBudgetDelta: 0,
          increasesSpend: increases,
          campaignIds: [c.id],
          newBids: bids,
          notes: [...new Set(notes)],
          undo: undo.size ? { tool: 'update_keywords', input: { campaignId: c.id, adGroupId: g.id, changes: [...undo.values()], reason: 'Fortryd tidligere ændring' } } : undefined,
        },
        execute: async () => {
          const res = await attempt(() => ctx.backend.updateKeywords(ctx.accountId, g.id, input.changes.map((x) => ({ ...x, keywordId: String(x.keywordId) }))));
          fresh(ctx);
          const state = await readBack(() => ctx.backend.listKeywords(ctx.accountId, g.id), checks, failedIndexes(res), res);
          const v = verify(checks, res, state);
          const applied = [...undo.entries()].filter(([i]) => v.appliedIndexes.has(i)).map(([, inv]) => inv);
          return report(v, {
            noun: ['søgeordsændring', 'søgeordsændringer'],
            warnings: notes,
            undo: applied.length ? { tool: 'update_keywords', input: { campaignId: c.id, adGroupId: g.id, changes: applied, reason: 'Fortryd tidligere ændring' } } : undefined,
          });
        },
      };
    },
  }),

  defineWrite({
    name: 'delete_keywords',
    kind: 'write',
    description: 'Delete keywords from an ad group (their history stays in reports). Prefer pausing (update_keywords) unless deletion is requested.',
    schema: z.object({ campaignId: z.string(), adGroupId: z.string(), keywordIds: z.array(z.string()).min(1), reason }),
    label: (i) => `Sletter ${i.keywordIds.length} søgeord`,
    async plan(input, ctx) {
      const c = await getCampaign(ctx, input.campaignId);
      const g = await getLiveAdGroup(ctx, c.id, input.adGroupId);
      const keywords = await getKeywords(ctx, g.id);
      const targets = [...new Set(input.keywordIds.map(String))].map((id) => {
        const k = keywords.find((x) => x.id === id);
        if (!k) throw new Error(`Søgeord ${id} findes ikke i annoncegruppe ${g.id}.`);
        return k;
      });
      const lines: ChangeLine[] = targets.map((k) => ({ entity: 'Søgeord', entityId: k.id, field: `${k.text} (${MATCH_LABELS[k.matchType] ?? k.matchType})`, before: statusLabel(k.status), after: 'Slettet' }));
      const checks: LineCheck<Keyword[]>[] = targets.map((k, index) => ({ line: lines[index]!, index, verify: (s) => (s.some((x) => x.id === k.id) ? 'findes stadig' : null) }));
      return {
        plan: {
          kind: 'delete',
          title: `Sletning af søgeord i ${g.name}`,
          reason: input.reason,
          changes: lines,
          dailyBudgetDelta: 0,
          increasesSpend: false,
          campaignIds: [c.id],
        },
        execute: async () => {
          const res = await attempt(() => ctx.backend.deleteKeywords(ctx.accountId, g.id, targets.map((k) => k.id)));
          fresh(ctx);
          const state = await readBack(() => ctx.backend.listKeywords(ctx.accountId, g.id), checks, failedIndexes(res), res);
          return report(verify(checks, res, state), { noun: 'søgeord slettet' });
        },
      };
    },
  }),

  defineWrite({
    name: 'add_negative_keywords',
    kind: 'write',
    description:
      'Add negative keywords to a campaign (omit adGroupId), an ad group, or the whole ACCOUNT (accountLevel: true – blocks them in every campaign; use it for words that are never wanted anywhere, e.g. "brugt", "temu", jobs, free). Match types: Exact or Phrase. Use for search terms that waste spend. The tool refuses negatives that already exist, and when a negative would block one of your own active keywords it lists them and always asks the user first. Reads the negatives back afterwards.',
    schema: z.object({
      campaignId: z.string().optional().describe('Required unless accountLevel is true.'),
      adGroupId: z.string().optional(),
      accountLevel: z.boolean().optional().describe('true = negative keywords on the whole account (all campaigns). Then omit campaignId and adGroupId.'),
      keywords: z.array(z.object({ text: z.string().min(1).max(100), matchType: z.enum(['Exact', 'Phrase']) })).min(1).max(500),
      reason,
    }),
    label: (i) => `Tilføjer ${i.keywords.length} negative søgeord${i.accountLevel ? ' på kontoen' : ''}`,
    async plan(input, ctx) {
      const account = !!input.accountLevel;
      if (account && (input.campaignId || input.adGroupId)) throw new Error('Kontoniveau gælder hele kontoen – udelad campaignId og adGroupId, eller udelad accountLevel.');
      if (!account && !input.campaignId) throw new Error('Angiv campaignId – eller accountLevel: true for negative søgeord på hele kontoen.');
      const c = account ? null : await getCampaign(ctx, input.campaignId!);
      const g = c && input.adGroupId ? await getLiveAdGroup(ctx, c.id, input.adGroupId) : null;
      const target = account ? 'hele kontoen' : g ? `annoncegruppen ${g.name}` : `kampagnen ${c!.name}`;
      const entityType = account ? 'Account' : g ? 'AdGroup' : 'Campaign';
      const entityId = account ? ctx.accountId : g ? g.id : c!.id;
      const cid = c?.id ?? '';
      const key = (n: NegativeKeyword) => `${normalizeKeyword(n.text)}|${n.matchType}`;

      const existing = await ctx.backend.listNegativeKeywords(ctx.accountId, entityType, entityId, cid);
      const have = new Set(existing.map(key));
      const dupes = input.keywords.filter((k) => have.has(key(k)));
      if (dupes.length) throw new Error(`Findes allerede som negative søgeord på ${target}: ${dupes.map((k) => `"${k.text}"`).join(', ')}. Fjern dem fra kaldet.`);
      const inRequest = new Set<string>();
      for (const k of input.keywords) {
        if (inRequest.has(key(k))) throw new Error(`"${k.text}" står to gange i kaldet.`);
        inRequest.add(key(k));
      }

      // Would any of them stop our own active keywords from showing?
      const groups = g
        ? [g]
        : account
          ? (await Promise.all((await getCampaigns(ctx)).filter((x) => isActive(x.status) && x.type === 'Search').map((x) => getAdGroups(ctx, x.id)))).flat().filter((x) => isActive(x.status))
          : (await getAdGroups(ctx, c!.id)).filter((x) => isActive(x.status));
      const positives = (await Promise.all(groups.map((x) => getKeywords(ctx, x.id)))).flat().filter((k) => isActive(k.status));
      const conflicts: string[] = [];
      for (const n of input.keywords) {
        const hit = positives.filter((k) => negativeBlocks(n, k.text));
        if (hit.length) conflicts.push(`"${n.text}" blokerer jeres aktive søgeord ${hit.slice(0, 4).map((k) => `"${k.text}"`).join(', ')}${hit.length > 4 ? ` og ${hit.length - 4} flere` : ''}`);
      }
      const lines: ChangeLine[] = input.keywords.map((k, i) => ({
        entity: 'Negativt søgeord',
        field: `Negativt søgeord · ${MATCH_LABELS[k.matchType]}`,
        after: k.text,
        edit: { path: ['keywords', i, 'text'], maxLength: 100 },
      }));
      const checks: LineCheck<NegativeKeyword[]>[] = input.keywords.map((k, index) => ({
        line: lines[index]!,
        index,
        verify: (s) => (s.some((x) => key(x) === key(k)) ? null : 'blev ikke fundet ved genlæsning'),
      }));
      return {
        plan: {
          kind: 'update',
          title: `Negative søgeord på ${target}`,
          reason: input.reason,
          changes: lines,
          dailyBudgetDelta: 0,
          increasesSpend: false,
          campaignIds: c ? [c.id] : [],
          notes: conflicts,
          approvalReasons: conflicts.length ? ['Nogle af de negative søgeord vil stoppe jeres egne aktive søgeord.'] : [],
        },
        execute: async () => {
          const res = await attempt(() => ctx.backend.addNegativeKeywords(ctx.accountId, entityType, entityId, input.keywords));
          fresh(ctx);
          const state = await readBack(() => ctx.backend.listNegativeKeywords(ctx.accountId, entityType, entityId, cid), checks, failedIndexes(res), res);
          return report(verify(checks, res, state), { noun: 'negative søgeord', warnings: conflicts });
        },
      };
    },
  }),

  defineWrite({
    name: 'remove_negative_keywords',
    kind: 'write',
    description:
      'Remove negative keywords from a campaign (omit adGroupId) or an ad group – e.g. when a negative blocks searches that should show ads. Name them by text (and match type, if the same text exists as both). The tool finds them, shows what goes, removes them and reads the negatives back. Can be undone (adds them again).',
    schema: z.object({
      campaignId: z.string().optional().describe('Required unless accountLevel is true.'),
      adGroupId: z.string().optional(),
      accountLevel: z.boolean().optional().describe('true = remove from the account-level negatives. Then omit campaignId and adGroupId.'),
      keywords: z.array(z.object({ text: z.string().min(1).max(100), matchType: z.enum(['Exact', 'Phrase']).optional() })).min(1).max(500),
      reason,
    }),
    label: (i) => `Fjerner ${i.keywords.length} negative søgeord${i.accountLevel ? ' fra kontoen' : ''}`,
    async plan(input, ctx) {
      const account = !!input.accountLevel;
      if (account && (input.campaignId || input.adGroupId)) throw new Error('Kontoniveau gælder hele kontoen – udelad campaignId og adGroupId, eller udelad accountLevel.');
      if (!account && !input.campaignId) throw new Error('Angiv campaignId – eller accountLevel: true for negative søgeord på hele kontoen.');
      const c = account ? null : await getCampaign(ctx, input.campaignId!);
      const g = c && input.adGroupId ? await getLiveAdGroup(ctx, c.id, input.adGroupId) : null;
      const target = account ? 'hele kontoen' : g ? `annoncegruppen ${g.name}` : `kampagnen ${c!.name}`;
      const entityType = account ? 'Account' : g ? 'AdGroup' : 'Campaign';
      const entityId = account ? ctx.accountId : g ? g.id : c!.id;
      const cid = c?.id ?? '';
      const existing = await ctx.backend.listNegativeKeywords(ctx.accountId, entityType, entityId, cid);
      const found: NegativeKeyword[] = [];
      const missing: string[] = [];
      for (const k of input.keywords) {
        const hits = existing.filter((n) => normalizeKeyword(n.text) === normalizeKeyword(k.text) && (!k.matchType || n.matchType === k.matchType) && !found.includes(n));
        if (hits.length) found.push(...hits);
        else missing.push(`"${k.text}"${k.matchType ? ` (${MATCH_LABELS[k.matchType]})` : ''}`);
      }
      if (!found.length) throw new Error(`Ingen af dem er negative søgeord på ${target}: ${missing.join(', ')}. Se dem med list_negative_keywords.`);
      const lines: ChangeLine[] = found.map((n) => ({ entity: 'Negativt søgeord', entityId, field: `Fjern negativt søgeord · ${MATCH_LABELS[n.matchType]}`, before: n.text, after: 'Fjernet' }));
      const checks: LineCheck<NegativeKeyword[]>[] = found.map((n, index) => ({
        line: lines[index]!,
        index,
        verify: (s) => (s.some((x) => x.id === n.id) ? 'findes stadig ved genlæsning' : null),
      }));
      return {
        plan: {
          kind: 'update',
          title: `Fjern negative søgeord fra ${target}`,
          reason: input.reason,
          changes: lines,
          dailyBudgetDelta: 0,
          increasesSpend: true,
          campaignIds: c ? [c.id] : [],
          notes: [...(missing.length ? [`Ikke fundet på ${target}: ${missing.join(', ')}.`] : []), 'Søgninger, de stoppede, kan igen vise annoncer.'],
          undo: { tool: 'add_negative_keywords', input: { ...(c ? { campaignId: c.id } : { accountLevel: true }), ...(g ? { adGroupId: g.id } : {}), keywords: found.map((n) => ({ text: n.text, matchType: n.matchType })), reason: 'Fortryd' } },
        },
        execute: async () => {
          const res = await attempt(() => ctx.backend.deleteNegativeKeywords(ctx.accountId, entityType, entityId, found.map((n) => n.id!).filter(Boolean)));
          fresh(ctx);
          const state = await readBack(() => ctx.backend.listNegativeKeywords(ctx.accountId, entityType, entityId, cid), checks, failedIndexes(res), res);
          return report(verify(checks, res, state), { noun: 'negative søgeord fjernet' });
        },
      };
    },
  }),

  /* ------------------------------------------------------------------------ ads */
  defineWrite({
    name: 'propose_negative_keywords',
    kind: 'write',
    description: `Propose negative keywords for ONE campaign – found in its search terms, or the ones compare_with_google finds missing compared with Google (use the Microsoft ad group it names for each, or the campaign) – as a table the user ticks on/off (all ticked to start with) – they can also add their own. Use this – not add_negative_keywords – whenever you suggest negatives from search terms. Never mix campaigns in one table: if the user didn't name a campaign, use find_negative_keywords (every campaign in one run) instead. Get the candidates from get_search_terms (every term of the campaign or ad group at once) and put EVERY negative you find in this one call – up to 300; the user unticks what they want to keep, so never hold some back for a later round. Typical negatives: spend or clicks without conversions, irrelevant intent (jobs, free, used, DIY, competitors, other products than the ad group sells). Never propose a term that converts well or matches a product the business sells. Keep each candidate short: text, matchType, adGroupId and a 2–6 word reason – the app fills in the clicks, spend and conversions itself.`,
    schema: z.object({
      campaignId: z.string().describe('The one campaign all the negatives are for.'),
      candidates: z
        .array(
          z.object({
            text: z.string().min(1).max(100).describe('The negative keyword, usually the search term or the unwanted word in it.'),
            matchType: z.enum(['Exact', 'Phrase']).describe('Exact blocks only this search; Phrase blocks every search containing it.'),
            adGroupId: z.string().optional().describe('An ad group in the campaign – omit to add it on the campaign (blocks all its ad groups).'),
            searchTerm: z.string().optional().describe('Leave out – the app finds the search terms the negative blocks.'),
            clicks: z.number().optional().describe('Leave out – filled in by the app.'),
            spend: z.number().optional().describe('Leave out – filled in by the app.'),
            conversions: z.number().optional().describe('Leave out – filled in by the app.'),
            why: z.string().max(120).describe('2–6 Danish words shown in the table, e.g. "Jobsøgning" or "Andet produkt: pengeskab".'),
          }),
        )
        .min(1)
        .max(300),
      reason,
    }),
    label: (i) => (i.candidates?.length ? `Foreslår ${i.candidates.length} negative søgeord` : 'Foreslår negative søgeord'),
    async plan(input, ctx) {
      const c = await getCampaign(ctx, input.campaignId);
      const groups = new Map<string, string>();
      for (const k of input.candidates) {
        if (k.adGroupId && !groups.has(k.adGroupId)) groups.set(k.adGroupId, (await getAdGroup(ctx, c.id, k.adGroupId)).name);
      }
      const where = (k: (typeof input.candidates)[number]) => (k.adGroupId ? groups.get(k.adGroupId)! : 'Hele kampagnen');
      const key = (n: { text: string; matchType: string }) => `${normalizeKeyword(n.text)}|${n.matchType}`;
      const targetOf = (k: (typeof input.candidates)[number]) => k.adGroupId ?? '';
      const readNegatives = (target: string) => ctx.backend.listNegativeKeywords(ctx.accountId, target ? 'AdGroup' : 'Campaign', target || c.id, c.id);

      // What is already there, and which of our own active keywords each candidate would stop.
      const targets = [...new Set(input.candidates.map(targetOf))];
      const existing = new Map(await Promise.all(targets.map(async (t) => [t, new Set((await readNegatives(t)).map(key))] as const)));
      const already = input.candidates.filter((k) => existing.get(targetOf(k))?.has(key(k)));
      const activeGroups = (await getAdGroups(ctx, c.id)).filter((g) => isActive(g.status));
      const positives = (await Promise.all(activeGroups.map((g) => getKeywords(ctx, g.id).then((list) => list.map((k) => ({ ...k, adGroupId: g.id }))))))
        .flat()
        .filter((k) => isActive(k.status));
      const conflicts: string[] = [];
      for (const n of input.candidates) {
        const hit = positives.filter((k) => (!n.adGroupId || k.adGroupId === n.adGroupId) && negativeBlocks(n, k.text));
        if (hit.length) conflicts.push(`"${n.text}" vil stoppe jeres aktive søgeord ${hit.slice(0, 4).map((k) => `"${k.text}"`).join(', ')}${hit.length > 4 ? ` og ${hit.length - 4} flere` : ''} – fjern fluebenet, medmindre det er meningen.`);
      }
      const notes = [...conflicts];
      if (already.length) notes.push(`Findes allerede som negative og springes over: ${already.map((k) => `"${k.text}"`).join(', ')}.`);
      // What each negative would have blocked in the search terms just read (the model doesn't repeat the numbers).
      const blocked = (k: (typeof input.candidates)[number]) => blockedBy(ctx.accountId, c.id, k);
      const lines: ChangeLine[] = input.candidates.map((k) => ({
        entity: 'Negativt søgeord',
        entityId: k.adGroupId ?? c.id,
        field: `Negativt søgeord · ${MATCH_LABELS[k.matchType]} · ${c.name}${k.adGroupId ? ` › ${where(k)}` : ''}`,
        after: k.text,
        cells: {
          // Microsoft's own names, as in the Microsoft Advertising interface.
          matchType: k.matchType,
          target: where(k),
          searchTerm: k.searchTerm && k.searchTerm !== k.text ? k.searchTerm : (blocked(k)?.terms ?? 0) > 1 ? `${blocked(k)!.terms} søgetermer` : null,
          clicks: k.clicks ?? blocked(k)?.clicks ?? null,
          spend: k.spend ?? blocked(k)?.spend ?? null,
          conversions: k.conversions ?? blocked(k)?.conversions ?? null,
          why: k.why,
        },
      }));
      return {
        plan: {
          kind: 'update',
          title: `Negative søgeord · ${c.name}`,
          reason: input.reason,
          changes: lines,
          dailyBudgetDelta: 0,
          increasesSpend: false,
          campaignIds: [c.id],
          notes,
          pick: {
            path: ['candidates'],
            group: 'target',
            tag: 'matchType',
            note: 'why',
            columns: [
              { key: 'target', label: 'Annoncegruppe' },
              { key: 'searchTerm', label: 'Fra søgeterm' },
              { key: 'clicks', label: 'Klik', format: 'number' },
              { key: 'spend', label: 'Forbrug', format: 'money' },
              { key: 'conversions', label: 'Konv.', format: 'number' },
            ],
            add: { label: 'Tilføj manuelle negative søgeord', base: { why: 'Tilføjet manuelt' }, note: 'Tilføjet manuelt', cells: { target: 'Hele kampagnen' } },
            approveLabel: 'Tilføj {n} negative søgeord',
          },
        },
        execute: async () => {
          // One call for the campaign and one per ad group; each candidate keeps its own position.
          const v = { applied: [] as ChangeLine[], appliedIndexes: new Set<number>(), confirmed: [] as string[], rejected: [] as string[], notApplied: [] as string[] };
          const skipped: string[] = [];
          for (const target of targets) {
            const items = input.candidates.map((k, index) => ({ k, index })).filter((x) => targetOf(x.k) === target);
            const before = new Set((await readNegatives(target)).map(key));
            const send = items.filter((x) => !before.has(key(x.k)));
            skipped.push(...items.filter((x) => before.has(key(x.k))).map((x) => `"${x.k.text}" (${where(x.k)})`));
            if (!send.length) continue;
            let failed = new Map<number, string>();
            try {
              const res = await ctx.backend.addNegativeKeywords(ctx.accountId, target ? 'AdGroup' : 'Campaign', target || c.id, send.map((x) => ({ text: x.k.text, matchType: x.k.matchType })));
              failed = new Map((res.failed ?? []).filter((f) => f.index !== null).map((f) => [send[f.index!]!.index, f.message]));
            } catch (e) {
              for (const x of send) failed.set(x.index, e instanceof Error ? e.message : String(e));
            }
            const after = new Set((await readNegatives(target)).map(key));
            for (const x of send) {
              const label = `${x.k.text} (${MATCH_LABELS[x.k.matchType]}, ${where(x.k)})`;
              if (after.has(key(x.k))) {
                v.confirmed.push(label);
                v.applied.push(lines[x.index]!);
                v.appliedIndexes.add(x.index);
              } else if (failed.has(x.index)) v.rejected.push(`${label} – ${failed.get(x.index)}`);
              else v.notApplied.push(`${label} – blev ikke fundet ved genlæsning`);
            }
          }
          fresh(ctx);
          if (!v.confirmed.length && skipped.length && !v.rejected.length && !v.notApplied.length) {
            return { result: { outcome: 'nothing_to_do', alreadyNegative: skipped }, summary: 'Alle fandtes allerede som negative søgeord' };
          }
          return report(v, { noun: 'negative søgeord', warnings: [...conflicts, ...(skipped.length ? [`Fandtes allerede og blev sprunget over: ${skipped.join(', ')}.`] : [])], extra: { campaign: c.name } });
        },
      };
    },
  }),

  defineWrite({
    name: 'create_responsive_search_ad',
    kind: 'write',
    description:
      'Create a responsive search ad in a Search campaign. Run review_ad_copy on the draft first and fix what it flags. keywordHeadline is the ad group\'s main search keyword standing alone (e.g. "Butiksinventar" or "{KeyWord:Butiksinventar}") – it always becomes headline 1, pinned to position 1. Then 7–14 other unique headlines (max 30 characters each, several of them 20 or shorter) that don\'t repeat the keyword alone – at least 8 in all, each saying something different (keyword variants, offer, proof, call to action) – 3–4 unique descriptions (max 90 characters each), final URL (https), optional display paths (max 15 characters each, no spaces; path2 needs path1). Pin as little as possible (the keyword headline and, at most, one or two texts that must always show); never pin descriptions without a reason. Pass `evidence` for every factual claim (price, free shipping, delivery time, guarantee): a quote from the landing page that contains the number and unit. The tool refuses an ad that cannot serve (e.g. every headline pinned to one position) and shows warnings on the approval card. The user can change every pin on the approval card. Write in the language of the campaign (Danish by default) and follow the tone of voice from the business profile. New ads go through Microsoft editorial review before they serve – the tool reads the ad back and reports its editorial status.',
    schema: z.object({
      campaignId: z.string(),
      adGroupId: z.string(),
      keywordHeadline: adText(30, 'Søgeordsoverskriften').describe('The main search keyword alone – always headline 1, pinned to position 1.'),
      headlines: z.array(adText(30, 'Overskrift')).min(2).max(14).describe('The other headlines (headline 2 onwards) – together with the keyword headline at least 8.'),
      headlinePins: z
        .array(z.enum(['', '1', '2', '3']))
        .max(14)
        .optional()
        .describe('Per entry in headlines: "" = any position (default), "1"–"3" = always in that position.'),
      descriptions: z.array(adText(90, 'Beskrivelse')).min(2).max(4),
      descriptionPins: z.array(z.enum(['', '1', '2'])).max(4).optional().describe('Per description: "" = any position (default), "1" or "2". Leave empty unless a text must always show.'),
      evidence: evidenceSchema,
      finalUrl: z.string().url(),
      path1: z.string().max(1000).refine((t) => finalLength(t) <= 15, 'Visningssti må højst være 15 tegn').optional(),
      path2: z.string().max(1000).refine((t) => finalLength(t) <= 15, 'Visningssti må højst være 15 tegn').optional(),
      reason,
    }),
    label: () => 'Opretter responsiv søgeannonce',
    async plan(input, ctx) {
      const c = await getCampaign(ctx, input.campaignId);
      if (c.type !== 'Search') throw new Error(`"${c.name}" er en ${c.type}-kampagne – responsive søgeannoncer bruges kun i søgekampagner.`);
      const g = await getLiveAdGroup(ctx, c.id, input.adGroupId);
      const dup = (list: string[]) => list.filter((x, i) => list.findIndex((y) => y.toLowerCase() === x.toLowerCase()) !== i);
      // The keyword stands alone as headline 1, pinned to position 1.
      const headlines = [input.keywordHeadline, ...input.headlines];
      const headlinePins: PinPosition[] = [1, ...input.headlines.map((_, i) => (Number(input.headlinePins?.[i]) || null) as PinPosition)];
      const descriptionPins: PinPosition[] = input.descriptions.map((_, i) => (Number(input.descriptionPins?.[i]) || null) as PinPosition);
      if (dup(headlines).length) throw new Error(`Overskrifterne skal være forskellige – disse går igen: ${[...new Set(dup(headlines))].map((h) => `"${h}"`).join(', ')}.`);
      if (dup(input.descriptions).length) throw new Error('Beskrivelserne skal være forskellige.');
      if (!/^https?:\/\//i.test(input.finalUrl)) throw new Error('Slut-URL skal starte med https://.');
      if (input.path2 && !input.path1) throw new Error('Visningssti 2 kræver visningssti 1.');
      for (const p of [input.path1, input.path2]) if (p && p.includes('/')) throw new Error(`Visningsstien "${p}" må ikke indeholde skråstreg – brug path1 og path2 til hver sin del.`);
      const notes = await servingBlockers(ctx, c, g);
      // The same review the assistant ran on the draft: an ad that cannot serve is refused, warnings go on the card.
      const review = reviewAd({ headlines, headlinePins, descriptions: input.descriptions, descriptionPins, evidence: input.evidence, finalUrl: input.finalUrl, path1: input.path1, path2: input.path2, ...(await adReviewContext(ctx, c.id, g.id)) });
      const errors = issueLines(review, ['error']);
      if (errors.length) throw new Error(`Annoncen kan ikke oprettes som skrevet: ${errors.join(' ')}`);
      notes.push(...issueLines(review, ['warning']), ...review.issues.filter((i) => i.code === 'shared_position_1').map((i) => i.text));
      const host = (() => {
        try {
          return new URL(input.finalUrl).hostname.replace(/^www\./, '');
        } catch {
          return '';
        }
      })();
      const otherHosts = new Set(
        (await ctx.backend.listAds(ctx.accountId, g.id).catch(() => [])).flatMap((a) => a.finalUrls.map((u) => {
          try {
            return new URL(u).hostname.replace(/^www\./, '');
          } catch {
            return '';
          }
        })),
      );
      otherHosts.delete('');
      if (host && otherHosts.size && !otherHosts.has(host)) notes.push(`Slut-URL'en peger på ${host}, men de andre annoncer i gruppen bruger ${[...otherHosts].join(', ')}. Tjek, at det er den rigtige side.`);
      const lines: ChangeLine[] = [
        {
          entity: 'Annonce',
          field: 'Overskrift 1 · søgeord',
          after: input.keywordHeadline,
          edit: { path: ['keywordHeadline'], maxLength: input.keywordHeadline.includes('{') ? undefined : 30 },
          pin: { value: '1', options: ['', '1', '2', '3'], locked: 'Søgeordet står altid alene i position 1' },
        },
        ...input.headlines.map((h, i) => ({
          entity: 'Annonce',
          field: `Overskrift ${i + 2}`,
          after: h,
          edit: { path: ['headlines', i], maxLength: h.includes('{') ? undefined : 30 },
          pin: { path: ['headlinePins', i], value: input.headlinePins?.[i] ?? '', options: ['', '1', '2', '3'] },
        })),
        ...input.descriptions.map((d, i) => ({
          entity: 'Annonce',
          field: `Beskrivelse ${i + 1}`,
          after: d,
          edit: { path: ['descriptions', i], maxLength: d.includes('{') ? undefined : 90 },
          pin: { path: ['descriptionPins', i], value: input.descriptionPins?.[i] ?? '', options: ['', '1', '2'] },
        })),
        { entity: 'Annonce', field: 'Slut-URL', after: input.finalUrl },
        ...(input.path1 ? [{ entity: 'Annonce', field: 'Visningssti', after: [input.path1, input.path2].filter(Boolean).join('/') }] : []),
      ];
      return {
        plan: {
          kind: 'create',
          title: `Ny annonce i ${g.name}`,
          reason: input.reason,
          changes: lines,
          dailyBudgetDelta: 0,
          increasesSpend: false,
          campaignIds: [c.id],
          notes,
        },
        execute: async () => {
          const res = await ctx.backend.createResponsiveSearchAd(ctx.accountId, g.id, {
            headlines,
            descriptions: input.descriptions,
            headlinePins,
            descriptionPins,
            finalUrl: input.finalUrl,
            path1: input.path1,
            path2: input.path2,
          });
          const id = res.ids?.[0];
          fresh(ctx);
          const all = await ctx.backend.listAds(ctx.accountId, g.id);
          const ad = all.find((a) => a.id === id);
          if (!ad) throw new Error(`Microsoft svarede uden fejl, men annoncen${id ? ` (id ${id})` : ''} blev ikke fundet ved genlæsning. Tjek annoncegruppen i Microsoft Advertising.`);
          const missing = headlines.filter((h) => !ad.headlines.includes(h));
          // Pins as read back (when Microsoft returns them).
          const pinsLost = ad.headlinePins
            ? headlines.filter((h, i) => headlinePins[i] && ad.headlinePins![ad.headlines.indexOf(h)] !== headlinePins[i])
            : [];
          const editorial = editorialNote(ad.editorialStatus, 'Annoncen');
          return {
            result: {
              outcome: 'confirmed',
              verifiedByReadBack: true,
              adId: ad.id,
              status: ad.status,
              editorialStatus: ad.editorialStatus ?? 'ukendt',
              ...(missing.length ? { headlinesNotSaved: missing } : {}),
              pinnedHeadlines: headlines.flatMap((h, i) => (headlinePins[i] ? [{ headline: h, position: headlinePins[i] }] : [])),
              ...(pinsLost.length ? { pinsNotConfirmed: pinsLost } : {}),
              warnings: [...notes, ...(editorial ? [editorial] : [])],
              tips: issueLines(review, ['tip']),
              instruction: 'The ad exists in Microsoft Advertising. Tell the user its editorial status – an ad under review (Inactive) does not serve yet.',
            },
            summary: `Annonce oprettet og bekræftet${editorial ? ' · afventer/afvist redaktionelt' : ''}`,
            undo: { tool: 'update_ads', input: { campaignId: c.id, adGroupId: g.id, changes: [{ adId: ad.id, status: 'Paused' }], reason: 'Fortryd: sæt annoncen på pause' } },
          };
        },
      };
    },
  }),

  defineWrite({
    name: 'update_ads',
    kind: 'write',
    description: 'Pause or activate ads in one ad group. Reads the ads back afterwards; an ad that is disapproved or under editorial review does not serve even when active.',
    schema: z.object({
      campaignId: z.string(),
      adGroupId: z.string(),
      changes: z.array(z.object({ adId: z.string(), status: onOff })).min(1),
      reason,
    }),
    label: (i) => `Ændrer ${i.changes.length} annonce${i.changes.length === 1 ? '' : 'r'}`,
    async plan(input, ctx) {
      const c = await getCampaign(ctx, input.campaignId);
      const g = await getLiveAdGroup(ctx, c.id, input.adGroupId);
      const ads = await ctx.backend.listAds(ctx.accountId, g.id);
      const lines: ChangeLine[] = [];
      const checks: LineCheck<typeof ads>[] = [];
      const notes: string[] = [];
      const undo = new Map<number, Record<string, unknown>>();
      for (const [index, ch] of input.changes.entries()) {
        const a = ads.find((x) => x.id === String(ch.adId));
        if (!a) throw new Error(`Annonce ${ch.adId} findes ikke i annoncegruppe ${g.id}. Brug list_ads for at finde det rigtige id.`);
        if (statusMatches(ch.status, a.status)) continue;
        const name = a.headlines.slice(0, 2).join(' | ') || a.id;
        if (ch.status === 'Active') {
          const ed = editorialNote(a.editorialStatus, `Annoncen "${name}"`);
          if (ed) notes.push(ed);
        }
        const line: ChangeLine = { entity: 'Annonce', entityId: a.id, field: name, before: statusLabel(a.status), after: statusLabel(ch.status) };
        lines.push(line);
        checks.push({
          line,
          index,
          verify: (s) => {
            const now = s.find((x) => x.id === a.id);
            if (statusMatches(ch.status, now?.status)) return null;
            return now?.status === 'Inactive' ? `Inaktiv (redaktionel status: ${now.editorialStatus ?? 'ukendt'})` : statusLabel(now?.status ?? 'findes ikke');
          },
        });
        undo.set(index, { adId: a.id, status: isActive(a.status) ? 'Active' : 'Paused' });
      }
      if (!lines.length) throw new Error('Ingen ændringer – annoncerne har allerede den status.');
      if (input.changes.some((ch) => ch.status === 'Active')) notes.push(...(await servingBlockers(ctx, c, g)));
      const remainingActive = ads.filter((a) => {
        const ch = input.changes.find((x) => String(x.adId) === a.id);
        return ch ? ch.status === 'Active' : isActive(a.status);
      });
      if (!remainingActive.length) notes.push(`Efter ændringen har "${g.name}" ingen aktive annoncer – annoncegruppen viser så slet ingenting.`);
      return {
        plan: {
          kind: 'update',
          title: `Annoncer i ${g.name}`,
          reason: input.reason,
          changes: lines,
          dailyBudgetDelta: 0,
          increasesSpend: false,
          campaignIds: [c.id],
          notes: [...new Set(notes)],
          undo: { tool: 'update_ads', input: { campaignId: c.id, adGroupId: g.id, changes: [...undo.values()], reason: 'Fortryd tidligere ændring' } },
        },
        execute: async () => {
          const res = await attempt(() => ctx.backend.updateAds(ctx.accountId, g.id, input.changes.map((x) => ({ ...x, adId: String(x.adId) }))));
          fresh(ctx);
          const state = await readBack(() => ctx.backend.listAds(ctx.accountId, g.id), checks, failedIndexes(res), res);
          const v = verify(checks, res, state);
          const applied = [...undo.entries()].filter(([i]) => v.appliedIndexes.has(i)).map(([, inv]) => inv);
          return report(v, {
            noun: ['annonce opdateret', 'annoncer opdateret'],
            warnings: notes,
            undo: applied.length ? { tool: 'update_ads', input: { campaignId: c.id, adGroupId: g.id, changes: applied, reason: 'Fortryd tidligere ændring' } } : undefined,
          });
        },
      };
    },
  }),

  /* ------------------------------------------------------------------------ raw */
  defineWrite({
    name: 'microsoft_ads_api',
    kind: 'write',
    description: `Call any Microsoft Advertising REST API v13 operation directly – for everything the other tools do not cover (other ad extensions/assets – not sitelinks, promotions, callouts or price extensions: list_sitelinks / add_sitelinks / add_callouts / add_price_extension / remove_sitelinks, location and device targeting criteria and bid adjustments, audiences, conversion goals, UET tags, shared budgets and negative keyword lists, labels, Bulk …). Use the dedicated tools for campaigns, ad groups, keywords, negatives, ads and product groups – they check feasibility and verify the result. Product groups (product partitions, listing groups) are refused here: read them with list_product_groups, change them with edit_product_groups or match_product_groups_to_google.
ALWAYS look the operation up with find_api_operation first and use exactly the method and path it returns – paths do not always follow a pattern (e.g. GetNegativeKeywordsByEntityIds is POST 'NegativeKeywords/QueryByEntityIds'), and calls to operations that do not exist are refused. The JSON body uses the request element names it lists. Polymorphic objects need a "Type" field with the class name (e.g. BiddingScheme {"Type": "MaxConversionsBiddingScheme"}; ads use the ad type, e.g. "ResponsiveSearch"). Flag combinations are comma-separated. CustomerId and CustomerAccountId headers are added automatically.
Reads (POST to …/Query…, …/Search, or GET) run immediately; every other call needs the user's approval. Writes are NOT verified automatically: after a write, read the entity back with a Query call before telling the user it is done. Account, user and billing administration (customer/billing services) is not allowed. Live accounts only.`,
    schema: z.object({
      service: z.enum(['campaign', 'reporting', 'customer', 'adinsight', 'bulk', 'billing']).describe('campaign = CampaignManagement, customer = CustomerManagement, billing = CustomerBilling'),
      path: z.string().describe("Operation path after /v13/, e.g. 'AdExtensions/QueryByIds' or 'CampaignCriterions'"),
      method: z.enum(['GET', 'POST', 'PUT', 'DELETE']),
      body: z.record(z.string(), z.unknown()).optional(),
      reason,
    }),
    label: (i) => rawCallLabel(i.method, i.path),
    async plan(input, ctx) {
      const path = input.path.replace(/^\/+/, '');
      if (!/^[A-Za-z][A-Za-z0-9]*(\/[A-Za-z][A-Za-z0-9]*)*$/.test(path)) throw new Error(`Ugyldig sti "${input.path}" – brug fx 'AdExtensions/QueryByIds'.`);
      const op = findOperation(input.service, input.method, path);
      if (!op) {
        const samePath = searchOperations(path.replace(/\//g, ' '), 3);
        const hint = samePath.map((o) => `${o.method} ${o.service}/${o.path} (${o.op})`).join('; ');
        throw new Error(`Microsoft Advertising har ingen operation ${input.method} ${input.service}/${path} – kaldet ville fejle. ${hint ? `Mente du: ${hint}? ` : ''}Slå den rigtige operation op med find_api_operation.`);
      }
      const readOnly = isReadOperation(op);
      const body = normalizeRawBody(op, input.body, readOnly);
      const missing = missingRequired(op, body);
      // Product groups only change as a whole tree per ad group (ApplyProductPartitionActions);
      // one raw call per item breaks the tree or does something else than it says.
      if (/ProductPartition|ListingGroup/i.test(`${path} ${JSON.stringify(body ?? {})}`)) {
        throw new Error(
          readOnly
            ? 'Produktgrupper læses med list_product_groups (Shopping) eller compare_with_google (også Performance Max) – ikke med det direkte API.'
            : 'Produktgrupper ændres ikke med det direkte API. Brug edit_product_groups (bestemte varenumre i én annoncegruppe) eller match_product_groups_to_google (som i Google) – sendt samlet pr. annoncegruppe og læst tilbage. Performance Max-listinggrupper også med edit_product_groups (asset group).',
        );
      }
      // Devices, ad schedule and locations have their own tool (Microsoft's "Targets" rules: all three devices at once, no overlaps …).
      const criterionBody = JSON.stringify(body ?? {});
      if (!readOnly && /^(Campaign|AdGroup)Criterions$/i.test(path) && /DeviceCriterion|DayTimeCriterion|"LocationCriterion"|"(Device|DayTime)"/i.test(criterionBody)) {
        throw new Error('Enheder, tidsplan og lokationer sættes med set_campaign_targeting – ikke med det direkte API. Det sender dem i Microsofts format (CriterionType "Targets", alle tre enheder samlet) og læser dem tilbage.');
      }
      // Sitelinks and promotions have their own tools, which check for duplicates on every level.
      if (!readOnly && await touchesSitelinks(ctx, path, body)) {
        throw new Error('Sitelinks, promoveringer, callouts og prisudvidelser ændres med add_sitelinks, add_callouts, add_price_extension og remove_sitelinks – ikke med det direkte API. De tjekker først, om det samme link allerede findes på kontoen, kampagnen eller annoncegruppen, så intet bliver dobbelt, og læser resultatet tilbage.');
      }
      if (!readOnly && input.method === 'POST' && /^AdGroups$/i.test(path)) {
        throw new Error('Annoncegrupper oprettes med create_ad_group (også flere på én gang og i Shopping, hvor de får "Alle produkter" og en produktannonce) – ikke med det direkte API.');
      }
      if (!readOnly && input.method === 'POST' && /^Campaigns$/i.test(path) && /"CampaignType"\s*:\s*"(Search|Shopping)"/i.test(criterionBody)) {
        throw new Error('Søge- og Shopping-kampagner oprettes med create_campaign (med sprog, butik og teamets standard for enheder, tidsplan og lokationer) – ikke med det direkte API.');
      }
      if (readOnly && /Criterions\/QueryByIds$/i.test(path) && body?.CriterionType === 'Targets')
        throw new Error(
          'CriterionType "Targets" bruges kun til at oprette, ændre og slette – læs én type ad gangen (fx "Device", "DayTime", "Location"). Enheder, tidsplan og lokationer læses nemmest med get_campaign_targeting.',
        );
      // A read without the ids/types Microsoft requires only comes back as an error ("The request message is null").
      const missingKeys = missing.filter((m) => /(Id|Ids|Type)$/.test(m));
      if (readOnly && missingKeys.length)
        throw new Error(`${op.op} kræver ${missingKeys.join(', ')} i body (null er tilladt, hvor listen kan være tom). Kaldet er ikke sendt – tilføj felterne og prøv igen.`);
      const run = async () => {
        const send = (b: Record<string, unknown> | undefined) => ctx.backend.rawRequest(ctx.accountId, input.service as MsService, op.path, op.method as 'GET' | 'POST' | 'PUT' | 'DELETE', b);
        // A read with more ids than Microsoft takes per call is sent in parts and put together.
        const big = readOnly ? oversizedIdList(op, body) : null;
        const sendAll = async () => {
          if (!big || !body) return send(body);
          const ids = body[big.key] as unknown[];
          const parts: unknown[] = [];
          for (let i = 0; i < ids.length; i += big.max) parts.push(await send({ ...body, [big.key]: ids.slice(i, i + big.max) }));
          return mergeReadParts(parts);
        };
        const result = await sendAll().catch((e: unknown) => {
          if (missing.length && e instanceof Error) e.message += ` (Dokumentationen for ${op.op} kræver også: ${missing.join(', ')}.)`;
          // Microsoft answers "the request message is null" when it cannot read the body at all.
          if (e instanceof Error && /NullRequest|request message is null/i.test(e.message))
            e.message += ` – Microsoft kunne ikke læse body'en. Det skyldes typisk en ugyldig værdi (fx en enum – CriterionType "Device", ikke "DeviceCriterion"), et forkert feltnavn eller en forkert type. Tjek felterne med find_api_operation.`;
          throw e;
        });
        if (!readOnly) fresh(ctx);
        const text = JSON.stringify(result ?? null);
        const response = text.length > 60_000 ? { truncated: true, json: text.slice(0, 60_000) } : result;
        if (readOnly) return { result: response, summary: `Svar modtaget (${Math.round(text.length / 1024)} kB)` };
        const errors = rawErrors(result);
        if (errors.allFailed) throw new Error(`Microsoft Advertising afviste kaldet – intet blev ændret: ${errors.messages.join(' · ') || 'alle id’er i svaret er tomme'}`);
        return {
          result: {
            outcome: errors.messages.length ? 'partially_applied' : 'sent_unverified',
            ...(errors.messages.length ? { errors: errors.messages } : {}),
            response,
            instruction: 'Microsoft accepted the request, but raw writes are not verified. Read the entity back (a …/Query… call) before you tell the user the change is in place; some settings are accepted without error but ignored.',
          },
          summary: errors.messages.length ? `Sendt – Microsoft meldte ${errors.messages.length} fejl` : 'Sendt uden fejl (ikke verificeret endnu)',
        };
      };
      if (readOnly) return { plan: null, execute: run };
      if (input.service === 'customer' || input.service === 'billing') {
        throw new Error('Ændringer af konti, brugere og fakturering må ikke laves fra chatten – gør det i Microsoft Advertising.');
      }
      const amounts = collectAmounts(body);
      const campaignIds = collectCampaignIds(body);
      const notes: string[] = [`Operation: ${op.op}${op.summary ? ` – ${op.summary}` : ''}`];
      if (missing.length) notes.push(`Dokumentationen kræver disse felter, som mangler i kaldet: ${missing.join(', ')}.`);
      if (ctx.rules.protectedCampaignIds.length && !campaignIds.length) notes.push('Kaldet nævner ingen kampagne-id, så det kan ikke afgøres automatisk, om det rammer en beskyttet kampagne – tjek det selv.');
      return {
        plan: {
          kind: 'raw',
          title: rawCallLabel(input.method, path),
          reason: input.reason,
          changes: [{ entity: 'API-kald', field: `${input.method} ${path}`, after: JSON.stringify(body ?? {}).slice(0, 600) }],
          dailyBudgetDelta: 0,
          increasesSpend: true,
          campaignIds,
          newDailyBudgets: amounts.budgets,
          newBids: amounts.bids,
          notes,
        },
        execute: run,
      };
    },
  }),
];


const CRITERION_TYPE_ALIASES: Record<string, string> = { Devices: 'Device', Schedule: 'DayTime', AdSchedule: 'DayTime', Locations: 'Location' };

/** Microsoft's ad extension types (AdExtensionsTypeFilter) – the REST body only takes these names. */
export const AD_EXTENSION_TYPES = [
  'SitelinkAdExtension', 'CallAdExtension', 'LocationAdExtension', 'ImageAdExtension', 'AppAdExtension', 'ReviewAdExtension', 'CalloutAdExtension',
  'StructuredSnippetAdExtension', 'PriceAdExtension', 'ActionAdExtension', 'PromotionAdExtension', 'FilterLinkAdExtension', 'FlyerAdExtension',
  'VideoAdExtension', 'DisclaimerAdExtension', 'LogoAdExtension', 'LeadFormAdExtension',
];
const ASSOCIATION_TYPES = ['Account', 'Campaign', 'AdGroup'];

/** "Sitelink", "Sitelinks", "Sitelink2AdExtension" (v12), "sitelink_ad_extension" → "SitelinkAdExtension"; null when unknown. */
export function adExtensionType(v: string): string | null {
  const key = v.toLowerCase().replace(/[^a-z]/g, '').replace(/2(?=adextension|$)/, '').replace(/adextensions?$|extensions?$/, '').replace(/s$/, '');
  return AD_EXTENSION_TYPES.find((t) => t.toLowerCase().replace(/adextension$/, '') === key) ?? (key === 'snippet' ? 'StructuredSnippetAdExtension' : null);
}

function associationType(v: string): string | null {
  const key = v.toLowerCase().replace(/[^a-z]/g, '').replace(/s$/, '');
  return ASSOCIATION_TYPES.find((t) => t.toLowerCase() === key) ?? null;
}

/** Ids written as text ("123") → numbers: Microsoft's longs are numbers in JSON, a string fails the whole body. */
function numericIds(v: unknown, key = ''): unknown {
  if (Array.isArray(v)) return v.map((x) => numericIds(x, key));
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v as Record<string, unknown>).map(([k, x]) => [k, numericIds(x, k)]));
  if (typeof v === 'string' && /(^|[a-z])Ids?$/.test(key) && /^\d{1,15}$/.test(v.trim())) return Number(v.trim());
  return v;
}

/**
 * Fixes the body mistakes Microsoft only answers with "The request message is null" (it cannot
 * deserialize the body), before the call is sent:
 * - field names in the wrong case ("accountId" → "AccountId", as the documentation names them),
 * - ids as text ("123" → 123),
 * - the criterion class name as CriterionType ("DeviceCriterion" → "Device"),
 * - ad extension and association types in another spelling ("Sitelink" → "SitelinkAdExtension",
 *   "Campaigns" → "Campaign"); a value Microsoft does not know is refused with the valid ones,
 * - for reads: a documented "null = all" id list that is left out or sent empty.
 */
export function normalizeRawBody(op: MsOperation, body: Record<string, unknown> | undefined, readOnly: boolean): Record<string, unknown> | undefined {
  if (!body && !(readOnly && op.method === 'POST')) return body;
  const named = new Map(op.request.map((r) => [r.name.toLowerCase(), r.name]));
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(body ?? {})) out[named.get(k.toLowerCase()) ?? k] = v;
  Object.assign(out, numericIds(out) as Record<string, unknown>);
  if (typeof out.CriterionType === 'string') {
    const t = out.CriterionType.trim().replace(/^(Biddable|Negative)(Campaign|AdGroup)?/, '').replace(/Criterions?$/, '');
    if (t) out.CriterionType = CRITERION_TYPE_ALIASES[t] ?? t;
  }
  for (const r of op.request) {
    const v = out[r.name];
    if (typeof v !== 'string' && !(Array.isArray(v) && v.every((x) => typeof x === 'string'))) continue;
    const parts = (Array.isArray(v) ? v : v.split(',')).map((x) => x.trim()).filter(Boolean);
    if (/^AdExtensionsTypeFilter$|^AdExtensionType$/.test(r.type) || (r.name === 'AdExtensionType' && !r.type.includes('array'))) {
      const fixed = parts.map((x) => ({ x, t: adExtensionType(x) }));
      const bad = fixed.filter((f) => !f.t).map((f) => f.x);
      if (bad.length) throw new Error(`${r.name} "${bad.join(', ')}" kender Microsoft ikke. Gyldige værdier: ${AD_EXTENSION_TYPES.join(', ')}. Kaldet er ikke sendt.`);
      out[r.name] = fixed.map((f) => f.t).join(', ');
    } else if (r.type === 'AssociationType' && typeof v === 'string') {
      const t = associationType(v);
      if (!t) throw new Error(`${r.name} "${v}" kender Microsoft ikke. Gyldige værdier: ${ASSOCIATION_TYPES.join(', ')}. Kaldet er ikke sendt.`);
      out[r.name] = t;
    }
  }
  if (readOnly) {
    for (const r of op.request) {
      if (!/Ids$/.test(r.name) || !/if this element is null/i.test(r.note)) continue;
      const v = out[r.name];
      if (v === undefined || (Array.isArray(v) && v.length === 0)) out[r.name] = null;
    }
  }
  return out;
}

/** The id list of a read that is longer than Microsoft's limit (100 for most), to send in parts. */
export function oversizedIdList(op: MsOperation, body: Record<string, unknown> | undefined): { key: string; max: number } | null {
  if (!body) return null;
  for (const r of op.request) {
    const v = body[r.name];
    const max = Number(/maximum (?:number of \*?\w+\*? per request is|of) (\d+)/i.exec(r.note)?.[1] ?? (/Ids$/.test(r.name) ? 100 : NaN));
    if (Array.isArray(v) && /Ids$/.test(r.name) && Number.isFinite(max) && v.length > max) return { key: r.name, max };
  }
  return null;
}

/** Joins the answers of a read sent in parts: lists are put together, the rest is taken from the first. */
export function mergeReadParts(parts: unknown[]): unknown {
  const objs = parts.filter((p): p is Record<string, unknown> => !!p && typeof p === 'object' && !Array.isArray(p));
  if (!objs.length) return parts[0] ?? null;
  const out: Record<string, unknown> = { ...objs[0] };
  for (const [k, v] of Object.entries(out)) {
    if (Array.isArray(v)) out[k] = objs.flatMap((o) => (Array.isArray(o[k]) ? (o[k] as unknown[]) : []));
  }
  return out;
}

/** A raw write that adds, attaches or detaches sitelinks or promotions. */
async function touchesSitelinks(ctx: ToolContext, path: string, body: Record<string, unknown> | undefined): Promise<boolean> {
  if (/^AdExtensions$/i.test(path)) return /"Type"\s*:\s*"(Sitelink2?|Promotion|Callout|Price)AdExtension"/i.test(JSON.stringify(body ?? {}));
  if (!/^AdExtensionsAssociations(\/Set)?$/i.test(path)) return false;
  const pairs = Array.isArray(body?.AdExtensionIdToEntityIdAssociations) ? (body.AdExtensionIdToEntityIdAssociations as Record<string, unknown>[]) : [];
  const ids = [...new Set(pairs.map((p) => Number(p?.AdExtensionId)).filter((n) => Number.isFinite(n) && n > 0))].slice(0, 100);
  if (!ids.length) return false;
  const res = (await ctx.backend
    .rawRequest(ctx.accountId, 'campaign', 'AdExtensions/QueryByIds', 'POST', { AccountId: Number(ctx.accountId), AdExtensionIds: ids, AdExtensionType: 'SitelinkAdExtension, PromotionAdExtension, CalloutAdExtension, PriceAdExtension' })
    .catch(() => null)) as { AdExtensions?: unknown[] } | null;
  return (res?.AdExtensions ?? []).some((x) => !!x);
}

/** Errors in a raw write response, and whether nothing at all went through. */
export function rawErrors(result: unknown): { messages: string[]; allFailed: boolean } {
  const r = (result ?? {}) as Record<string, unknown>;
  const list = (v: unknown) => (Array.isArray(v) ? v : v && typeof v === 'object' ? (Object.values(v)[0] as unknown[]) : []) ?? [];
  const errors = [...list(r.PartialErrors), ...list(r.NestedPartialErrors)].filter(Boolean) as Record<string, unknown>[];
  const messages = errors.map((e) => `${e.Index !== undefined && e.Index !== null ? `#${Number(e.Index) + 1}: ` : ''}${String(e.Message ?? e.ErrorCode ?? 'Ukendt fejl')}`);
  const idLists = Object.entries(r).filter(([k, v]) => /Ids$/.test(k) && Array.isArray(list(v)));
  const allFailed = errors.length > 0 && idLists.length > 0 && idLists.every(([, v]) => list(v).every((x) => x === null || x === undefined));
  return { messages, allFailed };
}

/** Finds campaign ids anywhere in a raw request body (for the protected-campaign check). */
function collectCampaignIds(body: unknown, out: string[] = []): string[] {
  if (!body || typeof body !== 'object') return out;
  for (const [k, v] of Object.entries(body as Record<string, unknown>)) {
    if (/^CampaignIds?$/.test(k)) {
      for (const id of Array.isArray(v) ? v : [v]) if (id !== null && id !== undefined) out.push(String(id));
    } else if (v && typeof v === 'object') collectCampaignIds(v, out);
  }
  return out;
}

/** Budgets and bids anywhere in a raw request body, so the spending ceilings still apply. */
export function collectAmounts(body: unknown, out: { budgets: number[]; bids: number[] } = { budgets: [], bids: [] }, parent = ''): { budgets: number[]; bids: number[] } {
  if (!body || typeof body !== 'object') return out;
  for (const [k, v] of Object.entries(body as Record<string, unknown>)) {
    const amount = typeof v === 'number' ? v : v && typeof v === 'object' && typeof (v as Record<string, unknown>).Amount === 'number' ? ((v as Record<string, unknown>).Amount as number) : null;
    if (amount !== null && (k === 'DailyBudget' || (k === 'Amount' && /^Budgets?$/.test(parent)))) out.budgets.push(amount);
    else if (amount !== null && /^(CpcBid|Bid|MaxCpc|CpmBid|CpvBid)$/.test(k)) out.bids.push(amount);
    else if (v && typeof v === 'object') collectAmounts(v, out, Array.isArray(body) ? parent : k);
  }
  return out;
}

export async function totalActiveDailyBudget(ctx: ToolContext): Promise<number> {
  return activeDailyBudget((await getCampaigns(ctx)) as Campaign[]);
}
