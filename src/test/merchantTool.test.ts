import { describe, expect, it } from 'vitest';
import { getTool, type ToolContext } from '@/ai/tools';
import { DemoBackend } from '@/bing/demo/backend';
import type { MerchantFeed } from '@/bing/types';
import { DEFAULT_SPEND_RULES } from '@/stores/settings';

const feed: MerchantFeed = {
  stores: [{ id: '1', name: 'Inventarland' }],
  statusesAvailable: true,
  items: [
    { id: 'a1', title: 'Skab', price: 100, availability: 'in stock', link: null, status: 'approved', issues: [] },
    { id: 'b2', title: 'Stol', price: 200, availability: 'in stock', link: null, status: 'disapproved', issues: ['Billedet mangler', 'Pris matcher ikke'] },
    { id: 'c3', title: 'Bord', price: 300, availability: 'out of stock', link: null, status: 'disapproved', issues: ['Billedet mangler'] },
    { id: 'd4', title: 'Reol', price: 400, availability: 'in stock', link: null, status: 'warning', issues: ['Titlen er for lang'] },
  ],
};

function ctx(f: MerchantFeed | null): ToolContext {
  const backend = new DemoBackend(0);
  if (f) (backend as { merchantFeed?: () => Promise<MerchantFeed> }).merchantFeed = async () => f;
  return { backend, accountId: '1000001', currency: 'DKK', rules: DEFAULT_SPEND_RULES, defaultPreset: 'last30', memo: new Map() };
}

const run = async (input: object, c: ToolContext) => (await (getTool('get_merchant_center') as unknown as { run: (i: never, c: ToolContext) => Promise<{ result: unknown }> }).run(input as never, c)).result as Record<string, unknown>;

describe('get_merchant_center', () => {
  it('counts the whole feed and ranks the issues', async () => {
    const r = await run({}, ctx(feed));
    expect(r).toMatchObject({ products: 4, approved: 1, warnings: 1, disapproved: 2 });
    expect((r.topIssues as { issue: string; products: number }[])[0]).toMatchObject({ issue: 'Billedet mangler', products: 2 });
    expect(r.list).toBeUndefined();
  });

  it('lists the disapproved products, filtered by issue', async () => {
    const r = await run({ filter: 'disapproved', issue: 'pris' }, ctx(feed));
    expect(r.matching).toBe(1);
    expect((r.list as { id: string }[])[0]!.id).toBe('b2');
  });

  it('says so when the status API is closed, instead of counting everything as approved', async () => {
    const r = await run({}, ctx({ ...feed, statusesAvailable: false }));
    expect(r.approved).toBeUndefined();
    expect(String(r.note)).toMatch(/ikke åbent/);
  });

  it('refuses in demo', async () => {
    await expect(run({}, ctx(null))).rejects.toThrow(/live konto/);
  });
});
