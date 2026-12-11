/**
 * Which products are already excluded – read from the product groups (Shopping) and
 * listing groups (Performance Max) of the ad groups the products showed in, so the same
 * products aren't checked again and again.
 */
import { useQuery } from '@tanstack/react-query';
import { getBackend } from '@/bing/backend';
import type { ProductTreeNode } from '@/bing/types';
import { useConnection } from '@/stores/connection';
import type { ProductRow } from './columns';

export interface GroupRef {
  campaignId: string;
  groupId: string;
  name: string;
  pmax: boolean;
}

/** Group key (`campaignId|groupId`) → the tree's nodes. */
export type Trees = Map<string, ProductTreeNode[]>;

export const groupKey = (campaignId: string, groupId: string) => `${campaignId}|${groupId}`;

const CACHE_MS = 10 * 60_000;
const cache = new Map<string, { ts: number; nodes: ProductTreeNode[] | null }>();
/** Forget what was read (after an exclusion or bid change). */
export const clearTreeCache = () => cache.clear();

/** The groups of all products' placements, once each. */
export function groupsOf(rows: ProductRow[], pmaxCampaigns: Set<string>): GroupRef[] {
  const out = new Map<string, GroupRef>();
  for (const r of rows)
    for (const p of r.placements) {
      if (!p.adGroupId) continue;
      const k = groupKey(p.campaignId, p.adGroupId);
      if (!out.has(k)) out.set(k, { campaignId: p.campaignId, groupId: p.adGroupId, name: p.adGroupName ?? p.adGroupId, pmax: pmaxCampaigns.has(p.campaignId) });
    }
  return [...out.values()];
}

async function readAll(accountId: string, groups: GroupRef[], onProgress: () => void): Promise<Trees> {
  const backend = await getBackend();
  const trees: Trees = new Map();
  const now = Date.now();
  // Performance Max: one call per campaign gives all its asset groups.
  const pmaxCampaigns = [...new Set(groups.filter((g) => g.pmax).map((g) => g.campaignId))];
  const jobs: (() => Promise<void>)[] = [];
  for (const cid of pmaxCampaigns) {
    jobs.push(async () => {
      const mine = groups.filter((g) => g.campaignId === cid && g.pmax);
      const ck = `${accountId}|pmax|${cid}`;
      let nodes = cache.get(ck);
      if (!nodes || now - nodes.ts > CACHE_MS) {
        const read = backend.listAssetGroupListingGroups ? await backend.listAssetGroupListingGroups(accountId, cid).catch(() => null) : null;
        cache.set(ck, (nodes = { ts: now, nodes: read }));
      }
      if (nodes.nodes) for (const g of mine) trees.set(groupKey(cid, g.groupId), nodes.nodes.filter((n) => n.groupId === g.groupId));
    });
  }
  for (const g of groups.filter((x) => !x.pmax)) {
    jobs.push(async () => {
      const ck = `${accountId}|shop|${g.groupId}`;
      let nodes = cache.get(ck);
      if (!nodes || now - nodes.ts > CACHE_MS) {
        const read = backend.listProductPartitions ? await backend.listProductPartitions(accountId, g.groupId, g.name).catch(() => null) : null;
        cache.set(ck, (nodes = { ts: now, nodes: read }));
      }
      if (nodes.nodes) trees.set(groupKey(g.campaignId, g.groupId), nodes.nodes);
    });
  }
  let next = 0;
  await Promise.all(
    Array.from({ length: 4 }, async () => {
      while (next < jobs.length) {
        await jobs[next++]!();
        onProgress();
      }
    }),
  );
  return trees;
}

export function useGroupTrees(groups: GroupRef[]) {
  const accountId = useConnection((s) => s.accountId);
  const mode = useConnection((s) => s.mode);
  const key = groups.map((g) => `${g.campaignId}:${g.groupId}`).sort().join(',');
  return useQuery({
    queryKey: ['product-trees', accountId, mode, key],
    enabled: !!accountId && mode === 'live' && groups.length > 0,
    staleTime: CACHE_MS,
    queryFn: () => readAll(accountId!, groups, () => {}),
  });
}

/** Excluded in this group: the product's own node is excluded, or it falls under an excluded "alt andet". */
export function excludedInGroup(nodes: ProductTreeNode[], productId: string): boolean {
  const id = productId.toLowerCase();
  const own = nodes.find((n) => n.operand === 'Id' && (n.attribute ?? '').toLowerCase() === id);
  if (own) return own.excluded;
  const rest = nodes.find((n) => n.operand === 'Id' && !n.attribute && n.unit !== false);
  return !!rest?.excluded;
}

export interface ExclusionState {
  /** Placements the product is excluded in, and how many could be read. */
  excluded: number;
  known: number;
  /** Placements with an ad group, read or not. */
  total: number;
}

export function exclusionOf(r: ProductRow, trees: Trees | undefined): ExclusionState | null {
  if (!trees) return null;
  const mine = r.placements.filter((p) => p.adGroupId);
  let excluded = 0;
  let known = 0;
  for (const p of mine) {
    const nodes = trees.get(groupKey(p.campaignId, p.adGroupId!));
    if (!nodes) continue;
    known++;
    if (excludedInGroup(nodes, r.id)) excluded++;
  }
  return { excluded, known, total: mine.length };
}
