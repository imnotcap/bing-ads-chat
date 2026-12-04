/**
 * Meta Ads (Facebook and Instagram) through the Marketing API – read, and the few changes the
 * app allows (status and budget on a campaign, ad set or ad, after the user's approval).
 *
 * Signed in with a system user's access token from the workspace's Meta Ads connection
 * (conn:meta_ads: config.adAccountId, config.apiVersion, secrets.accessToken, secrets.appSecret).
 * Facts from Meta's documentation (Marketing API v27, November 2026):
 * - Budgets are in the currency's smallest unit ("2350 for USD $23.50"; DKK: øre).
 * - Purchases come in several overlapping action types (omni_purchase, purchase,
 *   offsite_conversion.fb_pixel_purchase …) – one is chosen, never summed.
 * - With "Require App Secret", every call needs appsecret_proof = HMAC-SHA256(token, app secret), hex.
 * - Throttling: codes 4, 17, 32, 613, 80000–80014; the token stopped working: 190.
 * - An ad set's budget may change at most 4 times an hour (613 / 1487632).
 */

export const META_DEFAULT_VERSION = 'v27.0';
const GRAPH = 'https://graph.facebook.com';

export type MetaFetch = (input: string, init?: RequestInit) => Promise<Response>;

export interface MetaConfig {
  accessToken: string;
  appSecret?: string;
  adAccountId: string;
  apiVersion?: string;
}

export type MetaLevel = 'campaign' | 'adset' | 'ad';

export interface MetaMetrics {
  spend: number;
  impressions: number;
  clicks: number;
  reach: number;
  purchases: number;
  revenue: number;
  /** Link clicks (to the website). */
  linkClicks: number;
}

export interface MetaObject {
  id: string;
  name: string;
  level: MetaLevel;
  status: string;
  effectiveStatus: string;
  objective?: string;
  /** In the account currency (converted from the smallest unit). */
  dailyBudget: number | null;
  lifetimeBudget: number | null;
  bidStrategy?: string;
  campaignId?: string;
  adsetId?: string;
  metrics: MetaMetrics;
}

export interface MetaAccount {
  id: string;
  name: string;
  currency: string;
  timeZone: string;
  status: number;
}

export class MetaError extends Error {
  constructor(
    message: string,
    readonly kind: 'auth' | 'throttled' | 'invalid' | 'api' = 'api',
    readonly code?: number,
  ) {
    super(message);
  }
}

/** act_123 from "123", "act_123" or "act_ 123". */
export function accountPath(raw: string): string {
  const d = raw.replace(/\D/g, '');
  if (!d) throw new MetaError('Annoncekonto-ID mangler – fx act_1234567890.', 'invalid');
  return `act_${d}`;
}

/** Currencies without decimals – their budgets are not in hundredths (Meta's currency table). */
const ZERO_DECIMAL = new Set(['CLP', 'COP', 'CRC', 'HUF', 'ISK', 'IDR', 'JPY', 'KRW', 'PYG', 'TWD', 'VND']);
export const minorUnits = (currency: string) => (ZERO_DECIMAL.has(currency.toUpperCase()) ? 1 : 100);

/** HMAC-SHA256 of the token with the app secret, lower-case hex. */
export async function appSecretProof(token: string, secret: string): Promise<string> {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(token));
  return Array.from(new Uint8Array(sig), (b) => b.toString(16).padStart(2, '0')).join('');
}

/** Meta's error in plain Danish. */
export function metaError(status: number, body: string): MetaError {
  let e: { message?: string; code?: number; error_subcode?: number; error_user_msg?: string; error_user_title?: string } = {};
  try {
    e = ((JSON.parse(body) as { error?: typeof e }).error ?? {}) as typeof e;
  } catch {
    /* not JSON */
  }
  const detail = (e.error_user_msg || e.message || `HTTP ${status}`).slice(0, 300);
  const code = e.code ?? 0;
  if (code === 190 || status === 401) return new MetaError(`Meta afviste adgangsnøglen – den er udløbet eller tilbagekaldt. Lav et nyt token til systembrugeren og gem det under Indstillinger → Forbindelser → Meta Ads. (${detail})`, 'auth', code);
  if (code === 10 || code === 200 || (code >= 200 && code < 300) || status === 403)
    return new MetaError(`Meta gav ikke adgang – systembrugeren mangler rettigheden (ads_read for at læse, ads_management for at ændre) eller adgang til annoncekontoen. (${detail})`, 'auth', code);
  if (code === 613 && e.error_subcode === 1487632) return new MetaError('Meta tillader højst 4 budgetændringer i timen på et annoncesæt – vent en time, og prøv igen.', 'throttled', code);
  if ([4, 17, 32, 613].includes(code) || (code >= 80000 && code <= 80014) || status === 429) return new MetaError('Meta begrænser antallet af kald lige nu – prøv igen om lidt.', 'throttled', code);
  if (code === 100) return new MetaError(`Meta afviste forespørgslen: ${detail}`, 'invalid', code);
  return new MetaError(`Meta svarede med en fejl: ${detail}`, 'api', code);
}

const num = (v: unknown) => {
  const n = typeof v === 'number' ? v : typeof v === 'string' ? Number(v) : NaN;
  return Number.isFinite(n) ? n : 0;
};

type ActionList = { action_type?: string; value?: string | number }[] | undefined;

/** Purchases: one action type, in this order – they overlap and are never added together. */
const PURCHASE_TYPES = ['omni_purchase', 'purchase', 'offsite_conversion.fb_pixel_purchase', 'onsite_web_purchase'];
export function pickAction(list: ActionList, types = PURCHASE_TYPES): number {
  for (const t of types) {
    const hit = (list ?? []).find((a) => a.action_type === t);
    if (hit) return num(hit.value);
  }
  return 0;
}

export function metricsOf(row: Record<string, unknown> | undefined): MetaMetrics {
  const r = row ?? {};
  return {
    spend: num(r.spend),
    impressions: num(r.impressions),
    clicks: num(r.clicks),
    reach: num(r.reach),
    purchases: pickAction(r.actions as ActionList),
    revenue: pickAction(r.action_values as ActionList),
    linkClicks: pickAction(r.actions as ActionList, ['link_click']),
  };
}

export const emptyMetrics = (): MetaMetrics => ({ spend: 0, impressions: 0, clicks: 0, reach: 0, purchases: 0, revenue: 0, linkClicks: 0 });

const INSIGHT_FIELDS = 'spend,impressions,clicks,reach,actions,action_values';
const isoDate = /^\d{4}-\d{2}-\d{2}$/;

export interface Range {
  from: string;
  to: string;
}

export class MetaClient {
  readonly version: string;
  readonly account: string;
  private proof: Promise<string> | null;

  constructor(
    private readonly cfg: MetaConfig,
    private readonly fetchFn: MetaFetch = (i, init) => fetch(i, init),
  ) {
    this.version = /^v\d+\.\d+$/.test(cfg.apiVersion?.trim() ?? '') ? cfg.apiVersion!.trim() : META_DEFAULT_VERSION;
    this.account = accountPath(cfg.adAccountId);
    this.proof = cfg.appSecret ? appSecretProof(cfg.accessToken, cfg.appSecret) : null;
  }

  private async url(path: string, params: Record<string, string> = {}): Promise<string> {
    const u = new URL(`${GRAPH}/${this.version}/${path.replace(/^\/+/, '')}`);
    for (const [k, v] of Object.entries(params)) u.searchParams.set(k, v);
    if (this.proof) u.searchParams.set('appsecret_proof', await this.proof);
    return u.toString();
  }

  private async send<T>(url: string, init: RequestInit = {}): Promise<T> {
    let res: Response;
    try {
      res = await this.fetchFn(url, { ...init, headers: { Authorization: `Bearer ${this.cfg.accessToken}`, Accept: 'application/json', ...init.headers }, signal: AbortSignal.timeout(30_000) });
    } catch {
      throw new MetaError('Meta kunne ikke kontaktes – prøv igen om lidt.', 'api');
    }
    const text = await res.text();
    if (!res.ok) throw metaError(res.status, text);
    return (text ? JSON.parse(text) : {}) as T;
  }

  get<T>(path: string, params: Record<string, string> = {}): Promise<T> {
    return this.url(path, params).then((u) => this.send<T>(u));
  }

  /** A form POST to the Graph API (creating or changing an object). */
  post<T>(path: string, form: URLSearchParams): Promise<T> {
    return this.url(path).then((u) => this.send<T>(u, { method: 'POST', body: form, headers: { 'Content-Type': 'application/x-www-form-urlencoded' } }));
  }

  /** Every page of a list (follows paging.next), at most `maxPages`. */
  async all<T>(path: string, params: Record<string, string>, maxPages = 20): Promise<T[]> {
    const out: T[] = [];
    let next: string | undefined = await this.url(path, { limit: '200', ...params });
    for (let i = 0; next && i < maxPages; i++) {
      const page: { data?: T[]; paging?: { next?: string } } = await this.send(next);
      out.push(...(page.data ?? []));
      next = page.paging?.next;
    }
    return out;
  }

  async readAccount(): Promise<MetaAccount> {
    const a = await this.get<{ id?: string; name?: string; currency?: string; timezone_name?: string; account_status?: number }>(this.account, { fields: 'id,name,currency,timezone_name,account_status' });
    return { id: this.account, name: a.name ?? this.account, currency: a.currency ?? 'DKK', timeZone: a.timezone_name ?? 'Europe/Copenhagen', status: a.account_status ?? 1 };
  }

  private static range(r: Range): string {
    if (!isoDate.test(r.from) || !isoDate.test(r.to) || r.from > r.to) throw new MetaError('Ugyldig periode.', 'invalid');
    return JSON.stringify({ since: r.from, until: r.to });
  }

  /** Metrics per object at one level for the period (one call, all pages). */
  async insights(level: MetaLevel, range: Range, filter?: { field: string; value: string }): Promise<Map<string, MetaMetrics>> {
    const params: Record<string, string> = { level, time_range: MetaClient.range(range), fields: `${level}_id,${INSIGHT_FIELDS}` };
    if (filter) params.filtering = JSON.stringify([{ field: filter.field, operator: 'EQUAL', value: filter.value }]);
    const rows = await this.all<Record<string, unknown>>(`${this.account}/insights`, params);
    return new Map(rows.map((r) => [String(r[`${level}_id`]), metricsOf(r)]));
  }

  /** Campaigns, ad sets or ads (not archived or deleted) with their metrics for the period. */
  async objects(level: MetaLevel, range: Range, parent?: { campaignId?: string; adsetId?: string }): Promise<MetaObject[]> {
    const edge = level === 'campaign' ? 'campaigns' : level === 'adset' ? 'adsets' : 'ads';
    const fields = ['id', 'name', 'status', 'effective_status', ...(level === 'campaign' ? ['objective', 'bid_strategy'] : []), ...(level !== 'ad' ? ['daily_budget', 'lifetime_budget'] : []), ...(level !== 'campaign' ? ['campaign_id'] : []), ...(level === 'ad' ? ['adset_id'] : []), ...(level === 'adset' ? ['bid_strategy'] : [])];
    const base = parent?.adsetId ? `${parent.adsetId}/${edge}` : parent?.campaignId ? `${parent.campaignId}/${edge}` : `${this.account}/${edge}`;
    const [list, account] = await Promise.all([this.all<Record<string, unknown>>(base, { fields: fields.join(',') }), this.currency()]);
    const filter = parent?.adsetId ? { field: 'adset.id', value: parent.adsetId } : parent?.campaignId ? { field: 'campaign.id', value: parent.campaignId } : undefined;
    const metrics = await this.insights(level, range, filter);
    const unit = minorUnits(account);
    const money = (v: unknown) => (v === undefined || v === null || v === '' || v === '0' ? null : num(v) / unit);
    return list.map((o) => ({
      id: String(o.id),
      name: String(o.name ?? o.id),
      level,
      status: String(o.status ?? ''),
      effectiveStatus: String(o.effective_status ?? o.status ?? ''),
      ...(o.objective ? { objective: String(o.objective) } : {}),
      dailyBudget: money(o.daily_budget),
      lifetimeBudget: money(o.lifetime_budget),
      ...(o.bid_strategy ? { bidStrategy: String(o.bid_strategy) } : {}),
      ...(o.campaign_id ? { campaignId: String(o.campaign_id) } : {}),
      ...(o.adset_id ? { adsetId: String(o.adset_id) } : {}),
      metrics: metrics.get(String(o.id)) ?? emptyMetrics(),
    }));
  }

  private currencyCache: Promise<string> | null = null;
  currency(): Promise<string> {
    return (this.currencyCache ??= this.get<{ currency?: string }>(this.account, { fields: 'currency' }).then((a) => a.currency ?? 'DKK'));
  }

  /** Totals per day for the account (or one campaign). */
  async daily(range: Range, campaignId?: string): Promise<{ date: string; metrics: MetaMetrics }[]> {
    const params: Record<string, string> = { level: campaignId ? 'campaign' : 'account', time_range: MetaClient.range(range), time_increment: '1', fields: INSIGHT_FIELDS };
    if (campaignId) params.filtering = JSON.stringify([{ field: 'campaign.id', operator: 'EQUAL', value: campaignId }]);
    const rows = await this.all<Record<string, unknown>>(`${this.account}/insights`, params);
    return rows.map((r) => ({ date: String(r.date_start), metrics: metricsOf(r) })).sort((a, b) => a.date.localeCompare(b.date));
  }

  /** Metrics split by age, gender, placement, device or country. */
  async breakdown(range: Range, by: MetaBreakdown, campaignId?: string): Promise<{ key: string; metrics: MetaMetrics }[]> {
    const breakdowns = BREAKDOWNS[by];
    const params: Record<string, string> = { level: campaignId ? 'campaign' : 'account', time_range: MetaClient.range(range), breakdowns: breakdowns.join(','), fields: INSIGHT_FIELDS };
    if (campaignId) params.filtering = JSON.stringify([{ field: 'campaign.id', operator: 'EQUAL', value: campaignId }]);
    const rows = await this.all<Record<string, unknown>>(`${this.account}/insights`, params);
    return rows.map((r) => ({ key: breakdowns.map((b) => String(r[b] ?? '')).join(' · '), metrics: metricsOf(r) })).sort((a, b) => b.metrics.spend - a.metrics.spend);
  }

  /** One object's settings now (to plan a change and read it back). Refuses ids from another account. */
  async object(id: string, level: MetaLevel): Promise<{ id: string; name: string; level: MetaLevel; status: string; effectiveStatus: string; dailyBudget: number | null; lifetimeBudget: number | null }> {
    if (!/^\d{5,25}$/.test(id)) throw new MetaError(`Ugyldigt Meta-id "${id}".`, 'invalid');
    const fields = ['id', 'name', 'status', 'effective_status', 'account_id', ...(level !== 'ad' ? ['daily_budget', 'lifetime_budget'] : [])];
    const o = await this.get<Record<string, unknown>>(id, { fields: fields.join(',') });
    if (String(o.account_id ?? '') !== this.account.slice(4)) throw new MetaError('Objektet hører ikke til den forbundne annoncekonto.', 'invalid');
    const unit = minorUnits(await this.currency());
    const money = (v: unknown) => (v === undefined || v === null || v === '' || v === '0' ? null : num(v) / unit);
    return { id: String(o.id), name: String(o.name ?? id), level, status: String(o.status ?? ''), effectiveStatus: String(o.effective_status ?? o.status ?? ''), dailyBudget: money(o.daily_budget), lifetimeBudget: money(o.lifetime_budget) };
  }

  /**
   * The only change the app makes: status and/or daily budget on one campaign, ad set or ad of
   * this account. Budget in the account currency (sent in its smallest unit).
   */
  async update(id: string, level: MetaLevel, change: MetaChange): Promise<void> {
    const now = await this.object(id, level);
    const form = new URLSearchParams();
    if (change.status) {
      if (!['ACTIVE', 'PAUSED'].includes(change.status)) throw new MetaError('Status kan kun være ACTIVE eller PAUSED.', 'invalid');
      form.set('status', change.status);
    }
    if (change.dailyBudget !== undefined) {
      if (now.level === 'ad') throw new MetaError('Annoncer har intet budget – budgettet ligger på kampagnen eller annoncesættet.', 'invalid');
      if (now.dailyBudget === null) throw new MetaError(`"${now.name}" har ikke et dagligt budget (budgettet ligger ${now.lifetimeBudget !== null ? 'som samlet budget' : now.level === 'campaign' ? 'på annoncesættene' : 'på kampagnen'}).`, 'invalid');
      if (!(change.dailyBudget > 0)) throw new MetaError('Budgettet skal være større end 0.', 'invalid');
      form.set('daily_budget', String(Math.round(change.dailyBudget * minorUnits(await this.currency()))));
    }
    if (![...form.keys()].length) throw new MetaError('Ingen ændring angivet.', 'invalid');
    const url = await this.url(id);
    await this.send(url, { method: 'POST', body: form, headers: { 'Content-Type': 'application/x-www-form-urlencoded' } });
  }
}

export interface MetaChange {
  status?: 'ACTIVE' | 'PAUSED';
  dailyBudget?: number;
}

export const BREAKDOWNS = {
  age: ['age'],
  gender: ['gender'],
  age_gender: ['age', 'gender'],
  placement: ['publisher_platform', 'platform_position'],
  device: ['device_platform'],
  country: ['country'],
  region: ['region'],
  hour: ['hourly_stats_aggregated_by_advertiser_time_zone'],
} as const;
export type MetaBreakdown = keyof typeof BREAKDOWNS;
export const isMetaBreakdown = (v: string): v is MetaBreakdown => v in BREAKDOWNS;
