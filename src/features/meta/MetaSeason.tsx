/**
 * Meta Ads → Sæsonplan: Black Week, Christmas or a sale, the way Qwestyon's catalog research does
 * it – the feed first (sale_price, brand), a seasonal variant of a design already running in the
 * always-on campaigns, the swap in and out on a schedule, the budget raised in steps beforehand.
 * Each step is checked from the account where the data allows.
 */
import { useQuery } from '@tanstack/react-query';
import { CheckCircle2, CircleDashed, Hand, Info } from '@/components/icons';
import { Input } from '@/components/ui/input';
import { isLive } from '@/meta/analysis';
import { metaFeed } from '@/meta/api';
import { seasonChecklist, type SeasonItem } from '@/meta/insights';
import { rulesFor, SOURCE_NAME } from '@/meta/knowledge';
import { cn } from '@/lib/utils';
import { Section, type MetaData } from './MetaShell';
import { useMetaPrefs } from './period';
import { AskButton } from './shared';

const ICON: Record<SeasonItem['status'], { icon: typeof CheckCircle2; cls: string; label: string }> = {
  done: { icon: CheckCircle2, cls: 'text-positive', label: 'Klar' },
  todo: { icon: CircleDashed, cls: 'text-negative', label: 'Mangler' },
  manual: { icon: Hand, cls: 'text-warning', label: 'Gør selv' },
  unknown: { icon: Info, cls: 'text-subtle', label: 'Ukendt' },
};

export function MetaSeason({ d }: { d: MetaData }) {
  const season = useMetaPrefs((p) => p.season);
  const setSeason = useMetaPrefs((p) => p.setSeason);
  const setId = d.s.ads.find((a) => a.creative?.productSetId && isLive(a.effectiveStatus))?.creative?.productSetId;
  const feed = useQuery({ queryKey: ['meta', 'feed', setId], queryFn: () => metaFeed(setId!), enabled: !!setId, staleTime: 10 * 60_000, retry: false });
  const items = seasonChecklist(d.s, d.views, feed.data?.feed ?? null, { start: season.start || undefined, end: season.end || undefined });
  const done = items.filter((i) => i.status === 'done').length;
  return (
    <div className="mt-5 grid items-start gap-5 lg:grid-cols-[1.5fr_1fr]">
      <Section title="Tjekliste" description={`${done} af ${items.length} klar. Qwestyon: sæsonvarianter af designs, der allerede kører, i de altid-aktive kampagner – så læringen ikke starter forfra.`}>
        <div className="mb-4 grid gap-3 sm:grid-cols-3">
          <label className="grid gap-1 text-[12px] text-muted">
            Sæson
            <Input value={season.name} onChange={(e) => setSeason({ name: e.target.value })} placeholder="Black Week" />
          </label>
          <label className="grid gap-1 text-[12px] text-muted">
            Start
            <Input type="date" value={season.start} onChange={(e) => setSeason({ start: e.target.value })} />
          </label>
          <label className="grid gap-1 text-[12px] text-muted">
            Slut
            <Input type="date" value={season.end} onChange={(e) => setSeason({ end: e.target.value })} />
          </label>
        </div>
        <ul className="grid gap-2">
          {items.map((i) => {
            const st = ICON[i.status];
            const Icon = st.icon;
            return (
              <li key={i.id} className="flex items-start gap-3 rounded-xl border border-line p-3">
                <Icon className={cn('mt-0.5 size-4 shrink-0', st.cls)} />
                <div className="min-w-0 flex-1">
                  <div className="text-[13px] text-ink">{i.text}</div>
                  <div className="text-[12px] text-muted">{i.detail}</div>
                </div>
                <span className={cn('shrink-0 text-[11.5px] font-medium', st.cls)}>{st.label}</span>
              </li>
            );
          })}
        </ul>
        <div className="mt-4">
          <AskButton
            prompt={`Lav en ${season.name || 'sæson'}plan for Meta Ads${season.start && season.end ? ` (${season.start} – ${season.end})` : ''}: brug meta_season_plan${season.start && season.end ? ` med start ${season.start} og slut ${season.end}` : ''}, meta_audit og meta_knowledge (seasonal, catalog). Gå punkterne igennem, sig præcis hvad der skal laves i feed og design, foreslå budgettrinene op til perioden, og opret påmindelser (schedule_follow_up) til skiftet ind, skiftet ud og budgettrinene.`}
            label="Lav planen og påmindelserne"
            variant="default"
          />
        </div>
      </Section>
      <Section title="Hvad guiden siger" description="Sæson og Black Friday i teamets playbook.">
        <ul className="grid gap-2">
          {rulesFor('seasonal').map((r) => (
            <li key={r.id} className="rounded-xl bg-surface p-3 text-[12.5px]">
              <div className="text-ink">{r.rule}</div>
              <div className="mt-1 text-subtle">
                {r.why} · {SOURCE_NAME[r.source]}
              </div>
            </li>
          ))}
        </ul>
      </Section>
    </div>
  );
}
