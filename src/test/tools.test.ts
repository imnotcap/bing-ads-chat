import { beforeEach, describe, expect, it } from 'vitest';
import { evaluateGuardrails } from '@/ai/guardrails';
import { ALL_TOOLS, getTool, toolDefinitions, type ToolContext } from '@/ai/tools';
import { DemoBackend } from '@/bing/demo/backend';
import { DEFAULT_SPEND_RULES } from '@/stores/settings';

function ctx(): ToolContext {
  return { backend: new DemoBackend(0), accountId: '1000001', currency: 'DKK', rules: DEFAULT_SPEND_RULES, defaultPreset: 'last30', memo: new Map() };
}

describe('tools', () => {
  beforeEach(() => DemoBackend.reset());

  it('produces valid JSON schemas for every tool', () => {
    const defs = toolDefinitions();
    expect(defs).toHaveLength(ALL_TOOLS.length);
    for (const d of defs) {
      expect(d.input_schema.type).toBe('object');
      expect(d.description?.length).toBeGreaterThan(20);
      expect(JSON.stringify(d.input_schema)).not.toContain('$schema');
    }
    expect(new Set(defs.map((d) => d.name)).size).toBe(defs.length);
  });

  it('runs the overview with a visual', async () => {
    const tool = getTool('get_performance_overview')!;
    if (tool.kind === 'write') throw new Error('unexpected');
    const out = await tool.run(tool.schema.parse({ period: 'last7' }), ctx());
    expect(out.visual?.type).toBe('kpis');
    expect((out.result as { totals: { spend: number } }).totals.spend).toBeGreaterThan(0);
  });

  it('filters search terms without conversions', async () => {
    const tool = getTool('run_report')!;
    if (tool.kind === 'write') throw new Error('unexpected');
    const out = await tool.run(tool.schema.parse({ kind: 'searchterm', period: 'last30', onlyWithoutConversions: true }), ctx());
    const rows = (out.result as { rows: { conversions?: number; searchTerm: string }[] }).rows;
    expect(rows.length).toBeGreaterThan(3);
    expect(rows.every((r) => !r.conversions)).toBe(true);
  });

  it('plans a budget increase that needs approval and executes it', async () => {
    const c = ctx();
    const tool = getTool('update_campaigns')!;
    if (tool.kind !== 'write') throw new Error('unexpected');
    const change = await tool.plan(tool.schema.parse({ changes: [{ campaignId: '103', dailyBudget: 600 }], reason: 'Begrænset af budget' }), c);
    expect(change.plan?.dailyBudgetDelta).toBe(200);
    expect(change.plan?.maxBudgetIncrease).toBeCloseTo(0.5);
    const decision = evaluateGuardrails(change.plan!, c.rules, { currency: 'DKK', totalActiveDailyBudget: null, monthToDateSpend: null, daysLeftInMonth: 0 });
    expect(decision.verdict).toBe('approve');
    const res = await change.execute();
    expect(res.summary).toBe('Bekræftet hos Microsoft: 1 ændring');
    expect((res.result as { outcome: string }).outcome).toBe('confirmed');
    expect(change.plan?.undo?.input).toEqual(expect.objectContaining({ changes: [{ campaignId: '103', dailyBudget: 400 }] }));
    expect((await c.backend.listCampaigns('1000001')).find((x) => x.id === '103')?.dailyBudget).toBe(600);
  });

  it('rejects ad copy that is too long', () => {
    const tool = getTool('create_responsive_search_ad')!;
    const r = tool.schema.safeParse({
      campaignId: '102',
      adGroupId: '1020',
      headlines: ['Denne overskrift er alt for lang til en annonce', 'B', 'C'],
      descriptions: ['a', 'b'],
      finalUrl: 'https://example.com',
      reason: 'x',
    });
    expect(r.success).toBe(false);
  });

  it('treats raw API query calls as read-only', async () => {
    const tool = getTool('microsoft_ads_api')!;
    if (tool.kind !== 'write') throw new Error('unexpected');
    const read = await tool.plan(tool.schema.parse({ service: 'campaign', path: 'AdExtensions/QueryByIds', method: 'POST', body: { AccountId: 1, AdExtensionIds: [2], AdExtensionType: 'SitelinkAdExtension' }, reason: 'x' }), ctx());
    expect(read.plan).toBeNull();
    const write = await tool.plan(tool.schema.parse({ service: 'campaign', path: 'CampaignCriterions', method: 'POST', body: { CampaignId: 105 }, reason: 'x' }), ctx());
    expect(write.plan?.kind).toBe('raw');
    expect(write.plan?.campaignIds).toEqual(['105']);
  });
});

describe('remove_negative_keywords', () => {
  it('finds the negatives by text, removes them, reads back, and can be undone', async () => {
    const c = ctx();
    await c.backend.addNegativeKeywords(c.accountId, 'Campaign', '102', [
      { text: 'gratis', matchType: 'Phrase' },
      { text: 'brugt', matchType: 'Exact' },
    ]);
    const tool = getTool('remove_negative_keywords')!;
    if (tool.kind !== 'write') throw new Error('unexpected');
    const { plan, execute } = await tool.plan(tool.schema.parse({ campaignId: '102', keywords: [{ text: 'Gratis' }, { text: 'findes ikke' }], reason: 'Blokerer gode søgninger' }), c);
    expect(plan!.changes.map((l) => [l.before, l.after])).toEqual([['gratis', 'Fjernet']]);
    expect(plan!.notes!.join(' ')).toMatch(/Ikke fundet.*"findes ikke"/);
    expect(plan!.undo).toMatchObject({ tool: 'add_negative_keywords', input: { keywords: [{ text: 'gratis', matchType: 'Phrase' }] } });
    await execute();
    const left = await c.backend.listNegativeKeywords(c.accountId, 'Campaign', '102', '102');
    expect(left.map((n) => n.text)).not.toContain('gratis');
    expect(left.map((n) => n.text)).toContain('brugt');
  });
});

describe('negative keywords on the account', () => {
  it('adds, lists and removes account-level negatives', async () => {
    const c = ctx();
    const add = getTool('add_negative_keywords')!;
    if (add.kind !== 'write') throw new Error('unexpected');
    const { plan, execute } = await add.plan(add.schema.parse({ accountLevel: true, keywords: [{ text: 'temu', matchType: 'Phrase' }], reason: 'Aldrig relevant' }), c);
    expect(plan!.title).toMatch(/hele kontoen/);
    await execute();
    const list = await c.backend.listNegativeKeywords(c.accountId, 'Account', c.accountId, '');
    expect(list.map((n) => n.text)).toContain('temu');
    const rm = getTool('remove_negative_keywords')!;
    if (rm.kind !== 'write') throw new Error('unexpected');
    const removal = await rm.plan(rm.schema.parse({ accountLevel: true, keywords: [{ text: 'temu' }], reason: 'x' }), c);
    expect(removal.plan!.undo).toMatchObject({ tool: 'add_negative_keywords', input: { accountLevel: true } });
    await expect(add.plan(add.schema.parse({ keywords: [{ text: 'x', matchType: 'Exact' }], reason: 'x' }), c)).rejects.toThrow(/accountLevel/);
  });
});

describe('set_campaign_period – Black Week and other periods', () => {
  beforeEach(() => DemoBackend.reset());
  const inDays = (n: number) => {
    const d = new Date();
    d.setDate(d.getDate() + n);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  };

  it('sets start and end on every ad group, reads them back, and says Microsoft runs it by itself', async () => {
    const c = ctx();
    const tool = getTool('set_campaign_period')!;
    if (tool.kind !== 'write') throw new Error('unexpected');
    const groups = await c.backend.listAdGroups(c.accountId, '101');
    // A Black Week campaign waits paused: only an ad group that hasn't started can get a start date.
    await c.backend.updateAdGroups(c.accountId, '101', groups.map((g) => ({ adGroupId: g.id, status: 'Paused' as const })));
    const { plan, execute } = await tool.plan(tool.schema.parse({ campaignId: '101', start: inDays(10), end: inDays(17), reason: 'Black Week' }), c);
    expect(plan!.changes).toHaveLength(groups.length);
    expect(plan!.notes!.join(' ')).toMatch(/starter og stopper selv/);
    const done = await execute();
    expect((done.result as { outcome: string }).outcome).toBe('confirmed');
    const after = await c.backend.listAdGroups(c.accountId, '101');
    expect(after.every((g) => g.startDate === inDays(10) && g.endDate === inDays(17))).toBe(true);
  });

  it('does not send a start date that has passed, and refuses an end in the past', async () => {
    const c = ctx();
    const tool = getTool('set_campaign_period')!;
    if (tool.kind !== 'write') throw new Error('unexpected');
    const { plan } = await tool.plan(tool.schema.parse({ campaignId: '101', start: inDays(-3), end: inDays(5), reason: 'x' }), c);
    expect(plan!.notes!.join(' ')).toMatch(/kører fra nu/);
    expect(String(plan!.changes[0]!.after)).toMatch(/^nu – /);
    await expect(tool.plan(tool.schema.parse({ campaignId: '101', end: inDays(-1), reason: 'x' }), c)).rejects.toThrow(/passeret/);
  });

  it('never moves the start of an ad group that has already started (Microsoft error 1216) – and says how to hold it back', async () => {
    const c = ctx();
    const tool = getTool('set_campaign_period')!;
    if (tool.kind !== 'write') throw new Error('unexpected');
    const groups = await c.backend.listAdGroups(c.accountId, '101');
    expect(groups.some((g) => g.status === 'Active' && !g.startDate)).toBe(true);
    const { plan, execute } = await tool.plan(tool.schema.parse({ campaignId: '101', start: inDays(10), end: inDays(17), reason: 'Black Week' }), c);
    expect(plan!.notes!.join(' ')).toMatch(/allerede startet.*kan ikke flytte startdatoen.*pause/);
    await execute();
    const after = await c.backend.listAdGroups(c.accountId, '101');
    for (const g of after.filter((x) => groups.find((y) => y.id === x.id)?.status === 'Active')) {
      expect(g.startDate ?? null).toBe(groups.find((y) => y.id === g.id)!.startDate ?? null);
      expect(g.endDate).toBe(inDays(17));
    }
  });

  it('removes an end date with end "none"', async () => {
    const c = ctx();
    const tool = getTool('set_campaign_period')!;
    if (tool.kind !== 'write') throw new Error('unexpected');
    const first = await tool.plan(tool.schema.parse({ campaignId: '101', end: inDays(5), reason: 'x' }), c);
    await first.execute();
    const { plan, execute } = await tool.plan(tool.schema.parse({ campaignId: '101', end: 'none', reason: 'Kør videre' }), c);
    expect(plan!.changes.every((l) => /ingen slut|Ingen periode/.test(String(l.after)))).toBe(true);
    expect(plan!.increasesSpend).toBe(true);
    const done = await execute();
    expect((done.result as { outcome: string }).outcome).toBe('confirmed');
    expect((await c.backend.listAdGroups(c.accountId, '101')).every((g) => !g.endDate)).toBe(true);
  });
});

