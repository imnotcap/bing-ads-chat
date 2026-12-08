/**
 * Microsoft Ads → Negative søgeord: one run over every active campaign's search terms – the
 * ones that should be negative picked out by rules (engine.ts), not by the assistant reading
 * thousands of rows. Nothing is added until you tick and press "Tilføj"; each campaign's and
 * ad group's additions land in Aktivitet with "Fortryd".
 */
import { motion } from 'motion/react';
import { useMemo, useState } from 'react';
import { AlertTriangle, Ban, ChevronDown, ChevronRight, Loader2, MessageSquare, Play } from '@/components/icons';
import { pageTransition } from '@/components/motion';
import { toast } from '@/components/notifications/toast';
import { Button } from '@/components/ui/button';
import { Badge, Segmented } from '@/components/ui/controls';
import { Field, Input, Textarea } from '@/components/ui/input';
import { Dialog } from '@/components/ui/overlays';
import { getBackend } from '@/bing/backend';
import { fmtMoney, fmtNumber, fmtRelative, today } from '@/lib/format';
import { queryClient } from '@/lib/queryClient';
import { cn, errorMessage } from '@/lib/utils';
import { useConnection, useCurrentAccount } from '@/stores/connection';
import { useUi } from '@/stores/ui';
import { startChat } from '../chat/startChat';
import { savings, type Candidate, type CandidateKind, type Confidence } from './engine';
import { addNegatives, runNegatives, useNegatives } from './run';

const CONF: Record<Confidence, { label: string; tone: 'positive' | 'brand' | 'warning'; title: string }> = {
  sure: { label: 'Sikker', tone: 'positive', title: 'Så mange klik uden konvertering, at en søgning, der konverterer som resten af kampagnen, med 95 % sikkerhed ville have konverteret' },
  likely: { label: 'Sandsynlig', tone: 'brand', title: 'Har kostet mere end en konvertering normalt koster – men endnu ikke klik nok til at være sikker' },
  review: { label: 'Vurdér', tone: 'warning', title: 'Ikke valgt på forhånd – kig på søgetermerne, før du tilføjer' },
};
const KIND: Record<CandidateKind, string> = { term: 'Søgeterm', ngram: 'Fælles ord', intent: 'Hensigt', cost: 'Dyr søgeterm' };

type Filter = 'all' | Confidence;
const DAYS = ['30', '90', '180'] as const;
const SKIP = ['0', '7', '14'] as const;

const shown = (c: Candidate) => (c.matchType === 'Exact' ? `[${c.text}]` : `"${c.text}"`);

export function NegativesPage() {
  const account = useCurrentAccount();
  const currency = account?.currency ?? 'DKK';
  const accountId = useConnection((s) => s.accountId);
  const mode = useConnection((s) => s.mode);
  const { protect, days, skipRecent, run, picked, setProtect, setDays, setSkipRecent, setRun, setPicked } = useNegatives();
  const [busy, setBusy] = useState<string | null>(null);
  const [filter, setFilter] = useState<Filter>('all');
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState<Set<string>>(new Set());
  const [showAll, setShowAll] = useState<Set<string>>(new Set());
  const [confirm, setConfirm] = useState(false);
  const [adding, setAdding] = useState(false);
  const [protectText, setProtectText] = useState(protect.join(', '));
  const go = useUi((s) => s.go);

  const current = run && run.accountId === accountId ? run : null;
  const pickedSet = useMemo(() => new Set(picked), [picked]);
  const save = useMemo(() => (current ? savings(current, pickedSet) : null), [current, pickedSet]);

  const start = async () => {
    if (!accountId) return;
    const words = protectText
      .split(/[,\n]/)
      .map((w) => w.trim())
      .filter(Boolean);
    setProtect(words);
    setBusy('Starter …');
    try {
      const res = await runNegatives(await getBackend(), accountId, today(), { days, skipRecent, protect: words, currency }, setBusy);
      setRun(res);
      setOpen(new Set(res.candidates.slice(0, 1).map((c) => c.campaignId)));
      if (!res.candidates.length) toast.success('Ingen nye negative søgeord fundet');
    } catch (e) {
      toast.error('Kørslen fejlede', { description: errorMessage(e) });
    } finally {
      setBusy(null);
    }
  };

  const visible = useMemo(() => {
    if (!current) return [];
    const q = query.trim().toLowerCase();
    return current.candidates.filter((c) => (filter === 'all' || c.confidence === filter) && (!q || c.text.includes(q) || c.campaignName.toLowerCase().includes(q) || c.examples.some((e) => e.includes(q))));
  }, [current, filter, query]);

  const groups = useMemo(() => {
    const m = new Map<string, Candidate[]>();
    for (const c of visible) m.set(c.campaignId, [...(m.get(c.campaignId) ?? []), c]);
    return [...m.values()].sort((a, b) => b.reduce((s, c) => s + c.spend, 0) - a.reduce((s, c) => s + c.spend, 0));
  }, [visible]);

  const toggle = (ids: string[], on: boolean) => {
    const next = new Set(pickedSet);
    for (const id of ids) {
      if (on) next.add(id);
      else next.delete(id);
    }
    setPicked([...next]);
  };

  const add = async () => {
    if (!current || !accountId) return;
    const list = current.candidates.filter((c) => pickedSet.has(c.id));
    setAdding(true);
    try {
      const res = await addNegatives(await getBackend(), accountId, mode, list);
      void queryClient.invalidateQueries();
      // What was added (or was there already) leaves the list; what failed stays picked to try again.
      const kept = new Set(res.failedIds);
      const gone = new Set(list.filter((c) => !kept.has(c.id)).map((c) => c.id));
      setRun({ ...current, candidates: current.candidates.filter((c) => !gone.has(c.id)) });
      setPicked([...kept]);
      if (res.failed.length) toast.warning(`${res.added} tilføjet – ${res.failed.length} ikke tilføjet`, { description: res.failed.slice(0, 4).join(' · '), duration: 12000 });
      else toast.success(`${res.added} negative søgeord tilføjet${res.skipped ? ` (${res.skipped} fandtes allerede)` : ''}`, { description: 'Kan fortrydes under Aktivitet.' });
      setConfirm(false);
    } catch (e) {
      toast.error('Kunne ikke tilføje', { description: errorMessage(e) });
    } finally {
      setAdding(false);
    }
  };

  const askAssistant = () => {
    go('chat');
    startChat(
      [
        'Brug find_negative_keywords med unclear: true for hele kontoen.',
        'Kørslen har allerede fundet de negative søgeord, der kan bevises med tal. Vurdér nu de øvrige søgetermer, der har kostet penge uden at konvertere, ud fra hvad kampagnen og annoncegruppen sælger: andre produkter, konkurrenter, forkert hensigt.',
        'Foreslå dem med propose_negative_keywords – én tabel pr. kampagne. Foreslå aldrig noget, der konverterer, eller som virksomheden sælger.',
      ].join('\n'),
      [],
      { fresh: true },
    );
  };

  const byCampaign = current ? new Map<string, number>() : null;
  if (current && byCampaign) for (const c of current.candidates) if (pickedSet.has(c.id)) byCampaign.set(c.campaignName, (byCampaign.get(c.campaignName) ?? 0) + 1);

  return (
    <motion.div {...pageTransition} className="flex h-full min-w-0 flex-1 flex-col overflow-hidden">
      <header className="shrink-0 px-8 pb-4 pt-7">
        <h1 className="text-[26px] font-medium tracking-[-0.03em] text-ink">Negative søgeord</h1>
        <p className="mt-1 max-w-[860px] text-[13px] leading-relaxed text-muted">
          Én kørsel over alle aktive kampagners søgetermer. Reglerne finder dem, der beviseligt koster uden at sælge, fælles ord på tværs af søgetermer og forkert hensigt – og tjekker, at intet
          stopper jeres egne søgeord eller søgninger, der har solgt. Intet tilføjes, før du vælger og trykker Tilføj.
        </p>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto px-8 pb-28">
        <div className="grid gap-5">
          <section className="grid gap-4 rounded-2xl border border-line bg-surface p-5 lg:grid-cols-[auto_auto_1fr_auto] lg:items-start">
            <Field label="Periode">
              <Segmented layoutId="neg-days" value={String(days) as (typeof DAYS)[number]} onChange={(v) => setDays(Number(v))} options={DAYS.map((d) => ({ value: d, label: `${d} dage` }))} />
            </Field>
            <Field label="Spring de nyeste dage over" hint="Konverteringer kommer ofte et par dage efter klikket">
              <Segmented layoutId="neg-skip" value={String(skipRecent) as (typeof SKIP)[number]} onChange={(v) => setSkipRecent(Number(v))} options={SKIP.map((d) => ({ value: d, label: d === '0' ? 'Ingen' : `${d} dage` }))} />
            </Field>
            <Field label="Beskyttede ord" hint="Brand, egne produkter – bliver aldrig negative, heller ikke som del af en sætning. Adskil med komma.">
              <Textarea rows={1} value={protectText} onChange={(e) => setProtectText(e.target.value)} placeholder="fx nordlys, kontorstol" className="min-h-9" />
            </Field>
            <Button onClick={() => void start()} disabled={!!busy || !accountId} className="lg:mt-[26px]">
              {busy ? <Loader2 className="animate-spin" /> : <Play />} {current ? 'Kør igen' : 'Kør'}
            </Button>
          </section>

          {busy && (
            <p className="flex items-center gap-2 text-[13px] text-muted">
              <Loader2 className="size-3.5 animate-spin" /> {busy}
            </p>
          )}

          {current && (
            <>
              <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
                <Tile label="Søgetermer gennemgået" value={fmtNumber(current.stats.terms)} sub={`${current.stats.campaigns} kampagner · ${current.range.from} – ${current.range.to}`} />
                <Tile label="Forbrug uden konvertering" value={fmtMoney(current.stats.spendWithoutConversions, currency)} sub={`af ${fmtMoney(current.stats.spend, currency)} på søgetermer`} />
                <Tile label="Forslag" value={fmtNumber(current.candidates.length)} sub={`${current.stats.alreadyBlocked} søgetermer stoppes allerede af et negativt søgeord`} />
                <Tile
                  label="De valgte ville have sparet"
                  value={fmtMoney(save?.spend ?? 0, currency)}
                  sub={`${fmtNumber(save?.clicks ?? 0)} klik på ${fmtNumber(save?.terms ?? 0)} søgetermer i perioden`}
                  strong
                />
              </div>

              {current.warnings.map((w) => (
                <p key={w} className="flex gap-2 rounded-xl bg-warning-bg px-4 py-2.5 text-[12.5px] text-warning">
                  <AlertTriangle className="mt-0.5 size-3.5 shrink-0" /> {w}
                </p>
              ))}

              <div className="flex flex-wrap items-center gap-3">
                <Segmented
                  layoutId="neg-filter"
                  size="sm"
                  value={filter}
                  onChange={setFilter}
                  options={[
                    { value: 'all', label: `Alle (${current.candidates.length})` },
                    ...(['sure', 'likely', 'review'] as Confidence[]).map((c) => ({ value: c, label: `${CONF[c].label} (${current.candidates.filter((x) => x.confidence === c).length})`, title: CONF[c].title })),
                  ]}
                />
                <Input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Søg i forslag og søgetermer" className="h-8 max-w-[280px]" />
                <span className="flex-1" />
                <Button variant="ghost" size="sm" onClick={() => toggle(visible.map((c) => c.id), true)}>
                  Vælg alle viste
                </Button>
                <Button variant="ghost" size="sm" onClick={() => toggle(visible.map((c) => c.id), false)}>
                  Fravælg alle viste
                </Button>
                <Button variant="secondary" size="sm" onClick={askAssistant}>
                  <MessageSquare /> Lad assistenten vurdere resten
                </Button>
              </div>

              <div className="grid gap-3">
                {groups.map((list) => {
                  const first = list[0]!;
                  const isOpen = open.has(first.campaignId);
                  const chosen = list.filter((c) => pickedSet.has(c.id)).length;
                  const all = showAll.has(first.campaignId);
                  const rows = all ? list : list.slice(0, 60);
                  return (
                    <div key={first.campaignId} className="overflow-hidden rounded-2xl border border-line bg-surface">
                      <div className="flex items-center gap-3 px-4 py-3">
                        <input
                          type="checkbox"
                          aria-label={`Vælg alle i ${first.campaignName}`}
                          checked={chosen === list.length}
                          ref={(el) => {
                            if (el) el.indeterminate = chosen > 0 && chosen < list.length;
                          }}
                          onChange={(e) => toggle(list.map((c) => c.id), e.target.checked)}
                          className="size-4 accent-[var(--color-brand,#6d5efc)]"
                        />
                        <button
                          type="button"
                          onClick={() => setOpen((s) => new Set(s.has(first.campaignId) ? [...s].filter((x) => x !== first.campaignId) : [...s, first.campaignId]))}
                          className="flex min-w-0 flex-1 items-center gap-2 text-left"
                          aria-expanded={isOpen}
                        >
                          {isOpen ? <ChevronDown className="size-4 text-muted" /> : <ChevronRight className="size-4 text-muted" />}
                          <span className="truncate text-[14px] font-medium text-ink">{first.campaignName}</span>
                          <span className="text-[12px] text-muted">
                            {chosen} af {list.length} valgt · {fmtMoney(savings({ candidates: list, termStats: current.termStats }, new Set(list.map((c) => c.id))).spend, currency)} på søgetermerne
                          </span>
                        </button>
                        {first.campaignType === 'PerformanceMax' && <Badge tone="warning" title="Negative søgeord på PMax-kampagner er nyt i Microsoft – afviser Microsoft dem, vises fejlen">PMax</Badge>}
                      </div>
                      {isOpen && (
                        <div className="overflow-x-auto border-t border-line-2">
                          <table className="w-full min-w-[980px] border-separate border-spacing-0 text-[12.5px]">
                            <thead>
                              <tr className="text-left text-[11.5px] text-muted">
                                <th className="w-10 border-b border-line px-4 py-2" />
                                <th className="border-b border-line px-2 py-2 font-medium">Negativt søgeord</th>
                                <th className="border-b border-line px-2 py-2 font-medium">Niveau</th>
                                <th className="border-b border-line px-2 py-2 font-medium">Hvorfor</th>
                                <th className="border-b border-line px-2 py-2 text-right font-medium">Søgetermer</th>
                                <th className="border-b border-line px-2 py-2 text-right font-medium">Klik</th>
                                <th className="border-b border-line px-2 py-2 text-right font-medium">Forbrug</th>
                                <th className="border-b border-line px-4 py-2 text-right font-medium">Konv.</th>
                              </tr>
                            </thead>
                            <tbody>
                              {rows.map((c) => (
                                <tr key={c.id} className={cn('align-top', !pickedSet.has(c.id) && 'text-muted')}>
                                  <td className="border-b border-line-2 px-4 py-2">
                                    <input type="checkbox" aria-label={`Vælg ${c.text}`} checked={pickedSet.has(c.id)} onChange={(e) => toggle([c.id], e.target.checked)} className="mt-0.5 size-4" />
                                  </td>
                                  <td className="border-b border-line-2 px-2 py-2">
                                    <span className="font-medium text-ink">{shown(c)}</span>
                                    <span className="mt-1 flex flex-wrap gap-1">
                                      <Badge tone={CONF[c.confidence].tone} title={CONF[c.confidence].title}>
                                        {CONF[c.confidence].label}
                                      </Badge>
                                      <Badge>{KIND[c.kind]}</Badge>
                                      <Badge>{c.matchType === 'Exact' ? 'Eksakt' : 'Sætning'}</Badge>
                                    </span>
                                  </td>
                                  <td className="border-b border-line-2 px-2 py-2 text-ink-2">{c.adGroupName ?? 'Hele kampagnen'}</td>
                                  <td className="max-w-[420px] border-b border-line-2 px-2 py-2 leading-relaxed">
                                    <span className="text-ink-2">{c.reason}</span>
                                    {c.kind !== 'term' && c.kind !== 'cost' && (
                                      <span className="block text-[11.5px] text-subtle" title={c.blocked.join('\n')}>
                                        Fx: {c.examples.join(' · ')}
                                        {c.terms > c.examples.length ? ` · +${c.terms - c.examples.length}` : ''}
                                      </span>
                                    )}
                                    {c.coveredBy && <span className="block text-[11.5px] text-subtle">Dækkes allerede af "{current.candidates.find((x) => x.id === c.coveredBy)?.text}"</span>}
                                  </td>
                                  <td className="border-b border-line-2 px-2 py-2 text-right tabular">{fmtNumber(c.terms)}</td>
                                  <td className="border-b border-line-2 px-2 py-2 text-right tabular">{fmtNumber(c.clicks)}</td>
                                  <td className="border-b border-line-2 px-2 py-2 text-right tabular">{fmtMoney(c.spend, currency)}</td>
                                  <td className="border-b border-line-2 px-4 py-2 text-right tabular">{fmtNumber(c.conversions, 1)}</td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                          {list.length > rows.length && (
                            <button type="button" onClick={() => setShowAll((s) => new Set([...s, first.campaignId]))} className="w-full px-4 py-2.5 text-left text-[12.5px] font-medium text-brand hover:bg-brand-50/40">
                              Vis alle {list.length}
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
                {!groups.length && <p className="text-[13px] text-muted">Ingen forslag{filter !== 'all' || query ? ' med det filter' : ''}.</p>}
              </div>

              {current.skipped.length > 0 && (
                <details className="rounded-2xl border border-line bg-surface px-4 py-3">
                  <summary className="cursor-pointer text-[13px] font-medium text-ink">
                    <Ban className="mr-1.5 inline size-3.5 text-muted" />
                    {current.skipped.length} sprunget over for at beskytte jeres trafik
                  </summary>
                  <ul className="mt-3 grid gap-1.5 text-[12.5px]">
                    {current.skipped.slice(0, 300).map((s, i) => (
                      <li key={i} className="text-muted">
                        <span className="font-medium text-ink-2">{s.text}</span> · {s.campaignName} – {s.why}
                      </li>
                    ))}
                  </ul>
                </details>
              )}

              <p className="text-[12px] leading-relaxed text-subtle">
                Kørt {fmtRelative(current.at)}. Microsoft matcher ikke negative søgeord mod varianter (flertal, stavefejl) – hver variant er sit eget forslag. Eksakt stopper kun præcis den søgning;
                sætning stopper alle søgninger med ordene i den rækkefølge. Forbrug er for perioden – det fremtidige afhænger af søgevolumen.
              </p>
            </>
          )}
        </div>
      </div>

      {current && picked.length > 0 && (
        <div className="pointer-events-none absolute inset-x-0 bottom-6 flex justify-center">
          <div className="pointer-events-auto flex items-center gap-4 rounded-2xl border border-line bg-surface px-5 py-3 shadow-pop">
            <span className="text-[13px] text-ink-2">
              {picked.length} valgt · ville have sparet {fmtMoney(save?.spend ?? 0, currency)}
            </span>
            <Button onClick={() => setConfirm(true)}>Tilføj {picked.length} negative søgeord</Button>
          </div>
        </div>
      )}

      <Dialog
        open={confirm}
        onOpenChange={setConfirm}
        title={`Tilføj ${picked.length} negative søgeord i Microsoft?`}
        description="De lægges på de kampagner og annoncegrupper, der står ved hvert forslag. Hver tilføjelse kommer i Aktivitet og kan fortrydes derfra."
        footer={
          <>
            <Button variant="ghost" onClick={() => setConfirm(false)} disabled={adding}>
              Annullér
            </Button>
            <Button onClick={() => void add()} disabled={adding}>
              {adding && <Loader2 className="animate-spin" />} Tilføj
            </Button>
          </>
        }
      >
        <ul className="grid max-h-[260px] gap-1 overflow-y-auto text-[13px]">
          {[...(byCampaign ?? new Map<string, number>())].map(([name, n]) => (
            <li key={name} className="flex justify-between gap-3">
              <span className="truncate text-ink-2">{name}</span>
              <span className="tabular text-muted">{n}</span>
            </li>
          ))}
        </ul>
      </Dialog>
    </motion.div>
  );
}

function Tile({ label, value, sub, strong }: { label: string; value: string; sub: string; strong?: boolean }) {
  return (
    <div className={cn('rounded-2xl border border-line bg-surface px-4 py-3', strong && 'border-brand/30 bg-brand-50/40')}>
      <p className="text-[12px] text-muted">{label}</p>
      <p className="mt-0.5 text-[20px] font-medium tabular tracking-[-0.02em] text-ink">{value}</p>
      <p className="text-[11.5px] text-subtle">{sub}</p>
    </div>
  );
}
