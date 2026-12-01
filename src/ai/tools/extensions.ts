/**
 * What a full build plan (e.g. "Black Weeks 2026") needs beyond campaigns, ad groups,
 * keywords and ads:
 * - set_location_intent: show ads to people IN the places (Google's "tilstedeværelse") or also to
 *   people interested in them (Microsoft's default).
 * - add_sitelinks / remove_sitelinks / list_sitelinks: sitelinks and a promotion, with their days, on the
 *   account, campaigns or ad groups – never twice the same (sitelinkSets.ts).
 * - check_item_ids: which item ids (varenumre) are in Microsoft's Merchant Center catalogue.
 * Every write is an approval card and is read back from Microsoft.
 */
import { z } from 'zod';
import type { AdExtensionAttachment, AdExtensionInfo, ExtensionReadLevel, LocationIntent, NewAdExtension } from '@/bing/types';
import type { ChangeLine } from '@/stores/activity';
import { today } from '@/lib/format';
import { failedIndexes, readBack, report, verify, type LineCheck } from './checks';
import { defineRead, defineWrite, getAdGroups, getCampaign, getCampaigns, memo } from './context';
import { describeLink, findDuplicates, identical, LEVEL_DA, MAX_SITELINKS, normUrl, sameLink, shownLevel } from './sitelinkSets';

const INTENT_LABEL: Record<LocationIntent, string> = {
  PeopleIn: 'Personer i området (tilstedeværelse)',
  PeopleInOrSearchingForOrViewingPages: 'Personer i eller interesseret i området',
};

/** Microsoft's PromotionOccasion values – each limits the promotion to Microsoft's window for it. */
export const PROMOTION_OCCASIONS = ['BackToSchool','BlackFriday','BoxingDay','Carnival','ChineseNewYear','Christmas','CyberMonday','Diwali','Easter','EidAlAdha','EidAlFitr','EndOfSeason','Epiphany','FallSale','FathersDay','Halloween','Hanukkah','Holi','IndependenceDay','LaborDay','MothersDay','NationalDay','Navratri','NewYears','ParentsDay','Passover','Ramadan','RoshHashanah','SinglesDay','Songkran','SpringSale','StNicholasDay','SummerSale','ValentinesDay','WinterSale','WomensDay','YearEndGift'] as const;
const LANGUAGES: Record<string, string> = { dansk: 'Danish', danish: 'Danish', engelsk: 'English', english: 'English', svensk: 'Swedish', swedish: 'Swedish', norsk: 'Norwegian', norwegian: 'Norwegian', tysk: 'German', german: 'German', finsk: 'Finnish', finnish: 'Finnish' };

const OCCASION_DA: Record<string, string> = { BlackFriday: 'Black Friday', CyberMonday: 'Cyber Monday', Christmas: 'jul', NewYears: 'nytår', BoxingDay: '2. juledag', EndOfSeason: 'sæsonudsalg', WinterSale: 'vinterudsalg', SummerSale: 'sommerudsalg', SpringSale: 'forårsudsalg', FallSale: 'efterårsudsalg', ValentinesDay: 'Valentinsdag', MothersDay: 'Mors dag', FathersDay: 'Fars dag', Easter: 'påske', BackToSchool: 'skolestart', Halloween: 'Halloween' };

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const dk = (iso?: string) => (iso ? iso.split('-').reverse().map((x, i) => (i < 2 ? String(Number(x)) : x)).join('-') : '');
const span = (a?: string, b?: string) => (a || b ? `${a ? dk(a) : 'nu'} – ${b ? dk(b) : 'ingen slut'}` : 'altid');

export const extensionTools = [
  defineWrite({
    name: 'set_location_intent',
    kind: 'write',
    description:
      'Who a campaign\'s locations reach: presence = only people in the places (Google\'s "tilstedeværelse" / "Presence"), presenceOrInterest = also people searching for or interested in them (Microsoft\'s default). Read back from Microsoft.',
    schema: z.object({ campaignId: z.string(), intent: z.enum(['presence', 'presenceOrInterest']), reason: z.string().describe('Why, in Danish – shown on the approval card.') }),
    label: () => 'Sætter placeringsindstilling',
    async plan(input, ctx) {
      const c = await getCampaign(ctx, input.campaignId);
      if (!ctx.backend.getLocationIntent || !ctx.backend.setLocationIntent) throw new Error('Placeringsindstillingen kan kun sættes på den rigtige Microsoft-konto.');
      const want: LocationIntent = input.intent === 'presence' ? 'PeopleIn' : 'PeopleInOrSearchingForOrViewingPages';
      const now = await ctx.backend.getLocationIntent(ctx.accountId, c.id);
      if (now.intent === want) throw new Error(`"${c.name}" viser allerede annoncer til: ${INTENT_LABEL[want].toLowerCase()}.`);
      const line: ChangeLine = { entity: 'Kampagne', entityId: c.id, field: `${c.name} · placeringer gælder`, before: INTENT_LABEL[now.intent], after: INTENT_LABEL[want] };
      const checks: LineCheck<LocationIntent>[] = [{ line, index: 0, verify: (s) => (s === want ? null : INTENT_LABEL[s]) }];
      return {
        plan: { kind: 'update', title: `Placeringer · ${c.name}`, reason: input.reason, changes: [line], dailyBudgetDelta: 0, increasesSpend: want !== 'PeopleIn', campaignIds: [c.id] },
        execute: async () => {
          const res = await ctx.backend.setLocationIntent!(ctx.accountId, c.id, want);
          const state = await readBack(async () => (await ctx.backend.getLocationIntent!(ctx.accountId, c.id)).intent, checks, failedIndexes(res));
          return report(verify(checks, res, state), {
            noun: 'ændring',
            undo: { tool: 'set_location_intent', input: { campaignId: c.id, intent: now.intent === 'PeopleIn' ? 'presence' : 'presenceOrInterest', reason: 'Fortryd placeringsindstilling' } },
          });
        },
      };
    },
  }),

  defineWrite({
    name: 'add_sitelinks',
    kind: 'write',
    description:
      'Add sitelinks and/or one promotion ("Promoveringsaktiv", e.g. "Op til 66 % på Kontormøbler") to the account, a campaign or some of its ad groups – with the days they may show. Levels: scope "account" = on the account (shown in every campaign and ad group without its own), otherwise on the campaign (adGroupIds empty) or on the listed ad groups. Microsoft uses the most specific level: an ad group\'s own sitelinks replace the campaign\'s, a campaign\'s own replace the account\'s. ALWAYS checks for duplicates first: a sitelink to the same page or with the same text as one already on that account/campaign/ad group is skipped (shown on the card), and an identical one in the library is reused instead of created again. Microsoft: sitelink text max 25 characters with descriptions (35 without), the two descriptions max 35 each (both or none), at most 20 sitelinks per account, campaign or ad group; a promotion item max 20 characters, percentOff 66 = 66 % (Microsoft: 10.0 = 10 %), at most 20 promotions per place, one per item (an existing promotion for the same item is skipped). Read back from Microsoft; new extensions are reviewed by Microsoft before they show.',
    schema: z.object({
      scope: z.enum(['campaign', 'account']).optional().describe('account = on the account itself (no campaignId, no adGroupIds). Default campaign.'),
      campaignId: z.string().optional().describe('Required unless scope is account.'),
      sitelinks: z
        .array(
          z.object({
            text: z.string().min(1).max(35).describe('Max 25 characters with descriptions, 35 without.'),
            description1: z.string().max(35).optional(),
            description2: z.string().max(35).optional(),
            finalUrl: z.string().url(),
            adGroupIds: z.array(z.string()).max(100).optional().describe('Attach to these ad groups (empty: the campaign).'),
          }),
        )
        .max(200)
        .optional(),
      promotion: z
        .object({
          item: z.string().min(1).max(20).describe('What is on offer, e.g. "Møbler og inventar".'),
          percentOff: z.number().positive().max(100).optional(),
          amountOff: z.number().positive().optional(),
          upTo: z.boolean().optional().describe('"Op til" in front of the discount ("Op til procentrabat" / "Op til beløbsrabat").'),
          code: z.string().max(15).optional().describe('Promotion code ("Kampagnekode"), if any.'),
          ordersOverAmount: z.number().positive().optional().describe('"Ved køb over" – the order amount the offer needs, in the account currency.'),
          occasion: z.enum(PROMOTION_OCCASIONS).optional().describe('"Anledning": leave out for none ("Ingen"). Black Friday → BlackFriday, Cyber Monday → CyberMonday, jul → Christmas, nytår → NewYears, 2. juledag/mellemjul → BoxingDay, udsalg → EndOfSeason/WinterSale/SummerSale, Valentins → ValentinesDay, mors/fars dag → MothersDay/FathersDay. An occasion limits the promotion to Microsoft\'s window for it – the dates must fall inside it.'),
          language: z.string().optional().describe('"Sprog" – default Danish (Dansk → Danish, Engelsk → English …).'),
          finalUrl: z.string().url(),
          adGroupIds: z.array(z.string()).max(100).optional().describe('Attach to these ad groups (empty: the campaign).'),
        })
        .optional()
        .describe('A promotion ("Promoveringsaktiv", Danish UI: Promovering): e.g. item "Kontormøbler", "Op til procentrabat" 66 % → percentOff 66 + upTo true, "Beløbsrabat" 500 kr → amountOff 500. Dates: startDate/endDate below (the sheet\'s "Slutdato inkl." is the last day).'),
      startDate: isoDate.optional().describe('First day they may show (YYYY-MM-DD).'),
      endDate: isoDate.optional().describe('Last day they may show (YYYY-MM-DD), included.'),
      reason: z.string().describe('Why, in Danish – shown on the approval card.'),
    }),
    label: (i) => `Tilføjer ${[i.sitelinks?.length ? `${i.sitelinks.length} sitelinks` : '', i.promotion ? 'en promovering' : ''].filter(Boolean).join(' og ')}${i.scope === 'account' ? ' på kontoen' : ''}`,
    async plan(input, ctx) {
      const b = ctx.backend;
      if (!b.addAdExtensions || !b.associateAdExtensions || !b.listAdExtensionAssociations) throw new Error('Sitelinks kan kun tilføjes på den rigtige Microsoft-konto.');
      const onAccount = input.scope === 'account';
      if (!onAccount && !input.campaignId) throw new Error('Angiv kampagnen – eller scope "account" for sitelinks på hele kontoen.');
      if (onAccount && [...(input.sitelinks ?? []).flatMap((s) => s.adGroupIds ?? []), ...(input.promotion?.adGroupIds ?? [])].length)
        throw new Error('Sitelinks på kontoen kan ikke samtidig sættes på annoncegrupper – lav to kald.');
      if (!input.sitelinks?.length && !input.promotion) throw new Error('Angiv sitelinks eller en promovering.');
      if (input.endDate && input.endDate < today()) throw new Error('Slutdatoen er passeret.');
      if (input.startDate && input.endDate && input.startDate > input.endDate) throw new Error('Startdatoen ligger efter slutdatoen.');
      if (input.promotion && !input.promotion.percentOff === !input.promotion.amountOff) throw new Error('En promovering skal have enten procent- eller beløbsrabat – ikke begge og ikke ingen.');
      const language = input.promotion?.language ? LANGUAGES[input.promotion.language.trim().toLowerCase()] : 'Danish';
      if (input.promotion && !language) throw new Error(`Sproget "${input.promotion.language}" kendes ikke – brug fx Dansk eller Engelsk.`);
      for (const s of input.sitelinks ?? []) {
        if (!!s.description1 !== !!s.description2) throw new Error(`Sitelinket "${s.text}" skal have begge beskrivelser eller ingen.`);
        if (s.description1 && s.text.length > 25) throw new Error(`Sitelinket "${s.text}" er for langt: med beskrivelser må teksten højst være 25 tegn (35 uden).`);
      }
      const c = onAccount ? null : await getCampaign(ctx, input.campaignId!);
      const groups = c ? await getAdGroups(ctx, c.id) : [];
      const nameOf = new Map(groups.map((g) => [g.id, g.name]));
      for (const id of [...(input.sitelinks ?? []).flatMap((s) => s.adGroupIds ?? []), ...(input.promotion?.adGroupIds ?? [])])
        if (!nameOf.has(String(id))) throw new Error(`Annoncegruppe ${id} findes ikke i "${c!.name}".`);

      // Where each item goes.
      type Place = { level: ExtensionReadLevel; entityId: string; name: string };
      const placeKey = (p: Place) => `${p.level}:${p.entityId}`;
      const placesOf = (adGroupIds?: string[]): Place[] =>
        onAccount
          ? [{ level: 'Account', entityId: ctx.accountId, name: 'kontoen' }]
          : adGroupIds?.length
            ? adGroupIds.map((id) => ({ level: 'AdGroup' as const, entityId: String(id), name: `annoncegruppen "${nameOf.get(String(id))}"` }))
            : [{ level: 'Campaign', entityId: c!.id, name: `kampagnen "${c!.name}"` }];

      const wanted = [
        ...(input.sitelinks ?? []).map((s) => ({
          ext: { kind: 'sitelink' as const, text: s.text, description1: s.description1, description2: s.description2, finalUrl: s.finalUrl, startDate: input.startDate, endDate: input.endDate },
          places: placesOf(s.adGroupIds),
        })),
        ...(input.promotion
          ? [
              {
                ext: {
                  kind: 'promotion' as const,
                  item: input.promotion.item,
                  percentOff: input.promotion.percentOff,
                  amountOff: input.promotion.amountOff,
                  upTo: input.promotion.upTo,
                  code: input.promotion.code,
                  occasion: input.promotion.occasion,
                  ordersOverAmount: input.promotion.ordersOverAmount,
                  finalUrl: input.promotion.finalUrl,
                  language: language!,
                  currency: ctx.currency,
                  startDate: input.startDate,
                  endDate: input.endDate,
                },
                places: placesOf(input.promotion.adGroupIds),
              },
            ]
          : []),
      ];
      const textOf = (e: NewAdExtension) => (e.kind === 'sitelink' ? e.text : e.item);

      // What is there now – on every place involved, and on the levels above (what they show today).
      const read = async (kind: 'sitelink' | 'promotion', level: ExtensionReadLevel, ids: string[]) => (ids.length ? b.listAdExtensionAssociations!(ctx.accountId, kind, level, ids) : []);
      const existing = new Map<string, AdExtensionAttachment[]>();
      const above = { account: 0, campaign: 0 };
      try {
        for (const kind of ['sitelink', 'promotion'] as const) {
          const ps = [...new Map(wanted.filter((w) => w.ext.kind === kind).flatMap((w) => w.places).map((p) => [placeKey(p), p])).values()];
          if (!ps.length && kind === 'promotion') continue;
          for (const level of ['Account', 'Campaign', 'AdGroup'] as const) {
            const ids = ps.filter((p) => p.level === level).map((p) => p.entityId);
            for (const a of await read(kind, level, ids)) existing.set(`${kind}|${level}:${a.entityId}`, [...(existing.get(`${kind}|${level}:${a.entityId}`) ?? []), a]);
          }
          if (kind === 'sitelink' && !onAccount) {
            above.account = (await read('sitelink', 'Account', [ctx.accountId])).length;
            above.campaign = existing.get(`sitelink|Campaign:${c!.id}`)?.length ?? (await read('sitelink', 'Campaign', [c!.id])).length;
          }
        }
      } catch (e) {
        throw new Error(`De eksisterende sitelinks kunne ikke læses, så der kan ikke tjekkes for dubletter – intet er sendt. (${e instanceof Error ? e.message : String(e)})`);
      }

      // Skip what is already there (same page or same text), and repeats within the request.
      const skipped: string[] = [];
      const planned = new Map<string, { text: string; finalUrl?: string }[]>();
      const items: { ext: NewAdExtension; places: Place[]; reuseId?: string }[] = [];
      for (const w of wanted) {
        const link = { text: textOf(w.ext), finalUrl: w.ext.finalUrl };
        const keep: Place[] = [];
        for (const p of w.places) {
          const key = `${w.ext.kind}|${placeKey(p)}`;
          const there = (existing.get(key) ?? []).find((x) => sameLink(x, link, w.ext.kind));
          if (there) skipped.push(`"${link.text}" – ${p.name} har allerede ${w.ext.kind === 'promotion' ? 'en promovering for samme vare' : normUrl(there.finalUrl) === normUrl(link.finalUrl) ? 'et link til samme side' : 'et link med samme tekst'}: ${describeLink(there)}`);
          else if ((planned.get(key) ?? []).some((x) => sameLink(x, link, w.ext.kind))) skipped.push(`"${link.text}" – står flere gange til ${p.name} (samme side eller tekst)`);
          else {
            keep.push(p);
            planned.set(key, [...(planned.get(key) ?? []), link]);
          }
        }
        if (keep.length) items.push({ ext: w.ext, places: keep });
      }
      if (!items.length) throw new Error(`Intet at tilføje – alt findes allerede: ${skipped.join(' · ')}`);
      // Microsoft: at most 20 sitelinks (and 20 promotions) per account, campaign or ad group.
      for (const [key, list] of planned) {
        const kind = key.split('|')[0]!;
        const now = existing.get(key)?.length ?? 0;
        if (now + list.length > MAX_SITELINKS) {
          const p = items.flatMap((i) => i.places).find((x) => key.endsWith(`|${placeKey(x)}`));
          throw new Error(`Microsoft tillader højst ${MAX_SITELINKS} ${kind === 'sitelink' ? 'sitelinks' : 'promoveringer'} pr. konto, kampagne eller annoncegruppe – ${p?.name ?? 'stedet'} har ${now} og ville få ${list.length} til.`);
        }
      }

      // Reuse an identical extension from the library instead of creating it again (only without own dates).
      if (!input.startDate && !input.endDate) {
        const library = new Map<string, AdExtensionInfo[]>();
        for (const kind of ['sitelink', 'promotion'] as const) {
          if (!items.some((i) => i.ext.kind === kind)) continue;
          const lib = b.listAdExtensions ? await b.listAdExtensions(ctx.accountId, kind).catch(() => []) : [];
          library.set(kind, [...lib, ...[...existing].filter(([k]) => k.startsWith(`${kind}|`)).flatMap(([, v]) => v)]);
        }
        for (const it of items) {
          if (it.ext.kind !== 'sitelink') continue;
          const want = { text: it.ext.text, description1: it.ext.description1, description2: it.ext.description2, finalUrl: it.ext.finalUrl };
          const same = (library.get('sitelink') ?? []).filter((x) => !x.scheduled && !/disapproved|deleted/i.test(x.status ?? '') && identical(x, want)).sort((a, z) => Number(a.extensionId) - Number(z.extensionId))[0];
          if (same) it.reuseId = same.extensionId;
        }
      }

      const where = (it: (typeof items)[number]) => it.places.map((p) => (p.level === 'AdGroup' ? nameOf.get(p.entityId) : p.level === 'Account' ? 'Hele kontoen' : 'Hele kampagnen')).join(', ');
      const lines: ChangeLine[] = items.map((it) => ({
        entity: LEVEL_DA[it.places[0]!.level],
        field: `${it.ext.kind === 'sitelink' ? 'Sitelink' : 'Promovering'} · ${where(it)}`,
        after:
          (it.ext.kind === 'sitelink'
            ? `${it.ext.text}${it.ext.description1 ? ` – ${it.ext.description1} / ${it.ext.description2}` : ''} → ${it.ext.finalUrl}`
            : `${it.ext.upTo ? 'Op til ' : ''}${it.ext.percentOff ? `${it.ext.percentOff} %` : `${it.ext.amountOff} ${ctx.currency}`} på ${it.ext.item}${it.ext.ordersOverAmount ? ` ved køb over ${it.ext.ordersOverAmount} ${ctx.currency}` : ''}${it.ext.code ? ` (kode ${it.ext.code})` : ''}${it.ext.occasion ? ` · anledning: ${OCCASION_DA[it.ext.occasion] ?? it.ext.occasion}` : ''}${it.ext.language !== 'Danish' ? ` · sprog: ${it.ext.language}` : ''} → ${it.ext.finalUrl}`) + (it.reuseId ? ' (genbruger det eksisterende fra biblioteket)' : ''),
        cells: { group: where(it) },
      }));

      // What changes in what is shown: the most specific level wins.
      const notes = [`Vises ${span(input.startDate, input.endDate)}. Microsoft gennemgår nye udvidelser, før de vises.`];
      if (skipped.length) notes.push(`Springes over (dubletter): ${skipped.join(' · ')}`);
      if (onAccount) notes.push('Kontoens sitelinks vises kun i kampagner og annoncegrupper, der ikke har deres egne.');
      else {
        const campaignGetsFirst = items.some((i) => i.ext.kind === 'sitelink' && i.places.some((p) => p.level === 'Campaign')) && !above.campaign;
        if (campaignGetsFirst && above.account) notes.push(`"${c!.name}" viser i dag kontoens ${above.account} sitelinks. Når kampagnen får sine egne, vises kun kampagnens.`);
        const firstInGroups = [...new Set(items.filter((i) => i.ext.kind === 'sitelink').flatMap((i) => i.places).filter((p) => p.level === 'AdGroup' && !existing.get(`sitelink|AdGroup:${p.entityId}`)?.length).map((p) => p.entityId))];
        if (firstInGroups.length && (above.campaign || above.account))
          notes.push(`${firstInGroups.map((id) => nameOf.get(id)).join(', ')} viser i dag ${above.campaign ? `kampagnens ${above.campaign}` : `kontoens ${above.account}`} sitelinks. Med egne sitelinks vises kun annoncegruppens.`);
      }

      return {
        plan: {
          kind: 'create',
          title: `${[input.sitelinks?.length ? 'Sitelinks' : '', input.promotion ? 'promovering' : ''].filter(Boolean).join(' og ').replace(/^p/, 'P')} · ${c ? c.name : 'hele kontoen'}`,
          reason: input.reason,
          changes: lines,
          dailyBudgetDelta: 0,
          increasesSpend: false,
          campaignIds: c ? [c.id] : [],
          notes,
        },
        execute: async () => {
          const toCreate = items.map((it, i) => ({ it, i })).filter(({ it }) => !it.reuseId);
          const created = toCreate.length ? await b.addAdExtensions!(ctx.accountId, toCreate.map(({ it }) => it.ext)) : { ids: [], failed: [] };
          const ids: (string | null)[] = items.map((it) => it.reuseId ?? null);
          const failedAt = new Set((created.failed ?? []).map((f) => f.index));
          let k = 0;
          toCreate.forEach(({ i }, n) => (ids[i] = failedAt.has(n) ? null : (created.ids?.[k++] ?? null)));
          const createFailed = { failed: (created.failed ?? []).map((f) => ({ ...f, index: f.index === null ? null : toCreate[f.index]!.i })) };

          // Attach: per level, each extension to its places.
          const pairs: Record<ExtensionReadLevel, { extensionId: string; entityId: string }[]> = { Account: [], Campaign: [], AdGroup: [] };
          items.forEach((it, i) => {
            const id = ids[i];
            if (id) for (const p of it.places) pairs[p.level].push({ extensionId: id, entityId: p.entityId });
          });
          const attachErrors: string[] = [];
          for (const level of ['Account', 'Campaign', 'AdGroup'] as const) {
            if (!pairs[level].length) continue;
            const r = await b.associateAdExtensions!(ctx.accountId, pairs[level], level).catch((e: unknown) => ({ failed: [{ index: null, message: e instanceof Error ? e.message : String(e) }] }));
            attachErrors.push(...(r.failed ?? []).map((f) => f.message));
          }
          // Read back what is attached where.
          type State = Map<string, Set<string>>;
          const readState = async (): Promise<State> => {
            const out: State = new Map();
            for (const kind of ['sitelink', 'promotion'] as const)
              for (const level of ['Account', 'Campaign', 'AdGroup'] as const) {
                const entities = [...new Set(items.filter((it) => it.ext.kind === kind).flatMap((it) => it.places).filter((p) => p.level === level).map((p) => p.entityId))];
                for (const a of await read(kind, level, entities).catch(() => [])) out.set(a.extensionId, (out.get(a.extensionId) ?? new Set()).add(`${level}:${a.entityId}`));
              }
            return out;
          };
          const checks: LineCheck<State>[] = items.map((it, i) => ({
            line: lines[i]!,
            index: i,
            verify: (s) => {
              const id = ids[i];
              if (!id) return 'ikke oprettet';
              const at = s.get(id) ?? new Set<string>();
              const missing = it.places.filter((p) => !at.has(placeKey(p)));
              return missing.length ? `ikke tilknyttet ${missing.map((m) => m.name).join(', ')}` : null;
            },
          }));
          const state = await readBack(readState, checks, failedIndexes(createFailed));
          return report(verify(checks, createFailed, state), {
            noun: ['udvidelse', 'udvidelser'],
            warnings: [...(skipped.length ? [`Sprunget over, fordi de findes i forvejen: ${skipped.join(' · ')}`] : []), ...attachErrors.map((e) => `Tilknytning: ${e}`), 'Nye sitelinks og promoveringer afventer Microsofts godkendelse, før de vises.'],
          });
        },
      };
    },
  }),

  defineWrite({
    name: 'remove_sitelinks',
    kind: 'write',
    description:
      'Take sitelinks (or promotions) off the account, a campaign or ad groups – the extension stays in the library and nothing else changes. Either list them (extensionId and where, from list_sitelinks) or set duplicates: true to remove every duplicate (same page or same text on the same account/campaign/ad group – the oldest is kept). Without campaignId, duplicates covers the account and every campaign; with it, the campaign and its ad groups. Read back from Microsoft.',
    schema: z.object({
      campaignId: z.string().optional(),
      kind: z.enum(['sitelink', 'promotion']).optional().describe('Default sitelink.'),
      duplicates: z.boolean().optional(),
      remove: z
        .array(z.object({ extensionId: z.string(), from: z.enum(['account', 'campaign', 'adGroup']), adGroupId: z.string().optional().describe('With from adGroup.') }))
        .max(500)
        .optional(),
      reason: z.string().describe('Why, in Danish – shown on the approval card.'),
    }),
    label: (i) => (i.duplicates ? 'Fjerner dublerede sitelinks' : `Fjerner ${i.remove?.length ?? 0} sitelinks`),
    async plan(input, ctx) {
      const b = ctx.backend;
      if (!b.removeAdExtensionAssociations || !b.listAdExtensionAssociations) throw new Error('Sitelinks kan kun fjernes på den rigtige Microsoft-konto.');
      if (!input.duplicates && !input.remove?.length) throw new Error('Angiv hvilke sitelinks der skal fjernes – eller duplicates: true.');
      const kind = input.kind ?? 'sitelink';
      const c = input.campaignId ? await getCampaign(ctx, input.campaignId) : null;
      const campaigns = c ? [c] : await getCampaigns(ctx);
      const campaignName = new Map(campaigns.map((x) => [x.id, x.name]));
      const groups = c ? await getAdGroups(ctx, c.id) : [];
      const groupName = new Map(groups.map((g) => [g.id, g.name]));

      // Everything attached at the levels involved.
      const now = new Map<ExtensionReadLevel, AdExtensionAttachment[]>();
      const read = async (level: ExtensionReadLevel, ids: string[]) => (ids.length ? b.listAdExtensionAssociations!(ctx.accountId, kind, level, ids) : []);
      now.set('Account', await read('Account', [ctx.accountId]));
      now.set('Campaign', await read('Campaign', campaigns.map((x) => x.id)));
      now.set('AdGroup', await read('AdGroup', groups.map((g) => g.id)));

      const placeName = (level: ExtensionReadLevel, id: string) =>
        level === 'Account' ? 'Kontoen' : level === 'Campaign' ? (campaignName.get(id) ?? `kampagne ${id}`) : (groupName.get(id) ?? `annoncegruppe ${id}`);
      type Removal = { level: ExtensionReadLevel; item: AdExtensionAttachment; why: string };
      const removals: Removal[] = [];
      if (input.duplicates) {
        for (const level of ['Account', 'Campaign', 'AdGroup'] as const)
          for (const set of findDuplicates(now.get(level) ?? [], kind))
            for (const x of set.remove) removals.push({ level, item: x, why: `dublet af "${describeLink(set.keep)}" (beholdes)` });
      }
      for (const r of input.remove ?? []) {
        const level: ExtensionReadLevel = r.from === 'account' ? 'Account' : r.from === 'campaign' ? 'Campaign' : 'AdGroup';
        if (level !== 'Account' && !c) throw new Error('Angiv kampagnen for sitelinks på en kampagne eller annoncegruppe.');
        if (level === 'AdGroup' && !r.adGroupId) throw new Error(`Angiv annoncegruppen for sitelink ${r.extensionId}.`);
        const entityId = level === 'Account' ? ctx.accountId : level === 'Campaign' ? c!.id : String(r.adGroupId);
        const item = (now.get(level) ?? []).find((x) => x.extensionId === String(r.extensionId) && x.entityId === entityId);
        if (!item) throw new Error(`Sitelink ${r.extensionId} sidder ikke på ${placeName(level, entityId)} – læs listen igen med list_sitelinks.`);
        if (!removals.some((x) => x.level === level && x.item.extensionId === item.extensionId && x.item.entityId === item.entityId)) removals.push({ level, item, why: '' });
      }
      if (!removals.length) throw new Error(input.duplicates ? `Ingen dubletter fundet${c ? ` i "${c.name}"` : ' på kontoen eller i kampagnerne'} – intet at fjerne.` : 'Intet at fjerne.');

      const lines: ChangeLine[] = removals.map((r) => ({
        entity: LEVEL_DA[r.level],
        entityId: r.item.entityId,
        field: `${kind === 'sitelink' ? 'Sitelink' : 'Promovering'} · ${placeName(r.level, r.item.entityId)}`,
        before: `${describeLink(r.item)}${r.why ? ` – ${r.why}` : ''}`,
        after: 'Fjernet',
      }));
      const left = (level: ExtensionReadLevel, entityId: string) => (now.get(level) ?? []).filter((x) => x.entityId === entityId).length - removals.filter((r) => r.level === level && r.item.entityId === entityId).length;
      const emptied = [...new Set(removals.map((r) => `${r.level}|${r.item.entityId}`))].filter((k) => {
        const [level, id] = k.split('|') as [ExtensionReadLevel, string];
        return left(level, id) === 0;
      });
      const notes = ['Sitelinket bliver i biblioteket og kan sættes på igen – kun tilknytningen fjernes.'];
      if (emptied.length) notes.push(`${emptied.map((k) => placeName(k.split('|')[0] as ExtensionReadLevel, k.split('|')[1]!)).join(', ')} har derefter ingen egne – så vises sitelinks fra niveauet over (kampagne eller konto), hvis der er nogen.`);

      return {
        plan: { kind: 'delete', title: `Fjern ${removals.length} ${kind === 'sitelink' ? 'sitelinks' : 'promoveringer'} · ${c ? c.name : 'kontoen'}`, reason: input.reason, changes: lines, dailyBudgetDelta: 0, increasesSpend: false, campaignIds: c ? [c.id] : [], notes },
        execute: async () => {
          const failed: { index: number | null; message: string }[] = [];
          for (const level of ['Account', 'Campaign', 'AdGroup'] as const) {
            const mine = removals.map((r, i) => ({ r, i })).filter(({ r }) => r.level === level);
            if (!mine.length) continue;
            const res = await b.removeAdExtensionAssociations!(ctx.accountId, mine.map(({ r }) => ({ extensionId: r.item.extensionId, entityId: r.item.entityId })), level).catch((e: unknown) => ({
              failed: mine.map((_, n) => ({ index: n, message: e instanceof Error ? e.message : String(e) })),
            }));
            failed.push(...(res.failed ?? []).map((f) => ({ ...f, index: f.index === null ? null : mine[f.index]!.i })));
          }
          type State = Set<string>;
          const readState = async (): Promise<State> => {
            const out: State = new Set();
            for (const level of ['Account', 'Campaign', 'AdGroup'] as const) {
              const ids = [...new Set(removals.filter((r) => r.level === level).map((r) => r.item.entityId))];
              for (const a of await read(level, ids).catch(() => [])) out.add(`${level}|${a.extensionId}|${a.entityId}`);
            }
            return out;
          };
          const checks: LineCheck<State>[] = removals.map((r, i) => ({ line: lines[i]!, index: i, verify: (s) => (s.has(`${r.level}|${r.item.extensionId}|${r.item.entityId}`) ? 'sidder der stadig' : null) }));
          const res = { failed };
          const state = await readBack(readState, checks, failedIndexes(res));
          return report(verify(checks, res, state), { noun: ['sitelink fjernet', 'sitelinks fjernet'] });
        },
      };
    },
  }),

  defineRead({
    name: 'check_item_ids',
    kind: 'read',
    description:
      'Which item ids (varenumre / Merchant Item IDs) exist in Microsoft\'s Merchant Center catalogue – before Shopping ad groups are built on them. Returns the matched ids with their catalogue titles and the ones not found (often a different case or a missing leading letter: the closest catalogue ids are suggested). Reads the whole catalogue once per conversation.',
    schema: z.object({ itemIds: z.array(z.string().min(1).max(100)).min(1).max(3000) }),
    label: (i) => `Tjekker ${i.itemIds.length} varenumre mod kataloget`,
    async run(input, ctx) {
      if (!ctx.backend.catalogItems) throw new Error('Kataloget kan kun læses på den rigtige Microsoft-konto.');
      const catalog = await memo(ctx, 'catalog-items', () => ctx.backend.catalogItems!(ctx.accountId));
      const ids = [...new Set(input.itemIds.map((x) => x.trim()).filter(Boolean))];
      const found = ids.filter((id) => catalog.has(id.toLowerCase()));
      const missing = ids.filter((id) => !catalog.has(id.toLowerCase()));
      const keys = [...catalog.keys()];
      const near = (id: string) => {
        const k = id.toLowerCase().replace(/^[a-z]/, '');
        return keys.filter((x) => x.replace(/^[a-z]/, '') === k).slice(0, 2);
      };
      return {
        result: {
          catalogSize: catalog.size,
          matched: found.length,
          notFound: missing.length,
          matchedItems: found.slice(0, 400).map((id) => ({ id: catalog.get(id.toLowerCase())!.id, title: catalog.get(id.toLowerCase())!.title })),
          notFoundItems: missing.map((id) => ({ id, ...(near(id).length ? { closest: near(id) } : {}) })),
          note: 'Matching ignores upper/lower case; Microsoft stores the id as the feed writes it. Build product groups only on matched ids, and list the others for the user.',
        },
        summary: `${found.length} af ${ids.length} varenumre findes i kataloget`,
      };
    },
  }),

  defineRead({
    name: 'list_sitelinks',
    kind: 'read',
    description:
      'The sitelinks (and promotions) on the account, a campaign and its ad groups – with extension ids, text, descriptions and page, which level each ad group actually shows (Microsoft uses the most specific: ad group > campaign > account), and duplicates (same page or same text on the same place). Without campaignId: the account\'s own and every campaign\'s, with duplicates – use it to find duplicates across the account. Use it before add_sitelinks / remove_sitelinks.',
    schema: z.object({ campaignId: z.string().optional().describe('Omit for the whole account (account level and every campaign, not ad groups).') }),
    label: (i) => (i.campaignId ? 'Henter sitelinks' : 'Henter sitelinks for hele kontoen'),
    async run(input, ctx) {
      const b = ctx.backend;
      if (!b.listAdExtensionAssociations) throw new Error('Sitelinks kan kun læses på den rigtige Microsoft-konto.');
      const c = input.campaignId ? await getCampaign(ctx, input.campaignId) : null;
      const campaigns = c ? [c] : await getCampaigns(ctx);
      const groups = c ? await getAdGroups(ctx, c.id) : [];
      const groupName = new Map(groups.map((g) => [g.id, g.name]));
      const campaignName = new Map(campaigns.map((x) => [x.id, x.name]));
      const read = async (kind: 'sitelink' | 'promotion') => ({
        account: await b.listAdExtensionAssociations!(ctx.accountId, kind, 'Account', [ctx.accountId]),
        campaign: campaigns.length ? await b.listAdExtensionAssociations!(ctx.accountId, kind, 'Campaign', campaigns.map((x) => x.id)) : [],
        adGroups: groups.length ? await b.listAdExtensionAssociations!(ctx.accountId, kind, 'AdGroup', groups.map((g) => g.id)) : [],
      });
      const [sl, pr] = await Promise.all([read('sitelink'), read('promotion')]);
      const show = (x: AdExtensionAttachment) => ({
        extensionId: x.extensionId,
        text: x.text,
        ...(x.description1 ? { descriptions: `${x.description1} / ${x.description2 ?? ''}` } : {}),
        ...(x.finalUrl ? { url: x.finalUrl } : {}),
        ...(x.status ? { status: x.status } : {}),
      });
      const dupes = (level: ExtensionReadLevel, list: AdExtensionAttachment[], kind: 'sitelink' | 'promotion' = 'sitelink') =>
        findDuplicates(list, kind).map((d) => ({
          kind,
          where: level === 'Account' ? 'Konto' : level === 'Campaign' ? `Kampagne: ${campaignName.get(d.entityId) ?? d.entityId}` : `Annoncegruppe: ${groupName.get(d.entityId) ?? d.entityId}`,
          keep: show(d.keep),
          duplicates: d.remove.map(show),
        }));
      const duplicates = [...dupes('Account', sl.account), ...dupes('Campaign', sl.campaign), ...dupes('AdGroup', sl.adGroups), ...dupes('Account', pr.account, 'promotion'), ...dupes('Campaign', pr.campaign, 'promotion'), ...dupes('AdGroup', pr.adGroups, 'promotion')];
      const count = (list: AdExtensionAttachment[], id: string) => list.filter((x) => x.entityId === id).length;
      const dupNote = duplicates.length ? ` · ${duplicates.reduce((n, d) => n + d.duplicates.length, 0)} dubletter` : '';
      if (!c) {
        return {
          result: {
            account: { sitelinks: sl.account.map(show), promotions: pr.account.map(show) },
            campaigns: campaigns.map((x) => ({
              campaign: x.name,
              campaignId: x.id,
              ownSitelinks: count(sl.campaign, x.id),
              shows: count(sl.campaign, x.id) ? 'its own (or its ad groups\' own)' : sl.account.length ? 'the account\'s (unless its ad groups have their own)' : 'none at campaign/account level',
              sitelinks: sl.campaign.filter((s) => s.entityId === x.id).map(show),
              promotions: pr.campaign.filter((s) => s.entityId === x.id).map(show),
            })),
            duplicates,
            note: 'Microsoft uses the most specific level: ad group > campaign > account. Ad groups are not read here – call with campaignId for them. Duplicates: remove_sitelinks duplicates: true (the oldest is kept).',
          },
          summary: `${sl.account.length} på kontoen · ${sl.campaign.length} i ${campaigns.length} kampagner${dupNote}`,
        };
      }
      const own = count(sl.campaign, c.id);
      return {
        result: {
          campaign: c.name,
          sitelinks: {
            account: sl.account.map(show),
            campaign: sl.campaign.map(show),
            adGroups: groups.map((g) => ({
              adGroup: g.name,
              adGroupId: g.id,
              shows: { AdGroup: 'its own', Campaign: 'the campaign\'s', Account: 'the account\'s', none: 'none' }[shownLevel(count(sl.adGroups, g.id), own, sl.account.length) ?? 'none'],
              own: sl.adGroups.filter((s) => s.entityId === g.id).map(show),
            })).filter((g) => g.own.length || g.shows !== 'the campaign\'s'),
          },
          promotions: { account: pr.account.map(show), campaign: pr.campaign.map(show), adGroups: pr.adGroups.map((x) => ({ ...show(x), adGroup: groupName.get(x.entityId) ?? x.entityId })) },
          campaignShows: own ? 'its own sitelinks' : sl.account.length ? 'the account\'s sitelinks (inherited)' : 'no sitelinks',
          duplicates,
          note: 'Microsoft uses the most specific level: an ad group\'s own sitelinks replace the campaign\'s, and the campaign\'s replace the account\'s – they do not show together. Ad groups that simply show the campaign\'s are left out of the list. Duplicates: remove_sitelinks duplicates: true (the oldest is kept).',
        },
        summary: `${sl.account.length + sl.campaign.length + sl.adGroups.length} sitelinks · ${c.name}${dupNote}`,
      };
    },
  }),
];
