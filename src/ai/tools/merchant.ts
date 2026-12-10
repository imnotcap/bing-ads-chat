/**
 * get_merchant_center: the whole Merchant Center feed with approval status – also the products
 * that never showed or sold, which the product report (list_products) leaves out.
 */
import { z } from 'zod';
import { fmtNumber } from '@/lib/format';
import { compact, defineRead, memo } from './context';

const STATUS_LABEL = { approved: 'Godkendt', warning: 'Advarsel', disapproved: 'Afvist' } as const;

export const merchantTools = [
  defineRead({
    name: 'get_merchant_center',
    kind: 'read',
    description:
      "Read the whole Microsoft Merchant Center feed with approval status per product – every product in the store(s), also those that never showed or sold (list_products only has products with sales). Returns the counts (approved, warnings, disapproved), the most common issues with how many products each affects, and – with filter – the products themselves with their issues. Use it for questions about Merchant Center, the feed, disapproved or rejected products, \"afviste produkter\" and why products are rejected. Read-only: products are changed in Merchant Center (or the feed), not here. If Microsoft's product status API is not open for the account, only the catalogue comes back (statusesAvailable false) – say so, don't guess.",
    schema: z.object({
      filter: z.enum(['summary', 'disapproved', 'warning', 'issues', 'all']).optional().describe('summary: counts and top issues only (default); disapproved / warning: those products; issues: disapproved and warning; all: every product.'),
      issue: z.string().max(200).optional().describe('Only products with an issue whose text contains this (case-insensitive).'),
      search: z.string().max(200).optional().describe('Only products whose title or offer id contains this text.'),
      limit: z.number().int().min(1).max(200).optional().describe('Max products listed (default 50).'),
    }),
    label: (i) => (i.search || i.issue ? 'Søger i Merchant Center' : 'Læser Merchant Center'),
    async run(input, ctx) {
      if (!ctx.backend.merchantFeed) throw new Error('Merchant Center kan kun læses på en live konto – ikke i demo.');
      const feed = await memo(ctx, 'merchantFeed', () => ctx.backend.merchantFeed!(ctx.accountId, ctx.signal));
      const count = (s: 'approved' | 'warning' | 'disapproved') => feed.items.filter((i) => i.status === s).length;
      const byIssue = new Map<string, { status: Set<string>; n: number; examples: string[] }>();
      for (const it of feed.items) {
        for (const text of new Set(it.issues)) {
          const e = byIssue.get(text) ?? { status: new Set<string>(), n: 0, examples: [] };
          e.n += 1;
          e.status.add(it.status);
          if (e.examples.length < 3) e.examples.push(it.id);
          byIssue.set(text, e);
        }
      }
      const topIssues = [...byIssue].sort((a, b) => b[1].n - a[1].n).slice(0, 25).map(([issue, e]) => ({ issue, products: e.n, examples: e.examples }));
      const filter = input.filter ?? (input.issue || input.search ? 'all' : 'summary');
      const q = (input.search ?? '').trim().toLowerCase();
      const w = (input.issue ?? '').trim().toLowerCase();
      const rows = feed.items
        .filter((i) => (filter === 'disapproved' ? i.status === 'disapproved' : filter === 'warning' ? i.status === 'warning' : filter === 'issues' ? i.status !== 'approved' : filter === 'all'))
        .filter((i) => !q || `${i.title ?? ''} ${i.id}`.toLowerCase().includes(q))
        .filter((i) => !w || i.issues.some((t) => t.toLowerCase().includes(w)));
      const shown = filter === 'summary' ? [] : rows.slice(0, input.limit ?? 50);
      return {
        result: {
          stores: feed.stores.map((s) => s.name),
          statusesAvailable: feed.statusesAvailable,
          products: feed.items.length,
          approved: feed.statusesAvailable ? count('approved') : undefined,
          warnings: feed.statusesAvailable ? count('warning') : undefined,
          disapproved: feed.statusesAvailable ? count('disapproved') : undefined,
          topIssues: feed.statusesAvailable ? topIssues : undefined,
          ...(filter !== 'summary' ? { matching: rows.length, list: shown.map((i) => compact({ id: i.id, title: i.title, price: i.price, availability: i.availability, status: STATUS_LABEL[i.status], issues: i.issues.length ? i.issues : undefined })) } : {}),
          ...(feed.statusesAvailable ? {} : { note: 'Microsofts produktstatus-API er ikke åbent for kontoen – kun kataloget kan læses, ikke afvisninger.' }),
        },
        summary: feed.statusesAvailable
          ? `${fmtNumber(feed.items.length)} produkter · ${fmtNumber(count('disapproved'))} afvist · ${fmtNumber(count('warning'))} med advarsel`
          : `${fmtNumber(feed.items.length)} produkter · status ikke tilgængelig`,
        preview: shown.length
          ? { columns: [{ key: 'title', label: 'Produkt' }, { key: 'status', label: 'Status' }, { key: 'issue', label: 'Problem' }], rows: shown.slice(0, 25).map((i) => ({ title: i.title ?? i.id, status: STATUS_LABEL[i.status], issue: i.issues.join('; ') })) }
          : undefined,
      };
    },
  }),
];
