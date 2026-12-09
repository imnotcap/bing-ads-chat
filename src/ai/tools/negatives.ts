/**
 * find_negative_keywords – the same run as the "Negative søgeord" page, so the assistant does not
 * have to read thousands of search terms to find the ones the numbers already prove. Its result
 * opens on the page with ticks; what is left (cost money, nothing proven) is for the model to
 * judge by meaning and propose with propose_negative_keywords.
 */
import { z } from 'zod';
import { runNegatives, useNegatives } from '@/features/negatives/run';
import { today } from '@/lib/format';
import { round } from '@/lib/utils';
import { defineRead } from './context';
import { rememberSearchTerms } from './searchTerms';

const MAX_CANDIDATES = 400;
const MAX_UNCLEAR = 600;

export const negativeTools = [
  defineRead({
    name: 'find_negative_keywords',
    kind: 'read',
    description: `Finds negative keywords across EVERY active Search, Shopping and Performance Max campaign in one run – one search term report, fixed rules, no reading of rows needed. Use it whenever the user wants negative keywords for the whole account or several campaigns, or wants search terms "cleaned up" without naming one campaign. Rules: a term (Exact) or a word shared by several terms (Phrase) is a negative when it has so many clicks without a conversion that, at the campaign's conversion rate, it would have converted with 95 % confidence ("sure"), or has cost more than a conversion normally costs ("likely"); plus intent words (jobs, free, used, rent, DIY, info) with spend and no conversions. Nothing that blocks the account's own active keywords, a term that converted, a protected word or an existing negative is ever proposed. The result is shown to the user on the Microsoft Ads → Negative søgeord page with ticks – they add them there (each logged with undo). Don't propose those candidates again with propose_negative_keywords; summarise them (how many, how sure, spend) and point to the page. With unclear: true you also get the terms that cost money without converting but that no rule could prove – judge those by meaning (other products than the ad group sells, competitors, wrong intent) and propose the clear ones with propose_negative_keywords, one table per campaign. Never propose anything the business sells.`,
    schema: z.object({
      days: z.union([z.literal(30), z.literal(90), z.literal(180)]).optional().describe('Period length in days (default 90 – enough clicks to prove anything).'),
      skipRecentDays: z.union([z.literal(0), z.literal(7), z.literal(14)]).optional().describe('Leave out the newest days, whose conversions may not have come in yet (default 7).'),
      campaignIds: z.array(z.string()).optional().describe('Only these campaigns (default: every active one).'),
      protect: z.array(z.string()).optional().describe('Brand or product words that must never become negative – added to the ones saved on the page.'),
      unclear: z.boolean().optional().describe('Also return the unproven terms (cost money, no conversions, no rule could decide) for you to judge by meaning.'),
    }),
    label: () => 'Finder negative søgeord i alle kampagner',
    async run(input, ctx) {
      const store = useNegatives.getState();
      const days = input.days ?? store.days;
      const skipRecent = input.skipRecentDays ?? store.skipRecent;
      const protect = [...new Set([...store.protect, ...(input.protect ?? [])])];
      const run = await runNegatives(ctx.backend, ctx.accountId, today(), {
        days,
        skipRecent,
        protect,
        currency: ctx.currency,
        ...(input.campaignIds?.length ? { campaignIds: input.campaignIds } : {}),
        onReport: (rows) => rememberSearchTerms(ctx.accountId, rows),
      });
      useNegatives.getState().setRun(run);

      const count = (c: string) => run.candidates.filter((x) => x.confidence === c).length;
      const byCampaign = new Map<string, { id: string; name: string; negatives: number; spend: number }>();
      for (const c of run.candidates) {
        const b = byCampaign.get(c.campaignId) ?? { id: c.campaignId, name: c.campaignName, negatives: 0, spend: 0 };
        b.negatives++;
        if (!c.coveredBy) b.spend += c.spend;
        byCampaign.set(c.campaignId, b);
      }
      return {
        result: {
          period: run.range,
          currency: ctx.currency,
          shownOn: 'Microsoft Ads → Negative søgeord (the user ticks and adds them there)',
          totals: {
            campaigns: run.stats.campaigns,
            searchTerms: run.stats.terms,
            spend: round(run.stats.spend, 2),
            spendWithoutConversions: round(run.stats.spendWithoutConversions, 2),
            alreadyBlocked: run.stats.alreadyBlocked,
            candidates: run.candidates.length,
            sure: count('sure'),
            likely: count('likely'),
            review: count('review'),
          },
          campaigns: [...byCampaign.values()].sort((a, b) => b.spend - a.spend).map((b) => ({ ...b, spend: round(b.spend, 2) })),
          columns: ['campaign', 'negative', 'match', 'level', 'confidence', 'kind', 'terms', 'clicks', 'spend', 'conversions'],
          candidates: run.candidates
            .slice(0, MAX_CANDIDATES)
            .map((c) => [c.campaignName, c.text, c.matchType, c.adGroupName ?? 'campaign', c.confidence, c.kind, c.terms, c.clicks, round(c.spend, 2), round(c.conversions, 2)]),
          ...(run.candidates.length > MAX_CANDIDATES ? { candidatesNote: `${run.candidates.length - MAX_CANDIDATES} more on the page` } : {}),
          skipped: run.skipped.length ? { count: run.skipped.length, examples: run.skipped.slice(0, 15).map((s) => `${s.text} (${s.campaignName}): ${s.why}`) } : undefined,
          warnings: run.warnings.length ? run.warnings : undefined,
          ...(input.unclear
            ? {
                unclear: {
                  columns: ['campaignId', 'adGroupId', 'adGroup', 'term', 'clicks', 'spend'],
                  rows: run.unproven.slice(0, MAX_UNCLEAR).map((u) => [u.campaignId, u.adGroupId ?? '', u.adGroupName, u.term, u.clicks, round(u.spend, 2)]),
                  total: run.unproven.length,
                  note: 'Most spend first. No rule could prove these – judge by meaning; omit adGroupId (campaign level) when it is empty.',
                },
              }
            : {}),
        },
        summary: `${run.candidates.length} forslag i ${byCampaign.size} kampagner (${count('sure')} sikre) – vist under Negative søgeord`,
      };
    },
  }),
];
