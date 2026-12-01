/**
 * When two sitelinks are "the same", and which of a set are duplicates – so a sitelink is
 * never added twice to the account, a campaign or an ad group, and duplicates can be cleaned up.
 *
 * Microsoft (Ad extension associations): sitelinks can be attached to the account, a campaign
 * or an ad group, and the most specific level is used – an ad group's own replace the
 * campaign's, and a campaign's own replace the account's. At most 20 per entity.
 */
import type { AdExtensionAttachment, AdExtensionInfo, AdExtensionKind, ExtensionReadLevel } from '@/bing/types';

/** Microsoft: at most 20 sitelinks – and 20 promotions – per account, campaign or ad group. */
export const MAX_SITELINKS = 20;

/** The page a link goes to: no protocol, www, tracking parameters, fragment or trailing slash. */
export function normUrl(url: string | undefined): string {
  if (!url) return '';
  const raw = url.trim().toLowerCase();
  try {
    const u = new URL(/^[a-z]+:\/\//.test(raw) ? raw : `https://${raw}`);
    for (const k of [...u.searchParams.keys()]) if (/^(utm_|gclid|msclkid|fbclid)/.test(k)) u.searchParams.delete(k);
    const q = u.searchParams.toString();
    return `${u.hostname.replace(/^www\./, '')}${u.pathname.replace(/\/+$/, '')}${q ? `?${q}` : ''}`;
  } catch {
    return raw.replace(/^[a-z]+:\/\//, '').replace(/^www\./, '').replace(/[#].*$/, '').replace(/\/+$/, '');
  }
}

export const normText = (s: string | undefined) => (s ?? '').trim().toLowerCase().replace(/\s+/g, ' ');

/**
 * The same for the searcher. Sitelinks: the same page, or the same text. Promotions: the same
 * item (several offers may share a landing page, but one item gets one promotion).
 */
export function sameLink(a: { text: string; finalUrl?: string }, b: { text: string; finalUrl?: string }, kind: AdExtensionKind = 'sitelink'): boolean {
  // Promotions: the same item. Callouts: the same text. Price extensions: the same type and headers.
  if (kind !== 'sitelink') return normText(a.text) === normText(b.text);
  const ua = normUrl(a.finalUrl);
  return (!!ua && ua === normUrl(b.finalUrl)) || normText(a.text) === normText(b.text);
}

/** Identical in every part shown – then the existing extension can be attached instead of a new one. */
export function identical(a: Omit<AdExtensionInfo, 'extensionId'>, b: Omit<AdExtensionInfo, 'extensionId'>): boolean {
  return normText(a.text) === normText(b.text) && normUrl(a.finalUrl) === normUrl(b.finalUrl) && normText(a.description1) === normText(b.description1) && normText(a.description2) === normText(b.description2);
}

/** "tekst → side" for cards and results. */
export const describeLink = (x: { text: string; finalUrl?: string }) => `${x.text}${x.finalUrl ? ` → ${x.finalUrl}` : ''}`;

export interface DuplicateSet {
  entityId: string;
  /** The one that stays: the oldest (lowest id). */
  keep: AdExtensionAttachment;
  remove: AdExtensionAttachment[];
}

/** Per entity: sitelinks that go to the same page or carry the same text (promotions: the same item). */
export function findDuplicates(list: AdExtensionAttachment[], kind: AdExtensionKind = 'sitelink'): DuplicateSet[] {
  const byEntity = new Map<string, AdExtensionAttachment[]>();
  for (const x of list) byEntity.set(x.entityId, [...(byEntity.get(x.entityId) ?? []), x]);
  const out: DuplicateSet[] = [];
  for (const [entityId, items] of byEntity) {
    const sorted = [...items].sort((a, b) => Number(a.extensionId) - Number(b.extensionId));
    const used = new Set<string>();
    for (const keep of sorted) {
      if (used.has(keep.extensionId)) continue;
      used.add(keep.extensionId);
      const remove = sorted.filter((x) => !used.has(x.extensionId) && x.extensionId !== keep.extensionId && sameLink(keep, x, kind));
      // The same extension attached twice is one association – not a duplicate.
      remove.forEach((x) => used.add(x.extensionId));
      if (remove.length) out.push({ entityId, keep, remove });
    }
  }
  return out;
}

/** Which level's sitelinks an ad group shows: its own, else the campaign's, else the account's. */
export function shownLevel(own: number, campaign: number, account: number): ExtensionReadLevel | null {
  return own ? 'AdGroup' : campaign ? 'Campaign' : account ? 'Account' : null;
}

export const LEVEL_DA: Record<ExtensionReadLevel, string> = { Account: 'Konto', Campaign: 'Kampagne', AdGroup: 'Annoncegruppe' };
