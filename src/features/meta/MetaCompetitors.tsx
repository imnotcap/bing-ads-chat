/**
 * Meta Ads → Konkurrenter: competitors' active ads from Meta's ad library (every ad shown in the
 * EU is there, DSA) – texts, headline, how long each has run (long-running ads are probably the
 * ones that work), platforms and EU reach. The list of competitors is kept on this PC.
 */
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { ExternalLink, Loader2, Plus, X } from '@/components/icons';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { metaAdLibrary } from '@/meta/api';
import { fmtNumber } from '@/lib/format';
import { openExternal } from '@/lib/platform';
import { cn, errorMessage } from '@/lib/utils';
import { Section } from './MetaShell';
import { useMetaPrefs } from './period';
import { AskButton } from './shared';

const daysSince = (iso?: string) => (iso ? Math.max(0, Math.round((Date.now() - Date.parse(`${iso}T00:00:00Z`)) / 86_400_000)) : null);

export function MetaCompetitors() {
  const list = useMetaPrefs((p) => p.competitors);
  const setList = useMetaPrefs((p) => p.setCompetitors);
  const [draft, setDraft] = useState('');
  const [active, setActive] = useState<string | null>(list[0] ?? null);
  const q = useQuery({
    queryKey: ['meta', 'adlibrary', active],
    queryFn: () => metaAdLibrary(/^\d{5,25}$/.test(active!) ? { pageIds: [active!] } : { terms: active! }),
    enabled: !!active,
    staleTime: 30 * 60_000,
    retry: false,
  });
  const add = () => {
    const v = draft.trim();
    if (!v || list.includes(v)) return;
    setList([...list, v]);
    setActive(v);
    setDraft('');
  };
  const ads = [...(q.data?.ads ?? [])].sort((a, b) => (daysSince(b.started) ?? 0) - (daysSince(a.started) ?? 0));
  return (
    <div className="mt-5 grid gap-5">
      <Section title="Konkurrenter" description="Skriv et navn (søges i annoncetekster og sider) eller et side-id. Listen gemmes på denne computer.">
        <div className="flex flex-wrap items-center gap-2">
          {list.map((c) => (
            <span key={c} className={cn('inline-flex items-center gap-1 rounded-full border py-1 pl-3 pr-1.5 text-[12.5px]', active === c ? 'border-ink bg-ink text-white' : 'border-line bg-surface text-ink-2')}>
              <button type="button" onClick={() => setActive(c)}>
                {c}
              </button>
              <button
                type="button"
                aria-label={`Fjern ${c}`}
                className="rounded-full p-0.5 hover:bg-black/10"
                onClick={() => {
                  setList(list.filter((x) => x !== c));
                  if (active === c) setActive(null);
                }}
              >
                <X className="size-3" />
              </button>
            </span>
          ))}
          <form
            className="flex items-center gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              add();
            }}
          >
            <Input value={draft} onChange={(e) => setDraft(e.target.value)} placeholder="Fx en konkurrents navn" className="h-8 w-56" />
            <Button type="submit" size="sm" variant="secondary">
              <Plus /> Tilføj
            </Button>
          </form>
        </div>
      </Section>

      {active && (
        <Section
          title={`Aktive annoncer: ${active}`}
          description="Sorteret efter hvor længe de har kørt – annoncer, der har kørt længe, er sandsynligvis dem, der virker."
          right={ads.length ? <AskButton prompt={`Analysér konkurrentens Meta-annoncer med meta_competitor_ads (terms: "${active}"): tilbud, vinkler, formater, hvor længe de har kørt – og hvad Inventarland kan lære (uden at kopiere). Brug meta_knowledge (creative).`} label="Analysér med assistenten" /> : null}
        >
          {q.isLoading ? (
            <p className="py-6 text-center text-[13px] text-muted"><Loader2 className="mr-1.5 inline size-4 animate-spin" /> Søger i Metas annoncebibliotek …</p>
          ) : q.error ? (
            <p className="text-[13px] text-negative">{errorMessage(q.error)}</p>
          ) : !ads.length ? (
            <p className="text-[13px] text-muted">Ingen aktive annoncer fundet i Danmark.</p>
          ) : (
            <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
              {ads.map((a) => (
                <div key={a.id} className="flex flex-col rounded-2xl border border-line p-4">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="truncate text-[13.5px] font-medium text-ink">{a.pageName}</div>
                      <div className="text-[11.5px] text-muted">
                        {a.started ? `Kørt i ${daysSince(a.started)} dage (siden ${a.started})` : 'Ukendt start'} · {a.platforms.join(', ').toLowerCase()}
                      </div>
                    </div>
                    {a.snapshotUrl && (
                      <button type="button" className="shrink-0 rounded-lg p-1 text-muted hover:bg-line-2 hover:text-ink" title="Åbn annoncen hos Meta" onClick={() => void openExternal(a.snapshotUrl!)}>
                        <ExternalLink className="size-4" />
                      </button>
                    )}
                  </div>
                  {a.titles[0] && <div className="mt-2 text-[13px] font-semibold text-ink">{a.titles[0]}</div>}
                  <p className="mt-1 line-clamp-6 whitespace-pre-line text-[12.5px] text-ink-2">{a.bodies[0] ?? ''}</p>
                  {a.reachEu !== undefined && <div className="mt-auto pt-2 text-[11.5px] text-subtle">Rækkevidde i EU: {fmtNumber(a.reachEu)}</div>}
                </div>
              ))}
            </div>
          )}
        </Section>
      )}
    </div>
  );
}
