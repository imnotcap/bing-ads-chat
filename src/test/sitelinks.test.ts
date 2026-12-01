import { beforeEach, describe, expect, it } from 'vitest';
import { getTool, type ToolContext } from '@/ai/tools';
import { findDuplicates, normUrl, sameLink } from '@/ai/tools/sitelinkSets';
import { linkOf } from '@/ai/tools/extensionPlan';
import { DemoBackend } from '@/bing/demo/backend';
import type { AdExtensionAttachment, AdsBackend, NewAdExtension } from '@/bing/types';
import { DEFAULT_SPEND_RULES } from '@/stores/settings';

const ACCOUNT = '1000001';
const ctxOf = (backend: AdsBackend): ToolContext => ({ backend, accountId: ACCOUNT, currency: 'DKK', rules: DEFAULT_SPEND_RULES, defaultPreset: 'last30', memo: new Map() });
const write = (name: string) => {
  const t = getTool(name)!;
  if (t.kind !== 'write') throw new Error('not a write tool');
  return t;
};

/** A fake Microsoft: a library of extensions and who they are attached to. */
function fake(library: { id: string; text: string; finalUrl: string; kind?: string }[], attached: { id: string; level: string; entityId: string }[]) {
  const demo = new DemoBackend(0);
  const made: NewAdExtension[] = [];
  const calls: string[] = [];
  let next = 900;
  const info = (id: string) => library.find((x) => x.id === id)!;
  const backend = Object.assign(Object.create(Object.getPrototypeOf(demo)), demo, {
    addAdExtensions: async (_a: string, ext: NewAdExtension[]) => {
      made.push(...ext);
      const ids = ext.map((e) => {
        const id = String(next++);
        const l = linkOf(e);
        library.push({ id, text: l.text, finalUrl: l.finalUrl ?? '', kind: e.kind });
        return id;
      });
      return { ids };
    },
    associateAdExtensions: async (_a: string, pairs: { extensionId: string; entityId: string }[], level: string) => {
      calls.push(`set ${level} ${pairs.map((p) => `${p.extensionId}@${p.entityId}`).join(',')}`);
      attached.push(...pairs.map((p) => ({ id: p.extensionId, level, entityId: p.entityId })));
      return {};
    },
    removeAdExtensionAssociations: async (_a: string, pairs: { extensionId: string; entityId: string }[], level: string) => {
      calls.push(`delete ${level} ${pairs.map((p) => `${p.extensionId}@${p.entityId}`).join(',')}`);
      for (const p of pairs) attached.splice(attached.findIndex((x) => x.id === p.extensionId && x.entityId === p.entityId && x.level === level), 1);
      return {};
    },
    listAdExtensionAssociations: async (_a: string, kind: string, level: string, ids: string[]): Promise<AdExtensionAttachment[]> =>
      attached.filter((x) => x.level === level && ids.includes(x.entityId) && (info(x.id).kind ?? 'sitelink') === kind).map((x) => ({ extensionId: x.id, entityId: x.entityId, text: info(x.id).text, finalUrl: info(x.id).finalUrl })),
    listAdExtensions: async (_a: string, kind: string) => library.filter((x) => (x.kind ?? 'sitelink') === kind).map((x) => ({ extensionId: x.id, text: x.text, finalUrl: x.finalUrl })),
  }) as AdsBackend;
  return { backend, made, calls, attached };
}

describe('which sitelinks are the same', () => {
  it('compares pages without protocol, www, tracking or trailing slash – and texts without case', () => {
    expect(normUrl('https://www.Inventarland.dk/kontorstole/?utm_source=bing')).toBe('inventarland.dk/kontorstole');
    expect(sameLink({ text: 'Kontorstole', finalUrl: 'https://inventarland.dk/kontorstole' }, { text: 'Stole til kontoret', finalUrl: 'http://www.inventarland.dk/kontorstole/' })).toBe(true);
    expect(sameLink({ text: 'Tilbud', finalUrl: 'https://a.dk/x' }, { text: 'tilbud ', finalUrl: 'https://a.dk/y' })).toBe(true);
    expect(sameLink({ text: 'Borde', finalUrl: 'https://a.dk/borde?type=hæve' }, { text: 'Stole', finalUrl: 'https://a.dk/borde?type=fast' })).toBe(false);
  });
  it('finds duplicates per place and keeps the oldest', () => {
    const at = (extensionId: string, entityId: string, text: string, finalUrl: string): AdExtensionAttachment => ({ extensionId, entityId, text, finalUrl });
    const sets = findDuplicates([at('12', 'c1', 'Tilbud', 'https://a.dk/tilbud'), at('10', 'c1', 'Tilbud', 'https://a.dk/tilbud/'), at('11', 'c1', 'Borde', 'https://a.dk/borde'), at('13', 'c2', 'Tilbud', 'https://a.dk/tilbud')]);
    expect(sets).toHaveLength(1);
    expect(sets[0]!.keep.extensionId).toBe('10');
    expect(sets[0]!.remove.map((x) => x.extensionId)).toEqual(['12']);
  });
});

describe('add_sitelinks never adds the same link twice', () => {
  beforeEach(() => DemoBackend.reset());

  it('skips a sitelink the campaign already has, and reuses an identical one from the library', async () => {
    const { backend, made, calls } = fake(
      [
        { id: '1', text: 'Kontorstole', finalUrl: 'https://inventarland.dk/kontorstole' },
        { id: '2', text: 'Hæve-sænkeborde', finalUrl: 'https://inventarland.dk/borde' },
      ],
      [{ id: '1', level: 'Campaign', entityId: '101' }],
    );
    const tool = write('add_sitelinks');
    const { plan, execute } = await tool.plan(
      tool.schema.parse({
        campaignId: '101',
        sitelinks: [
          { text: 'Stole', finalUrl: 'https://www.inventarland.dk/kontorstole/' },
          { text: 'Hæve-sænkeborde', finalUrl: 'https://inventarland.dk/borde' },
          { text: 'Reoler', finalUrl: 'https://inventarland.dk/reoler' },
          { text: 'reoler', finalUrl: 'https://inventarland.dk/reoler' },
        ],
        reason: 'x',
      }),
      ctxOf(backend),
    );
    expect(plan!.changes.map((l) => String(l.after))).toEqual(['Hæve-sænkeborde → https://inventarland.dk/borde (genbruger den eksisterende fra biblioteket)', 'Reoler → https://inventarland.dk/reoler']);
    expect(plan!.notes!.join(' ')).toMatch(/Springes over.*"Stole".*samme side.*"reoler".*flere gange/);
    await execute();
    expect(made.map((m) => (m.kind === 'sitelink' ? m.text : ''))).toEqual(['Reoler']);
    expect(calls).toEqual(['set Campaign 2@101,900@101']);
  });

  it('refuses when everything is already there', async () => {
    const { backend } = fake([{ id: '1', text: 'Kontorstole', finalUrl: 'https://inventarland.dk/kontorstole' }], [{ id: '1', level: 'Account', entityId: ACCOUNT }]);
    const tool = write('add_sitelinks');
    await expect(tool.plan(tool.schema.parse({ scope: 'account', sitelinks: [{ text: 'Kontorstole', finalUrl: 'https://inventarland.dk/kontorstole' }], reason: 'x' }), ctxOf(backend))).rejects.toThrow(/Intet at tilføje – alt findes allerede/);
  });

  it('adds to the account, and tells when a campaign stops showing the account\'s', async () => {
    const { backend, calls } = fake([{ id: '1', text: 'Kundeservice', finalUrl: 'https://inventarland.dk/kundeservice' }], [{ id: '1', level: 'Account', entityId: ACCOUNT }]);
    const tool = write('add_sitelinks');
    const acc = await tool.plan(tool.schema.parse({ scope: 'account', sitelinks: [{ text: 'Levering', finalUrl: 'https://inventarland.dk/levering' }], reason: 'x' }), ctxOf(backend));
    expect(acc.plan!.title).toMatch(/hele kontoen/);
    await acc.execute();
    expect(calls).toEqual([`set Account 900@${ACCOUNT}`]);
    const camp = await tool.plan(tool.schema.parse({ campaignId: '101', sitelinks: [{ text: 'Tilbud', finalUrl: 'https://inventarland.dk/tilbud' }], reason: 'x' }), ctxOf(backend));
    expect(camp.plan!.notes!.join(' ')).toMatch(/viser i dag kontoens 2 sitelinks.*kun kampagnens/);
  });

  it('keeps Microsoft\'s limit of 20 per place, counting the ones already there', async () => {
    const lib = Array.from({ length: 19 }, (_, i) => ({ id: String(i + 1), text: `Side ${i}`, finalUrl: `https://a.dk/${i}` }));
    const { backend } = fake(lib, lib.map((x) => ({ id: x.id, level: 'Campaign', entityId: '101' })));
    const tool = write('add_sitelinks');
    await expect(
      tool.plan(tool.schema.parse({ campaignId: '101', sitelinks: [{ text: 'Ny 1', finalUrl: 'https://a.dk/n1' }, { text: 'Ny 2', finalUrl: 'https://a.dk/n2' }], reason: 'x' }), ctxOf(backend)),
    ).rejects.toThrow(/højst 20.*har 19/);
  });
});

describe('remove_sitelinks', () => {
  beforeEach(() => DemoBackend.reset());

  it('removes duplicates on the account and in campaigns, keeps the oldest, and reads it back', async () => {
    const { backend, calls, attached } = fake(
      [
        { id: '1', text: 'Tilbud', finalUrl: 'https://a.dk/tilbud' },
        { id: '5', text: 'Tilbud', finalUrl: 'https://a.dk/tilbud' },
        { id: '6', text: 'Borde', finalUrl: 'https://a.dk/borde' },
      ],
      [
        { id: '1', level: 'Campaign', entityId: '101' },
        { id: '5', level: 'Campaign', entityId: '101' },
        { id: '6', level: 'Campaign', entityId: '101' },
        { id: '1', level: 'Account', entityId: ACCOUNT },
      ],
    );
    const tool = write('remove_sitelinks');
    const { plan, execute } = await tool.plan(tool.schema.parse({ duplicates: true, reason: 'Dubletter' }), ctxOf(backend));
    expect(plan!.changes).toHaveLength(1);
    expect(String(plan!.changes[0]!.before)).toMatch(/dublet af "Tilbud → https:\/\/a.dk\/tilbud" \(beholdes\)/);
    const done = await execute();
    expect((done.result as { outcome: string }).outcome).toBe('confirmed');
    expect(calls).toEqual(['delete Campaign 5@101']);
    expect(attached.map((a) => a.id).sort()).toEqual(['1', '1', '6']);
  });

  it('says so when there are no duplicates', async () => {
    const { backend } = fake([{ id: '1', text: 'Tilbud', finalUrl: 'https://a.dk/tilbud' }], [{ id: '1', level: 'Campaign', entityId: '101' }]);
    const tool = write('remove_sitelinks');
    await expect(tool.plan(tool.schema.parse({ campaignId: '101', duplicates: true, reason: 'x' }), ctxOf(backend))).rejects.toThrow(/Ingen dubletter/);
  });
});

describe('promotions (Promoveringsaktiv)', () => {
  beforeEach(() => DemoBackend.reset());

  it('builds a promotion from the sheet row: Kontormøbler, op til 66 %, Dansk, no occasion, 1/12 – 3/1 inclusive', async () => {
    const { backend, made, calls } = fake([], []);
    const tool = write('add_sitelinks');
    const { plan, execute } = await tool.plan(
      tool.schema.parse({
        campaignId: '101',
        promotion: { item: 'Kontormøbler', percentOff: 66, upTo: true, language: 'Dansk', finalUrl: 'https://www.inventarland.dk/tilbud/arets-bedste-tilbud' },
        startDate: '2099-12-01',
        endDate: '2100-01-03',
        reason: 'Årets bedste tilbud',
      }),
      ctxOf(backend),
    );
    expect(plan!.title).toBe('Promovering · ' + plan!.title.split(' · ')[1]);
    expect(plan!.changes[0]).toMatchObject({ field: 'Promovering · Hele kampagnen', after: 'Op til 66 % på Kontormøbler → https://www.inventarland.dk/tilbud/arets-bedste-tilbud' });
    await execute();
    expect(made).toEqual([
      { kind: 'promotion', item: 'Kontormøbler', percentOff: 66, amountOff: undefined, upTo: true, code: undefined, occasion: undefined, ordersOverAmount: undefined, finalUrl: 'https://www.inventarland.dk/tilbud/arets-bedste-tilbud', language: 'Danish', currency: 'DKK', startDate: '2099-12-01', endDate: '2100-01-03' },
    ]);
    expect(calls).toEqual(['set Campaign 900@101']);
  });

  it('shows the occasion and "ved køb over" on the card, and refuses an unknown language', async () => {
    const { backend } = fake([], []);
    const tool = write('add_sitelinks');
    const { plan } = await tool.plan(tool.schema.parse({ scope: 'account', promotion: { item: 'Kontorstole', amountOff: 500, ordersOverAmount: 3000, occasion: 'BlackFriday', finalUrl: 'https://a.dk/bf' }, reason: 'x' }), ctxOf(backend));
    expect(String(plan!.changes[0]!.after)).toBe('500 DKK på Kontorstole ved køb over 3000 DKK · anledning: Black Friday → https://a.dk/bf');
    await expect(tool.plan(tool.schema.parse({ scope: 'account', promotion: { item: 'X', percentOff: 10, language: 'Klingon', finalUrl: 'https://a.dk' }, reason: 'x' }), ctxOf(backend))).rejects.toThrow(/Sproget "Klingon"/);
  });

  it('is one per item: two offers may share a page, but the same item is not added twice', () => {
    expect(sameLink({ text: 'Kontorstole', finalUrl: 'https://a.dk/tilbud' }, { text: 'Borde', finalUrl: 'https://a.dk/tilbud' }, 'promotion')).toBe(false);
    expect(sameLink({ text: 'Kontormøbler', finalUrl: 'https://a.dk/x' }, { text: 'kontormøbler', finalUrl: 'https://a.dk/y' }, 'promotion')).toBe(true);
  });
});

describe('callouts and price extensions', () => {
  beforeEach(() => DemoBackend.reset());

  it('adds callouts, skips one the campaign has, reuses one from the library, and warns below two', async () => {
    const lib = [
      { id: '1', text: 'Fri fragt over 499 kr', finalUrl: '', kind: 'callout' },
      { id: '2', text: '30 dages returret', finalUrl: '', kind: 'callout' },
    ];
    const { backend, made, calls } = fake(lib, [{ id: '1', level: 'Campaign', entityId: '101' }]);
    const tool = write('add_callouts');
    const { plan, execute } = await tool.plan(
      tool.schema.parse({ campaignId: '101', callouts: [{ text: 'fri fragt over 499 kr' }, { text: '30 dages returret' }, { text: 'Dansk kundeservice' }], reason: 'x' }),
      ctxOf(backend),
    );
    expect(plan!.changes.map((l) => String(l.after))).toEqual(['30 dages returret (genbruger den eksisterende fra biblioteket)', 'Dansk kundeservice']);
    expect(plan!.notes!.join(' ')).toMatch(/den samme callout/);
    await execute();
    expect(made).toEqual([{ kind: 'callout', text: 'Dansk kundeservice', startDate: undefined, endDate: undefined }]);
    expect(calls).toEqual(['set Campaign 2@101,900@101']);

    const { backend: empty } = fake([], []);
    const one = await tool.plan(tool.schema.parse({ scope: 'account', callouts: [{ text: 'Fri fragt' }], reason: 'x' }), ctxOf(empty));
    expect(one.plan!.notes!.join(' ')).toMatch(/kontoen får kun 1 callout – Microsoft viser først callouts, når der er mindst 2/);
  });

  it('builds a price extension with 3 rows, shown in Danish on the card', async () => {
    const { backend, made } = fake([], []);
    const tool = write('add_price_extension');
    const rows = [
      { header: 'Kontorstole', description: 'Ergonomiske stole', price: 1499, qualifier: 'From', finalUrl: 'https://inventarland.dk/kontorstole' },
      { header: 'Hæve-sænkeborde', description: 'Elektriske borde', price: 2999, qualifier: 'From', finalUrl: 'https://inventarland.dk/borde' },
      { header: 'Reoler', description: 'Til kontor og lager', price: 799, finalUrl: 'https://inventarland.dk/reoler' },
    ];
    const { plan, execute } = await tool.plan(tool.schema.parse({ campaignId: '101', extensions: [{ type: 'ProductCategories', rows }], reason: 'x' }), ctxOf(backend));
    expect(String(plan!.changes[0]!.after)).toBe('Produktkategorier: Kontorstole – fra 1.499 DKK (Ergonomiske stole) · Hæve-sænkeborde – fra 2.999 DKK (Elektriske borde) · Reoler – 799 DKK (Til kontor og lager)');
    await execute();
    expect(made[0]).toMatchObject({ kind: 'price', type: 'ProductCategories', language: 'Danish', currency: 'DKK' });
  });

  it('refuses fewer than 3 rows and two rows with the same header', async () => {
    const tool = write('add_price_extension');
    const row = (header: string) => ({ header, description: 'x', price: 1, finalUrl: 'https://a.dk' });
    expect(tool.schema.safeParse({ campaignId: '101', extensions: [{ type: 'Brands', rows: [row('A'), row('B')] }], reason: 'x' }).success).toBe(false);
    const { backend } = fake([], []);
    await expect(tool.plan(tool.schema.parse({ campaignId: '101', extensions: [{ type: 'Brands', rows: [row('A'), row('a'), row('B')] }], reason: 'x' }), ctxOf(backend))).rejects.toThrow(/samme overskrift/);
  });
});

describe('what Microsoft gets for a promotion', () => {
  it('sends no currency with a percentage – only with an amount or "ved køb over"', async () => {
    const { adExtensionJson } = await import('@/bing/live');
    const base = { kind: 'promotion' as const, item: 'Tilbud på inventar', upTo: true, finalUrl: 'https://www.inventarland.dk/tilbud', language: 'Danish', currency: 'DKK', startDate: '2026-12-01', endDate: '2027-01-03' };
    const pct = adExtensionJson({ ...base, percentOff: 66 });
    expect(pct).toMatchObject({ Type: 'PromotionAdExtension', PercentOff: 66, DiscountModifier: 'UpTo', Language: 'Danish' });
    expect(pct).not.toHaveProperty('CurrencyCode');
    expect(pct).not.toHaveProperty('MoneyAmountOff');
    expect(adExtensionJson({ ...base, amountOff: 500 })).toMatchObject({ MoneyAmountOff: 500, CurrencyCode: 'DKK' });
    expect(adExtensionJson({ ...base, percentOff: 10, ordersOverAmount: 3000 })).toMatchObject({ PercentOff: 10, OrdersOverAmount: 3000, CurrencyCode: 'DKK' });
  });
});
