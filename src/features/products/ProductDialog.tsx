/**
 * One product: its status and issues in Merchant Center, the period against the one
 * before, and every campaign / ad group it showed in.
 */
import { useState } from 'react';
import { Ban, Coins, Copy, ExternalLink, Sparkles } from '@/components/icons';
import { copyText } from '@/components/ui/contextMenu';
import { NumberInput } from '@/components/ui/input';
import { toast } from '@/components/notifications/toast';
import { editProductEverywhere, type ProductEditOutcome, type ProductEditTarget } from '@/ai/agent';
import { queryClient } from '@/lib/queryClient';
import { adGroupLink, campaignLink } from '@/lib/adsLinks';
import { clearTreeCache, excludedInGroup, groupKey, type Trees } from './exclusions';
import { ChangeBadge } from '@/components/blocks/ChangeBadge';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/overlays';
import { change, derive } from '@/bing/metrics';
import { campaignsLabel, statusLabel } from '@/bing/products';
import type { DerivedMetrics } from '@/bing/types';
import { fmtMoney, fmtNumber, fmtPercent } from '@/lib/format';
import { openExternal } from '@/lib/platform';
import { cn } from '@/lib/utils';
import { ProductImage, StatusIcon, type ProductRow } from './columns';

const METRICS: { key: keyof DerivedMetrics; label: string; kind: 'money' | 'number' | 'decimal' | 'percent' | 'ratio'; invert?: boolean }[] = [
  { key: 'impressions', label: 'Eksponeringer', kind: 'number' },
  { key: 'clicks', label: 'Klik', kind: 'number' },
  { key: 'ctr', label: 'CTR', kind: 'percent' },
  { key: 'spend', label: 'Forbrug', kind: 'money', invert: true },
  { key: 'cpc', label: 'Gns. CPC', kind: 'money', invert: true },
  { key: 'conversions', label: 'Konverteringer', kind: 'decimal' },
  { key: 'cpa', label: 'CPA', kind: 'money', invert: true },
  { key: 'revenue', label: 'Konv.værdi', kind: 'money' },
  { key: 'roas', label: 'ROAS', kind: 'ratio' },
];

function fmt(v: number | null, kind: (typeof METRICS)[number]['kind'], currency: string) {
  if (v === null) return '–';
  if (kind === 'money') return fmtMoney(v, currency, 2);
  if (kind === 'percent') return fmtPercent(v);
  if (kind === 'ratio') return `${fmtNumber(v, 2)}x`;
  return fmtNumber(v, kind === 'decimal' ? 2 : 0);
}

/** Unique campaign / ad group pairs the product showed in (rows without an ad group can't be edited). */
function targetsOf(r: ProductRow, trees?: Trees, skipExcluded = false): ProductEditTarget[] {
  const seen = new Set<string>();
  const out: ProductEditTarget[] = [];
  for (const p of r.placements) {
    if (!p.adGroupId) continue;
    const key = `${p.campaignId}|${p.adGroupId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    if (skipExcluded && trees?.get(key) && excludedInGroup(trees.get(key)!, r.id)) continue;
    out.push({ campaignId: p.campaignId, campaignName: p.campaignName, adGroupId: p.adGroupId, adGroupName: p.adGroupName });
  }
  return out;
}

function CopyButton({ text, label }: { text: string; label: string }) {
  return (
    <button
      type="button"
      title={`Kopiér ${label}`}
      aria-label={`Kopiér ${label}`}
      className="inline-flex size-6 items-center justify-center rounded-md text-muted transition-colors hover:bg-line-2 hover:text-ink"
      onClick={() => {
        copyText(text);
        toast.success(`${label.charAt(0).toUpperCase()}${label.slice(1)} kopieret`);
      }}
    >
      <Copy className="size-3.5" />
    </button>
  );
}

/** The second popup: confirms an exclude / bid change in every campaign the product is part of. */
function EditDialog({ mode, product: r, currency, trees, onClose }: { mode: 'exclude' | 'bid' | null; product: ProductRow; currency: string; trees?: Trees; onClose: (done: boolean) => void }) {
  const [amount, setAmount] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [outcomes, setOutcomes] = useState<ProductEditOutcome[] | null>(null);
  const targets = targetsOf(r, trees, mode === 'exclude');
  const skipped = r.placements.length - targetsOf(r).length;
  const already = targetsOf(r).length - targets.length;
  const canRun = targets.length > 0 && (mode === 'exclude' || (amount ?? 0) > 0);

  const run = async () => {
    if (!mode) return;
    setBusy(true);
    try {
      const res = await editProductEverywhere(mode === 'exclude' ? { kind: 'exclude' } : { kind: 'bid', amount: amount! }, { id: r.id, title: r.title }, targets);
      setOutcomes(res);
      clearTreeCache();
      void queryClient.invalidateQueries();
      const ok = res.filter((o) => o.ok).length;
      if (ok === res.length) toast.success(mode === 'exclude' ? `Ekskluderet i ${ok} kampagne${ok === 1 ? '' : 'r'}` : `Bud ændret i ${ok} kampagne${ok === 1 ? '' : 'r'}`);
      else toast.error(`${ok} af ${res.length} lykkedes`, { description: 'Se detaljerne i dialogen.' });
    } catch (e) {
      toast.error('Ændringen fejlede', { description: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open={!!mode}
      onOpenChange={(o) => !o && !busy && onClose(!!outcomes)}
      title={mode === 'exclude' ? 'Ekskludér produktet' : 'Ændr bud på produktet'}
      description={`${r.title} (${r.id})`}
      className="w-[min(560px,calc(100vw-32px))]"
      footer={
        outcomes ? (
          <Button size="sm" onClick={() => onClose(true)}>Luk</Button>
        ) : (
          <>
            <Button size="sm" variant="secondary" disabled={busy} onClick={() => onClose(false)}>Annullér</Button>
            <Button size="sm" variant={mode === 'exclude' ? 'destructive' : 'gradient'} disabled={!canRun || busy} onClick={() => void run()}>
              {busy ? 'Arbejder…' : mode === 'exclude' ? `Ekskludér i ${targets.length}` : `Sæt bud i ${targets.length}`}
            </Button>
          </>
        )
      }
    >
      <div className="grid gap-4 text-[13px]">
        {mode === 'bid' && !outcomes && (
          <label className="grid gap-1.5">
            <span className="font-medium text-ink">Nyt CPC-bud ({currency})</span>
            <NumberInput value={amount} onChange={setAmount} min={0} step={0.5} placeholder="fx 12,50" suffix={currency} aria-label="Nyt bud" />
            <span className="text-muted">Shopping-kampagner. Performance Max har ingen bud pr. produkt, så de kan ikke ændres her.</span>
          </label>
        )}
        <div>
          <p className="mb-1.5 font-medium text-ink">{outcomes ? 'Resultat' : `Gælder alle ${targets.length} kampagner/annoncegrupper produktet er en del af`}</p>
          {targets.length ? (
            <ul className="grid max-h-56 gap-1 overflow-y-auto rounded-xl border border-line p-2 select-text">
              {(outcomes ?? targets.map((t) => ({ target: t, ok: true, message: '' }))).map((o) => (
                <li key={`${o.target.campaignId}|${o.target.adGroupId}`} className="flex items-start gap-2">
                  <span className={cn('mt-0.5', outcomes ? (o.ok ? 'text-positive' : 'text-negative') : 'text-muted')}>{outcomes ? (o.ok ? '✓' : '✕') : '•'}</span>
                  <span className="min-w-0">
                    <span className="text-ink">{o.target.campaignName}</span>
                    {o.target.adGroupName && <span className="text-muted"> › {o.target.adGroupName}</span>}
                    {outcomes && !o.ok && <span className="block text-[12px] text-negative">{o.message}</span>}
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-muted">Produktet har ingen kampagner/annoncegrupper i perioden, så der er intet at ændre.</p>
          )}
          {already > 0 && !outcomes && <p className="mt-1.5 text-muted">{already} er allerede ekskluderet og springes over.</p>}
          {skipped > 0 && !outcomes && <p className="mt-1.5 text-muted">{skipped} visning{skipped === 1 ? '' : 'er'} uden annoncegruppe springes over.</p>}
          {!outcomes && <p className="mt-1.5 text-muted">Kampagnerne er dem, produktet har vist sig i denne og forrige periode. Ændringen logges under Aktivitet og kan fortrydes derfra.</p>}
        </div>
      </div>
    </Dialog>
  );
}

export function ProductDialog({ product: r, currency, trees, account, onClose, onAsk }: { product: ProductRow | null; currency: string; trees?: Trees; account: { accountId: string; customerId: string } | null; onClose: () => void; onAsk: (prompt: string) => void }) {
  const [edit, setEdit] = useState<'exclude' | 'bid' | null>(null);
  return (
    <Dialog open={!!r} onOpenChange={(o) => !o && onClose()} title={r?.title ?? ''} description={r ? `Produkt-id ${r.id}${r.brand ? ` · ${r.brand}` : ''}${r.category ? ` · ${r.category}` : ''}` : undefined} className="w-[min(860px,calc(100vw-32px))]">
      {r && (
        <div className="grid max-h-[68vh] gap-5 overflow-y-auto pr-1 select-text">
          <div className="flex flex-wrap items-center gap-x-1 gap-y-1 text-[12.5px] text-muted">
            <span>
              Produkt-id <span className="font-medium text-ink">{r.id}</span>
            </span>
            <CopyButton text={r.id} label="produkt-id" />
            <span className="ml-3">Titel</span>
            <CopyButton text={r.title} label="titel" />
          </div>
          <div className="flex flex-wrap items-start gap-4">
            <ProductImage url={r.imageUrl} className="size-24 rounded-xl" />
            <div className="grid min-w-0 flex-1 gap-1.5 text-[13px]">
              <div className="flex items-center gap-2 text-[14px] font-medium text-ink">
                <StatusIcon status={r.status?.status} />
                {statusLabel(r.status)}
                {campaignsLabel(r.status) && <span className="font-normal text-muted">· {campaignsLabel(r.status)}</span>}
              </div>
              {r.status?.issues.length ? (
                <ul className="grid gap-1 rounded-xl bg-warning-bg px-3 py-2 text-[12.5px] text-warning">
                  {r.status.issues.map((i) => (
                    <li key={i}>• {i}</li>
                  ))}
                </ul>
              ) : r.status && r.status.status !== 'unknown' ? (
                <span className="text-muted">Merchant Center melder ingen problemer.</span>
              ) : (
                <span className="text-muted">Status fra Merchant Center er ikke tilgængelig for denne konto.</span>
              )}
              <div className="flex flex-wrap gap-x-4 gap-y-1 text-muted">
                {r.price !== null && <span>Pris {fmtMoney(r.price, currency, 2)}</span>}
                {r.productType && <span>Produkttype {r.productType}</span>}
              </div>
            </div>
            <div className="flex flex-col gap-2">
              <Button
                size="sm"
                variant="gradient"
                onClick={() => {
                  onClose();
                  onAsk(
                    `Analysér produktet "${r.title}" (produkt-id ${r.id}) i Shopping/Performance Max i den valgte periode: hvordan klarer det sig mod perioden før, i hvilke kampagner tjener det penge, og hvad bør jeg gøre (bud, budget, feed, Merchant Center-problemer)?`,
                  );
                }}
              >
                <Sparkles /> Spørg assistenten
              </Button>
              <Button size="sm" variant="secondary" onClick={() => setEdit('exclude')}>
                <Ban /> Ekskludér
              </Button>
              <Button size="sm" variant="secondary" onClick={() => setEdit('bid')}>
                <Coins /> Budændring
              </Button>
              {r.link && (
                <Button size="sm" variant="secondary" onClick={() => void openExternal(r.link!)}>
                  <ExternalLink /> Åbn produktsiden
                </Button>
              )}
            </div>
          </div>

          <div className="overflow-hidden rounded-2xl border border-line">
            <table className="w-full text-[13px]">
              <thead>
                <tr className="bg-[#fafafb] text-left text-[11.5px] font-semibold text-muted">
                  <th className="px-3 py-2">Nøgletal</th>
                  <th className="px-3 py-2 text-right">Perioden</th>
                  <th className="px-3 py-2 text-right">Forrige periode</th>
                  <th className="px-3 py-2 text-right">Udvikling</th>
                </tr>
              </thead>
              <tbody>
                {METRICS.map((m) => {
                  const now = r.d[m.key] as number | null;
                  const before = r.p[m.key] as number | null;
                  return (
                    <tr key={m.key} className="border-t border-line-2">
                      <td className="px-3 py-1.5 text-ink-2">{m.label}</td>
                      <td className="px-3 py-1.5 text-right font-medium tabular text-ink">{fmt(now, m.kind, currency)}</td>
                      <td className="px-3 py-1.5 text-right tabular text-muted">{fmt(before, m.kind, currency)}</td>
                      <td className="px-3 py-1.5 text-right">
                        <ChangeBadge change={change(now, before)} invert={m.invert} />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          <div>
            <p className="mb-2 text-[13px] font-medium text-ink">Kampagner og annoncegrupper</p>
            {r.placements.length ? (
              <div className="overflow-hidden rounded-2xl border border-line">
                <table className="w-full text-[13px]">
                  <thead>
                    <tr className="bg-[#fafafb] text-left text-[11.5px] font-semibold text-muted">
                      <th className="px-3 py-2">Kampagne</th>
                      <th className="px-3 py-2">Annoncegruppe</th>
                      <th className="px-3 py-2">Ekskl.</th>
                      <th className="px-3 py-2 text-right">Klik</th>
                      <th className="px-3 py-2 text-right">Forbrug</th>
                      <th className="px-3 py-2 text-right">Konv.</th>
                      <th className="px-3 py-2 text-right">Konv.værdi</th>
                      <th className="px-3 py-2 text-right">ROAS</th>
                    </tr>
                  </thead>
                  <tbody>
                    {r.placements.map((p) => {
                      const d = derive(p.metrics);
                      return (
                        <tr key={`${p.campaignId}|${p.adGroupId}`} className="border-t border-line-2">
                          <td className="max-w-[240px] truncate px-3 py-1.5 text-ink" title={p.campaignName}>
                            {account ? (
                              <button type="button" className="max-w-full truncate text-left hover:text-brand hover:underline" title={`Åbn kampagnen i Microsoft Advertising: ${p.campaignName}`} onClick={() => void openExternal(campaignLink(account, p.campaignId))}>
                                {p.campaignName}
                              </button>
                            ) : (
                              p.campaignName
                            )}
                          </td>
                          <td className="max-w-[200px] truncate px-3 py-1.5 text-ink-2" title={p.adGroupName ?? ''}>
                            {account && p.adGroupId ? (
                              <button type="button" className="max-w-full truncate text-left hover:text-brand hover:underline" title={`Åbn annoncegruppen i Microsoft Advertising: ${p.adGroupName ?? p.adGroupId}`} onClick={() => void openExternal(adGroupLink(account, p.campaignId, p.adGroupId!))}>
                                {p.adGroupName ?? p.adGroupId}
                              </button>
                            ) : (
                              (p.adGroupName ?? '–')
                            )}
                          </td>
                          <td className="px-3 py-1.5">
                            {(() => {
                              const nodes = p.adGroupId ? trees?.get(groupKey(p.campaignId, p.adGroupId)) : undefined;
                              if (!nodes) return <span className="text-muted">–</span>;
                              return excludedInGroup(nodes, r.id) ? <span className="rounded-full bg-negative/10 px-2 py-0.5 text-[11.5px] font-medium text-negative">Ekskluderet</span> : <span className="text-muted">Nej</span>;
                            })()}
                          </td>
                          <td className="px-3 py-1.5 text-right tabular">{fmtNumber(d.clicks)}</td>
                          <td className="px-3 py-1.5 text-right tabular">{fmtMoney(d.spend, currency, 2)}</td>
                          <td className="px-3 py-1.5 text-right tabular">{fmtNumber(d.conversions, 2)}</td>
                          <td className="px-3 py-1.5 text-right tabular">{fmtMoney(d.revenue, currency, 2)}</td>
                          <td className={cn('px-3 py-1.5 text-right tabular', (d.roas ?? 0) < 1 && d.spend > 0 ? 'text-negative' : 'text-ink')}>{d.roas === null ? '–' : `${fmtNumber(d.roas, 2)}x`}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            ) : (
              <p className="text-[13px] text-muted">Produktet havde ingen visninger i perioden – salget er fra perioden før.</p>
            )}
          </div>
          <EditDialog mode={edit} product={r} currency={currency} trees={trees} onClose={(done) => { setEdit(null); if (done) void queryClient.invalidateQueries(); }} />
        </div>
      )}
    </Dialog>
  );
}
