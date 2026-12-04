/**
 * Meta Ads → Sundhedstjek: every automatic check (analysis.ts → audit) with its finding, the ads or
 * ad sets it concerns and the playbook's reason – and the whole playbook by topic (knowledge.ts),
 * including the tactics only a person can check (local phone number, UGC, lead magnet …).
 */
import { useState } from 'react';
import { ChevronRight } from '@/components/icons';
import type { Audit } from '@/meta/analysis';
import { META_RULES, ruleById, SOURCE_NAME, TOPIC_LABEL, type MetaTopic } from '@/meta/knowledge';
import { cn } from '@/lib/utils';
import { AskButton, ScoreRing, STATUS_STYLE } from './shared';

function CheckRow({ c }: { c: Audit['checks'][number] }) {
  const [open, setOpen] = useState(false);
  const st = STATUS_STYLE[c.status];
  const r = ruleById(c.ruleId);
  return (
    <div className="border-t border-line first:border-t-0">
      <button type="button" onClick={() => setOpen((o) => !o)} className="flex w-full items-start gap-3 px-4 py-3 text-left hover:bg-line-2/50">
        <span className={cn('mt-1.5 size-2 shrink-0 rounded-full', st.dot)} />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-[13.5px] font-medium text-ink">{c.title}</span>
            <span className={cn('rounded-full px-1.5 py-0.5 text-[10.5px] font-medium', st.bg, st.text)}>{st.label}</span>
          </div>
          <div className="mt-0.5 text-[12.5px] text-muted">{c.detail}</div>
        </div>
        <ChevronRight className={cn('mt-1 size-3.5 shrink-0 text-subtle transition-transform', open && 'rotate-90')} />
      </button>
      {open && (
        <div className="grid gap-2 px-4 pb-4 pl-9 text-[12.5px]">
          {r && (
            <div className="rounded-xl bg-surface p-3">
              <div className="text-ink-2">{r.rule}</div>
              <div className="mt-1 text-subtle">
                {r.why} · {SOURCE_NAME[r.source]}
              </div>
            </div>
          )}
          {c.items.length > 0 && (
            <ul className="grid gap-1">
              {c.items.slice(0, 15).map((i) => (
                <li key={i.id} className="flex gap-2">
                  <span className="truncate font-medium text-ink">{i.name}</span>
                  {i.note && <span className="truncate text-muted">· {i.note}</span>}
                </li>
              ))}
              {c.items.length > 15 && <li className="text-subtle">… og {c.items.length - 15} flere</li>}
            </ul>
          )}
          {c.status !== 'pass' && c.status !== 'unknown' && (
            <div>
              <AskButton prompt={`Meta Ads-tjekket "${c.title}" står til "${st.label}": ${c.detail} Brug meta_audit og meta_knowledge, vis hvilke annoncer/annoncesæt det gælder, og foreslå hvordan vi retter det. Ændringer kun på godkendelseskort.`} label="Hvordan retter vi det?" />
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export function MetaHealth({ a }: { a: Audit }) {
  const [topic, setTopic] = useState<MetaTopic | null>(null);
  const counts = { fail: a.checks.filter((c) => c.status === 'fail').length, warn: a.checks.filter((c) => c.status === 'warn').length, pass: a.checks.filter((c) => c.status === 'pass').length };
  const order = { fail: 0, warn: 1, pass: 2, unknown: 3 } as const;
  const topics = Object.keys(TOPIC_LABEL) as MetaTopic[];
  return (
    <div className="mt-5 grid gap-5 lg:grid-cols-[1.4fr_1fr]">
      <section className="overflow-hidden rounded-2xl border border-line bg-white">
        <div className="flex items-center gap-4 border-b border-line p-4">
          <ScoreRing score={a.score} size={64} />
          <div>
            <h3 className="text-[14px] font-semibold text-ink">Automatiske tjek</h3>
            <p className="text-[12.5px] text-muted">
              {counts.fail} skal rettes · {counts.warn} kan forbedres · {counts.pass} OK – klik for beviser og hvorfor.
            </p>
          </div>
        </div>
        {[...a.checks].sort((x, y) => order[x.status] - order[y.status] || y.spendAtStake - x.spendAtStake).map((c) => (
          <CheckRow key={c.id} c={c} />
        ))}
      </section>

      <section className="rounded-2xl border border-line bg-white p-4">
        <h3 className="text-[14px] font-semibold text-ink">Playbook</h3>
        <p className="mt-0.5 text-[12.5px] text-muted">
          {META_RULES.length} regler fra Mojo Dojo, Qwestyon og Click Dream – og Metas egne. Assistenten bruger dem, når den rådgiver om Meta.
        </p>
        <div className="mt-3 flex flex-wrap gap-1.5">
          {topics.map((t) => (
            <button key={t} type="button" onClick={() => setTopic((x) => (x === t ? null : t))} className={cn('rounded-full border px-2.5 py-1 text-[12px]', topic === t ? 'border-ink bg-ink text-white' : 'border-line bg-surface text-ink-2 hover:bg-line-2')}>
              {TOPIC_LABEL[t]}
            </button>
          ))}
        </div>
        <ul className="mt-3 grid gap-2">
          {META_RULES.filter((r) => !topic || r.topic === topic)
            .slice(0, topic ? undefined : 8)
            .map((r) => (
              <li key={r.id} className="rounded-xl bg-surface p-3 text-[12.5px]">
                <div className="flex items-start justify-between gap-2">
                  <span className="text-ink">{r.rule}</span>
                  {r.check ? (
                    <span className="shrink-0 rounded-full bg-positive-bg px-1.5 py-0.5 text-[10.5px] font-medium text-positive">Tjekkes</span>
                  ) : (
                    <span className="shrink-0 rounded-full bg-line-2 px-1.5 py-0.5 text-[10.5px] font-medium text-muted">Tjek selv</span>
                  )}
                </div>
                <div className="mt-1 text-subtle">
                  {r.why} · {SOURCE_NAME[r.source]}
                </div>
              </li>
            ))}
        </ul>
        {!topic && <p className="mt-2 text-[12px] text-subtle">Vælg et emne for at se alle regler.</p>}
      </section>
    </div>
  );
}
