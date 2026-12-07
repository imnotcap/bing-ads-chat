/**
 * Microsoft Ads → Rapporter: the team's monthly report sheet ("Bing Ads | Central"). A tab
 * per month with a row per campaign that ran in it, the totals and the overview – written
 * from the app: a month at a time with "Opdatér", and last month on its own while the app is
 * open (useReportSheet.ts). An administrator connects the sheet here.
 */
import { motion } from 'motion/react';
import { useMemo, useRef, useState } from 'react';
import { AlertTriangle, CalendarDays, CheckCircle2, Copy, ExternalLink, FileSpreadsheet, FileUp, Loader2, PlugZap, RefreshCw, Unplug } from '@/components/icons';
import { pageTransition } from '@/components/motion';
import { toast } from '@/components/notifications/toast';
import { Button } from '@/components/ui/button';
import { Badge, Switch } from '@/components/ui/controls';
import { Field, Input } from '@/components/ui/input';
import { fmtRelative, today } from '@/lib/format';
import { openExternal } from '@/lib/platform';
import { cn, errorMessage } from '@/lib/utils';
import { isAdmin, useAccount } from '@/stores/account';
import { useConnection, useCurrentAccount } from '@/stores/connection';
import { connectReportsheet, disconnectReportsheet, updateReportsheet } from '@/workspace/shared';
import type { ReportSheetTab, ReportSheetWrite } from '@/workspace/types';
import { autoMonth, lastDayOf, monthLabel, monthTitle, REFRESH_DAYS, shiftMonth } from './months';
import { updateMonth } from './useReportSheet';

const SERVICE_ACCOUNT = 'gsc-chat@search-console-mcp-505407.iam.gserviceaccount.com';
/** Months shown: this one and the 13 before it. */
const MONTHS_SHOWN = 14;

const fmtDay = (iso: string) => {
  const [, m, d] = iso.split('-');
  return `${Number(d)}.${Number(m)}.`;
};

export function ReportsPage() {
  const rs = useAccount((s) => s.workspace?.reportsheet ?? null);
  const connected = !!rs?.connected;
  return (
    <motion.div {...pageTransition} className="flex h-full min-w-0 flex-1 flex-col overflow-hidden">
      <header className="flex shrink-0 flex-wrap items-center gap-3 px-8 pb-4 pt-7">
        <div className="mr-auto">
          <h1 className="text-[26px] font-medium tracking-[-0.03em] text-ink">Rapporter</h1>
          <p className="text-[13px] text-muted">Månedsrapporten i Google Sheets – en fane pr. måned med kampagnerne, der kørte i måneden.</p>
        </div>
        {connected && rs?.url && (
          <Button variant="secondary" size="sm" onClick={() => void openExternal(rs.url!)}>
            <ExternalLink /> Åbn arket
          </Button>
        )}
      </header>
      <div className="flex-1 overflow-y-auto px-8 pb-10">
        <div className="grid max-w-[920px] gap-5">
          {connected ? <SheetStatus /> : null}
          {connected ? <MonthList /> : null}
          <ConnectCard />
        </div>
      </div>
    </motion.div>
  );
}

/** The sheet, the account it reports on, and the automatic update. */
function SheetStatus() {
  const rs = useAccount((s) => s.workspace?.reportsheet)!;
  const admin = useAccount((s) => isAdmin(s.user));
  const current = useCurrentAccount();
  const [busy, setBusy] = useState(false);
  const otherAccount = !!rs.accountId && !!current && current.id !== rs.accountId;
  const last = autoMonth(today());

  const set = async (change: Parameters<typeof updateReportsheet>[0]) => {
    setBusy(true);
    try {
      await updateReportsheet(change);
    } catch (e) {
      toast.error('Kunne ikke gemme', { description: errorMessage(e) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="card grid gap-3 p-4">
      <div className={cn('flex flex-wrap items-center gap-2 text-[13.5px]', rs.error ? 'text-warning' : 'text-ink')}>
        {rs.error ? <AlertTriangle className="size-4" /> : <CheckCircle2 className="size-4 text-positive" />}
        <span className="font-medium">{rs.name}</span>
        <span className="text-muted">· {rs.tabs.length} månedsfaner</span>
        {!rs.hasOverview && <Badge tone="warning">Ingen Oversigt-fane</Badge>}
      </div>
      {rs.error && <p className="rounded-lg bg-warning-bg px-3 py-2 text-[12.5px] text-warning">{rs.error}</p>}
      <p className="text-[13px] text-ink-2">
        Konto: <b>{rs.accountName || rs.accountId || 'den valgte konto'}</b>
        {otherAccount && (
          <>
            {' '}
            – du har <b>{current!.name}</b> valgt.{' '}
            {admin && (
              <button type="button" className="text-brand underline-offset-2 hover:underline" disabled={busy} onClick={() => void set({ accountId: current!.id, accountName: current!.name })}>
                Brug {current!.name} i stedet
              </button>
            )}
          </>
        )}
      </p>
      <label className="flex items-start gap-3 rounded-xl border border-line px-3.5 py-3">
        <Switch checked={rs.auto} disabled={!admin || busy} onCheckedChange={(v) => void set({ auto: v })} className="mt-0.5" />
        <span className="grid gap-0.5 text-[13px]">
          <span className="font-medium text-ink">Opdatér sidste måned automatisk</span>
          <span className="text-muted">
            Når en ny måned begynder, opretter appen selv fanen for måneden før ({monthTitle(last)} nu) og udfylder den. Derefter hentes den igen én gang om dagen indtil
            den {REFRESH_DAYS}., fordi konverteringer bliver ved med at komme ind. Det sker, mens appen er åben hos én i teamet.
            {!admin && ' En administrator slår det til og fra.'}
          </span>
        </span>
      </label>
    </div>
  );
}

interface MonthItem {
  month: string;
  tab: ReportSheetTab | undefined;
  written: ReportSheetWrite | undefined;
}

/** The months, newest first: whether the tab exists, the last write, and "Opdatér". */
function MonthList() {
  const rs = useAccount((s) => s.workspace?.reportsheet)!;
  const live = useConnection((s) => s.mode === 'live');
  const [busy, setBusy] = useState<string | null>(null);
  const now = today();
  const thisMonth = now.slice(0, 7);

  const months = useMemo<MonthItem[]>(() => {
    const out: MonthItem[] = [];
    for (let i = 0; i < MONTHS_SHOWN; i++) {
      const month = shiftMonth(thisMonth, -i);
      out.push({ month, tab: rs.tabs.find((t) => t.month === month), written: rs.written[month] });
    }
    return out;
  }, [rs.tabs, rs.written, thisMonth]);

  const run = async (month: string) => {
    setBusy(month);
    try {
      const r = await updateMonth(month);
      toast.success(`${r.title} er ${r.created ? 'oprettet og udfyldt' : 'opdateret'}`, {
        description: `${r.rows} kampagner, til og med ${fmtDay(r.through)}${r.overview ? ` – ${r.overview}` : ' – Oversigt er opdateret.'}`,
        duration: r.overview ? 12_000 : 6_000,
      });
    } catch (e) {
      toast.error(`Kunne ikke opdatere ${monthLabel(month)}`, { description: errorMessage(e), duration: 12_000 });
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="card overflow-hidden">
      <div className="flex min-h-[52px] items-center gap-2 border-b border-line px-4 py-2.5 text-[13.5px] font-medium text-ink">
        <CalendarDays className="size-4 text-muted" /> Måneder
      </div>
      {!live && <p className="border-b border-line bg-warning-bg px-4 py-2.5 text-[12.5px] text-warning">Appen viser demodata – forbind Microsoft Ads, før arket opdateres.</p>}
      <ul>
        {months.map(({ month, tab, written }) => {
          const running = month === thisMonth;
          const complete = !!written && written.through >= lastDayOf(month);
          return (
            <li key={month} className="flex flex-wrap items-center gap-3 border-b border-line-2 px-4 py-3 last:border-b-0">
              <div className="grid min-w-[180px] flex-1 gap-0.5">
                <div className="flex items-center gap-2 text-[13.5px] font-medium text-ink">
                  {monthTitle(month)}
                  {running && <Badge tone="brand">I gang</Badge>}
                  {!tab && <Badge tone="neutral">Ingen fane</Badge>}
                  {tab?.hidden && <Badge tone="neutral">Skjult</Badge>}
                </div>
                <p className="text-[12.5px] text-muted">
                  {written
                    ? `Skrevet ${fmtRelative(written.at)} af ${written.by} · ${written.rows} kampagner · til og med ${fmtDay(written.through)}${complete ? '' : ' (ikke hele måneden)'}`
                    : tab
                      ? 'Ikke skrevet fra appen endnu'
                      : running
                        ? 'Fanen oprettes, når du trykker – med tallene til og med i går'
                        : 'Fanen oprettes ud fra den nyeste måned, når du trykker'}
                </p>
              </div>
              <Button variant={tab ? 'secondary' : 'gradient'} size="sm" disabled={!!busy || !live || (running && now.endsWith('-01'))} onClick={() => void run(month)}>
                {busy === month ? <Loader2 className="animate-spin" /> : tab ? <RefreshCw /> : <FileSpreadsheet />} {tab ? 'Opdatér' : 'Opret og udfyld'}
              </Button>
            </li>
          );
        })}
      </ul>
      <p className="border-t border-line px-4 py-2.5 text-[12px] text-muted">
        En måned hentes fra Microsoft for hele kontoen og kun for månedens dage. Fanen får derfor de kampagner, der kørte i måneden, også dem der er sat på pause eller slettet siden.
        Kampagnerne sorteres efter pris. Sidste tjek og Kommentarer bliver stående ud for den samme kampagne, og totalerne og Oversigt peger på de nye rækker.
      </p>
    </div>
  );
}

/** Connecting (or changing) the sheet – administrators only. */
function ConnectCard() {
  const rs = useAccount((s) => s.workspace?.reportsheet ?? null);
  const admin = useAccount((s) => isAdmin(s.user));
  const current = useCurrentAccount();
  const [url, setUrl] = useState('');
  const [key, setKey] = useState<{ name: string; text: string } | null>(null);
  const [busy, setBusy] = useState<'save' | 'off' | null>(null);
  const [editing, setEditing] = useState(false);
  const file = useRef<HTMLInputElement>(null);
  const connected = !!rs?.connected;
  const account = rs?.serviceAccount ?? SERVICE_ACCOUNT;
  const needsKey = !rs?.serviceAccount;

  if (connected && !editing) {
    if (!admin) return null;
    return (
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="ghost" size="sm" onClick={() => setEditing(true)}>
          Skift ark
        </Button>
        <Button
          variant="ghost"
          size="sm"
          className="text-muted"
          disabled={!!busy}
          onClick={async () => {
            setBusy('off');
            try {
              await disconnectReportsheet();
              toast('Rapportarket er afbrudt');
            } catch (e) {
              toast.error('Kunne ikke afbryde', { description: errorMessage(e) });
            } finally {
              setBusy(null);
            }
          }}
        >
          <Unplug /> Afbryd
        </Button>
      </div>
    );
  }

  const save = async () => {
    setBusy('save');
    try {
      await connectReportsheet({ url: url.trim(), key: key?.text, accountId: current?.id ?? null, accountName: current?.name ?? null });
      setEditing(false);
      setKey(null);
      toast.success('Rapportarket er forbundet', { description: 'Tryk "Opdatér" ud for en måned for at skrive den.' });
    } catch (e) {
      toast.error('Kunne ikke forbinde rapportarket', { description: errorMessage(e), duration: 10_000 });
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="card grid gap-4 p-4">
      <div className="flex items-center gap-2 text-[14px] font-medium text-ink">
        <FileSpreadsheet className="size-4 text-muted" /> {connected ? 'Skift rapportark' : 'Forbind rapportarket'}
      </div>
      <div className="grid gap-1.5 rounded-xl border border-line bg-surface px-3.5 py-3 text-[13px] text-ink-2">
        <p>
          <b>1.</b> Del arket med service-kontoen som <b>redaktør</b>:
        </p>
        <div className="flex items-center gap-2">
          <code className="min-w-0 flex-1 truncate rounded-md bg-line-2 px-2 py-1 text-[12px]">{account}</code>
          <Button
            size="xs"
            variant="ghost"
            onClick={() => {
              void navigator.clipboard.writeText(account);
              toast.success('Kopieret');
            }}
          >
            <Copy /> Kopiér
          </Button>
        </div>
        <p>
          <b>2.</b> Indsæt linket til arket (adressen fra browseren). Det skal have månedsfaner som "November 26".
        </p>
        <p>
          <b>3.</b> Arket kobles til den Microsoft Ads-konto, du har valgt nu{current ? `: ${current.name}` : ''}.
        </p>
        <p className="text-[12px] text-muted">
          Appen skriver kun i månedens fane og i Oversigt. Den kan oprette en ny månedsfane som kopi af den nyeste, men sletter aldrig faner.
        </p>
      </div>
      {!admin ? (
        <p className="text-[13px] text-muted">En administrator forbinder rapportarket.</p>
      ) : (
        <>
          <Field label="Link til arket" htmlFor="rs-url" hint="Fx https://docs.google.com/spreadsheets/d/…/edit">
            <Input id="rs-url" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://docs.google.com/spreadsheets/d/…" className="font-mono text-[13px]" />
          </Field>
          {needsKey && (
            <Field label="Service-kontoens JSON-nøgle" htmlFor="rs-key" hint="Appen har ikke service-kontoens nøgle endnu. Den gemmes kun på jeres Cloudflare.">
              <div className="flex items-center gap-2">
                <Button id="rs-key" variant="secondary" size="sm" onClick={() => file.current?.click()}>
                  <FileUp /> {key ? key.name : 'Vælg JSON-fil'}
                </Button>
                <input
                  ref={file}
                  type="file"
                  accept=".json,application/json"
                  className="hidden"
                  onChange={async (e) => {
                    const f = e.target.files?.[0];
                    if (f) setKey({ name: f.name, text: await f.text() });
                  }}
                />
              </div>
            </Field>
          )}
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="gradient" disabled={!!busy || !url.includes('/spreadsheets/d/') || (needsKey && !key)} onClick={() => void save()}>
              {busy === 'save' ? <Loader2 className="animate-spin" /> : <PlugZap />} {connected ? 'Gem og test' : 'Forbind rapportark'}
            </Button>
            {editing && (
              <Button variant="ghost" onClick={() => setEditing(false)}>
                Annullér
              </Button>
            )}
          </div>
        </>
      )}
    </div>
  );
}
