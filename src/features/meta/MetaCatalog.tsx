/**
 * Meta Ads → Katalog: the product feed behind the catalog ads (Qwestyon: sale_price for the exact
 * saving, brand on every product, every link to a product page) and what each product earns – the
 * sellers and the products that only cost.
 */
import { useQuery } from '@tanstack/react-query';
import { useMemo, useState } from 'react';
import { Loader2 } from '@/components/icons';
import { Select } from '@/components/ui/overlays';
import { isCategoryUrl, isLive } from '@/meta/analysis';
import { metaFeed, metaProducts } from '@/meta/api';
import { fmtMoney, fmtNumber } from '@/lib/format';
import { cn, errorMessage } from '@/lib/utils';
import { Section, type MetaData } from './MetaShell';
import { AskButton, roasText } from './shared';

function Coverage({ label, value, total, good = 0.9 }: { label: string; value: number; total: number; good?: number }) {
  const share = total ? value / total : 0;
  return (
    <div className="rounded-xl bg-surface p-3">
      <div className="text-[11.5px] text-muted">{label}</div>
      <div className={cn('mt-1 text-[18px] font-semibold tabular-nums', share >= good ? 'text-positive' : share >= good / 2 ? 'text-warning' : 'text-negative')}>{Math.round(share * 100)} %</div>
      <div className="text-[11.5px] text-subtle">
        {value} af {total}
      </div>
    </div>
  );
}

export function MetaCatalog({ d }: { d: MetaData }) {
  const cur = d.s.account.currency;
  const sets = useMemo(() => {
    const m = new Map<string, number>();
    for (const v of d.views) if (v.ad.creative?.productSetId) m.set(v.ad.creative.productSetId, (m.get(v.ad.creative.productSetId) ?? 0) + (isLive(v.ad.effectiveStatus) ? 1 : 0));
    return [...m].sort((a, b) => b[1] - a[1]).map(([id, live]) => ({ id, live }));
  }, [d.views]);
  const [setId, setSetId] = useState<string | null>(null);
  const chosen = setId ?? sets[0]?.id ?? null;
  const feed = useQuery({ queryKey: ['meta', 'feed', chosen], queryFn: () => metaFeed(chosen!), enabled: !!chosen, staleTime: 10 * 60_000, retry: false });
  const prods = useQuery({ queryKey: ['meta', 'products', d.range.from, d.range.to], queryFn: () => metaProducts(d.range), staleTime: 5 * 60_000, retry: false });
  const f = feed.data?.feed;
  const n = f?.products.length ?? 0;
  const rows = prods.data?.products ?? [];
  const sellers = [...rows].sort((a, b) => b.revenue - a.revenue).slice(0, 15);
  const costly = rows.filter((p) => p.purchases === 0 && p.spend > 0).sort((a, b) => b.spend - a.spend).slice(0, 15);
  return (
    <div className="mt-5 grid gap-5">
      {!sets.length && (
        <div className="rounded-2xl border border-dashed border-line bg-white p-6 text-center text-[13px] text-muted">
          Ingen katalogannoncer i kontoen. Qwestyon målte +23 % ROAS og −37 % CPA for katalogannoncer mod statiske billeder – de bygges i Ads Manager med et produktkatalog fra webshoppen.
        </div>
      )}
      {sets.length > 0 && (
        <Section
          title="Produktfeedet"
          description="En stikprøve af de første 100 produkter i produktsættet: tilbudspris, brand, links til produktsider og lager."
          right={
            sets.length > 1 ? (
              <div className="w-[260px]">
                <Select aria-label="Produktsæt" value={chosen} onChange={setSetId} options={sets.map((s) => ({ value: s.id, label: `Produktsæt ${s.id}`, description: `${s.live} aktive annoncer` }))} />
              </div>
            ) : null
          }
        >
          {feed.isLoading ? (
            <p className="py-6 text-center text-[13px] text-muted"><Loader2 className="mr-1.5 inline size-4 animate-spin" /> Henter feedet …</p>
          ) : feed.error ? (
            <p className="text-[13px] text-negative">{errorMessage(feed.error)} – tokenet skal have adgang til kataloget (catalog_management).</p>
          ) : f ? (
            <>
              <div className="text-[12.5px] text-muted">
                {f.productSet.name}
                {f.productSet.catalogName ? ` · ${f.productSet.catalogName}` : ''}
                {f.productSet.productCount !== undefined ? ` · ${fmtNumber(f.productSet.productCount)} produkter` : ''}
              </div>
              <div className="mt-3 grid grid-cols-2 gap-3 lg:grid-cols-4">
                <Coverage label="Har tilbudspris (sale_price)" value={f.products.filter((p) => p.salePrice).length} total={n} good={0.2} />
                <Coverage label="Har brand" value={f.products.filter((p) => p.brand).length} total={n} />
                <Coverage label="Link til produktside" value={f.products.filter((p) => p.url && !isCategoryUrl(p.url)).length} total={n} />
                <Coverage label="På lager" value={f.products.filter((p) => /in stock/i.test(p.availability ?? '')).length} total={n} good={0.8} />
              </div>
              <div className="mt-4 max-h-[420px] overflow-auto rounded-xl border border-line">
                <table className="w-full text-[12.5px]">
                  <thead className="sticky top-0 bg-surface">
                    <tr className="text-left text-[12px] text-muted">
                      <th className="py-2 pl-3 font-medium">Produkt</th>
                      <th className="px-2 font-medium">Pris</th>
                      <th className="px-2 font-medium">Brand</th>
                      <th className="px-2 font-medium">Lager</th>
                      <th className="py-2 pl-2 pr-3 font-medium">Mangler</th>
                    </tr>
                  </thead>
                  <tbody>
                    {f.products.map((p) => {
                      const miss = [!p.brand ? 'brand' : '', p.url && isCategoryUrl(p.url) ? 'produktside-link' : '', !p.imageUrl ? 'billede' : ''].filter(Boolean);
                      return (
                        <tr key={p.id} className="border-t border-line">
                          <td className="max-w-[340px] py-1.5 pl-3">
                            <div className="flex items-center gap-2">
                              {p.imageUrl && <img src={p.imageUrl} alt="" className="size-8 rounded object-cover" referrerPolicy="no-referrer" loading="lazy" />}
                              <span className="truncate text-ink">{p.name}</span>
                            </div>
                          </td>
                          <td className="px-2 tabular-nums text-ink-2">
                            {p.salePrice ? (
                              <>
                                <span className="font-medium text-ink">{p.salePrice}</span> <s className="text-subtle">{p.price}</s>
                              </>
                            ) : (
                              p.price
                            )}
                          </td>
                          <td className="px-2 text-ink-2">{p.brand ?? '–'}</td>
                          <td className="px-2 text-ink-2">{p.availability ?? '–'}</td>
                          <td className="py-1.5 pl-2 pr-3 text-warning">{miss.join(', ')}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </>
          ) : null}
        </Section>
      )}

      <div className="grid items-start gap-5 lg:grid-cols-2">
        <Section title="Bedst sælgende produkter" description="Katalogannoncernes salg pr. produkt i perioden (Metas produktopdeling).">
          {prods.isLoading ? (
            <p className="py-4 text-[13px] text-muted"><Loader2 className="mr-1.5 inline size-4 animate-spin" /> Henter …</p>
          ) : prods.error ? (
            <p className="text-[13px] text-muted">{errorMessage(prods.error)}</p>
          ) : (
            <ProductTable rows={sellers} currency={cur} empty="Ingen produktsalg i perioden." />
          )}
        </Section>
        <Section title="Produkter der kun koster" description="Forbrug uden køb – kandidater til at blive taget ud af produktsættet (custom_label i feedet).">
          {prods.data && <ProductTable rows={costly} currency={cur} empty="Intet produkt har brugt penge uden at sælge." />}
        </Section>
      </div>
      <div>
        <AskButton prompt={`Gennemgå Meta-kataloget: brug meta_audit med includeFeed og meta_products for ${d.range.from} – ${d.range.to}. Hvad mangler i feedet (sale_price, brand, produktsidelinks), hvilke produkter sælger og hvilke koster bare – og hvad siger Qwestyons katalogguide (meta_knowledge catalog), vi skal gøre?`} label="Gennemgå kataloget med assistenten" />
      </div>
    </div>
  );
}

function ProductTable({ rows, currency, empty }: { rows: { product: string; spend: number; purchases: number; revenue: number }[]; currency: string; empty: string }) {
  if (!rows.length) return <p className="text-[13px] text-muted">{empty}</p>;
  return (
    <table className="w-full text-[12.5px]">
      <tbody>
        {rows.map((p) => (
          <tr key={p.product} className="border-t border-line">
            <td className="max-w-[260px] truncate py-1.5 pr-2 text-ink" title={p.product}>
              {p.product}
            </td>
            <td className="px-2 text-right tabular-nums text-muted">{fmtMoney(p.spend, currency, 0)}</td>
            <td className="px-2 text-right tabular-nums text-ink-2">{fmtNumber(p.purchases)} køb</td>
            <td className="pl-2 text-right font-medium tabular-nums text-ink">{roasText(p.spend > 0 ? p.revenue / p.spend : null)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
