import { beforeEach, describe, expect, it } from 'vitest';
import { getTool, type ToolContext } from '@/ai/tools';
import { DemoBackend } from '@/bing/demo/backend';
import type { AdsBackend, NegativeKeyword } from '@/bing/types';
import { blocks, clicksForProof, findNegatives, ngrams, norm, savings, type Context, type Rule, type TermInput } from '@/features/negatives/engine';
import { addNegatives, runNegatives, runRange, useNegatives } from '@/features/negatives/run';
import { useActivity } from '@/stores/activity';
import { DEFAULT_SPEND_RULES } from '@/stores/settings';

const row = (term: string, clicks: number, spend: number, conversions = 0, over: Partial<TermInput> = {}): TermInput => ({
  campaignId: 'c1',
  campaignName: 'Kontorstole',
  adGroupId: 'g1',
  adGroupName: 'Stole',
  term,
  impressions: clicks * 10,
  clicks,
  spend,
  conversions,
  revenue: conversions * 1000,
  ...over,
});

function context(over: Partial<Context> = {}): Context {
  return { campaigns: [{ id: 'c1', name: 'Kontorstole', type: 'Search' }], keywords: new Map(), campaignNegatives: new Map(), adGroupNegatives: new Map(), ...over };
}

/** A campaign with a trusted conversion rate (15 conversions on 410+ clicks); the term itself counts in the rate, which only makes the proof stricter. */
const BASE = [row('kontorstol ergonomisk', 300, 1500, 15), row('kontorstol sort', 110, 550, 0)];

describe('the proof', () => {
  it('needs ln(1 − confidence) / ln(1 − p) clicks – about 3 / p at 95 %', () => {
    expect(clicksForProof(0.05)).toBe(59);
    expect(clicksForProof(0.01)).toBe(299);
    expect(clicksForProof(0.1, 0.9)).toBe(22);
    expect(clicksForProof(0)).toBeNull();
    expect(clicksForProof(null)).toBeNull();
  });
});

describe('text', () => {
  it('normalises as Microsoft compares and matches exact and phrase on whole words', () => {
    expect(norm('  Kontor-Stol, Ergonomisk! ')).toBe('kontor stol ergonomisk');
    const phrase: Rule = { text: 'gamer stol', matchType: 'Phrase' };
    expect(blocks(phrase, 'billig gamer stol pink')).toBe(true);
    expect(blocks(phrase, 'gamer stole')).toBe(false); // no close variants
    expect(blocks(phrase, 'stol gamer')).toBe(false); // order counts
    expect(blocks({ text: 'gamer stol', matchType: 'Exact' }, 'gamer stol pink')).toBe(false);
    expect(blocks({ text: 'gamer stol', matchType: 'Exact' }, 'Gamer-stol')).toBe(true);
  });

  it('splits terms into 1–3-word parts without stop-word edges or noise', () => {
    const parts = ngrams('køb billig gamer stol til 2 børn');
    expect(parts).toContain('gamer');
    expect(parts).toContain('gamer stol');
    expect(parts).toContain('børn');
    expect(parts).not.toContain('billig'); // stop word
    expect(parts).not.toContain('stol til'); // ends with a stop word
    expect(parts).not.toContain('2');
  });
});

describe('findNegatives', () => {
  it('proves a term without conversions once it has enough clicks, on its ad group', () => {
    const res = findNegatives([...BASE, row('gamerstol pink', 120, 600)], context(), { protect: [] });
    const c = res.candidates.find((x) => x.text === 'gamerstol pink')!;
    expect(c).toMatchObject({ kind: 'term', confidence: 'sure', matchType: 'Exact', adGroupId: 'g1', picked: true });
    expect(c.needClicks).toBe(clicksForProof(15 / 530)); // 105
    // 110 clicks without conversions on a term that shares "kontorstol" with one that sells: still a term of its own.
    expect(res.candidates.find((x) => x.text === 'kontorstol sort')?.confidence).toBe('sure');
    // …but never the converting word as a phrase.
    expect(res.candidates.some((x) => x.text === 'kontorstol')).toBe(false);
    expect(res.stats.terms).toBe(3);
    expect(res.stats.spendWithoutConversions).toBe(1150);
  });

  it('calls a term "likely" when it cost more than a conversion but lacks the clicks to be sure', () => {
    // CPA = (1500 + 550 + 200) / 15 = 150; 40 clicks ≥ 89 / 3 and 200 in spend.
    const res = findNegatives([...BASE, row('stol til hund', 40, 200)], context(), { protect: [] });
    expect(res.candidates.find((x) => x.text === 'stol til hund')).toMatchObject({ confidence: 'likely', picked: true });
    // Too few clicks and too little spend: nothing.
    const none = findNegatives([...BASE, row('stol til kat', 10, 30)], context(), { protect: [] });
    expect(none.candidates.some((x) => x.text === 'stol til kat')).toBe(false);
  });

  it('flags a converting term only for review, when it costs three times the normal CPA', () => {
    const res = findNegatives([...BASE, row('designer stol', 400, 4000, 1)], context(), { protect: [] });
    expect(res.candidates.find((x) => x.text === 'designer stol')).toMatchObject({ kind: 'cost', confidence: 'review', picked: false });
  });

  it('puts a term seen in several ad groups – or in Performance Max – on the campaign', () => {
    const two = findNegatives([...BASE, row('gamerstol pink', 60, 300), row('gamerstol pink', 60, 300, 0, { adGroupId: 'g2', adGroupName: 'Gamer' })], context(), { protect: [] });
    const c = two.candidates.find((x) => x.text === 'gamerstol pink')!;
    expect(c.adGroupId).toBeUndefined();
    expect(c.clicks).toBe(120);

    const pmax = findNegatives([...BASE, row('gamerstol pink', 120, 600)], context({ campaigns: [{ id: 'c1', name: 'Kontorstole', type: 'PerformanceMax' }] }), { protect: [] });
    expect(pmax.candidates.find((x) => x.text === 'gamerstol pink')?.adGroupId).toBeUndefined();
  });

  it('never blocks your own active keywords, protected words or what is already blocked', () => {
    const rows = [...BASE, row('gamerstol pink', 120, 600), row('gamerstol blå', 40, 200)];
    const own = findNegatives(rows, context({ keywords: new Map([['c1', [{ adGroupId: 'g1', text: 'gamerstol pink' }]]]) }), { protect: [] });
    expect(own.candidates.some((x) => x.text === 'gamerstol pink')).toBe(false);
    expect(own.skipped.find((s) => s.text === 'gamerstol pink')?.why).toMatch(/eget aktive søgeord/);
    // The shared word would stop the keyword too.
    expect(own.candidates.some((x) => x.text === 'gamerstol')).toBe(false);

    const prot = findNegatives(rows, context(), { protect: ['Gamerstol'] });
    expect(prot.candidates.some((x) => x.text.includes('gamerstol'))).toBe(false);

    const blocked = findNegatives(rows, context({ campaignNegatives: new Map([['c1', [{ text: 'gamerstol', matchType: 'Phrase' }]]]) }), { protect: [] });
    expect(blocked.candidates.some((x) => x.text.includes('gamerstol'))).toBe(false);
    expect(blocked.stats.alreadyBlocked).toBe(2);

    // An ad group negative only counts when it stops the term in every ad group it showed in.
    const adGroupNeg = new Map([['g1', [{ text: 'gamerstol pink', matchType: 'Exact' } as Rule]]]);
    const both = [...BASE, row('gamerstol pink', 60, 300), row('gamerstol pink', 60, 300, 0, { adGroupId: 'g2' })];
    expect(findNegatives(both, context({ adGroupNegatives: adGroupNeg }), { protect: [] }).candidates.some((x) => x.text === 'gamerstol pink')).toBe(true);
    expect(findNegatives(rows, context({ adGroupNegatives: adGroupNeg }), { protect: [] }).candidates.some((x) => x.text === 'gamerstol pink')).toBe(false);
  });

  it('finds a word shared by terms without conversions as a phrase, covering their own exact ones', () => {
    const res = findNegatives([...BASE, row('gamerstol pink', 120, 600), row('gamerstol blå', 40, 200), row('gamerstol med lys', 30, 150)], context(), { protect: [] });
    const gram = res.candidates.find((x) => x.text === 'gamerstol')!;
    expect(gram).toMatchObject({ kind: 'ngram', matchType: 'Phrase', confidence: 'sure', terms: 3, clicks: 190, picked: true });
    expect(gram.adGroupId).toBeUndefined();
    // Longer parts that the short one blocks are dropped.
    expect(res.candidates.some((x) => x.text === 'gamerstol pink' && x.kind === 'ngram')).toBe(false);
    // The term's own exact negative stays visible but unticked.
    const term = res.candidates.find((x) => x.text === 'gamerstol pink' && x.kind === 'term')!;
    expect(term.coveredBy).toBe(gram.id);
    expect(term.picked).toBe(false);

    // Savings count each search term once.
    const s = savings(res, new Set([gram.id, term.id]));
    expect(s).toMatchObject({ negatives: 2, terms: 3, clicks: 190, spend: 950 });
  });

  it('never makes a phrase of a word in a converting term', () => {
    const res = findNegatives([...BASE, row('stol pink', 120, 600), row('pink lampe', 60, 300), row('pink stol', 50, 250, 1)], context(), { protect: [] });
    expect(res.candidates.some((x) => x.text === 'pink')).toBe(false);
  });

  it('suggests intent words with spend and no conversions – jobs ticked, the rest for review', () => {
    const res = findNegatives([...BASE, row('kontorstol job', 3, 20), row('kontor stol brugt', 2, 15)], context(), { protect: [] });
    expect(res.candidates.find((x) => x.text === 'job')).toMatchObject({ kind: 'intent', confidence: 'likely', matchType: 'Phrase', picked: true });
    expect(res.candidates.find((x) => x.text === 'brugt')).toMatchObject({ kind: 'intent', confidence: 'review', picked: false });
  });

  it('leaves terms no rule could prove for a human (or the assistant) to judge', () => {
    const res = findNegatives([...BASE, row('stol til kat', 4, 30)], context(), { protect: [] });
    expect(res.unproven.map((u) => u.term)).toContain('stol til kat');
    expect(res.unproven.every((u) => u.spend > 0)).toBe(true);
  });
});

describe('runRange', () => {
  it('ends before the skipped days and spans the period', () => {
    expect(runRange('2026-12-08', 90, 7)).toEqual({ from: '2026-09-02', to: '2026-11-30' });
    expect(runRange('2026-12-08', 30, 0)).toEqual({ from: '2026-11-08', to: '2026-12-07' });
  });
});

/** Negatives per entity, with a rule the "API" rejects. */
function fakeBackend(reject = new Set<string>()) {
  const store = new Map<string, NegativeKeyword[]>();
  const calls: { entityId: string; n: number }[] = [];
  const backend = {
    async listNegativeKeywords(_a: string, type: string, id: string) {
      return store.get(`${type}|${id}`) ?? [];
    },
    async addNegativeKeywords(_a: string, type: string, id: string, list: NegativeKeyword[]) {
      calls.push({ entityId: id, n: list.length });
      const ok = list.filter((k) => !reject.has(k.text));
      store.set(`${type}|${id}`, [...(store.get(`${type}|${id}`) ?? []), ...ok]);
      return list.length === ok.length ? { ids: ok.map((_, i) => String(i)) } : { failed: [{ index: null, message: 'Ugyldigt tegn' }] };
    },
  } as unknown as AdsBackend;
  return { backend, store, calls };
}

describe('addNegatives', () => {
  beforeEach(() => useActivity.getState().clear());

  const base = findNegatives([...BASE, row('gamerstol pink', 120, 600), row('lænestol grøn', 120, 600, 0, { adGroupId: 'g2', adGroupName: 'Andre' })], context(), { protect: [] });

  it('adds per ad group and campaign, skips what is there, and logs each with undo', async () => {
    const { backend, store } = fakeBackend();
    store.set('AdGroup|g1', [{ text: 'gamerstol pink', matchType: 'Exact' }]);
    const picked = base.candidates.filter((c) => c.picked);
    const out = await addNegatives(backend, '1', 'demo', picked);
    expect(out.skipped).toBe(1);
    expect(out.added).toBe(picked.length - 1);
    expect(out.failed).toEqual([]);
    const log = useActivity.getState().entries;
    expect(log.length).toBeGreaterThan(0);
    expect(log.every((e) => e.status === 'success' && e.undo?.tool === 'remove_negative_keywords')).toBe(true);
    const g2 = log.find((e) => (e.undo?.input as { adGroupId?: string }).adGroupId === 'g2')!;
    expect((g2.undo!.input as { keywords: unknown[] }).keywords).toEqual([{ text: 'lænestol grøn', matchType: 'Exact' }]);
  });

  it('sends at most 500 at a time', async () => {
    const { backend, calls } = fakeBackend();
    const many = Array.from({ length: 501 }, (_, i) => ({ ...base.candidates[0]!, id: `x${i}`, adGroupId: undefined, text: `ord ${i}` }));
    const out = await addNegatives(backend, '1', 'demo', many);
    expect(calls.map((c) => c.n)).toEqual([500, 1]);
    expect(out.added).toBe(501);
  });

  it('reports what Microsoft did not add – by reading back – and keeps it for another try', async () => {
    const { backend } = fakeBackend(new Set(['lænestol grøn']));
    const picked = base.candidates.filter((c) => c.picked);
    const out = await addNegatives(backend, '1', 'demo', picked);
    const bad = picked.find((c) => c.text === 'lænestol grøn')!;
    expect(out.failedIds).toEqual([bad.id]);
    expect(out.failed[0]).toMatch(/lænestol grøn.*Ugyldigt tegn/);
    expect(useActivity.getState().entries.some((e) => e.status === 'failed')).toBe(true);
  });
});

describe('the run on the demo account', () => {
  beforeEach(() => DemoBackend.reset());

  it('reads all active campaigns at once and proposes nothing that stops an own keyword', async () => {
    const backend = new DemoBackend(0);
    const run = await runNegatives(backend, '1000001', '2026-12-08', { days: 90, skipRecent: 7, protect: [] });
    expect(run.stats.terms).toBeGreaterThan(0);
    expect(run.range.to).toBe('2026-11-30');
    for (const c of run.candidates) {
      const groups = c.adGroupId ? [c.adGroupId] : (await backend.listAdGroups('1000001', c.campaignId).catch(() => [])).map((g) => g.id);
      for (const g of groups) {
        const kws = await backend.listKeywords('1000001', g).catch(() => []);
        expect(kws.filter((k) => k.status === 'Active').some((k) => blocks(c, k.text))).toBe(false);
      }
    }
  });

  it('after adding, a new run counts them as blocked and never proposes them again', async () => {
    const backend = new DemoBackend(0);
    const opts = { days: 90, skipRecent: 7, protect: [] };
    const first = await runNegatives(backend, '1000001', '2026-12-08', opts);
    const picked = first.candidates.filter((c) => c.picked);
    expect(picked.length).toBeGreaterThan(0);
    const out = await addNegatives(backend, '1000001', 'demo', picked);
    expect(out).toMatchObject({ added: picked.length, failed: [] });
    const again = await runNegatives(backend, '1000001', '2026-12-08', opts);
    const key = (c: { campaignId: string; text: string; matchType: string }) => `${c.campaignId}|${c.text}|${c.matchType}`;
    const added = new Set(picked.map(key));
    expect(again.candidates.some((c) => added.has(key(c)))).toBe(false);
    expect(again.stats.alreadyBlocked).toBeGreaterThan(0);
  });

  it('the assistant tool runs the same and leaves the result on the page', async () => {
    const ctx: ToolContext = { backend: new DemoBackend(0), accountId: '1000001', currency: 'DKK', rules: DEFAULT_SPEND_RULES, defaultPreset: 'last30', memo: new Map() };
    const tool = getTool('find_negative_keywords')!;
    if (tool.kind === 'write') throw new Error('unexpected');
    const out = (await tool.run(tool.schema.parse({ unclear: true }), ctx)).result as { totals: { searchTerms: number; candidates: number }; unclear: { rows: unknown[] } };
    expect(out.totals.searchTerms).toBeGreaterThan(0);
    expect(Array.isArray(out.unclear.rows)).toBe(true);
    expect(useNegatives.getState().run?.candidates.length).toBe(out.totals.candidates);
  });
});
