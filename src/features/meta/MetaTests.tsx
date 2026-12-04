/**
 * Meta Ads → Test: the A/B test running in each ad set (the two biggest ads against each other,
 * with significance and Mojo's two-week rule), and Mojo's four test themes – which the account
 * already tests and the next test to run. New variants are made as new ads in the same ad set,
 * so the learning goes on (Qwestyon).
 */
import { CheckCircle2, CircleDashed } from '@/components/icons';
import { abTests, testThemes } from '@/meta/insights';
import { fmtMoney } from '@/lib/format';
import { cn } from '@/lib/utils';
import { Section, type MetaData } from './MetaShell';
import { AskButton, pctText, roasText } from './shared';

const STATUS = { early: { label: 'For tidligt', cls: 'bg-line-2 text-muted' }, winner: { label: 'Vinder fundet', cls: 'bg-positive-bg text-positive' }, no_difference: { label: 'Ingen forskel', cls: 'bg-warning-bg text-warning' } } as const;

function Pair({ label, a, b, fmt, winner }: { label: string; a: number | null; b: number | null; fmt: (v: number | null) => string; winner?: 'a' | 'b' | null }) {
  const max = Math.max(a ?? 0, b ?? 0, 0.000001);
  return (
    <div className="grid gap-1 text-[12px]">
      <div className="text-muted">{label}</div>
      {(['a', 'b'] as const).map((k) => {
        const v = k === 'a' ? a : b;
        return (
          <div key={k} className="grid grid-cols-[16px_1fr_64px] items-center gap-2">
            <span className="font-semibold text-ink">{k.toUpperCase()}</span>
            <div className="h-2.5 rounded-full bg-line-2">
              <div className={cn('h-2.5 rounded-full', winner === k ? 'bg-positive' : 'bg-brand/70')} style={{ width: `${((v ?? 0) / max) * 100}%` }} />
            </div>
            <span className="text-right tabular-nums text-ink">{fmt(v)}</span>
          </div>
        );
      })}
    </div>
  );
}

export function MetaTests({ d }: { d: MetaData }) {
  const cur = d.s.account.currency;
  const tests = abTests(d.s);
  const themes = testThemes(d.views);
  return (
    <div className="mt-5 grid gap-5">
      <Section title="Kørende tests" description="I hvert aktivt annoncesæt med mindst to annoncer: de to største mod hinanden. Én ting ad gangen, og ca. to uger før I dømmer (Mojo Dojo).">
        {!tests.length ? (
          <p className="text-[13px] text-muted">Ingen annoncesæt har to annoncer, der konkurrerer – der testes ikke lige nu. Mojo: "A/B-test altid kørende".</p>
        ) : (
          <div className="grid gap-3 lg:grid-cols-2">
            {tests.map((t) => (
              <div key={t.adsetId} className="rounded-2xl border border-line p-4">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="truncate text-[13.5px] font-medium text-ink">{t.adsetName}</div>
                    <div className="text-[12px] text-muted">
                      A: {t.a.name} · B: {t.b.name} · {t.days} dage
                    </div>
                  </div>
                  <span className={cn('shrink-0 rounded-full px-2 py-0.5 text-[11px] font-medium', STATUS[t.status].cls)}>{STATUS[t.status].label}</span>
                </div>
                <div className="mt-3 grid gap-3 sm:grid-cols-3">
                  <Pair label="Konvertering (køb/klik)" a={t.cvr.a.rate} b={t.cvr.b.rate} fmt={(v) => pctText(v, 1)} winner={t.cvr.winner} />
                  <Pair label="Link-CTR" a={t.ctr.a.rate} b={t.ctr.b.rate} fmt={(v) => pctText(v)} winner={t.ctr.winner} />
                  <Pair label="ROAS" a={t.cvr.a.roas} b={t.cvr.b.roas} fmt={roasText} />
                </div>
                <p className="mt-3 text-[12.5px] text-ink-2">{t.cvr.verdict}</p>
                <div className="mt-1 text-[11.5px] text-subtle">
                  Forbrug A {fmtMoney(t.a.metrics.spend, cur, 0)} · B {fmtMoney(t.b.metrics.spend, cur, 0)}
                </div>
              </div>
            ))}
          </div>
        )}
      </Section>

      <Section title="De fire testtemaer" description="Mojo Dojo: visuelt, budskab, målretning og knap – tre tests hvert. Grøn = kontoen tester allerede temaet.">
        <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-4">
          {themes.map((t) => (
            <div key={t.theme} className="flex flex-col rounded-2xl border border-line p-4">
              <div className="flex items-center gap-2">
                {t.tested ? <CheckCircle2 className="size-4 text-positive" /> : <CircleDashed className="size-4 text-subtle" />}
                <span className="text-[14px] font-semibold text-ink">{t.label}</span>
              </div>
              <div className="mt-1 text-[12px] text-muted">{t.evidence}</div>
              <div className="mt-2 flex-1 text-[12.5px] text-ink-2">
                <span className="font-medium text-ink">Næste test: </span>
                {t.next}
              </div>
              <div className="mt-3">
                <AskButton
                  prompt={`Sæt en Meta A/B-test op på temaet "${t.label}": ${t.next} Brug meta_tests, meta_creatives og meta_knowledge (testing, creative). Vælg den annonce, der er bedst at teste på, skriv varianten (tjek den med meta_copy_check) og lav den som ny annonce i samme annoncesæt med meta_create_ad_variant – på godkendelseskort. Én ting ad gangen.`}
                  label="Lav testen"
                />
              </div>
            </div>
          ))}
        </div>
      </Section>
    </div>
  );
}
