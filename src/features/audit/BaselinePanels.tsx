/**
 * The audit's comparison basis (baseline.ts): before Microsoft is held up against Google, are
 * the two measured the same way – the same conversions, time zone, schedule, networks and
 * devices? For the account (on the overview) and for one campaign (on its page). Both read a
 * handful of reports, so they only do it when folded out. What cannot be made equal is a
 * caveat: found automatically, or written down by the team (stored with the audit).
 */
import { useMemo, useState, type ReactNode } from 'react';
import { ChevronDown, ChevronRight, CircleCheck, Info, Loader2, Plus, RefreshCw, TriangleAlert, X } from '@/components/icons';
import { toast } from '@/components/notifications/toast';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/controls';
import { Input } from '@/components/ui/input';
import { derive, sumMetrics } from '@/bing/metrics';
import { fmtDate, fmtMoney, fmtNumber, fmtRelative, type DateRange } from '@/lib/format';
import { cn, errorMessage } from '@/lib/utils';
import {
  DEVICE_WORD,
  NETWORK_WORD,
  attributionWord,
  cadence,
  caveatsOf,
  compareConversions,
  compareHours,
  compareImpressionShare,
  compareNetworks,
  compareQuality,
  compareSchedules,
  compareTimeZones,
  deviceMix,
  googleOnlyChannels,
  mergeCampaigns,
  sampleSize,
  trackingWord,
  wastedPlacements,
  worstLevel,
  type CampaignBaseline,
  type ConversionDef,
  type Finding,
  type FindingLevel,
  type HourCurve,
  type NetworkKey,
  type Placement,
  type PlatformBaseline,
  type SegMetrics,
} from './baseline';
import { changeAudit, refreshBaseline, useAudits, useAuditUi, useBingBaseline, useBingCampaignSetup, useBingPlacements, useGoogleBaseline, type GoogleCampaign } from './data';
import type { AuditRow } from './model';
import { ACCOUNT_AUDIT_ID, MAX_CAVEAT } from './ops';
import type { CampaignAudit } from './steps';

/* ---------------------------------- small parts ---------------------------------- */

const LEVEL_STYLE: Record<FindingLevel, { icon: ReactNode; text: string }> = {
  ok: { icon: <CircleCheck className="mt-0.5 size-3.5 shrink-0 text-positive" />, text: 'text-ink-2' },
  info: { icon: <Info className="mt-0.5 size-3.5 shrink-0 text-brand" />, text: 'text-ink-2' },
  warn: { icon: <TriangleAlert className="mt-0.5 size-3.5 shrink-0 text-warning" />, text: 'text-ink' },
  issue: { icon: <TriangleAlert className="mt-0.5 size-3.5 shrink-0 text-negative" />, text: 'text-ink' },
};

const LEVEL_BADGE: Record<FindingLevel, { tone: 'positive' | 'brand' | 'warning' | 'negative'; label: string }> = {
  ok: { tone: 'positive', label: 'Ens' },
  info: { tone: 'brand', label: 'Til info' },
  warn: { tone: 'warning', label: 'Tjek' },
  issue: { tone: 'negative', label: 'Ret' },
};

function Findings({ list, empty }: { list: Finding[]; empty?: string }) {
  if (!list.length) return empty ? <p className="text-[12.5px] text-subtle">{empty}</p> : null;
  return (
    <ul className="grid gap-1.5">
      {list.map((f, i) => (
        <li key={`${f.title}-${i}`} className="flex gap-2 text-[12.5px] leading-relaxed">
          {LEVEL_STYLE[f.level].icon}
          <span>
            <span className={cn('font-medium', LEVEL_STYLE[f.level].text)}>{f.title}</span>
            {f.caveat && <span className="ml-1.5 text-[11px] font-medium uppercase tracking-wide text-violet">forbehold</span>}
            {f.detail && <span className="block text-muted">{f.detail}</span>}
          </span>
        </li>
      ))}
    </ul>
  );
}

function Section({ title, findings, children }: { title: string; findings?: Finding[]; children?: ReactNode }) {
  const level = findings?.length ? worstLevel(findings) : null;
  return (
    <section className="grid gap-2.5 border-b border-line-2 px-4 py-4 last:border-0">
      <h4 className="flex items-center gap-2 text-[13px] font-medium text-ink">
        {title}
        {level && <Badge tone={LEVEL_BADGE[level].tone}>{LEVEL_BADGE[level].label}</Badge>}
      </h4>
      {children}
      {findings && <Findings list={findings} />}
    </section>
  );
}

const pct = (v: number | null | undefined, d = 0) => (v === null || v === undefined || !Number.isFinite(v) ? '–' : `${(v * 100).toFixed(d).replace('.', ',')} %`);
const ratio = (v: number | null | undefined) => (v === null || v === undefined || !Number.isFinite(v) ? '–' : fmtNumber(v, 2));
const roasOf = (m: SegMetrics | undefined) => (m && m.spend > 0 ? m.revenue / m.spend : null);
const sumSeg = (parts: Partial<Record<string, SegMetrics>>) => Object.values(parts).reduce((a, m) => a + (m?.spend ?? 0), 0);

const th = 'border-b border-line px-3 py-2 text-left text-[11.5px] font-medium text-muted';
const td = 'border-b border-line-2 px-3 py-1.5 tabular';

function Missing({ side, parts }: { side: string; parts?: string[] }) {
  if (!parts?.length) return null;
  return (
    <p className="flex gap-2 text-[12px] leading-relaxed text-warning">
      <TriangleAlert className="mt-0.5 size-3.5 shrink-0" /> {side} afviste eller mangler: {parts.join(', ')}. Det vises som manglende – ikke som "ens".
    </p>
  );
}

/** Which network the money went to, on both sides, with ROAS. */
function NetworkTable({ microsoft, google, bingCurrency, googleCurrency }: { microsoft?: CampaignBaseline; google?: CampaignBaseline; bingCurrency: string; googleCurrency: string }) {
  const keys = (['search', 'partners', 'audience', 'other'] as NetworkKey[]).filter((k) => microsoft?.networks[k] || google?.networks[k]);
  if (!keys.length) return <p className="text-[12.5px] text-subtle">Ingen netværkstal i perioden.</p>;
  const mt = microsoft ? sumSeg(microsoft.networks) : 0;
  const gt = google ? sumSeg(google.networks) : 0;
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[560px] border-separate border-spacing-0 text-[12.5px]">
        <thead>
          <tr>
            <th className={th}>Netværk</th>
            <th className={cn(th, 'text-right')}>Omk. Microsoft</th>
            <th className={cn(th, 'text-right')}>Andel</th>
            <th className={cn(th, 'text-right')}>ROAS</th>
            <th className={cn(th, 'text-right')}>Omk. Google</th>
            <th className={cn(th, 'text-right')}>Andel</th>
            <th className={cn(th, 'text-right')}>ROAS</th>
          </tr>
        </thead>
        <tbody>
          {keys.map((k) => {
            const m = microsoft?.networks[k];
            const g = google?.networks[k];
            return (
              <tr key={k}>
                <td className={cn(td, 'font-medium text-ink-2')}>{NETWORK_WORD[k]}</td>
                <td className={cn(td, 'text-right')}>{m ? fmtMoney(m.spend, bingCurrency) : '–'}</td>
                <td className={cn(td, 'text-right text-muted')}>{m && mt ? pct(m.spend / mt) : '–'}</td>
                <td className={cn(td, 'text-right')}>{ratio(roasOf(m))}</td>
                <td className={cn(td, 'text-right')}>{g ? fmtMoney(g.spend, googleCurrency) : '–'}</td>
                <td className={cn(td, 'text-right text-muted')}>{g && gt ? pct(g.spend / gt) : '–'}</td>
                <td className={cn(td, 'text-right')}>{ratio(roasOf(g))}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function DeviceTable({ microsoft, google }: { microsoft?: CampaignBaseline; google?: CampaignBaseline }) {
  const { rows } = deviceMix(microsoft, google);
  const adj = (v: number | null) => (v === null ? '–' : v === -100 ? 'udelukket' : v === 0 ? '0 %' : `${v > 0 ? '+' : ''}${v} %`);
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[560px] border-separate border-spacing-0 text-[12.5px]">
        <thead>
          <tr>
            <th className={th}>Enhed</th>
            <th className={cn(th, 'text-right')}>Klik Microsoft</th>
            <th className={cn(th, 'text-right')}>ROAS</th>
            <th className={cn(th, 'text-right')}>Budjustering</th>
            <th className={cn(th, 'text-right')}>Klik Google</th>
            <th className={cn(th, 'text-right')}>ROAS</th>
            <th className={cn(th, 'text-right')}>Budjustering</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.device}>
              <td className={cn(td, 'font-medium text-ink-2')}>{DEVICE_WORD[r.device]}</td>
              <td className={cn(td, 'text-right')}>{pct(r.microsoft.clickShare)}</td>
              <td className={cn(td, 'text-right')}>{ratio(r.microsoft.roas)}</td>
              <td className={cn(td, 'text-right text-muted')}>{adj(r.microsoft.adjust)}</td>
              <td className={cn(td, 'text-right')}>{pct(r.google.clickShare)}</td>
              <td className={cn(td, 'text-right')}>{ratio(r.google.roas)}</td>
              <td className={cn(td, 'text-right text-muted')}>{adj(r.google.adjust)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** Each hour's share: Microsoft's clicks against Google's conversions – gaps show where Microsoft is not there. */
function HourBars({ microsoft, google }: { microsoft?: HourCurve | null; google?: HourCurve | null }) {
  if (!microsoft && !google) return null;
  const share = (a: number[] | undefined) => {
    const t = (a ?? []).reduce((x, y) => x + y, 0);
    return Array.from({ length: 24 }, (_, h) => (t > 0 ? (a?.[h] ?? 0) / t : 0));
  };
  const m = share(microsoft?.clicks);
  const g = share(google?.conversions);
  const max = Math.max(0.0001, ...m, ...g);
  return (
    <div className="grid gap-1.5">
      <div className="flex h-16 items-end gap-[3px]" role="img" aria-label="Microsofts klik og Googles konverteringer pr. time">
        {m.map((v, h) => (
          <div key={h} className="flex h-full flex-1 items-end gap-px" title={`Kl. ${String(h).padStart(2, '0')}: Microsoft ${pct(v, 1)} af klikkene · Google ${pct(g[h], 1)} af konverteringerne`}>
            <span className="block flex-1 rounded-t-sm bg-brand" style={{ height: `${(v / max) * 100}%` }} />
            <span className="block flex-1 rounded-t-sm bg-positive/70" style={{ height: `${(g[h]! / max) * 100}%` }} />
          </div>
        ))}
      </div>
      <div className="flex justify-between text-[10.5px] tabular text-subtle">
        <span>00</span>
        <span>06</span>
        <span>12</span>
        <span>18</span>
        <span>23</span>
      </div>
      <p className="flex gap-4 text-[11.5px] text-muted">
        <span className="flex items-center gap-1.5">
          <span className="size-2 rounded-sm bg-brand" /> Microsoft: andel af klik
        </span>
        <span className="flex items-center gap-1.5">
          <span className="size-2 rounded-sm bg-positive/70" /> Google: andel af konverteringer
        </span>
      </p>
    </div>
  );
}

function PlacementTable({ list, names, currency }: { list: Placement[]; names?: Map<string, string>; currency: string }) {
  if (!list.length) return <p className="text-[12.5px] text-subtle">Ingen placeringer med omkostning uden konverteringer.</p>;
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[520px] border-separate border-spacing-0 text-[12.5px]">
        <thead>
          <tr>
            <th className={th}>Placering</th>
            {names && <th className={th}>Kampagne</th>}
            <th className={cn(th, 'text-right')}>Klik</th>
            <th className={cn(th, 'text-right')}>Omkostning</th>
            <th className={cn(th, 'text-right')}>Konv.</th>
          </tr>
        </thead>
        <tbody>
          {list.map((p) => (
            <tr key={`${p.campaignId}-${p.publisher}`}>
              <td className={cn(td, 'max-w-[280px] truncate text-ink-2')} title={p.publisher}>
                {p.publisher}
              </td>
              {names && <td className={cn(td, 'max-w-[220px] truncate text-muted')}>{names.get(p.campaignId) ?? p.campaignId}</td>}
              <td className={cn(td, 'text-right')}>{fmtNumber(p.clicks)}</td>
              <td className={cn(td, 'text-right')}>{fmtMoney(p.spend, currency)}</td>
              <td className={cn(td, 'text-right')}>{fmtNumber(p.conversions, 1)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function ConversionTable({ microsoft, google }: { microsoft: ConversionDef[]; google: ConversionDef[] }) {
  const { pairs } = compareConversions(microsoft, google);
  if (!pairs.length) return <p className="text-[12.5px] text-subtle">Ingen aktive konverteringshandlinger fundet.</p>;
  const desc = (c: ConversionDef | null) =>
    c
      ? [
          c.counted ? 'tæller med' : 'tæller ikke med',
          c.clickWindowDays !== null ? `klik ${c.clickWindowDays} d` : null,
          c.viewWindowDays !== null ? `visning ${c.viewWindowDays} d` : null,
          c.countType ? (c.countType === 'all' ? 'alle' : 'unikke') : null,
          c.attribution ? attributionWord(c.attribution) : null,
          c.tracking ? trackingWord(c.tracking) : null,
        ]
          .filter(Boolean)
          .join(' · ')
      : '';
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[640px] border-separate border-spacing-0 text-[12.5px]">
        <thead>
          <tr>
            <th className={th}>Google-handling</th>
            <th className={th}>Microsoft-mål</th>
            <th className={th}>Forskelle</th>
          </tr>
        </thead>
        <tbody>
          {pairs.map((p, i) => (
            <tr key={i} className="align-top">
              <td className={td}>
                {p.google ? (
                  <>
                    <span className="font-medium text-ink-2">{p.google.name}</span>
                    <span className="block text-[11.5px] text-subtle">{desc(p.google)}</span>
                  </>
                ) : (
                  <span className="text-subtle">–</span>
                )}
              </td>
              <td className={td}>
                {p.microsoft ? (
                  <>
                    <span className="font-medium text-ink-2">{p.microsoft.name}</span>
                    <span className="block text-[11.5px] text-subtle">{desc(p.microsoft)}</span>
                  </>
                ) : (
                  <span className="text-negative">Mangler</span>
                )}
              </td>
              <td className={cn(td, 'min-w-[240px]')}>
                <Findings list={p.findings} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/* ---------------------------------- caveats ---------------------------------- */

const newId = () => (globalThis.crypto?.randomUUID?.() ?? `${Date.now()}${Math.random()}`).replace(/[^a-z0-9]/gi, '').toLowerCase().slice(0, 16).padEnd(6, '0');

/** Caveats found automatically, and the ones the team wrote down (kept with the audit). */
function Caveats({ bingId, audit, found }: { bingId: string; audit: CampaignAudit | undefined; found: Finding[] }) {
  const [text, setText] = useState('');
  const saved = audit?.caveats ?? [];
  const savedTexts = new Set(saved.map((c) => c.text));
  const add = (t: string) => {
    const clean = t.trim().slice(0, MAX_CAVEAT);
    if (!clean) return;
    changeAudit({ type: 'caveat', bingId, id: newId(), text: clean })
      .then(() => setText(''))
      .catch((e: unknown) => toast.error('Forbeholdet blev ikke gemt', { description: errorMessage(e) }));
  };
  const remove = (id: string) => changeAudit({ type: 'uncaveat', bingId, id }).catch((e: unknown) => toast.error('Kunne ikke fjerne forbeholdet', { description: errorMessage(e) }));
  const auto = caveatsOf(found);
  return (
    <div className="grid gap-3">
      {auto.length > 0 && (
        <div className="grid gap-1.5">
          <p className="text-[11.5px] font-medium uppercase tracking-wide text-subtle">Fundet automatisk</p>
          <ul className="grid gap-1.5">
            {auto.map((f) => {
              const line = f.detail ? `${f.title}: ${f.detail}` : f.title;
              return (
                <li key={f.title} className="flex items-start gap-2 text-[12.5px] leading-relaxed">
                  <Info className="mt-0.5 size-3.5 shrink-0 text-violet" />
                  <span className="flex-1 text-ink-2">{f.title}</span>
                  {savedTexts.has(line.slice(0, MAX_CAVEAT)) ? (
                    <span className="text-[11.5px] text-subtle">Gemt</span>
                  ) : (
                    <Button variant="ghost" size="xs" onClick={() => add(line)} title="Gem forbeholdet med audit'en, så det står der næste gang">
                      Gem
                    </Button>
                  )}
                </li>
              );
            })}
          </ul>
        </div>
      )}
      <div className="grid gap-1.5">
        <p className="text-[11.5px] font-medium uppercase tracking-wide text-subtle">Skrevet ned</p>
        {saved.length ? (
          <ul className="grid gap-1.5">
            {saved.map((c) => (
              <li key={c.id} className="flex items-start gap-2 text-[12.5px] leading-relaxed">
                <span className="flex-1 text-ink-2">
                  {c.text}
                  <span className="block text-[11px] text-subtle">
                    {c.by} · {fmtRelative(c.at)}
                  </span>
                </span>
                <button type="button" aria-label="Fjern forbehold" onClick={() => void remove(c.id)} className="rounded p-0.5 text-subtle hover:bg-line-2 hover:text-ink">
                  <X className="size-3.5" />
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-[12.5px] text-subtle">Ingen endnu.</p>
        )}
        <form
          className="flex gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            add(text);
          }}
        >
          <Input value={text} onChange={(e) => setText(e.target.value)} maxLength={MAX_CAVEAT} placeholder="Fx: Google har 6 måneders budhistorik mere; importeret 3. november" className="flex-1" />
          <Button type="submit" variant="secondary" size="sm" disabled={!text.trim()}>
            <Plus /> Tilføj
          </Button>
        </form>
      </div>
    </div>
  );
}

/* ---------------------------------- the fold-out ---------------------------------- */

function Fold({ id, title, sub, open, onToggle, onRefresh, refreshing, children }: { id?: string; title: string; sub: string; open: boolean; onToggle: () => void; onRefresh?: () => void; refreshing?: boolean; children: ReactNode }) {
  return (
    <div id={id} className="overflow-hidden rounded-2xl border border-line bg-surface">
      <div className="flex items-center gap-3 px-4 py-3">
        <button type="button" onClick={onToggle} className="flex min-w-0 flex-1 items-center gap-2 text-left" aria-expanded={open}>
          {open ? <ChevronDown className="size-4 shrink-0 text-muted" /> : <ChevronRight className="size-4 shrink-0 text-muted" />}
          <span className="min-w-0">
            <span className="block text-[14px] font-medium text-ink">{title}</span>
            <span className="block text-[12px] text-muted">{sub}</span>
          </span>
        </button>
        {open && onRefresh && (
          <Button variant="ghost" size="xs" onClick={onRefresh} disabled={refreshing}>
            <RefreshCw className={cn(refreshing && 'animate-spin')} /> Hent igen
          </Button>
        )}
      </div>
      {open && <div className="border-t border-line-2">{children}</div>}
    </div>
  );
}

function Loading({ google, bing }: { google: { isPending: boolean; error: unknown; enabled: boolean }; bing: { isPending: boolean; error: unknown } }) {
  const g = google.enabled && google.isPending && !google.error;
  const b = bing.isPending && !bing.error;
  return (
    <>
      {(g || b) && (
        <p className="flex items-center gap-2 px-4 py-3 text-[13px] text-muted">
          <Loader2 className="size-3.5 animate-spin" /> Henter {g && b ? 'fra Google (kun læsning) og Microsoft' : g ? 'fra Google (kun læsning)' : 'rapporter fra Microsoft'} – det kan tage et halvt minut …
        </p>
      )}
      {google.error ? (
        <p className="flex gap-2 px-4 py-3 text-[13px] text-negative">
          <TriangleAlert className="mt-0.5 size-4 shrink-0" /> Google Ads: {errorMessage(google.error)}
        </p>
      ) : null}
      {bing.error ? (
        <p className="flex gap-2 px-4 py-3 text-[13px] text-negative">
          <TriangleAlert className="mt-0.5 size-4 shrink-0" /> Microsoft Advertising: {errorMessage(bing.error)}
        </p>
      ) : null}
    </>
  );
}

function useBaselines(range: DateRange, googleConnected: boolean, open: boolean) {
  const google = useGoogleBaseline(range, googleConnected && open);
  const bing = useBingBaseline(range, open);
  const placements = useBingPlacements(range, open);
  const [refreshing, setRefreshing] = useState(false);
  const refresh = async () => {
    setRefreshing(true);
    try {
      await refreshBaseline(range, googleConnected);
    } catch (e) {
      toast.error('Kunne ikke hente igen', { description: errorMessage(e) });
    } finally {
      setRefreshing(false);
    }
  };
  return { google, bing, placements, refresh, refreshing, g: google.data?.data, b: bing.data };
}

/* ---------------------------------- the account ---------------------------------- */

/** Findings for the account as a whole – the basis every campaign is compared on. */
export function accountFindings(b: PlatformBaseline | undefined, g: PlatformBaseline | undefined, googleCampaigns: GoogleCampaign[]) {
  const time = b && g ? [compareTimeZones(b.timeZone, g.timeZone)] : [];
  const currency: Finding[] =
    b?.currency && g?.currency && b.currency !== g.currency
      ? [{ level: 'issue', title: `Forskellig valuta (${b.currency} og ${g.currency})`, detail: 'Beløb og ROAS-mål kan ikke sammenlignes direkte.', caveat: true }]
      : [];
  const conv = b && g ? compareConversions(b.conversions, g.conversions, b.tags) : null;
  const ms = b ? mergeCampaigns(b.campaigns) : undefined;
  const gs = g ? mergeCampaigns(g.campaigns) : undefined;
  const networks = compareNetworks(ms, gs);
  const devices = deviceMix(ms, gs).findings;
  const hours = compareHours(ms?.hours, gs?.hours);
  const platform = googleOnlyChannels(googleCampaigns);
  const all = [...time, ...currency, ...(conv?.findings ?? []), ...(conv?.pairs.flatMap((p) => p.findings) ?? []), ...networks, ...devices, ...hours, ...platform];
  return { time, currency, conv, ms, gs, networks, devices, hours, platform, all };
}

export function AccountBaseline({ range, googleConnected, rows, googleCampaigns, bingCurrency, googleCurrency }: { range: DateRange; googleConnected: boolean; rows: AuditRow[]; googleCampaigns: GoogleCampaign[]; bingCurrency: string; googleCurrency: string }) {
  const open = useAuditUi((s) => s.baselineOpen);
  const setOpen = useAuditUi((s) => s.setBaselineOpen);
  const { google, bing, placements, refresh, refreshing, g, b } = useBaselines(range, googleConnected, open);
  const audits = useAudits();
  const f = useMemo(() => accountFindings(b, g, googleCampaigns), [b, g, googleCampaigns]);
  const names = useMemo(() => new Map(rows.map((r) => [r.bing.id, r.bing.name])), [rows]);
  const wasted = useMemo(() => wastedPlacements(placements.data ?? []), [placements.data]);
  const due = useMemo(() => {
    const now = Date.now();
    let monthly = 0;
    let quarterly = 0;
    for (const r of rows) {
      const c = cadence(r.audit?.steps ?? {}, r.finished, now);
      if (c?.quarterlyDue) quarterly++;
      else if (c?.monthlyDue) monthly++;
    }
    return { monthly, quarterly };
  }, [rows]);

  const counts = useMemo(() => {
    const issues = f.all.filter((x) => x.level === 'issue').length;
    const warns = f.all.filter((x) => x.level === 'warn').length;
    return issues || warns ? `${issues} at rette · ${warns} at tjekke` : null;
  }, [f.all]);

  return (
    <div className="grid gap-2">
      {(due.monthly > 0 || due.quarterly > 0) && (
        <p className="flex items-center gap-2 rounded-xl bg-brand-50 px-4 py-2.5 text-[12.5px] text-brand">
          <Info className="size-3.5 shrink-0" />
          {[due.monthly ? `${due.monthly} færdige kampagner skal have det månedlige tjek` : null, due.quarterly ? `${due.quarterly} skal have den kvartalsvise dybe audit` : null]
            .filter(Boolean)
            .join(' · ')}
        </p>
      )}
      <Fold
        title="Sammenligningsgrundlag for kontoen"
        sub={open && counts ? counts : 'Konverteringer, attribution, tidszone, netværk, enheder og placeringer – måles de to ens?'}
        open={open}
        onToggle={() => setOpen(!open)}
        onRefresh={() => void refresh()}
        refreshing={refreshing}
      >
        <Loading google={{ ...google, enabled: googleConnected }} bing={bing} />
        {google.data?.error && <p className="px-4 pt-3 text-[12.5px] text-warning">Google (viser seneste kopi): {google.data.error}</p>}
        {(b || g) && (
          <div>
            <div className="grid gap-1.5 px-4 pt-3">
              <Missing side="Microsoft" parts={b?.missing} />
              <Missing side="Google" parts={g?.missing} />
              {!googleConnected && <p className="text-[12.5px] text-muted">Google Ads er ikke forbundet – kun Microsofts side vises.</p>}
            </div>
            <Section title="Tidszone og valuta" findings={[...f.time, ...f.currency]} />
            <Section title="Konverteringer og sporing" findings={f.conv?.findings}>
              {b && g ? <ConversionTable microsoft={b.conversions} google={g.conversions} /> : <p className="text-[12.5px] text-subtle">Kræver begge sider.</p>}
              <p className="text-[12px] text-subtle">
                Microsoft-mål "tæller med" = ikke udelukket fra budgivningen; Google-handlinger "tæller med" = primære (med i kolonnen Konverteringer). Importerede Microsoft-mål kommer først med
                importens forsinkelse.
              </p>
            </Section>
            <Section title="Netværk – søgemaskinen mod søgemaskinen" findings={f.networks}>
              <NetworkTable microsoft={f.ms} google={f.gs} bingCurrency={bingCurrency} googleCurrency={googleCurrency} />
            </Section>
            <Section title="Placeringer uden konverteringer (Microsoft)">
              {placements.isPending ? (
                <p className="text-[12.5px] text-muted">Henter placeringer …</p>
              ) : placements.error ? (
                <p className="text-[12.5px] text-warning">Microsoft afviste placeringsrapporten: {errorMessage(placements.error)}</p>
              ) : (
                <PlacementTable list={wasted} names={names} currency={bingCurrency} />
              )}
              <p className="text-[12px] text-subtle">Mindst 50 i omkostning og ingen konverteringer i perioden. Udeluk dem i kampagnens indstillinger (Udelukkelser af websteder) i Microsoft.</p>
            </Section>
            <Section title="Enheder" findings={f.devices}>
              <DeviceTable microsoft={f.ms} google={f.gs} />
            </Section>
            <Section title="Timer på døgnet" findings={f.hours}>
              <HourBars microsoft={f.ms?.hours} google={f.gs?.hours} />
              <p className="text-[12px] text-subtle">Microsofts rapporter er i kontoens tidszone (sammenlign med tidszonen ovenfor).</p>
            </Section>
            <Section title="Platformens egne muligheder" findings={f.platform.length ? f.platform : [{ level: 'ok', title: 'Ingen Google-kampagnetyper uden pendant i Microsoft' }]}>
              <p className="text-[12px] text-subtle">
                Microsoft har LinkedIn-profilmålretning (virksomhed, branche, jobfunktion) som Google ikke har – brug den som budjustering på B2B-kampagner i stedet for at kopiere Google.
              </p>
            </Section>
            <Section title="Forbehold for hele kontoen">
              <Caveats bingId={ACCOUNT_AUDIT_ID} audit={audits.data?.get(ACCOUNT_AUDIT_ID)} found={f.all} />
            </Section>
          </div>
        )}
      </Fold>
    </div>
  );
}

/* ---------------------------------- one campaign ---------------------------------- */

const asSeg = (m: { impressions?: number; clicks: number; spend: number; conversions: number; revenue: number } | null | undefined): SegMetrics | null =>
  m ? { impressions: m.impressions ?? 0, clicks: m.clicks, spend: m.spend, conversions: m.conversions, revenue: m.revenue } : null;

export function CampaignBaselinePanel({ row, range, googleConnected, googleCampaigns, bingCurrency, googleCurrency }: { row: AuditRow; range: DateRange; googleConnected: boolean; googleCampaigns: GoogleCampaign[]; bingCurrency: string; googleCurrency: string }) {
  const open = useAuditUi((s) => s.baselineOpen);
  const setOpen = useAuditUi((s) => s.setBaselineOpen);
  const { google, bing, placements, refresh, refreshing, g, b } = useBaselines(range, googleConnected, open);
  const setup = useBingCampaignSetup(row.bing.id, open);
  const googleId = row.audit?.googleId ?? null;

  const ms = useMemo((): CampaignBaseline | undefined => {
    const base = b?.campaigns.find((c) => c.id === row.bing.id) ?? (b ? { id: row.bing.id, networks: {}, devices: {} } : undefined);
    return base && setup.data ? { ...base, ...setup.data } : base;
  }, [b, row.bing.id, setup.data]);
  const gs = useMemo(() => (googleId ? g?.campaigns.find((c) => c.id === googleId) : undefined), [g, googleId]);
  const account = useMemo(() => accountFindings(b, g, googleCampaigns), [b, g, googleCampaigns]);

  const bm = row.bing.metrics ? derive(sumMetrics([row.bing.metrics])) : null;
  const gm = row.google ? derive(row.google.metrics) : null;
  const sample = sampleSize(asSeg(bm), asSeg(row.google?.metrics));
  const networks = compareNetworks(ms, gs);
  const share = [...compareImpressionShare(ms?.impressionShare, gs?.impressionShare), ...compareQuality(ms?.qualityScore, gs?.qualityScore, gs?.adStrength)];
  const devices = deviceMix(ms, gs).findings;
  const schedule = compareSchedules(ms?.schedule, gs?.schedule);
  const hours = compareHours(ms?.hours, gs?.hours);
  const wasted = wastedPlacements((placements.data ?? []).filter((p) => p.campaignId === row.bing.id), { minSpend: 20 });
  // The account's basis (time zone, conversions) holds for every campaign.
  const accountBasis = [...account.time, ...account.currency, ...(account.conv?.findings ?? [])];
  const all = [...(sample ? [sample] : []), ...accountBasis, ...networks, ...share, ...devices, ...schedule, ...hours];

  const counts = (() => {
    const issues = all.filter((x) => x.level === 'issue').length;
    const warns = all.filter((x) => x.level === 'warn').length;
    return issues || warns ? `${issues} at rette · ${warns} at tjekke` : null;
  })();
  const searchLike = row.bing.type !== 'Shopping' && row.bing.type !== 'PerformanceMax';

  return (
    <Fold
      id="audit-baseline"
      title="Ens grundlag og levering"
      sub={open && counts ? counts : 'Datamængde, konverteringer, netværk, visningsandel, kvalitet, enheder, annonceplan og timer – og forbehold.'}
      open={open}
      onToggle={() => setOpen(!open)}
      onRefresh={() => void refresh()}
      refreshing={refreshing}
    >
      <Loading google={{ ...google, enabled: googleConnected }} bing={bing} />
      {!googleId && <p className="px-4 pt-3 text-[12.5px] text-muted">Ingen Google-modpart valgt – kun Microsofts side vises.</p>}
      {(b || g) && (
        <div>
          <div className="grid gap-1.5 px-4 pt-3">
            <Missing side="Microsoft" parts={b?.missing} />
            <Missing side="Google" parts={g?.missing} />
            {setup.error ? <p className="text-[12px] text-warning">Kampagnens annonceplan og enhedsjusteringer kunne ikke læses: {errorMessage(setup.error)}</p> : null}
          </div>
          <Section title="Datamængde" findings={sample ? [sample] : [{ level: 'ok', title: 'Data nok på begge sider til at sammenligne tal' }]}>
            {bm && gm && (
              <p className="text-[12px] text-muted">
                Microsoft: {fmtNumber(bm.clicks)} klik, {fmtNumber(bm.conversions, 1)} konv. · Google: {fmtNumber(gm.clicks)} klik, {fmtNumber(gm.conversions, 1)} konv.
              </p>
            )}
          </Section>
          <Section title="Kontoens grundlag" findings={accountBasis.length ? accountBasis : undefined}>
            <p className="text-[12px] text-subtle">Tidszone og konverteringer gælder hele kontoen – detaljerne står under "Sammenligningsgrundlag for kontoen" på oversigten.</p>
          </Section>
          <Section title="Netværk og placeringer" findings={networks}>
            <NetworkTable microsoft={ms} google={gs} bingCurrency={bingCurrency} googleCurrency={googleCurrency} />
            <p className="text-[12px] text-muted">
              Søgepartnere: Microsoft {ms?.settings?.partners == null ? 'ukendt' : ms.settings.partners ? 'til' : 'fra'} · Google {gs?.settings?.partners == null ? 'ukendt' : gs.settings.partners ? 'til' : 'fra'}
            </p>
            {wasted.length > 0 && <PlacementTable list={wasted} currency={bingCurrency} />}
          </Section>
          {searchLike || ms?.impressionShare || gs?.impressionShare ? (
            <Section title="Visningsandel og kvalitet" findings={share.length ? share : [{ level: 'ok', title: 'Intet påfaldende' }]}>
              <div className="overflow-x-auto">
                <table className="w-full min-w-[460px] border-separate border-spacing-0 text-[12.5px]">
                  <thead>
                    <tr>
                      <th className={th} />
                      <th className={cn(th, 'text-right')}>Microsoft</th>
                      <th className={cn(th, 'text-right')}>Google</th>
                    </tr>
                  </thead>
                  <tbody>
                    {[
                      ['Visningsandel', pct(ms?.impressionShare?.share), pct(gs?.impressionShare?.share)],
                      ['Tabt på budget', pct(ms?.impressionShare?.lostBudget), pct(gs?.impressionShare?.lostBudget)],
                      ['Tabt på rangering', pct(ms?.impressionShare?.lostRank), pct(gs?.impressionShare?.lostRank)],
                      ['Kvalitetsscore (vægtet)', ms?.qualityScore != null ? fmtNumber(ms.qualityScore, 1) : '–', gs?.qualityScore != null ? fmtNumber(gs.qualityScore, 1) : '–'],
                      ['Annoncestyrke (RSA)', '–', gs?.adStrength ? Object.entries(gs.adStrength).map(([k, n]) => `${n} ${STRENGTH[k] ?? k.toLowerCase()}`).join(', ') : '–'],
                    ].map(([label, m, gg]) => (
                      <tr key={label}>
                        <td className={cn(td, 'font-medium text-ink-2')}>{label}</td>
                        <td className={cn(td, 'text-right')}>{m}</td>
                        <td className={cn(td, 'text-right')}>{gg}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Section>
          ) : null}
          <Section title="Enheder" findings={devices}>
            <DeviceTable microsoft={ms} google={gs} />
          </Section>
          <Section title="Annonceplan og timer" findings={[...schedule, ...hours]}>
            <HourBars microsoft={ms?.hours} google={gs?.hours} />
            {ms?.schedule === undefined && setup.isPending && <p className="text-[12px] text-muted">Henter Microsofts annonceplan …</p>}
          </Section>
          <Section title="Forbehold for kampagnen">
            <Caveats bingId={row.bing.id} audit={row.audit} found={all} />
          </Section>
        </div>
      )}
    </Fold>
  );
}

const STRENGTH: Record<string, string> = { EXCELLENT: 'fremragende', GOOD: 'god', AVERAGE: 'middel', POOR: 'svag', PENDING: 'afventer', UNKNOWN: 'ukendt', UNSPECIFIED: 'ukendt' };

/* ---------------------------------- cadence ---------------------------------- */

/** "Færdig 3. nov. · månedligt tjek 3. dec. · kvartalsaudit 2. feb." – red when due. */
export function CadenceLine({ row }: { row: AuditRow }) {
  const c = cadence(row.audit?.steps ?? {}, row.finished, Date.now());
  if (!c) return null;
  const day = (ms: number) => fmtDate(new Date(ms).toISOString().slice(0, 10));
  return (
    <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[12px] text-muted">
      <span>Færdig {day(c.finishedAt)}</span>
      <span className={cn(c.monthlyDue && 'font-medium text-warning')}>Månedligt tjek {c.monthlyDue ? 'nu' : day(c.monthly)}</span>
      <span className={cn(c.quarterlyDue && 'font-medium text-warning')}>Kvartalsvis dyb audit {c.quarterlyDue ? 'nu' : day(c.quarterly)}</span>
    </p>
  );
}
