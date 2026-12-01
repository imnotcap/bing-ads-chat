/**
 * Puts ad extensions (sitelinks, promotions, callouts, price extensions) on the account, a
 * campaign or ad groups – the one engine behind add_sitelinks, add_callouts and
 * add_price_extension, so every kind gets the same checks:
 * - reads what is attached first, and skips anything already there (sitelinkSets.ts → sameLink),
 * - Microsoft's limit of 20 per kind and place, counting what is there,
 * - reuses an identical sitelink or callout from the library instead of creating it again,
 * - says what stops showing (the most specific level wins) and what does not show yet,
 * - attaches, and reads back where each one sits.
 */
import type { AdExtensionAttachment, AdExtensionInfo, AdExtensionKind, ExtensionReadLevel, NewAdExtension } from '@/bing/types';
import type { ChangeLine } from '@/stores/activity';
import type { ChangePlan } from '../guardrails';
import { failedIndexes, readBack, report, verify, type LineCheck } from './checks';
import type { ExecutionResult, ToolContext } from './context';
import { describeLink, identical, LEVEL_DA, MAX_SITELINKS, normText, normUrl, sameLink } from './sitelinkSets';

export const KIND_DA: Record<AdExtensionKind, { one: string; many: string }> = {
  sitelink: { one: 'Sitelink', many: 'sitelinks' },
  promotion: { one: 'Promovering', many: 'promoveringer' },
  callout: { one: 'Callout', many: 'callouts' },
  price: { one: 'Prisudvidelse', many: 'prisudvidelser' },
};

/** Microsoft shows callouts only when at least two sit on the same place. */
export const MIN_CALLOUTS = 2;

export interface Place {
  level: ExtensionReadLevel;
  entityId: string;
  name: string;
}

export interface Target {
  onAccount: boolean;
  campaign: { id: string; name: string } | null;
  /** Ad group id → name, for the campaign's groups. */
  groupName: Map<string, string>;
}

export const placeKey = (p: Place) => `${p.level}:${p.entityId}`;

/** The account, the campaign, or the listed ad groups. */
export function placesOf(ctx: ToolContext, t: Target, adGroupIds?: string[]): Place[] {
  if (t.onAccount) return [{ level: 'Account', entityId: ctx.accountId, name: 'kontoen' }];
  if (adGroupIds?.length) return adGroupIds.map((id) => ({ level: 'AdGroup' as const, entityId: String(id), name: `annoncegruppen "${t.groupName.get(String(id)) ?? id}"` }));
  return [{ level: 'Campaign', entityId: t.campaign!.id, name: `kampagnen "${t.campaign!.name}"` }];
}

/** What identifies an extension for the duplicate check: its text, and its page where it has one. */
export function linkOf(e: NewAdExtension): { text: string; finalUrl?: string } {
  if (e.kind === 'sitelink') return { text: e.text, finalUrl: e.finalUrl };
  if (e.kind === 'promotion') return { text: e.item, finalUrl: e.finalUrl };
  if (e.kind === 'callout') return { text: e.text };
  return { text: `${e.type}: ${e.rows.map((r) => r.header).join(', ')}`, finalUrl: e.rows[0]?.finalUrl };
}

const dk = (iso?: string) => (iso ? iso.split('-').reverse().map((x, i) => (i < 2 ? String(Number(x)) : x)).join('-') : '');
export const span = (a?: string, b?: string) => (a || b ? `${a ? dk(a) : 'nu'} – ${b ? dk(b) : 'ingen slut'}` : 'altid');

function why(kind: AdExtensionKind, there: { text: string; finalUrl?: string }, link: { text: string; finalUrl?: string }): string {
  if (kind === 'promotion') return 'en promovering for samme vare';
  if (kind === 'callout') return 'den samme callout';
  if (kind === 'price') return 'en prisudvidelse med samme type og overskrifter';
  return normUrl(there.finalUrl) && normUrl(there.finalUrl) === normUrl(link.finalUrl) ? 'et link til samme side' : 'et link med samme tekst';
}

export interface AttachInput {
  target: Target;
  wanted: { ext: NewAdExtension; places: Place[] }[];
  /** One line per item on the card. */
  describe: (e: NewAdExtension) => string;
  title: string;
  reason: string;
  startDate?: string;
  endDate?: string;
}

export async function planAttach(ctx: ToolContext, input: AttachInput): Promise<{ plan: ChangePlan; execute: () => Promise<ExecutionResult> }> {
  const b = ctx.backend;
  if (!b.addAdExtensions || !b.associateAdExtensions || !b.listAdExtensionAssociations) throw new Error('Udvidelser kan kun tilføjes på den rigtige Microsoft-konto.');
  const { target, wanted } = input;
  const c = target.campaign;
  const kinds = [...new Set(wanted.map((w) => w.ext.kind))];
  const many = (k: AdExtensionKind) => KIND_DA[k].many;

  // What is there now – on every place involved, and on the levels above (what they show today).
  const read = async (kind: AdExtensionKind, level: ExtensionReadLevel, ids: string[]) => (ids.length ? b.listAdExtensionAssociations!(ctx.accountId, kind, level, ids) : []);
  const existing = new Map<string, AdExtensionAttachment[]>();
  const above = new Map<AdExtensionKind, { account: number; campaign: number }>();
  try {
    for (const kind of kinds) {
      const ps = [...new Map(wanted.filter((w) => w.ext.kind === kind).flatMap((w) => w.places).map((p) => [placeKey(p), p])).values()];
      for (const level of ['Account', 'Campaign', 'AdGroup'] as const) {
        const ids = ps.filter((p) => p.level === level).map((p) => p.entityId);
        for (const a of await read(kind, level, ids)) existing.set(`${kind}|${level}:${a.entityId}`, [...(existing.get(`${kind}|${level}:${a.entityId}`) ?? []), a]);
      }
      if (!target.onAccount && c) {
        above.set(kind, {
          account: (await read(kind, 'Account', [ctx.accountId])).length,
          campaign: existing.get(`${kind}|Campaign:${c.id}`)?.length ?? (await read(kind, 'Campaign', [c.id])).length,
        });
      }
    }
  } catch (e) {
    throw new Error(`De eksisterende udvidelser kunne ikke læses, så der kan ikke tjekkes for dubletter – intet er sendt. (${e instanceof Error ? e.message : String(e)})`);
  }

  // Skip what is already there, and repeats within the request.
  const skipped: string[] = [];
  const planned = new Map<string, { text: string; finalUrl?: string }[]>();
  const items: { ext: NewAdExtension; places: Place[]; reuseId?: string }[] = [];
  for (const w of wanted) {
    const link = linkOf(w.ext);
    const keep: Place[] = [];
    for (const p of w.places) {
      const key = `${w.ext.kind}|${placeKey(p)}`;
      const there = (existing.get(key) ?? []).find((x) => sameLink(x, link, w.ext.kind));
      if (there) skipped.push(`"${link.text}" – ${p.name} har allerede ${why(w.ext.kind, there, link)}: ${describeLink(there)}`);
      else if ((planned.get(key) ?? []).some((x) => sameLink(x, link, w.ext.kind))) skipped.push(`"${link.text}" – står flere gange til ${p.name}`);
      else {
        keep.push(p);
        planned.set(key, [...(planned.get(key) ?? []), link]);
      }
    }
    if (keep.length) items.push({ ext: w.ext, places: keep });
  }
  if (!items.length) throw new Error(`Intet at tilføje – alt findes allerede: ${skipped.join(' · ')}`);
  // Microsoft: at most 20 of each kind per account, campaign or ad group.
  for (const [key, list] of planned) {
    const kind = key.split('|')[0] as AdExtensionKind;
    const now = existing.get(key)?.length ?? 0;
    if (now + list.length > MAX_SITELINKS) {
      const p = items.flatMap((i) => i.places).find((x) => key.endsWith(`|${placeKey(x)}`));
      throw new Error(`Microsoft tillader højst ${MAX_SITELINKS} ${many(kind)} pr. konto, kampagne eller annoncegruppe – ${p?.name ?? 'stedet'} har ${now} og ville få ${list.length} til.`);
    }
  }

  // Reuse an identical sitelink or callout from the library (only without own dates).
  if (!input.startDate && !input.endDate) {
    for (const kind of ['sitelink', 'callout'] as const) {
      if (!items.some((i) => i.ext.kind === kind)) continue;
      const lib: AdExtensionInfo[] = [...(b.listAdExtensions ? await b.listAdExtensions(ctx.accountId, kind).catch(() => []) : []), ...[...existing].filter(([k]) => k.startsWith(`${kind}|`)).flatMap(([, v]) => v)];
      const usable = lib.filter((x) => !x.scheduled && !/disapproved|deleted/i.test(x.status ?? '')).sort((a, z) => Number(a.extensionId) - Number(z.extensionId));
      for (const it of items) {
        if (it.ext.kind !== kind) continue;
        const e = it.ext;
        const same = usable.find((x) =>
          e.kind === 'sitelink' ? identical(x, { text: e.text, description1: e.description1, description2: e.description2, finalUrl: e.finalUrl }) : normText(x.text) === normText(e.kind === 'callout' ? e.text : ''),
        );
        if (same) it.reuseId = same.extensionId;
      }
    }
  }

  const where = (it: (typeof items)[number]) => it.places.map((p) => (p.level === 'AdGroup' ? target.groupName.get(p.entityId) : p.level === 'Account' ? 'Hele kontoen' : 'Hele kampagnen')).join(', ');
  const lines: ChangeLine[] = items.map((it) => ({
    entity: LEVEL_DA[it.places[0]!.level],
    field: `${KIND_DA[it.ext.kind].one} · ${where(it)}`,
    after: input.describe(it.ext) + (it.reuseId ? ' (genbruger den eksisterende fra biblioteket)' : ''),
    cells: { group: where(it) },
  }));

  // What changes in what is shown: the most specific level wins.
  const notes = [`Vises ${span(input.startDate, input.endDate)}. Microsoft gennemgår nye udvidelser, før de vises.`];
  if (skipped.length) notes.push(`Springes over (dubletter): ${skipped.join(' · ')}`);
  for (const kind of kinds) {
    const mine = items.filter((i) => i.ext.kind === kind);
    if (!mine.length) continue;
    if (target.onAccount) {
      notes.push(`Kontoens ${many(kind)} vises kun i kampagner og annoncegrupper, der ikke har deres egne.`);
      continue;
    }
    const a = above.get(kind) ?? { account: 0, campaign: 0 };
    if (mine.some((i) => i.places.some((p) => p.level === 'Campaign')) && !a.campaign && a.account)
      notes.push(`"${c!.name}" viser i dag kontoens ${a.account} ${many(kind)}. Når kampagnen får sine egne, vises kun kampagnens.`);
    const firstInGroups = [...new Set(mine.flatMap((i) => i.places).filter((p) => p.level === 'AdGroup' && !existing.get(`${kind}|AdGroup:${p.entityId}`)?.length).map((p) => p.entityId))];
    if (firstInGroups.length && (a.campaign || a.account))
      notes.push(`${firstInGroups.map((id) => target.groupName.get(id)).join(', ')} viser i dag ${a.campaign ? `kampagnens ${a.campaign}` : `kontoens ${a.account}`} ${many(kind)}. Med egne vises kun annoncegruppens.`);
  }
  // Callouts: Microsoft shows none until a place has at least two.
  for (const [key, list] of planned) {
    if (!key.startsWith('callout|')) continue;
    const total = (existing.get(key)?.length ?? 0) + list.length;
    if (total < MIN_CALLOUTS) {
      const p = items.flatMap((i) => i.places).find((x) => key.endsWith(`|${placeKey(x)}`));
      notes.push(`${p?.name ?? 'Stedet'} får kun ${total} callout – Microsoft viser først callouts, når der er mindst ${MIN_CALLOUTS}.`);
    }
  }

  const plan: ChangePlan = { kind: 'create', title: input.title, reason: input.reason, changes: lines, dailyBudgetDelta: 0, increasesSpend: false, campaignIds: c ? [c.id] : [], notes };

  const execute = async (): Promise<ExecutionResult> => {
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
      for (const kind of kinds)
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
      warnings: [...(skipped.length ? [`Sprunget over, fordi de findes i forvejen: ${skipped.join(' · ')}`] : []), ...attachErrors.map((e) => `Tilknytning: ${e}`), 'Nye udvidelser afventer Microsofts godkendelse, før de vises.'],
    });
  };
  return { plan, execute };
}
