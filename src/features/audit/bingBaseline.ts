/**
 * The Microsoft side of the audit's baseline (baseline.ts), read with the app's own connection:
 * the account's time zone, conversion goals and UET tags, and per campaign the networks,
 * devices and hours it ran on, its impression share and quality score – a handful of reports
 * for the whole account. A campaign's network setting, ad schedule and device adjustments are
 * read when the campaign is opened (`bingCampaignSetup`). What Microsoft refuses is named in
 * `missing`; the rest still comes back.
 */
import { getBackend } from '@/bing/backend';
import type { ConversionGoalInfo, ReportKind, ReportRow } from '@/bing/types';
import type { DateRange } from '@/lib/format';
import { addSeg, bingDevice, bingNetwork, emptyHours, type CampaignBaseline, type ConversionDef, type DeviceKey, type Placement, type PlatformBaseline, type ScheduleSlot, type WeekDay } from './baseline';

const days = (minutes: number | null) => (minutes === null ? null : Math.round(minutes / 1440));

/** A Microsoft conversion goal in the shape both sides share. */
export function goalDef(g: ConversionGoalInfo): ConversionDef {
  return {
    name: g.name,
    active: g.status === 'Active',
    category: g.category ?? '',
    counted: !g.excludeFromBidding,
    countType: g.countType === 'Unique' ? 'unique' : g.countType === 'All' ? 'all' : null,
    clickWindowDays: days(g.clickWindowMinutes),
    viewWindowDays: days(g.viewWindowMinutes),
    // "Default" is Microsoft's last click.
    attribution: g.attribution === 'Default' ? 'LastClick' : g.attribution,
    value: g.revenueType === 'FixedValue' ? 'fixed' : g.revenueType === 'VariableValue' ? 'variable' : g.revenueType === 'NoValue' ? 'none' : null,
    defaultValue: g.revenueValue,
    tracking: g.trackingStatus,
    recent: null,
  };
}

/** Per campaign, from the network, device, hour, impression share and keyword reports. */
export function campaignsFromReports(parts: { network?: ReportRow[]; device?: ReportRow[]; hour?: ReportRow[]; share?: ReportRow[]; keyword?: ReportRow[] }): CampaignBaseline[] {
  const byId = new Map<string, CampaignBaseline>();
  const camp = (id: string | undefined) => {
    const k = id ?? '';
    let c = byId.get(k);
    if (!c) {
      c = { id: k, networks: {}, devices: {} };
      byId.set(k, c);
    }
    return c;
  };
  for (const r of parts.network ?? []) {
    const c = camp(r.campaignId);
    const k = bingNetwork(r.network);
    c.networks[k] = addSeg(c.networks[k], r);
  }
  for (const r of parts.device ?? []) {
    const c = camp(r.campaignId);
    const k = bingDevice(r.device);
    c.devices[k] = addSeg(c.devices[k], r);
  }
  for (const r of parts.hour ?? []) {
    const h = r.hour ?? -1;
    if (h < 0 || h > 23) continue;
    const c = camp(r.campaignId);
    c.hours ??= emptyHours();
    c.hours.clicks[h]! += r.clicks ?? 0;
    c.hours.spend[h]! += r.spend ?? 0;
    c.hours.conversions[h]! += r.conversions ?? 0;
  }
  const pct = (v: number | null | undefined) => (v === null || v === undefined ? null : v / 100);
  for (const r of parts.share ?? []) camp(r.campaignId).impressionShare = { share: pct(r.impressionShare), lostBudget: pct(r.lostToBudget), lostRank: pct(r.lostToRank) };
  const qs = new Map<string, { w: number; s: number }>();
  for (const r of parts.keyword ?? []) {
    const q = r.qualityScore ?? 0;
    const w = r.impressions ?? 0;
    if (!q || !w || !r.campaignId) continue;
    const x = qs.get(r.campaignId) ?? { w: 0, s: 0 };
    qs.set(r.campaignId, { w: x.w + w, s: x.s + q * w });
  }
  for (const [k, x] of qs) camp(k).qualityScore = x.w ? x.s / x.w : null;
  return [...byId.values()].filter((c) => c.id);
}

/** The account's baseline for the period (one call per part, at most four at a time). */
export async function bingBaseline(accountId: string, range: DateRange): Promise<PlatformBaseline> {
  const backend = await getBackend();
  const missing: string[] = [];
  const guard = async <T>(name: string, fn: (() => Promise<T>) | undefined, fallback: T): Promise<T> => {
    if (!fn) {
      missing.push(name);
      return fallback;
    }
    try {
      return await fn();
    } catch {
      missing.push(name);
      return fallback;
    }
  };
  const report = (kind: ReportKind, name: string) => guard(name, () => backend.runReport(accountId, { kind, range, aggregation: 'Summary' }), [] as ReportRow[]);
  const [accounts, goals, tags] = await Promise.all([
    guard('konto', () => backend.listAccounts(), []),
    guard('konverteringsmål', backend.listConversionGoals ? () => backend.listConversionGoals!(accountId) : undefined, []),
    guard('UET-tags', backend.listUetTags ? () => backend.listUetTags!(accountId) : undefined, []),
  ]);
  const [network, device, hour, share] = await Promise.all([
    report('campaignnetwork', 'netværk'),
    report('campaigndevice', 'enheder'),
    report('campaignhour', 'timer'),
    report('impressionshare', 'visningsandel'),
  ]);
  const keyword = await report('keyword', 'kvalitetsscore');
  const account = accounts.find((a) => a.id === accountId);
  return {
    timeZone: account?.timeZone ?? '',
    currency: account?.currency ?? '',
    conversions: goals.map(goalDef),
    tags: tags.map((t) => ({ name: t.name, status: t.status })),
    campaigns: campaignsFromReports({ network, device, hour, share, keyword }),
    ...(missing.length ? { missing } : {}),
  };
}

/** Where the account's ads ran outside Microsoft's own sites (publishers), for the period. */
export async function bingPlacements(accountId: string, range: DateRange): Promise<Placement[]> {
  const rows = await (await getBackend()).runReport(accountId, { kind: 'publisher', range, aggregation: 'Summary' });
  return rows
    .filter((r) => r.publisher && r.campaignId)
    .map((r) => ({ campaignId: r.campaignId!, publisher: r.publisher!, impressions: r.impressions ?? 0, clicks: r.clicks ?? 0, spend: r.spend ?? 0, conversions: r.conversions ?? 0, revenue: r.revenue ?? 0 }));
}

const DEVICE_OF: Record<string, DeviceKey> = { Computers: 'computer', Smartphones: 'mobile', Tablets: 'tablet' };

/** One campaign's network setting (from its ad groups), ad schedule and device adjustments. */
export async function bingCampaignSetup(accountId: string, campaignId: string): Promise<Pick<CampaignBaseline, 'settings' | 'schedule' | 'deviceAdjust'>> {
  const backend = await getBackend();
  const [groups, targets] = await Promise.all([
    backend.listAdGroups(accountId, campaignId).catch(() => null),
    backend.getTargets ? backend.getTargets(accountId, { campaignId }).catch(() => null) : Promise.resolve(null),
  ]);
  const live = (groups ?? []).filter((g) => g.status !== 'Deleted' && g.network);
  // Search partners are on when any running ad group shows on them.
  const partners = live.length ? live.some((g) => /Syndicated/i.test(g.network ?? '')) : null;
  const schedule: ScheduleSlot[] | null = targets ? targets.schedule.map((s) => ({ day: s.day.toLowerCase() as WeekDay, from: s.from, to: s.to, adjustment: s.adjustment })) : null;
  const deviceAdjust = targets ? Object.fromEntries(targets.devices.map((d) => [DEVICE_OF[d.device] ?? 'other', d.adjustment])) : null;
  return { settings: { partners, audience: null }, schedule, deviceAdjust };
}
