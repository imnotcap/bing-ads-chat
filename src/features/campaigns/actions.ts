/** Changes the user makes directly in the UI – applied immediately and logged. */
import { toast } from '@/components/notifications/toast';
import { undoActivity } from '@/ai/agent';
import { getBackend } from '@/bing/backend';
import { invalidateSpendCache } from '@/bing/spend';
import type { Campaign, CampaignPatch } from '@/bing/types';
import { statusLabel } from '@/ai/tools/context';
import { queryClient } from '@/lib/queryClient';
import { errorMessage } from '@/lib/utils';
import { useActivity, type ChangeLine } from '@/stores/activity';
import { useConnection } from '@/stores/connection';

export async function userUpdateCampaigns(campaigns: Campaign[], patches: CampaignPatch[], summary: string): Promise<boolean> {
  const { accountId, mode } = useConnection.getState();
  if (!accountId) return false;
  const changes: ChangeLine[] = [];
  const undo: Record<string, unknown>[] = [];
  for (const p of patches) {
    const c = campaigns.find((x) => x.id === p.campaignId);
    if (!c) continue;
    const inv: Record<string, unknown> = { campaignId: c.id };
    if (p.status && p.status !== c.status) {
      changes.push({ entity: 'Kampagne', entityId: c.id, field: `${c.name} · status`, before: statusLabel(c.status), after: statusLabel(p.status) });
      inv.status = c.status === 'Active' ? 'Active' : 'Paused';
    }
    if (p.dailyBudget !== undefined && p.dailyBudget !== c.dailyBudget) {
      changes.push({ entity: 'Kampagne', entityId: c.id, field: `${c.name} · dagsbudget`, before: c.dailyBudget, after: p.dailyBudget });
      if (c.dailyBudget) inv.dailyBudget = c.dailyBudget;
    }
    if (Object.keys(inv).length > 1) undo.push(inv);
  }
  if (!changes.length) return true;
  let thrown: string | null = null;
  try {
    await (await getBackend()).updateCampaigns(accountId, patches);
  } catch (e) {
    thrown = errorMessage(e);
  }
  // Microsoft has applied changes it answered with an error – look before saying "failed".
  const inPlace = thrown === null ? true : await readBackPatches(accountId, patches);
  invalidateSpendCache();
  void queryClient.invalidateQueries();
  if (!inPlace) {
    const error = `${thrown} ${inPlace === null ? 'Kunne ikke genlæse bagefter – det er ukendt, om ændringen er slået igennem. Tjek i Microsoft Advertising, før du prøver igen.' : 'Genlæst bagefter: intet er ændret.'}`;
    useActivity.getState().add({ source: 'user', mode, accountId, tool: 'update_campaigns', summary, changes, status: 'failed', error });
    toast.error(inPlace === null ? 'Ukendt om ændringen gik igennem' : 'Ændringen fejlede', { description: error });
    return false;
  }
  const note = thrown ? ' (Microsoft svarede med en fejl, men genlæsning viser, at ændringen ER gennemført)' : '';
  const entry = useActivity.getState().add({
    source: 'user',
    mode,
    accountId,
    tool: 'update_campaigns',
    summary: `${summary}${note}`,
    changes,
    status: 'success',
    campaignIds: [...new Set(changes.map((c) => c.entityId).filter((x): x is string => !!x))],
    undo: undo.length ? { tool: 'update_campaigns', input: { changes: undo, reason: 'Fortryd' } } : undefined,
  });
  toast.success(summary, {
    description: thrown ? 'Microsoft svarede med en fejl, men ændringen er gennemført (bekræftet ved genlæsning).' : undefined,
    action: entry.undo
      ? {
          label: 'Fortryd',
          onClick: () =>
            void undoActivity(entry.id)
              .then(() => toast.success('Fortrudt'))
              .catch((e) => toast.error(errorMessage(e))),
        }
      : undefined,
  });
  return true;
}

/** true when Microsoft now shows every patched value, false when not, null when it can't be read. */
async function readBackPatches(accountId: string, patches: CampaignPatch[]): Promise<boolean | null> {
  try {
    const now = await (await getBackend()).listCampaigns(accountId);
    return patches.every((p) => {
      const c = now.find((x) => x.id === p.campaignId);
      if (!c) return false;
      if (p.status && c.status !== p.status) return false;
      if (p.dailyBudget !== undefined && Math.abs((c.dailyBudget ?? 0) - p.dailyBudget) > 0.005) return false;
      if (p.name && c.name !== p.name) return false;
      if (p.bidStrategy && c.bidStrategy?.type !== p.bidStrategy.type) return false;
      return true;
    });
  } catch {
    return null;
  }
}
