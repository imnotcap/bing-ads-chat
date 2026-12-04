/**
 * Meta Ads → Annoncer: every ad as a card (image, funnel stage, fatigue, ROAS, flags), sorted by
 * spend, with filters for what needs attention. A click opens the ad: the preview in the feed and
 * in Stories/Reels (with Instagram's zones), Meta's own preview, the texts, the numbers against the
 * period before, Meta's diagnoses and what the playbook says about it.
 */
import { useMemo, useState } from 'react';
import { AlertTriangle, Lightbulb } from '@/components/icons';
import { Segmented } from '@/components/ui/controls';
import { Dialog } from '@/components/ui/overlays';
import { cpa, cvr, linkCtr, roas, STAGE_LABEL, type AdView } from '@/meta/analysis';
import { ruleById, SOURCE_NAME } from '@/meta/knowledge';
import { copyCheck } from '@/meta/insights';
import { CheckCircle2 } from '@/components/icons';
import { fmtMoney, fmtNumber } from '@/lib/format';
import { cn } from '@/lib/utils';
import { AdPreview, AdThumb, ctaLabel } from './AdPreview';
import { AskButton, change, deltaText, FatigueBadge, pctText, roasText, StageBadge, StatusDot } from './shared';

type Filter = 'all' | 'attention' | 'fatigue' | 'vertical';
const FORMAT_DA: Record<string, string> = { image: 'Billede', video: 'Video', carousel: 'Karrusel', catalog: 'Katalog', flexible: 'Fleksibel', other: 'Andet' };
const RANK_DA: Record<string, string> = { ABOVE_AVERAGE: 'Over gns.', AVERAGE: 'Gennemsnit', BELOW_AVERAGE_35: 'Under gns. (bund 35 %)', BELOW_AVERAGE_20: 'Under gns. (bund 20 %)', BELOW_AVERAGE_10: 'Under gns. (bund 10 %)', UNKNOWN: 'For få data' };

const needsAttention = (v: AdView) => v.fatigue.level !== 'ok' || v.flags.noVertical !== null || v.flags.categoryPage || v.flags.singleImageRetargeting || v.flags.belowAverage.length > 0;

function flagsOf(v: AdView): { text: string; rule: string }[] {
  return [
    ...(v.flags.noVertical !== null ? [{ text: `Ingen 9:16 – ${Math.round(v.flags.noVertical * 100)} % af forbruget er i Stories/Reels`, rule: 'vertical_9_16' }] : []),
    ...(v.flags.categoryPage ? [{ text: 'Linker til en kategori- eller forside', rule: 'product_page' }] : []),
    ...(v.flags.singleImageRetargeting ? [{ text: 'Retargeting med ét billede – brug 2–3', rule: 'retargeting_2_3_images' }] : []),
    ...(v.fatigue.level !== 'ok' ? [{ text: `${v.fatigue.level === 'fatigued' ? 'Træt' : 'Hold øje'}: ${v.fatigue.reasons.join(', ')}`, rule: 'ad_fatigue' }] : []),
    ...(v.flags.belowAverage.length ? [{ text: `Under gennemsnittet hos Meta: ${v.flags.belowAverage.join(', ')}`, rule: 'relevance_diagnostics' }] : []),
  ];
}

function Metric({ label, now, before, fmt, good }: { label: string; now: number | null; before: number | null; fmt: (v: number | null) => string; good: 'up' | 'down' }) {
  const d = change(now, before);
  const bad = d !== null && (good === 'up' ? d < -0.1 : d > 0.1);
  const fine = d !== null && (good === 'up' ? d > 0.1 : d < -0.1);
  return (
    <div className="rounded-xl bg-surface px-3 py-2">
      <div className="text-[11.5px] text-muted">{label}</div>
      <div className="text-[15px] font-semibold tabular-nums text-ink">{fmt(now)}</div>
      <div className={cn('text-[11px] tabular-nums', bad ? 'text-negative' : fine ? 'text-positive' : 'text-subtle')}>
        før {fmt(before)}
        {deltaText(d) ? ` · ${deltaText(d)}` : ''}
      </div>
    </div>
  );
}

function AdDetail({ v, page, currency }: { v: AdView; page: string; currency: string }) {
  const c = v.ad.creative;
  const m = v.ad.now;
  const b = v.ad.before;
  const money = (x: number | null) => (x === null ? '–' : fmtMoney(x, currency, 0));
  const flags = flagsOf(v);
  return (
    <div className="grid items-start gap-6 md:grid-cols-[auto_1fr]">
      <AdPreview ad={v.ad} page={page} />
      <div className="grid min-w-0 content-start gap-4">
        <div className="flex flex-wrap items-center gap-2">
          <StatusDot status={v.ad.effectiveStatus} />
          <StageBadge stage={v.stage} />
          {c && <span className="rounded-full bg-line-2 px-2 py-0.5 text-[11px] font-medium text-ink-2">{FORMAT_DA[c.format]}</span>}
          <FatigueBadge level={v.fatigue.level} reasons={v.fatigue.reasons} />
        </div>
        <div className="text-[12.5px] text-muted">
          {v.campaign?.name} → {v.adset?.name} · {STAGE_LABEL[v.stage]}
        </div>

        <div className="grid grid-cols-2 gap-2 lg:grid-cols-3">
          <Metric label="Forbrug" now={m.spend} before={b.spend} fmt={money} good="up" />
          <Metric label="ROAS" now={roas(m)} before={roas(b)} fmt={roasText} good="up" />
          <Metric label="Pr. køb" now={cpa(m)} before={cpa(b)} fmt={money} good="down" />
          <Metric label="Link-CTR" now={linkCtr(m)} before={linkCtr(b)} fmt={(x) => pctText(x)} good="up" />
          <Metric label="Konvertering" now={cvr(m)} before={cvr(b)} fmt={(x) => pctText(x, 1)} good="up" />
          <Metric label="Frekvens" now={m.frequency} before={b.frequency} fmt={(x) => (x === null ? '–' : x.toFixed(2).replace('.', ','))} good="down" />
        </div>

        {m.qualityRanking && (
          <div className="rounded-xl border border-line p-3 text-[12.5px]">
            <div className="font-medium text-ink">Metas relevansdiagnoser</div>
            <div className="mt-1 grid grid-cols-3 gap-2 text-muted">
              <span>Kvalitet: <b className="text-ink">{RANK_DA[m.qualityRanking] ?? m.qualityRanking}</b></span>
              <span>Engagement: <b className="text-ink">{RANK_DA[m.engagementRanking ?? 'UNKNOWN']}</b></span>
              <span>Konvertering: <b className="text-ink">{RANK_DA[m.conversionRanking ?? 'UNKNOWN']}</b></span>
            </div>
          </div>
        )}

        {c && (
          <div className="grid gap-1.5 rounded-xl border border-line p-3 text-[12.5px]">
            <div className="font-medium text-ink">Tekster</div>
            {c.body && <div><span className="text-muted">Primær tekst: </span>{c.body}</div>}
            {c.title && <div><span className="text-muted">Overskrift: </span>{c.title}</div>}
            {c.description && <div><span className="text-muted">Beskrivelse: </span>{c.description}</div>}
            <div><span className="text-muted">Knap: </span>{ctaLabel(c.cta) || '–'}</div>
            {c.link && <div className="truncate"><span className="text-muted">Link: </span>{c.link}</div>}
          </div>
        )}

        {c && (c.body || c.title) && (
          <div className="rounded-xl border border-line p-3 text-[12.5px]">
            <div className="font-medium text-ink">Tekst-tjek mod playbooken</div>
            <ul className="mt-1.5 grid gap-1">
              {copyCheck(c, v.stage).map((f) => (
                <li key={f.text} className="flex items-start gap-1.5">
                  {f.ok ? <CheckCircle2 className="mt-0.5 size-3.5 shrink-0 text-positive" /> : <AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-warning" />}
                  <span className={f.ok ? 'text-muted' : 'text-ink-2'}>{f.text}</span>
                </li>
              ))}
            </ul>
          </div>
        )}

        {flags.length > 0 && (
          <div className="grid gap-2">
            {flags.map((f) => {
              const r = ruleById(f.rule);
              return (
                <div key={f.rule} className="rounded-xl bg-warning-bg p-3 text-[12.5px]">
                  <div className="flex items-start gap-1.5 font-medium text-warning">
                    <AlertTriangle className="mt-0.5 size-3.5 shrink-0" /> {f.text}
                  </div>
                  {r && (
                    <div className="mt-1 text-ink-2" title={`${r.rule} ${r.why}`}>
                      {r.rule.split(/(?<=[.!?])\s/)[0]} <span className="text-subtle">· {SOURCE_NAME[r.source].split(' – ')[0]}</span>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}

        {v.ad.placements.length > 0 && (
          <div className="text-[12.5px]">
            <div className="font-medium text-ink">Forbrug pr. placering</div>
            <div className="mt-1.5 grid gap-1">
              {v.ad.placements.slice(0, 6).map((p) => {
                const total = v.ad.placements.reduce((t, x) => t + x.spend, 0) || 1;
                return (
                  <div key={p.key} className="flex items-center gap-2">
                    <span className="w-44 shrink-0 truncate text-muted">{p.key}</span>
                    <div className="h-2 flex-1 rounded-full bg-line-2">
                      <div className={cn('h-2 rounded-full', /story|reels/i.test(p.key) ? 'bg-[#f59e0b]' : 'bg-brand')} style={{ width: `${(p.spend / total) * 100}%` }} />
                    </div>
                    <span className="w-20 text-right tabular-nums text-ink-2">{fmtMoney(p.spend, currency, 0)}</span>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        <div className="flex flex-wrap gap-2">
          <AskButton
            prompt={`Vurdér Meta-annoncen "${v.ad.name}" (id ${v.ad.id}) med meta_creatives og meta_knowledge (creative, placeringer, træthed): tekster, billede, CTA, 9:16, landingsside, tal mod perioden før og Metas diagnoser. Giv konkrete forbedringer efter playbooken – og en A/B-test, vi kan køre. Ændringer kun på godkendelseskort.`}
            label="Få feedback på annoncen"
          />
          {c && (c.format === 'image' || c.format === 'video') && (
            <AskButton
              prompt={`Skriv en ny tekstvariant til Meta-annoncen "${v.ad.name}" (id ${v.ad.id}) som A/B-test: tjek de nuværende tekster med meta_copy_check, brug meta_knowledge (creative, testing), og skriv én variant, der kun ændrer én ting (fx smertepunkt i stedet for fordel). Tjek varianten med meta_copy_check, og lav den som ny annonce i samme annoncesæt med meta_create_ad_variant (pauset) – på godkendelseskort.`}
              label="Skriv en testvariant"
            />
          )}
        </div>
      </div>
    </div>
  );
}

export function MetaAds({ views, page, currency }: { views: AdView[]; page: string; currency: string }) {
  const [filter, setFilter] = useState<Filter>('all');
  const [open, setOpen] = useState<AdView | null>(null);
  const shown = useMemo(() => {
    const live = views.filter((v) => v.ad.effectiveStatus === 'ACTIVE' || v.ad.now.spend > 0);
    const f =
      filter === 'attention' ? live.filter(needsAttention) : filter === 'fatigue' ? live.filter((v) => v.fatigue.level !== 'ok') : filter === 'vertical' ? live.filter((v) => v.flags.noVertical !== null) : live;
    return [...f].sort((a, b) => b.ad.now.spend - a.ad.now.spend);
  }, [views, filter]);
  const counts = {
    attention: views.filter((v) => (v.ad.effectiveStatus === 'ACTIVE' || v.ad.now.spend > 0) && needsAttention(v)).length,
    fatigue: views.filter((v) => v.fatigue.level !== 'ok' && v.ad.now.spend > 0).length,
    vertical: views.filter((v) => v.flags.noVertical !== null).length,
  };
  return (
    <div className="mt-5">
      <div className="flex flex-wrap items-center gap-3">
        <Segmented
          size="sm"
          layoutId="meta-ads-filter"
          value={filter}
          onChange={setFilter}
          options={[
            { value: 'all', label: 'Alle aktive' },
            { value: 'attention', label: `Kræver handling (${counts.attention})` },
            { value: 'fatigue', label: `Træthed (${counts.fatigue})` },
            { value: 'vertical', label: `Mangler 9:16 (${counts.vertical})` },
          ]}
        />
        <span className="text-[12.5px] text-muted">{shown.length} annoncer · sorteret efter forbrug</span>
        <div className="ml-auto">
          <AskButton
            prompt="Lav et creative-brief til Meta Ads: brug meta_creatives, meta_audit og meta_knowledge (creative, catalog, placements, structure). Skriv tre sæt tekster – til fremmede (smertepunkt + løsning, stærkt første indtryk), bekendte (fordele og features, social proof) og kunder (nyheder og eksklusive tilbud) – med primær tekst (de vigtigste ord inden for 125 tegn), overskrift (højst 40) og beskrivelse (højst 30), forslag til billede/video (9:16 og 1:1, sikker zone) og knap. Tjek hvert sæt med meta_copy_check."
            label="Lav creative-brief"
          />
        </div>
      </div>

      {shown.length === 0 ? (
        <p className="mt-10 text-center text-[13px] text-muted">Ingen annoncer her.</p>
      ) : (
        <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
          {shown.map((v) => {
            const f = flagsOf(v);
            return (
              <button key={v.ad.id} type="button" onClick={() => setOpen(v)} className="group overflow-hidden rounded-2xl border border-line bg-white text-left transition-[border-color,box-shadow] hover:border-black/10 hover:shadow-[0_4px_16px_-6px_rgb(18_18_22/0.18)]">
                <div className="relative">
                  <AdThumb ad={v.ad} className="aspect-square w-full rounded-none" />
                  <div className="absolute left-2 top-2 flex gap-1">
                    <StageBadge stage={v.stage} />
                    <FatigueBadge level={v.fatigue.level} reasons={v.fatigue.reasons} />
                  </div>
                  {v.ad.creative && <span className="absolute bottom-2 left-2 rounded-md bg-black/65 px-1.5 py-0.5 text-[10.5px] font-medium text-white">{FORMAT_DA[v.ad.creative.format]}</span>}
                </div>
                <div className="p-3">
                  <div className="truncate text-[13px] font-medium text-ink">{v.ad.name}</div>
                  <div className="truncate text-[11.5px] text-muted">{v.adset?.name}</div>
                  <div className="mt-2 grid grid-cols-3 gap-1 text-[12px]">
                    <div>
                      <div className="text-subtle">Forbrug</div>
                      <div className="font-medium tabular-nums text-ink">{fmtMoney(v.ad.now.spend, currency, 0)}</div>
                    </div>
                    <div>
                      <div className="text-subtle">ROAS</div>
                      <div className="font-medium tabular-nums text-ink">{roasText(roas(v.ad.now))}</div>
                    </div>
                    <div>
                      <div className="text-subtle">Køb</div>
                      <div className="font-medium tabular-nums text-ink">{fmtNumber(v.ad.now.purchases)}</div>
                    </div>
                  </div>
                  {f.length > 0 && (
                    <div className="mt-2 flex items-start gap-1.5 text-[11.5px] text-warning">
                      <Lightbulb className="mt-px size-3.5 shrink-0" />
                      <span className="line-clamp-2">{f[0]!.text}{f.length > 1 ? ` (+${f.length - 1})` : ''}</span>
                    </div>
                  )}
                </div>
              </button>
            );
          })}
        </div>
      )}

      <Dialog open={!!open} onOpenChange={(o) => !o && setOpen(null)} title={open?.ad.name ?? ''} className="max-h-[calc(100vh-40px)] w-[min(1060px,calc(100vw-32px))] overflow-y-auto">
        {open && <AdDetail v={open} page={page} currency={currency} />}
      </Dialog>
    </div>
  );
}
