import { describe, expect, it, vi } from 'vitest';
import { MetaClient, appSecretProof, metaError, metricsOf } from '../../cloudflare/src/metaAds';

type Call = { url: string; init?: RequestInit };
/** A fake Graph API: [pattern, answer] – the first that matches the URL answers. */
function graph(routes: [RegExp, (url: URL, init?: RequestInit) => { status?: number; body: unknown }][]) {
  const calls: Call[] = [];
  const fn = async (input: string, init?: RequestInit) => {
    calls.push({ url: input, init });
    const u = new URL(input);
    const hit = routes.find(([re]) => re.test(u.pathname + u.search));
    const r = hit ? hit[1](u, init) : { status: 404, body: { error: { message: 'not found', code: 803 } } };
    return new Response(JSON.stringify(r.body), { status: r.status ?? 200 });
  };
  return { fn, calls };
}

describe('Meta Marketing API client (Worker)', () => {
  it('counts purchases once: omni_purchase first, never summed with pixel purchases', () => {
    const m = metricsOf({
      spend: '1234.5',
      impressions: '10000',
      clicks: '200',
      actions: [
        { action_type: 'offsite_conversion.fb_pixel_purchase', value: '9' },
        { action_type: 'omni_purchase', value: '10' },
        { action_type: 'purchase', value: '10' },
        { action_type: 'link_click', value: '150' },
      ],
      action_values: [{ action_type: 'purchase', value: '5000' }, { action_type: 'omni_purchase', value: '5100' }],
    });
    expect(m).toMatchObject({ spend: 1234.5, purchases: 10, revenue: 5100, linkClicks: 150 });
  });

  it('signs calls with appsecret_proof (HMAC-SHA256 of the token, hex)', async () => {
    expect(await appSecretProof('token', 'secret')).toBe('e941110e3d2bfe82621f0e3e1434730d7305d106c5f68c87165d0b27a4611a4a');
    const api = graph([[/act_123\?/, () => ({ body: { name: 'Inventarland', currency: 'DKK', account_status: 1 } })]]);
    await new MetaClient({ accessToken: 'token', appSecret: 'secret', adAccountId: '123' }, api.fn).readAccount();
    const u = new URL(api.calls[0]!.url);
    expect(u.pathname).toBe('/v27.0/act_123');
    expect(u.searchParams.get('appsecret_proof')).toBe('e941110e3d2bfe82621f0e3e1434730d7305d106c5f68c87165d0b27a4611a4a');
    expect(new Headers(api.calls[0]!.init!.headers).get('Authorization')).toBe('Bearer token');
  });

  it('reads campaigns with budgets in kroner (Meta sends øre) and their metrics for the period, across pages', async () => {
    const api = graph([
      [/\/act_1\/campaigns/, (u) => (u.searchParams.get('after') ? { body: { data: [{ id: '22', name: 'B', status: 'PAUSED', effective_status: 'PAUSED', lifetime_budget: '300000' }] } } : { body: { data: [{ id: '11', name: 'A', status: 'ACTIVE', effective_status: 'ACTIVE', daily_budget: '35000' }], paging: { next: 'https://graph.facebook.com/v27.0/act_1/campaigns?after=x' } } })],
      [/\/act_1\/insights/, () => ({ body: { data: [{ campaign_id: '11', spend: '700', impressions: '1000', clicks: '10', actions: [{ action_type: 'omni_purchase', value: '3' }], action_values: [{ action_type: 'omni_purchase', value: '2100' }] }] } })],
      [/\/act_1\?/, () => ({ body: { currency: 'DKK' } })],
    ]);
    const list = await new MetaClient({ accessToken: 't', adAccountId: 'act_1' }, api.fn).objects('campaign', { from: '2026-11-01', to: '2026-11-30' });
    expect(list.map((o) => [o.id, o.dailyBudget, o.lifetimeBudget, o.metrics.spend, o.metrics.purchases])).toEqual([
      ['11', 350, null, 700, 3],
      ['22', null, 3000, 0, 0],
    ]);
    const insights = new URL(api.calls.find((c) => c.url.includes('/insights'))!.url);
    expect(JSON.parse(insights.searchParams.get('time_range')!)).toEqual({ since: '2026-11-01', until: '2026-11-30' });
    expect(insights.searchParams.get('level')).toBe('campaign');
  });

  it('changes a daily budget in øre – and only on its own account', async () => {
    let posted: string | null = null;
    const api = graph([
      [/\/v27\.0\/55555\?/, () => ({ body: { id: '55555', name: 'Lookalike', status: 'ACTIVE', account_id: '1', daily_budget: '25000' } })],
      [/\/v27\.0\/66666\?/, () => ({ body: { id: '66666', name: 'Fremmed', status: 'ACTIVE', account_id: '999', daily_budget: '25000' } })],
      [/\/v27\.0\/55555$/, (_u, init) => ((posted = String(init!.body)), { body: { success: true } })],
      [/\/act_1\?/, () => ({ body: { currency: 'DKK' } })],
    ]);
    const c = new MetaClient({ accessToken: 't', adAccountId: '1' }, api.fn);
    await c.update('55555', 'adset', { dailyBudget: 300, status: 'PAUSED' });
    expect(posted).toBe('status=PAUSED&daily_budget=30000');
    await expect(c.update('66666', 'adset', { status: 'PAUSED' })).rejects.toThrow(/hører ikke til den forbundne annoncekonto/);
    await expect(c.update('55555', 'ad', { dailyBudget: 10 })).rejects.toThrow(/Annoncer har intet budget/);
  });

  it('explains Meta errors in Danish', () => {
    expect(metaError(400, JSON.stringify({ error: { message: 'Error validating access token', code: 190, error_subcode: 463 } }))).toMatchObject({ kind: 'auth' });
    expect(metaError(400, JSON.stringify({ error: { message: 'x', code: 613, error_subcode: 1487632 } })).message).toMatch(/4 budgetændringer i timen/);
    expect(metaError(400, JSON.stringify({ error: { message: 'User request limit reached', code: 80004 } })).kind).toBe('throttled');
    expect(metaError(400, JSON.stringify({ error: { message: '(#200) Requires ads_management permission', code: 200 } })).message).toMatch(/ads_management/);
  });
});

vi.mock('@/meta/api', async (orig) => {
  const real = await orig<typeof import('@/meta/api')>();
  const state = new Map([
    ['10101', { id: '10101', name: 'Black Weeks', level: 'campaign', status: 'ACTIVE', effectiveStatus: 'ACTIVE', dailyBudget: 500, lifetimeBudget: null }],
    ['20202', { id: '20202', name: 'Retargeting', level: 'adset', status: 'ACTIVE', effectiveStatus: 'ACTIVE', dailyBudget: null, lifetimeBudget: null }],
  ]);
  return {
    ...real,
    metaObject: async (id: string) => ({ object: { ...state.get(id)! } }),
    metaUpdate: async (id: string, _l: string, ch: { status?: string; dailyBudget?: number }) => {
      const o = state.get(id)!;
      state.set(id, { ...o, ...(ch.status ? { status: ch.status, effectiveStatus: ch.status } : {}), ...(ch.dailyBudget ? { dailyBudget: ch.dailyBudget } : {}) });
      return { object: state.get(id)! };
    },
  };
});
vi.mock('@/workspace/limits', () => ({ allLimits: async () => ({ meta_ads: { values: { maxBudgetIncreasePct: 20, protectedCampaignIds: ['99999'] } } }) }));

describe('update_meta – the assistant\'s changes in Meta', () => {
  const ctx = {} as never;
  it('plans a budget and a pause, sends them, and reads them back', async () => {
    const { getTool } = await import('@/ai/tools');
    const t = getTool('update_meta')!;
    if (t.kind !== 'write') throw new Error('x');
    const { plan, execute } = await t.plan(t.schema.parse({ changes: [{ id: '10101', level: 'campaign', dailyBudget: 550, status: 'PAUSED' }], reason: 'x' }), ctx);
    expect(plan!.changes.map((l) => [l.field, l.before, l.after])).toEqual([
      ['Black Weeks · status', 'Aktiv', 'Pauset'],
      ['Black Weeks · dagligt budget', 500, 550],
    ]);
    expect((await execute()).summary).toMatch(/2 ændringer i Meta/);
  });
  it('keeps the Meta limits: max increase, and no daily budget where there is none', async () => {
    const { getTool } = await import('@/ai/tools');
    const t = getTool('update_meta')!;
    if (t.kind !== 'write') throw new Error('x');
    await expect(t.plan(t.schema.parse({ changes: [{ id: '10101', level: 'campaign', dailyBudget: 900 }], reason: 'x' }), ctx)).rejects.toThrow(/højst stige 20 %/);
    await expect(t.plan(t.schema.parse({ changes: [{ id: '20202', level: 'adset', dailyBudget: 100 }], reason: 'x' }), ctx)).rejects.toThrow(/intet dagligt budget/);
  });
});
