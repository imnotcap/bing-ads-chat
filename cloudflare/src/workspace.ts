/**
 * The department's shared workspace – one Durable Object for the whole app:
 * - Accounts: people sign in with Microsoft (the app sends the ID token, we check it
 *   in auth.ts). The first person becomes admin; people from ALLOWED_DOMAINS get in
 *   at once, everyone else waits until an admin lets them in.
 * - Shared connections: the Microsoft Advertising keys (developer token, app
 *   registration, refresh token – typed in, see microsoftAds.ts) and the AI keys.
 *   Everyone in the app uses – and may change – the same ones. The Advertising
 *   refresh token never leaves Cloudflare: the app asks for a short-lived access
 *   token instead.
 * - Planning boards: every op in order, with a WebSocket ping to all open apps.
 * - Inventarland: read-only views of Inventarland's API (webshop sales, other ad
 *   channels), fetched with a shared Inventarland user whose password stays here.
 * - Budget and limits per branch (src/ai/branchLimits.ts): only the changed fields.
 * - Playbooks ("træning", src/ai/playbooks.ts): each branch's guidelines as the team
 *   changed them – the defaults live in the app, only the changes are stored here.
 * - Data sources (connectors.ts): Google Ads, Meta, LinkedIn, Daisycon, Search
 *   Console, GA4, Ahrefs, Serper, Magento, Klaviyo and the PIM – credentials kept
 *   here, tested against the real API when saved and again every night.
 */
import { DurableObject } from 'cloudflare:workers';
import { applyOp, boardOfOp, canSeeBoard, dataFor, isBoardData, mayApply, memberIdOf, type BoardData, type BoardOp } from '../../src/board/model';
import { INVENTARLAND_URL, INVENTARLAND_VIEWS, type AdsAccess, type CompanyInfo, type Invitation, type Role, type InventarlandView, type SharedKeyName, type StockDone, type WorkspaceInfo, type WorkspaceUser } from '../../src/workspace/types';
import { LIMIT_BRANCH_IDS, cleanLimits, isLimitBranchId, type StoredLimits } from '../../src/ai/branchLimits';
import { BRANCH_IDS, MAX_SECTION_CHARS, SECTION_IDS, cleanSections, defaultPlaybook, isBranchId, type PlaybookSections, type SectionId, type StoredPlaybook } from '../../src/ai/playbooks';
import { ACTIVE_CONNECTOR_IDS, DAISYCON_REDIRECT_URI, connectorDef, isArchivedConnector, isConnectorId, type ConnectorId, type ConnectorSaveResult } from '../../src/workspace/connectors';
import { AuthError, type MicrosoftIdentity } from './auth';
import { AdsKeyError, adsAccountCustomers, adsProbe, adsRefresh, mergeAdsKeys, type AdsKeys } from './microsoftAds';
import { clearCampaigns, initAdsCache, readCampaigns, writeCampaigns } from './adsCache';
import { changeAudit, parseOp, readAudits } from './audit';
import { appendNotes, danishNow, readSheet, type NoteInput, type NoteSheet } from './notesheet';
import { connectStockSheet, readStockRows, type StockRow, type StockSheet } from './stocksheet';
import { readVgMapping, readVgReport, writeVgMonth, type VgMappingRead } from './vgsheet';
import { checkMonthInput, cleanMonthRow, connectReportSheet, recentlyWritten, writeMonth, type MonthRowInput, type ReportSheet } from './reportsheet';
import { DETAIL_PARTS } from '../../src/features/audit/detail';
import {
  GoogleAdsError,
  GoogleAdsReader,
  digits,
  accessTokenFor,
  authIdentity,
  parseServiceAccountKey,
  readAccount as readGoogleAccount,
  readAds as readGoogleAds,
  readCampaigns as readGoogleCampaigns,
  readListingGroups as readGoogleListingGroups,
  readNegatives as readGoogleNegatives,
  readSearchTerms as readGoogleSearchTerms,
  readStructure as readGoogleStructure,
  readGoogleBaseline,
  type GoogleAccount,
  type GoogleAuth,
  type GoogleCampaign,
  type OAuthCredentials,
  type ServiceAccountKey,
} from './googleAds';
import {
  TRAILING_DAYS,
  activeJob,
  clearDaily,
  copenhagen,
  coverageOf,
  enqueue,
  initAdsDaily,
  knownAccounts,
  nextJob,
  officeHours,
  planSync,
  recordError,
  stateOf,
  stepJob,
  validRange,
  viewOf,
} from './adsDaily';
import { addDays, type DateRange } from '../../src/lib/format';
import { clearProducts, initProductCache, readProducts, writeProducts } from './productCache';
import { allPurchases, billingState, buyPack, initBilling, recordUsage } from './billing';
import type { Directory } from './directory';
import { PLANS, includedUsage, isPlanId } from '../../src/workspace/plans';
import { MetaClient, MetaError, isMetaBreakdown } from './metaAds';
import { createAdVariant, duplicateAdset, PREVIEW_FORMATS, readAdLibrary, readAdsetDays, readDay, readFeedSample, readPreview, readProductRows, readSnapshot, type PreviewFormat } from './metaSnapshot';
import { ConnectorError, daisyconAuthorizeUrl, daisyconExchange, emptyState, mergeInput, pkcePair, runTest, toSummary, type ConnState } from './connectors';

export interface Env {
  ASSETS: { fetch: (req: Request) => Promise<Response> };
  WORKSPACE: DurableObjectNamespace<Workspace>;
  DIRECTORY: DurableObjectNamespace<Directory>;
  /** Comma-separated Application (client) IDs whose Microsoft logins are accepted. */
  MS_CLIENT_ID?: string;
  MS_TENANT?: string;
  /** Comma-separated e-mail domains that get in without approval, e.g. "inventarland.dk". */
  ALLOWED_DOMAINS?: string;
  /** "1" only in local development (.dev.vars): sign in with just an e-mail address. */
  DEV_LOGIN?: string;
}

interface Session {
  userId: string;
  expires: number;
}

interface AdsConnection extends AdsKeys {
  accountName: string;
  /** How many ad accounts the user behind the keys had when they were saved. */
  accounts?: number;
  connectedBy: string;
  connectedAt: number;
  error: string | null;
}

type Keys = Partial<Record<SharedKeyName, { value: string; by: string; at: number }>>;

/** A read-only Inventarland user the workspace signs in with; its session is kept here too. */
interface InventarlandConnection {
  url: string;
  email: string;
  password: string;
  token: string | null;
  connectedBy: string;
  connectedAt: number;
  error: string | null;
}

/**
 * Google Ads for the audit – read only (googleAds.ts). Signed in with a service account's
 * key, or – as in Inventarland Dashboard – an OAuth client and a refresh token. The secrets
 * stay here; the app is only told which account and which way.
 */
interface GoogleConnection {
  key?: ServiceAccountKey;
  oauth?: OAuthCredentials;
  customerId: string;
  loginCustomerId: string | null;
  version: string | null;
  account: GoogleAccount;
  connectedBy: string;
  connectedAt: number;
}

/** Google's campaigns for one period, read at most once a day unless someone asks again. */
interface GoogleCampaignsCache {
  fetchedAt: number;
  account: GoogleAccount;
  campaigns: GoogleCampaign[];
}

/** How a stored connection signs in (connections saved before OAuth had only a key). */
function googleAuthOf(conn: GoogleConnection): GoogleAuth | null {
  if (conn.oauth) return { kind: 'oauth', oauth: conn.oauth };
  return conn.key ? { kind: 'service_account', key: conn.key } : null;
}

/** The team's notes sheet: where it is, and – when the audit is signed in with OAuth – the service account's own key. */
interface NoteSheetConnection {
  sheet: NoteSheet;
  key?: ServiceAccountKey;
}

/** The sold-out sheet (read only), and – when it was connected with one – the service account's own key. */
interface StockSheetConnection {
  sheet: StockSheet;
  key?: ServiceAccountKey;
}

/** The monthly report sheet, and – when it was connected with one – the service account's own key. */
interface ReportSheetConnection {
  sheet: ReportSheet;
  key?: ServiceAccountKey;
}

/** Per item id (lower case): the bid the item had in the ad group when it was excluded. */
type OldBids = Record<string, { bid: number; at: number; by: string }>;

/** A row from the app, checked: short texts, a few topics. */
function cleanNote(raw: unknown): NoteInput | null {
  const o = (raw ?? {}) as Record<string, unknown>;
  const text = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
  const comment = text(o.comment, 1000);
  if (!comment) return null;
  const topics = Array.isArray(o.topics) ? o.topics.map((t) => text(t, 60)).filter(Boolean).slice(0, 4) : [];
  return { campaign: text(o.campaign, 300), adGroup: text(o.adGroup, 300), topics, comment };
}

const GOOGLE_FRESH_MS = 24 * 3600_000;
const GOOGLE_REFRESH_MIN_MS = 10 * 60_000;
const GOOGLE_KEEP_MS = 3 * 24 * 3600_000;

interface BoardMeta {
  version: number;
}

const SESSION_DAYS = 90;
const MAX_DATA = 1_500_000; // characters of board JSON
const MAX_BATCH = 200;
const KEEP_OPS = 2000;

export const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
  'Access-Control-Allow-Headers': 'Authorization, Content-Type',
  'Access-Control-Max-Age': '86400',
};

export function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...CORS } });
}

const fail = (error: string, status: number) => json({ error }, status);

function randomToken(bytes: number) {
  const alphabet = 'abcdefghijklmnopqrstuvwxyz234567';
  return Array.from(crypto.getRandomValues(new Uint8Array(bytes)), (b) => alphabet[b & 31]).join('');
}

async function sha256(text: string) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

const pad = (v: number) => `op:${String(v).padStart(12, '0')}`;
const hint = (v: string) => v.slice(-4);


/** A product the team watches live (its Microsoft offer id / shop SKU). */
interface WatchItem {
  id: string;
  title: string;
  addedBy: string;
  addedAt: number;
}

export class Workspace extends DurableObject<Env> {
  private boardMeta: BoardMeta = { version: 0 };
  private boards: BoardData | null = null;
  private adsToken: { value: string; expiresAt: number } | null = null;
  private adsPending: Promise<string> | null = null;
  private invCache = new Map<string, { at: number; body: string }>();
  private googleToken: { value: string; expiresAt: number; who: string } | null = null;
  /** Meta reads, kept 5 minutes (metaRoute). */
  private metaCache = new Map<string, { at: number; body: unknown }>();
  /** The sold-out sheet's rows, read at most every 2 minutes. */
  private stockRows: { at: number; rows: StockRow[] } | null = null;
  private vgMapping: { at: number; read: VgMappingRead } | null = null;
  /** One month write at a time (two apps open at the turn of the month ask at once). */
  private reportQueue: Promise<unknown> = Promise.resolve();

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
    void this.ctx.blockConcurrencyWhile(async () => {
      initAdsCache(this.ctx.storage.sql);
      initProductCache(this.ctx.storage.sql);
      initAdsDaily(this.ctx.storage.sql);
      initBilling(this.ctx.storage.sql);
      this.boardMeta = (await this.ctx.storage.get<BoardMeta>('boards:meta')) ?? { version: 0 };
      this.boards = (await this.ctx.storage.get<BoardData>('boards:data')) ?? null;
    });
  }

  async fetch(req: Request): Promise<Response> {
    const url = new URL(req.url);
    const path = url.pathname.replace(/^\/api/, '');
    try {
      // From the Worker's weekday schedule only (requests from outside always start with /api).
      if (url.pathname === '/internal/check-connections') return json(await this.checkConnections());
      // From the Worker after the register of companies (directory.ts) has approved the person.
      if (url.pathname === '/internal/sign-in') {
        const body = (await req.json()) as { who: MicrosoftIdentity; role: Role | null; companyId: string };
        return this.signIn(body.who, body.role, body.companyId);
      }
      if (url.pathname === '/internal/knows') {
        const { email } = (await req.json()) as { email: string };
        return json({ known: (await this.users()).some((u) => u.email.toLowerCase() === email.toLowerCase()) });
      }
      return await this.route(req, url, path);
    } catch (e) {
      if (e instanceof AuthError) return fail(e.message, e.status);
      if (e instanceof SyntaxError) return fail('Ugyldig forespørgsel.', 400);
      throw e;
    }
  }

  private async route(req: Request, url: URL, path: string): Promise<Response> {
    const method = req.method;

    /* ------------------------------ signing in ------------------------------ */
    // Signing in happens in the Worker (worker.ts → directory.ts → /internal/sign-in).

    // Everything else needs a session (a header, or the WebSocket protocol list).
    const protocols = (req.headers.get('Sec-WebSocket-Protocol') ?? '').split(',').map((p) => p.trim());
    const token = req.headers.get('Authorization')?.replace(/^Bearer\s+/i, '') ?? (protocols[0] === 'bac' ? protocols[1] : undefined);
    const auth = token ? await this.sessionUser(token) : null;
    if (!auth) return fail('Du er ikke logget ind.', 401);
    const { user, hash } = auth;

    if (path === '/me' && method === 'GET') {
      if (Date.now() - user.lastSeenAt > 3600_000) await this.ctx.storage.put(`user:${user.id}`, { ...user, lastSeenAt: Date.now() });
      return json({ user });
    }
    if (path === '/auth/logout' && method === 'POST') {
      await this.ctx.storage.delete(`session:${hash}`);
      return json({ ok: true });
    }
    if (user.status !== 'active') return fail('En administrator skal give dig adgang først.', 403);

    if (path === '/me' && method === 'PATCH') {
      const { name } = (await req.json()) as { name?: string };
      const clean = (name ?? '').trim().replace(/\s+/g, ' ').slice(0, 80);
      if (clean.length < 2) return fail('Skriv dit navn.', 400);
      const next = { ...user, name: clean };
      await this.ctx.storage.put(`user:${user.id}`, next);
      return json({ user: next });
    }

    /* ------------------------------ the company ------------------------------ */
    if (path === '/company' && method === 'GET') return json(await this.company());
    if (path === '/company' && method === 'PATCH') {
      if (user.role !== 'admin') return fail('Kun administratorer kan ændre virksomheden.', 403);
      const body = (await req.json()) as { name?: string; domains?: string[] };
      return this.directory('/update', { name: body.name, domains: body.domains });
    }
    if (path === '/company/plan' && method === 'PUT') {
      if (user.role !== 'admin') return fail('Kun administratorer kan skifte abonnement.', 403);
      const { plan } = (await req.json()) as { plan?: string };
      if (!isPlanId(plan)) return fail('Ukendt abonnement.', 400);
      const people = (await this.users()).filter((u) => u.status === 'active').length;
      if (people > PLANS[plan].maxSeats) return fail(`${PLANS[plan].name} er til ${PLANS[plan].maxSeats} person – fjern medarbejdere først, eller behold Teams.`, 409);
      const res = await this.directory('/update', { plan });
      this.companyCache = null;
      return res;
    }
    if (path === '/team/invites' && (method === 'GET' || method === 'POST' || method === 'DELETE')) {
      if (user.role !== 'admin') return fail('Kun administratorer kan invitere.', 403);
      if (method === 'GET') return this.directory('/invites', {});
      const body = (await req.json()) as { email?: string; role?: Role };
      if (method === 'DELETE') return this.directory('/uninvite', { email: body.email });
      const company = await this.company();
      const people = (await this.users()).filter((u) => u.status === 'active').length;
      const invited = ((await (await this.directory('/invites', {})).json()) as { invites: Invitation[] }).invites.length;
      if (people + invited >= PLANS[company.plan].maxSeats) return fail(`${PLANS[company.plan].name} har plads til ${PLANS[company.plan].maxSeats} – skift til Teams for at invitere flere.`, 409);
      return this.directory('/invite', { email: body.email, role: body.role === 'admin' ? 'admin' : 'member', invitedBy: user.name });
    }

    /* ----------------------- subscription and usage pool ----------------------- */
    if (path.startsWith('/billing')) {
      const company = await this.company();
      const people = (await this.users()).filter((u) => u.status === 'active');
      const state = () => json(billingState(this.ctx.storage.sql, company.plan, people));
      if (path === '/billing' && method === 'GET') return state();
      if (path === '/billing/usage' && method === 'POST') {
        const cost = Number(((await req.json()) as { costUsd?: number }).costUsd);
        if (!Number.isFinite(cost) || cost < 0 || cost > 50) return fail('Ugyldigt forbrug.', 400);
        recordUsage(this.ctx.storage, includedUsage(company.plan, people.length), user.id, cost);
        return state();
      }
      if (path === '/billing/packs' && method === 'POST') {
        if (user.role !== 'admin') return fail('Kun administratorer kan købe ekstra forbrug til virksomheden.', 403);
        buyPack(this.ctx.storage, user.id);
        return state();
      }
      if (path === '/billing/purchases' && method === 'GET') {
        if (user.role !== 'admin') return fail('Kun administratorer kan se købene.', 403);
        const names = new Map((await this.users()).map((u) => [u.id, u.name]));
        return json({ purchases: allPurchases(this.ctx.storage.sql, names) });
      }
    }

    /* --------------------------------- people --------------------------------- */
    if (path === '/users' && method === 'GET') return json({ users: await this.users() });
    const um = path.match(/^\/users\/([a-z0-9]+)$/);
    if (um && (method === 'PATCH' || method === 'DELETE')) {
      if (user.role !== 'admin') return fail('Kun administratorer kan ændre brugere.', 403);
      return this.changeUser(um[1]!, method === 'DELETE' ? null : ((await req.json()) as Partial<Pick<WorkspaceUser, 'role' | 'status'>>));
    }

    /* --------------------------- shared connections --------------------------- */
    if (path === '/workspace' && method === 'GET') return json(await this.info());
    if (path === '/workspace/keys' && method === 'GET') {
      const keys = (await this.ctx.storage.get<Keys>('keys')) ?? {};
      return json({ anthropic: keys.anthropic?.value ?? null, google: keys.google?.value ?? null });
    }
    if (path === '/workspace/keys' && method === 'PUT') {
      const body = (await req.json()) as Partial<Record<SharedKeyName, string | null>>;
      const keys = (await this.ctx.storage.get<Keys>('keys')) ?? {};
      for (const name of ['anthropic', 'google'] as const) {
        if (!(name in body)) continue;
        const v = body[name]?.trim();
        if (v) keys[name] = { value: v.slice(0, 400), by: user.name, at: Date.now() };
        else delete keys[name];
      }
      await this.ctx.storage.put('keys', keys);
      return json(await this.info());
    }
    if (path === '/workspace/ads' && method === 'PUT') {
      // Keys typed in like in Inventarland Dashboard; empty secrets keep the stored ones.
      // Tested before they're saved, so a typo never breaks a working connection.
      const body = (await req.json()) as Partial<Record<keyof AdsKeys, string | null>>;
      const old = await this.ctx.storage.get<AdsConnection>('ads');
      try {
        const keys = mergeAdsKeys(old, body);
        const probe = await adsProbe((input, init) => fetch(input, init), keys);
        const ads: AdsConnection = { ...keys, refreshToken: probe.refreshToken, accountName: probe.name.slice(0, 120), accounts: probe.accounts, connectedBy: user.name, connectedAt: Date.now(), error: null };
        await this.ctx.storage.put('ads', ads);
        this.adsToken = { value: probe.accessToken, expiresAt: Date.now() + probe.expiresIn * 1000 };
        clearCampaigns(this.ctx.storage.sql);
        clearProducts(this.ctx.storage.sql);
        clearDaily(this.ctx.storage.sql);
        await this.ctx.storage.delete('ads:customers');
      } catch (e) {
        if (e instanceof AdsKeyError) return fail(e.message, 400);
        throw e;
      }
      return json(await this.info());
    }
    if (path === '/workspace/ads' && method === 'DELETE') {
      await this.ctx.storage.delete('ads');
      this.adsToken = null;
      clearCampaigns(this.ctx.storage.sql);
      clearProducts(this.ctx.storage.sql);
      clearDaily(this.ctx.storage.sql);
      await this.ctx.storage.delete('ads:customers');
      return json(await this.info());
    }
    // The campaigns of the connected account, cached here (adsCache.ts).
    if (path === '/workspace/ads/campaigns' && (method === 'GET' || method === 'PUT')) {
      const ads = await this.ctx.storage.get<AdsConnection>('ads');
      if (!ads) return fail('Microsoft Advertising er ikke forbundet.', 409);
      if (method === 'GET') {
        const accountId = url.searchParams.get('account') ?? '';
        if (ads.accountId && accountId !== ads.accountId) return fail('Kun den forbundne konto kan hentes.', 403);
        return json(readCampaigns(this.ctx.storage.sql, accountId));
      }
      const body = (await req.json()) as { accountId?: string; fetchedAt?: number; campaigns?: unknown };
      const accountId = String(body.accountId ?? '');
      if (ads.accountId && accountId !== ads.accountId) return fail('Kun den forbundne konto kan gemmes.', 403);
      const error = writeCampaigns(this.ctx.storage, accountId, Number(body.fetchedAt), body.campaigns);
      return error ? fail(error, 400) : json({ ok: true });
    }
    // The product overview of the connected account, cached here (productCache.ts).
    if (path === '/workspace/ads/products' && (method === 'GET' || method === 'PUT')) {
      const ads = await this.ctx.storage.get<AdsConnection>('ads');
      if (!ads) return fail('Microsoft Advertising er ikke forbundet.', 409);
      if (method === 'GET') {
        const accountId = url.searchParams.get('account') ?? '';
        if (ads.accountId && accountId !== ads.accountId) return fail('Kun den forbundne konto kan hentes.', 403);
        return json(readProducts(this.ctx.storage.sql, accountId, url.searchParams.get('period') ?? ''));
      }
      const body = (await req.json()) as { accountId?: string; period?: string; fetchedAt?: number; scanned?: number; products?: unknown };
      const accountId = String(body.accountId ?? '');
      if (ads.accountId && accountId !== ads.accountId) return fail('Kun den forbundne konto kan gemmes.', 403);
      const error = writeProducts(this.ctx.storage, accountId, String(body.period ?? ''), Number(body.fetchedAt), Number(body.scanned), body.products);
      return error ? fail(error, 400) : json({ ok: true });
    }
    // The account's days (adsDaily.ts): always answered from here at once; whatever is
    // missing or out of date is fetched by the Worker in the background. POST = Opdatér.
    if ((path === '/workspace/ads/daily' && method === 'GET') || (path === '/workspace/ads/daily/refresh' && method === 'POST')) {
      const ads = await this.ctx.storage.get<AdsConnection>('ads');
      if (!ads) return fail('Microsoft Advertising er ikke forbundet.', 409);
      const accountId = url.searchParams.get('account') ?? '';
      if (!/^\d+$/.test(accountId)) return fail('Ugyldigt konto-id.', 400);
      if (ads.accountId && accountId !== ads.accountId) return fail('Kun den forbundne konto kan hentes.', 403);
      const range = validRange(url.searchParams.get('from'), url.searchParams.get('to'));
      if (!range) return fail('Ugyldig periode.', 400);
      await this.planDaily(accountId, range, method === 'POST', ads);
      return json(viewOf(this.ctx.storage.sql, accountId, range, Date.now()));
    }
    if (path === '/workspace/ads/token' && method === 'POST') {
      const ads = await this.ctx.storage.get<AdsConnection>('ads');
      if (!ads) return fail('Microsoft Advertising er ikke forbundet. Forbind den under Indstillinger → Forbindelser.', 409);
      const accessToken = await this.adsAccessToken(url.searchParams.has('fresh'));
      const body: AdsAccess = { accessToken, expiresAt: this.adsToken?.expiresAt ?? Date.now() + 600_000, developerToken: ads.developerToken };
      return json(body);
    }

    /* ------------------------- Google Ads (audit, read only) ------------------------- */
    // Connected by an administrator with the service account's JSON key, tested before it
    // is saved. Only ever read (googleAds.ts → readOnlyFetch).
    if (path === '/workspace/google' && method === 'PUT') {
      if (user.role !== 'admin') return fail('Kun administratorer kan forbinde Google Ads.', 403);
      const body = (await req.json()) as {
        method?: 'oauth' | 'service_account';
        key?: string;
        clientId?: string;
        clientSecret?: string;
        refreshToken?: string;
        customerId?: string;
        loginCustomerId?: string | null;
      };
      const old = await this.ctx.storage.get<GoogleConnection>('google');
      const customerId = digits(body.customerId);
      const loginCustomerId = digits(body.loginCustomerId) || null;
      if (customerId.length !== 10) return fail('Google Ads-kundenummeret skal have 10 cifre (fx 123-456-7890).', 400);
      if (loginCustomerId && loginCustomerId.length !== 10) return fail('Administratorkontoens (MCC) ID skal have 10 cifre.', 400);
      try {
        let auth: GoogleAuth;
        if (body.method === 'oauth') {
          // Empty fields keep what is stored (secrets are never sent back to the app).
          const oauth: OAuthCredentials = {
            clientId: body.clientId?.trim() || old?.oauth?.clientId || '',
            clientSecret: body.clientSecret?.trim() || old?.oauth?.clientSecret || '',
            refreshToken: body.refreshToken?.trim() || old?.oauth?.refreshToken || '',
          };
          if (!oauth.clientId || !oauth.clientSecret || !oauth.refreshToken) return fail('Udfyld OAuth client ID, client secret og refresh token.', 400);
          auth = { kind: 'oauth', oauth };
        } else {
          const key = body.key?.trim() ? parseServiceAccountKey(body.key) : old?.key;
          if (!key) return fail('Vælg service-kontoens JSON-nøgle.', 400);
          // Once connected with a service account, only a new key for the very same one is accepted.
          if (old?.key && key.clientEmail !== old.key.clientEmail)
            return fail(`Audit'en er forbundet med ${old.key.clientEmail}. Kun en nøgle til den samme service-konto kan gemmes.`, 400);
          auth = { kind: 'service_account', key };
        }
        this.googleToken = null;
        const reader = this.googleReader({ auth, customerId, loginCustomerId, version: old?.version ?? null });
        const account = await readGoogleAccount(reader, customerId);
        const conn: GoogleConnection = {
          ...(auth.kind === 'oauth' ? { oauth: auth.oauth } : { key: auth.key }),
          customerId,
          loginCustomerId,
          version: reader.version,
          account,
          connectedBy: user.name,
          connectedAt: Date.now(),
        };
        await this.ctx.storage.put('google', conn);
        await this.clearGoogleCache(0);
      } catch (e) {
        if (e instanceof GoogleAdsError) return fail(e.message, 400);
        throw e;
      }
      return json(await this.info());
    }
    if (path === '/workspace/google' && method === 'DELETE') {
      if (user.role !== 'admin') return fail('Kun administratorer kan fjerne Google Ads.', 403);
      await this.ctx.storage.delete('google');
      this.googleToken = null;
      await this.clearGoogleCache(0);
      return json(await this.info());
    }
    /* ------------------- the notes sheet (Google Sheets, append only) ------------------- */
    // Connected by an administrator with a link to the sheet; the service account (gsc-chat)
    // must be an editor of it. Rows are only ever added (notesheet.ts → assertSheetCall).
    if (path === '/workspace/notesheet' && method === 'PUT') {
      if (user.role !== 'admin') return fail('Kun administratorer kan forbinde notatarket.', 403);
      const body = (await req.json()) as { url?: string; key?: string };
      const [google, old] = await Promise.all([this.ctx.storage.get<GoogleConnection>('google'), this.ctx.storage.get<NoteSheetConnection>('notesheet')]);
      try {
        const own = body.key?.trim() ? parseServiceAccountKey(body.key) : old?.key;
        const key = own ?? google?.key;
        if (!key) return fail('Notatarket skrives med service-kontoen gsc-chat. Vælg dens JSON-nøgle (Google Ads er forbundet uden den).', 400);
        const sheet = await readSheet(fetch, key, body.url ?? '', Date.now(), user.name);
        await this.ctx.storage.put('notesheet', { sheet, ...(own ? { key: own } : {}) } satisfies NoteSheetConnection);
      } catch (e) {
        if (e instanceof GoogleAdsError) return fail(e.message, 400);
        throw e;
      }
      return json(await this.info());
    }
    if (path === '/workspace/notesheet' && method === 'DELETE') {
      if (user.role !== 'admin') return fail('Kun administratorer kan fjerne notatarket.', 403);
      await this.ctx.storage.delete('notesheet');
      return json(await this.info());
    }
    /* ------------------- the sold-out sheet (Google Sheets, read only) ------------------- */
    // Columns A–E: item id and name among A–C, D the status (Udsolgt / Fjernet / På lager), E a
    // date. Read with the same service account as the notes sheet (stocksheet.ts → assertStockSheetCall).
    if (path === '/workspace/stocksheet' && method === 'PUT') {
      if (user.role !== 'admin') return fail('Kun administratorer kan forbinde udsolgt-arket.', 403);
      const body = (await req.json()) as { url?: string; key?: string };
      const [google, notes, old] = await Promise.all([
        this.ctx.storage.get<GoogleConnection>('google'),
        this.ctx.storage.get<NoteSheetConnection>('notesheet'),
        this.ctx.storage.get<StockSheetConnection>('stocksheet'),
      ]);
      try {
        const own = body.key?.trim() ? parseServiceAccountKey(body.key) : old?.key;
        const key = own ?? notes?.key ?? google?.key;
        if (!key) return fail('Udsolgt-arket læses med service-kontoen gsc-chat. Vælg dens JSON-nøgle.', 400);
        const sheet = await connectStockSheet(fetch, key, body.url ?? '', Date.now(), user.name);
        await this.ctx.storage.put('stocksheet', { sheet, ...(own ? { key: own } : {}) } satisfies StockSheetConnection);
        this.stockRows = null;
      } catch (e) {
        if (e instanceof GoogleAdsError) return fail(e.message, 400);
        throw e;
      }
      return json(await this.info());
    }
    if (path === '/workspace/stocksheet' && method === 'DELETE') {
      if (user.role !== 'admin') return fail('Kun administratorer kan fjerne udsolgt-arket.', 403);
      await this.ctx.storage.delete(['stocksheet', 'stockdone']);
      this.stockRows = null;
      return json(await this.info());
    }
    if (path === '/workspace/stocksheet/rows' && method === 'GET') {
      const [conn, notes, google] = await Promise.all([
        this.ctx.storage.get<StockSheetConnection>('stocksheet'),
        this.ctx.storage.get<NoteSheetConnection>('notesheet'),
        this.ctx.storage.get<GoogleConnection>('google'),
      ]);
      if (!conn) return fail('Udsolgt-arket er ikke forbundet.', 409);
      const key = conn.key ?? notes?.key ?? google?.key;
      if (!key) return fail('Udsolgt-arket mangler service-kontoens nøgle – forbind det igen under Indstillinger → Forbindelser.', 409);
      const fresh = url.searchParams.get('fresh') === '1';
      try {
        // Read again at most every 2 minutes (every app's dashboard asks).
        if (fresh || !this.stockRows || Date.now() - this.stockRows.at > 120_000) {
          this.stockRows = { at: Date.now(), rows: await readStockRows(fetch, key, conn.sheet, Date.now()) };
          if (conn.sheet.error) await this.ctx.storage.put('stocksheet', { ...conn, sheet: { ...conn.sheet, error: null } });
        }
      } catch (e) {
        if (!(e instanceof GoogleAdsError)) throw e;
        await this.ctx.storage.put('stocksheet', { ...conn, sheet: { ...conn.sheet, error: e.message } });
        return fail(e.message, 502);
      }
      const done = (await this.ctx.storage.get<StockDone>('stockdone')) ?? {};
      return json({ rows: this.stockRows.rows, readAt: this.stockRows.at, done });
    }
    /* ------------- the varegrupper report (Google Sheets, src/sheets/varegrupper.ts) ------------- */
    // "Varegrupper - Inddeling Bing" is read, a month tab is written in "Bing Ads - Varegrupper"
    // after approval in the app – with the same service account as the notes sheet (vgsheet.ts → assertVgCall).
    if (path.startsWith('/workspace/vgsheet/')) {
      const [notes, stock, google] = await Promise.all([
        this.ctx.storage.get<NoteSheetConnection>('notesheet'),
        this.ctx.storage.get<StockSheetConnection>('stocksheet'),
        this.ctx.storage.get<GoogleConnection>('google'),
      ]);
      const key = notes?.key ?? stock?.key ?? google?.key;
      if (!key) return fail('Varegruppe-arkene læses med service-kontoen gsc-chat. Forbind notatarket eller Google Ads med dens JSON-nøgle under Indstillinger → Forbindelser.', 409);
      try {
        if (path === '/workspace/vgsheet/mapping' && method === 'GET') {
          if (url.searchParams.get('fresh') === '1' || !this.vgMapping || Date.now() - this.vgMapping.at > 120_000) this.vgMapping = { at: Date.now(), read: await readVgMapping(fetch, key, Date.now()) };
          return json(this.vgMapping.read);
        }
        if (path === '/workspace/vgsheet/report' && method === 'GET') {
          const month = url.searchParams.get('month') ?? '';
          return json(await readVgReport(fetch, key, Date.now(), /^\d{4}-\d{2}$/.test(month) ? month : undefined));
        }
        if (path === '/workspace/vgsheet/month' && method === 'POST') {
          const body = (await req.json().catch(() => ({}))) as { month?: unknown; campaigns?: unknown; fetchedAt?: unknown };
          const month = typeof body.month === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(body.month) ? body.month : '';
          if (!month) return fail('Ugyldig måned (YYYY-MM).', 400);
          const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
          const campaigns = (Array.isArray(body.campaigns) ? body.campaigns.slice(0, 2000) : [])
            .map((c) => ({
              campaignId: String(c?.campaignId ?? '').replace(/\D/g, '').slice(0, 20),
              campaignName: String(c?.campaignName ?? '').slice(0, 300),
              type: typeof c?.type === 'string' ? c.type.slice(0, 40) : undefined,
              spend: num(c?.spend),
              revenue: num(c?.revenue),
              conversions: num(c?.conversions),
            }))
            .filter((c) => c.campaignId || c.campaignName);
          const now = danishNow(Date.now());
          const result = await writeVgMonth(fetch, key, Date.now(), {
            month,
            campaigns,
            by: user.name,
            today: now.date,
            fetchedAt: typeof body.fetchedAt === 'string' ? body.fetchedAt.slice(0, 40) : `${now.date} ${now.time}`,
          });
          this.vgMapping = null;
          return json(result);
        }
      } catch (e) {
        if (e instanceof GoogleAdsError) return fail(e.message, 502);
        throw e;
      }
      return fail('Ukendt varegruppe-handling.', 404);
    }
    // The app excluded or re-activated these items in Microsoft (after approval): remembered, so
    // the dashboard stops asking until the sheet says something new.
    if (path === '/workspace/stocksheet/done' && method === 'POST') {
      const body = (await req.json().catch(() => ({}))) as { items?: unknown };
      const done: StockDone = (await this.ctx.storage.get<StockDone>('stockdone')) ?? {};
      for (const it of Array.isArray(body.items) ? body.items.slice(0, 2000) : []) {
        const id = typeof it?.id === 'string' ? it.id.trim().slice(0, 100).toLowerCase() : '';
        const status = it?.status;
        if (!id || !['soldout', 'removed', 'instock'].includes(status)) continue;
        done[id] = { status, at: Date.now(), by: user.name };
      }
      // Keep the newest 5.000.
      const entries = Object.entries(done).sort((a, b) => b[1].at - a[1].at).slice(0, 5000);
      await this.ctx.storage.put('stockdone', Object.fromEntries(entries));
      return json({ done: Object.fromEntries(entries) });
    }
    // Old product bids: the bid an item had in an ad group when the app excluded it, so a
    // re-activation can give it the same bid back (src/workspace/oldBids.ts). One stored value
    // per ad group ("oldbids:<account>:<adGroupId>" → item id → bid), so none grows large.
    if (path === '/workspace/oldbids' && (method === 'GET' || method === 'POST')) {
      const body = method === 'POST' ? ((await req.json().catch(() => ({}))) as { account?: unknown; bids?: unknown }) : {};
      const account = String(method === 'GET' ? (url.searchParams.get('account') ?? '') : (body.account ?? '')).trim();
      if (!/^\d{1,20}$/.test(account)) return fail('Ugyldig konto.', 400);
      const prefix = `oldbids:${account}:`;
      if (method === 'POST') {
        const byGroup = new Map<string, { itemId: string; bid: number }[]>();
        for (const b of Array.isArray(body.bids) ? body.bids.slice(0, 5000) : []) {
          const adGroupId = typeof b?.adGroupId === 'string' ? b.adGroupId.trim().slice(0, 30) : '';
          const itemId = typeof b?.itemId === 'string' ? b.itemId.trim().slice(0, 100).toLowerCase() : '';
          const bid = Number(b?.bid);
          if (!/^\d+$/.test(adGroupId) || !itemId || !(bid > 0 && bid < 10_000)) continue;
          byGroup.set(adGroupId, [...(byGroup.get(adGroupId) ?? []), { itemId, bid: Math.round(bid * 100) / 100 }]);
        }
        for (const [adGroupId, list] of byGroup) {
          const k = prefix + adGroupId;
          const stored = (await this.ctx.storage.get<OldBids>(k)) ?? {};
          for (const x of list) stored[x.itemId] = { bid: x.bid, at: Date.now(), by: user.name };
          // The newest 2.000 per ad group.
          await this.ctx.storage.put(k, Object.fromEntries(Object.entries(stored).sort((a, b) => b[1].at - a[1].at).slice(0, 2000)));
        }
        return json({ saved: [...byGroup.values()].reduce((n, l) => n + l.length, 0) });
      }
      const groups = await this.ctx.storage.list<OldBids>({ prefix });
      const bids: Record<string, OldBids> = {};
      for (const [k, v] of groups) bids[k.slice(prefix.length)] = v;
      return json({ bids });
    }
    // Watched products (Produkter → Overvågede): the team's shared list.
    if (path === '/workspace/watch' && method === 'GET') return json({ items: (await this.ctx.storage.get<WatchItem[]>('watch')) ?? [] });
    if (path === '/workspace/watch' && method === 'POST') {
      const body = (await req.json().catch(() => ({}))) as { add?: unknown; remove?: unknown };
      let items = (await this.ctx.storage.get<WatchItem[]>('watch')) ?? [];
      const remove = new Set((Array.isArray(body.remove) ? body.remove : []).filter((x): x is string => typeof x === 'string').map((x) => x.toLowerCase()));
      items = items.filter((i) => !remove.has(i.id.toLowerCase()));
      for (const a of Array.isArray(body.add) ? body.add.slice(0, 100) : []) {
        const id = typeof a?.id === 'string' ? a.id.trim().slice(0, 100) : '';
        if (!id || items.some((i) => i.id.toLowerCase() === id.toLowerCase())) continue;
        items.push({ id, title: typeof a.title === 'string' ? a.title.trim().slice(0, 200) : '', addedBy: user.name, addedAt: Date.now() });
      }
      items = items.slice(-200);
      await this.ctx.storage.put('watch', items);
      return json({ items });
    }
    // An agent run (agents in the apps): the first app to claim a key runs it, the others skip.
    if (path === '/workspace/agents/claim' && method === 'POST') {
      const body = (await req.json().catch(() => ({}))) as { key?: unknown };
      const key = typeof body.key === 'string' ? body.key.trim().slice(0, 200) : '';
      if (!key) return fail('Mangler nøgle.', 400);
      const k = `agentclaim:${key}`;
      const had = await this.ctx.storage.get<{ by: string; at: number }>(k);
      if (had) return json({ claimed: false, by: had.by, at: had.at });
      await this.ctx.storage.put(k, { by: user.name, at: Date.now() });
      return json({ claimed: true });
    }
    /* ------------------- the monthly report sheet (Google Sheets) ------------------- */
    // A tab per month with a row per campaign; the app sends the month's rows from Microsoft
    // and the Worker writes them (reportsheet.ts → assertReportCall). Connected by an administrator.
    if (path === '/workspace/reportsheet' && method === 'PUT') {
      if (user.role !== 'admin') return fail('Kun administratorer kan forbinde rapportarket.', 403);
      const body = (await req.json()) as { url?: string; key?: string; accountId?: string; accountName?: string };
      const [google, notes, stock, old] = await Promise.all([
        this.ctx.storage.get<GoogleConnection>('google'),
        this.ctx.storage.get<NoteSheetConnection>('notesheet'),
        this.ctx.storage.get<StockSheetConnection>('stocksheet'),
        this.ctx.storage.get<ReportSheetConnection>('reportsheet'),
      ]);
      try {
        const own = body.key?.trim() ? parseServiceAccountKey(body.key) : old?.key;
        const key = own ?? notes?.key ?? stock?.key ?? google?.key;
        if (!key) return fail('Rapportarket skrives med service-kontoen gsc-chat. Vælg dens JSON-nøgle.', 400);
        const account = { id: typeof body.accountId === 'string' && body.accountId.trim() ? body.accountId.trim().slice(0, 40) : (old?.sheet.accountId ?? null), name: typeof body.accountName === 'string' ? body.accountName.slice(0, 200) : (old?.sheet.accountName ?? null) };
        const sheet = await connectReportSheet(fetch, key, body.url ?? '', Date.now(), user.name, account, old?.sheet);
        await this.ctx.storage.put('reportsheet', { sheet, ...(own ? { key: own } : {}) } satisfies ReportSheetConnection);
      } catch (e) {
        if (e instanceof GoogleAdsError) return fail(e.message, 400);
        throw e;
      }
      return json(await this.info());
    }
    if (path === '/workspace/reportsheet' && method === 'PATCH') {
      if (user.role !== 'admin') return fail('Kun administratorer kan ændre rapportarket.', 403);
      const conn = await this.ctx.storage.get<ReportSheetConnection>('reportsheet');
      if (!conn) return fail('Rapportarket er ikke forbundet.', 409);
      const body = (await req.json().catch(() => ({}))) as { auto?: unknown; accountId?: unknown; accountName?: unknown };
      const sheet = { ...conn.sheet };
      if (typeof body.auto === 'boolean') sheet.auto = body.auto;
      if (typeof body.accountId === 'string' && body.accountId.trim()) {
        sheet.accountId = body.accountId.trim().slice(0, 40);
        sheet.accountName = typeof body.accountName === 'string' ? body.accountName.slice(0, 200) : null;
      }
      await this.ctx.storage.put('reportsheet', { ...conn, sheet });
      return json(await this.info());
    }
    if (path === '/workspace/reportsheet' && method === 'DELETE') {
      if (user.role !== 'admin') return fail('Kun administratorer kan fjerne rapportarket.', 403);
      await this.ctx.storage.delete('reportsheet');
      return json(await this.info());
    }
    // One month's rows (from the app's campaign report) → its tab and the overview.
    if (path === '/workspace/reportsheet/month' && method === 'POST') {
      const body = (await req.json().catch(() => ({}))) as { month?: unknown; through?: unknown; rows?: unknown; auto?: unknown; accountId?: unknown };
      const run = async (): Promise<Response> => {
        const [conn, notes, stock, google] = await Promise.all([
          this.ctx.storage.get<ReportSheetConnection>('reportsheet'),
          this.ctx.storage.get<NoteSheetConnection>('notesheet'),
          this.ctx.storage.get<StockSheetConnection>('stocksheet'),
          this.ctx.storage.get<GoogleConnection>('google'),
        ]);
        if (!conn) return fail('Rapportarket er ikke forbundet.', 409);
        const key = conn.key ?? notes?.key ?? stock?.key ?? google?.key;
        if (!key) return fail('Rapportarket mangler service-kontoens nøgle – forbind det igen under Rapporter.', 409);
        if (conn.sheet.accountId && typeof body.accountId === 'string' && body.accountId !== conn.sheet.accountId)
          return fail('Rækkerne er fra en anden Microsoft Ads-konto end den, rapportarket er sat op til.', 409);
        const auto = body.auto === true;
        let input: { month: string; through: string };
        try {
          input = checkMonthInput(body, new Date().toISOString().slice(0, 10));
        } catch (e) {
          if (e instanceof GoogleAdsError) return fail(e.message, 400);
          throw e;
        }
        if (auto && (!conn.sheet.auto || recentlyWritten(conn.sheet, input.month, Date.now())))
          return json({ month: input.month, title: '', created: false, rows: 0, through: input.through, overview: null, skipped: true });
        const rows = Array.isArray(body.rows) ? body.rows.slice(0, 2000).map(cleanMonthRow).filter((r): r is MonthRowInput => !!r) : [];
        if (!rows.length) return fail('Ingen kampagner at skrive.', 400);
        try {
          const { sheet, result } = await writeMonth(fetch, key, conn.sheet, { ...input, rows, auto }, auto ? `${user.name} (automatisk)` : user.name, Date.now());
          await this.ctx.storage.put('reportsheet', { ...conn, sheet });
          return json(result);
        } catch (e) {
          if (!(e instanceof GoogleAdsError)) throw e;
          await this.ctx.storage.put('reportsheet', { ...conn, sheet: { ...conn.sheet, error: e.message } });
          return fail(e.message, 502);
        }
      };
      const next = this.reportQueue.then(run, run);
      this.reportQueue = next.catch(() => undefined);
      return next;
    }
    if (path === '/workspace/notesheet/rows' && method === 'POST') {
      const [conn, google] = await Promise.all([this.ctx.storage.get<NoteSheetConnection>('notesheet'), this.ctx.storage.get<GoogleConnection>('google')]);
      if (!conn) return fail('Notatarket er ikke forbundet.', 409);
      const key = conn.key ?? google?.key;
      if (!key) return fail('Notatarket mangler service-kontoens nøgle – forbind det igen under Indstillinger → Forbindelser.', 409);
      const body = (await req.json()) as { notes?: unknown };
      const notes = Array.isArray(body.notes) ? body.notes.slice(0, 30).map(cleanNote).filter((n): n is NoteInput => !!n) : [];
      if (!notes.length) return fail('Ingen rækker at skrive.', 400);
      try {
        const sheet = await appendNotes(fetch, key, conn.sheet, notes, user.name, Date.now());
        await this.ctx.storage.put('notesheet', { ...conn, sheet });
        return json({ written: notes.length });
      } catch (e) {
        if (!(e instanceof GoogleAdsError)) throw e;
        await this.ctx.storage.put('notesheet', { ...conn, sheet: { ...conn.sheet, error: e.message } });
        return fail(e.message, 502);
      }
    }

    /* ------------------------------- Meta Ads ------------------------------- */
    // Read through the workspace's Meta Ads connection (metaAds.ts); the only change allowed is
    // status and daily budget on one campaign, ad set or ad – after the user's approval in the app.
    if (path.startsWith('/workspace/meta/')) return this.metaRoute(req, url, path.slice('/workspace/meta/'.length), user);

    if (path === '/workspace/google/campaigns' && method === 'GET') {
      const conn = await this.ctx.storage.get<GoogleConnection>('google');
      if (!conn) return fail('Google Ads er ikke forbundet til audit.', 409);
      const range = validRange(url.searchParams.get('from'), url.searchParams.get('to'));
      if (!range) return fail('Ugyldig periode.', 400);
      const cacheKey = `gads:campaigns:${conn.customerId}:${range.from}:${range.to}`;
      const cached = await this.ctx.storage.get<GoogleCampaignsCache>(cacheKey);
      const age = cached ? Date.now() - cached.fetchedAt : Infinity;
      const refresh = url.searchParams.get('refresh') === '1';
      if (cached && (age < GOOGLE_REFRESH_MIN_MS || (!refresh && age < GOOGLE_FRESH_MS))) return json(cached);
      try {
        const reader = this.googleReader({ ...conn, auth: googleAuthOf(conn) });
        const campaigns = await readGoogleCampaigns(reader, range.from, range.to);
        const fresh: GoogleCampaignsCache = { fetchedAt: Date.now(), account: conn.account, campaigns };
        if (reader.version !== conn.version) await this.ctx.storage.put('google', { ...conn, version: reader.version });
        await this.clearGoogleCache(GOOGLE_KEEP_MS);
        await this.ctx.storage.put(cacheKey, fresh);
        return json(fresh);
      } catch (e) {
        // Google not answering: the last copy is better than nothing – the app shows its age.
        if (e instanceof GoogleAdsError) return cached ? json({ ...cached, error: e.message }) : fail(e.message, 502);
        throw e;
      }
    }

    // The audit's baseline (baseline.ts): conversion actions, and per campaign networks, devices,
    // hours, impression share, quality, schedule – read once a day per period, like the campaigns.
    if (path === '/workspace/google/baseline' && method === 'GET') {
      const conn = await this.ctx.storage.get<GoogleConnection>('google');
      if (!conn) return fail('Google Ads er ikke forbundet til audit.', 409);
      const range = validRange(url.searchParams.get('from'), url.searchParams.get('to'));
      if (!range) return fail('Ugyldig periode.', 400);
      const cacheKey = `gads:baseline1:${conn.customerId}:${range.from}:${range.to}`;
      const cached = await this.ctx.storage.get<{ fetchedAt: number; data: unknown }>(cacheKey);
      const age = cached ? Date.now() - cached.fetchedAt : Infinity;
      const refresh = url.searchParams.get('refresh') === '1';
      if (cached && (age < GOOGLE_REFRESH_MIN_MS || (!refresh && age < GOOGLE_FRESH_MS))) return json(cached);
      try {
        const reader = this.googleReader({ ...conn, auth: googleAuthOf(conn) });
        const data = await readGoogleBaseline(reader, conn.account, range.from, range.to);
        const fresh = { fetchedAt: Date.now(), data };
        if (reader.version !== conn.version) await this.ctx.storage.put('google', { ...conn, version: reader.version });
        await this.clearGoogleCache(GOOGLE_KEEP_MS);
        if (JSON.stringify(fresh).length < 120_000) await this.ctx.storage.put(cacheKey, fresh);
        return json(fresh);
      } catch (e) {
        if (e instanceof GoogleAdsError) return cached ? json({ ...cached, error: e.message }) : fail(e.message, 502);
        throw e;
      }
    }

    // One Google campaign's insides for the audit (detail.ts), one part at a time – each
    // read at most once a day, like the campaigns.
    if (path === '/workspace/google/campaign' && method === 'GET') {
      const conn = await this.ctx.storage.get<GoogleConnection>('google');
      if (!conn) return fail('Google Ads er ikke forbundet til audit.', 409);
      const id = url.searchParams.get('id') ?? '';
      const part = url.searchParams.get('part') ?? '';
      if (!/^\d{1,20}$/.test(id)) return fail('Ugyldigt kampagne-id.', 400);
      if (!(DETAIL_PARTS as string[]).includes(part)) return fail('Ukendt del.', 400);
      const range = validRange(url.searchParams.get('from'), url.searchParams.get('to'));
      if (!range) return fail('Ugyldig periode.', 400);
      const pmax = url.searchParams.get('pmax') === '1';
      const dated = part === 'structure' || part === 'searchterms';
      const cacheKey = `gads:detail5:${conn.customerId}:${id}:${part}${pmax ? ':pmax' : ''}${dated ? `:${range.from}:${range.to}` : ''}`;
      const cached = await this.ctx.storage.get<{ fetchedAt: number; data: unknown }>(cacheKey);
      const age = cached ? Date.now() - cached.fetchedAt : Infinity;
      const refresh = url.searchParams.get('refresh') === '1';
      if (cached && (age < GOOGLE_REFRESH_MIN_MS || (!refresh && age < GOOGLE_FRESH_MS))) return json(cached);
      try {
        const reader = this.googleReader({ ...conn, auth: googleAuthOf(conn) });
        const data =
          part === 'structure'
            ? await readGoogleStructure(reader, id, range.from, range.to)
            : part === 'negatives'
              ? await readGoogleNegatives(reader, id)
              : part === 'products'
                ? await readGoogleListingGroups(reader, conn.customerId, id, pmax)
                : part === 'searchterms'
                  ? await readGoogleSearchTerms(reader, id, range.from, range.to)
                  : await readGoogleAds(reader, id);
        const fresh = { fetchedAt: Date.now(), data };
        if (reader.version !== conn.version) await this.ctx.storage.put('google', { ...conn, version: reader.version });
        await this.clearGoogleCache(GOOGLE_KEEP_MS);
        // A very large part is answered but not kept (a stored value has a size limit).
        if (JSON.stringify(fresh).length < 100_000) await this.ctx.storage.put(cacheKey, fresh);
        return json(fresh);
      } catch (e) {
        if (e instanceof GoogleAdsError) return cached ? json({ ...cached, error: e.message }) : fail(e.message, 502);
        throw e;
      }
    }

    /* ---------------------------------- audit ---------------------------------- */
    if (path === '/workspace/audit' && method === 'GET') return json({ audits: await readAudits(this.ctx.storage) });
    if (path === '/workspace/audit' && method === 'POST') {
      const op = parseOp(await req.json());
      if (typeof op === 'string') return fail(op, 400);
      return json({ audit: await changeAudit(this.ctx.storage, op, user.name, Date.now()) });
    }

    /* ------------------------------- data sources ------------------------------- */
    if (path === '/connections' && method === 'GET') {
      const rows = await this.ctx.storage.get<ConnState>(ACTIVE_CONNECTOR_IDS.map((id) => `conn:${id}`));
      return json({ connectors: ACTIVE_CONNECTOR_IDS.map((id) => toSummary(id, rows.get(`conn:${id}`))) });
    }
    const cm = path.match(/^\/connections\/([a-z0-9_]+)(\/test|\/login\/start|\/login\/complete)?$/);
    if (cm && isArchivedConnector(cm[1]!)) return fail('Forbindelsen er arkiveret.', 410);
    if (cm && isConnectorId(cm[1]!)) return this.connectionRoute(req, cm[1], cm[2] ?? '', user);

    /* ------------------------- budget and limits per branch ------------------------- */
    if (path === '/limits' && method === 'GET') {
      const rows = await this.ctx.storage.get<StoredLimits>(LIMIT_BRANCH_IDS.map((id) => `limits:${id}`));
      return json({ limits: Object.fromEntries(LIMIT_BRANCH_IDS.map((id) => [id, rows.get(`limits:${id}`) ?? null])) });
    }
    const lm = path.match(/^\/limits\/([a-z0-9_]+)$/);
    if (lm && isLimitBranchId(lm[1]!) && method === 'PUT') {
      // Only the changed fields are sent, and merged here – two people editing different
      // limits at the same time don't overwrite each other.
      const body = (await req.json()) as { values?: unknown };
      const key = `limits:${lm[1]}`;
      const stored = (await this.ctx.storage.get<StoredLimits>(key)) ?? { values: {}, updatedBy: null, updatedAt: null };
      const next: StoredLimits = { values: { ...stored.values, ...cleanLimits(body.values) }, updatedBy: user.name, updatedAt: Date.now() };
      await this.ctx.storage.put(key, next);
      return json({ limits: next });
    }

    /* --------------------------- playbooks ("træning") --------------------------- */
    if (path === '/playbooks' && method === 'GET') {
      const rows = await this.ctx.storage.get<StoredPlaybook>(BRANCH_IDS.map((id) => `playbook:${id}`));
      return json({ playbooks: Object.fromEntries(BRANCH_IDS.map((id) => [id, rows.get(`playbook:${id}`) ?? null])) });
    }
    const pb = path.match(/^\/playbooks\/([a-z0-9_]+)$/);
    if (pb && isBranchId(pb[1]!) && method === 'PUT') {
      // sections: whole sections (null = back to the default); append: one line added to a
      // section (what the chat proposes and the user approves) – appended here, so two
      // people adding at the same time don't overwrite each other.
      const body = (await req.json()) as { sections?: unknown; append?: { section?: string; text?: string } };
      const key = `playbook:${pb[1]}`;
      const stored = (await this.ctx.storage.get<StoredPlaybook>(key)) ?? { sections: {}, updatedBy: null, updatedAt: null };
      const sections: Partial<PlaybookSections> = { ...stored.sections };
      for (const [id, v] of Object.entries(cleanSections(body.sections)) as [SectionId, string | null][]) {
        if (v === null) delete sections[id];
        else sections[id] = v;
      }
      const append = body.append;
      if (append) {
        const id = append.section as SectionId;
        const text = (append.text ?? '').trim().slice(0, 1000);
        if (!SECTION_IDS.includes(id) || !text) return fail('Ugyldig tilføjelse.', 400);
        const current = sections[id] ?? defaultPlaybook(pb[1])[id];
        const line = /^[-*\d]/.test(text) ? text : `- ${text}`;
        sections[id] = `${current.trimEnd()}${current.trim() ? '\n' : ''}${line}`.slice(-MAX_SECTION_CHARS);
      }
      const next: StoredPlaybook = { sections, updatedBy: user.name, updatedAt: Date.now() };
      await this.ctx.storage.put(key, next);
      return json({ playbook: next });
    }

    /* ------------------------------- Inventarland ------------------------------- */
    if (path === '/workspace/inventarland' && method === 'PUT') {
      const body = (await req.json()) as { url?: string; email?: string; password?: string };
      const url = (body.url?.trim() || INVENTARLAND_URL).replace(/\/+$/, '');
      if (!/^https:\/\/[a-z0-9.-]+(:\d+)?$/i.test(url) && !/^http:\/\/localhost(:\d+)?$/.test(url)) return fail('Adressen skal være fx https://inventarland-api….workers.dev', 400);
      const email = body.email?.trim().toLowerCase() ?? '';
      if (!email.includes('@') || !body.password) return fail('Skriv e-mail og adgangskode til Inventarland-brugeren.', 400);
      const conn: InventarlandConnection = { url, email, password: body.password, token: null, connectedBy: user.name, connectedAt: Date.now(), error: null };
      conn.token = await this.inventarlandLogin(conn);
      await this.ctx.storage.put('inventarland', conn);
      this.invCache.clear();
      return json(await this.info());
    }
    if (path === '/workspace/inventarland' && method === 'DELETE') {
      await this.ctx.storage.delete('inventarland');
      this.invCache.clear();
      return json(await this.info());
    }
    const im = path.match(/^\/inventarland\/([a-z]+)$/);
    if (im && method === 'GET') {
      if (!(INVENTARLAND_VIEWS as readonly string[]).includes(im[1]!)) return fail('Ikke fundet.', 404);
      return this.inventarland(im[1] as InventarlandView, url.searchParams);
    }

    /* --------------------------------- boards --------------------------------- */
    if (path.startsWith('/boards/')) return this.boardRoute(req, url, path.slice('/boards/'.length), user);

    return fail('Ikke fundet.', 404);
  }

  /* ------------------------------- accounts ------------------------------- */

  /** The register of companies has approved the person (member, invited or by domain). */
  private async signIn(who: MicrosoftIdentity, role: Role | null, companyId: string): Promise<Response> {
    if (!(await this.ctx.storage.get<string>('companyId'))) await this.ctx.storage.put('companyId', companyId);
    const id = (await sha256(`${who.tid}:${who.oid}`)).slice(0, 24);
    const now = Date.now();
    let user = await this.ctx.storage.get<WorkspaceUser>(`user:${id}`);
    if (user) user = { ...user, email: who.email, lastSeenAt: now, status: 'active' };
    else {
      const first = !(await this.ctx.storage.list({ prefix: 'user:', limit: 1 })).size;
      user = { id, email: who.email, name: who.name, role: first ? 'admin' : (role ?? 'member'), status: 'active', createdAt: now, lastSeenAt: now };
    }
    // The company id leads the token, so the Worker knows which workspace it belongs to.
    const session = `${companyId}.s_${randomToken(40)}`;
    await this.ctx.storage.put({ [`user:${id}`]: user, [`session:${await sha256(session)}`]: { userId: id, expires: now + SESSION_DAYS * 86400_000 } satisfies Session });
    return json({ session, user });
  }

  private async sessionUser(token: string): Promise<{ user: WorkspaceUser; hash: string } | null> {
    const hash = await sha256(token);
    const s = await this.ctx.storage.get<Session>(`session:${hash}`);
    if (!s) return null;
    const user = await this.ctx.storage.get<WorkspaceUser>(`user:${s.userId}`);
    if (!user || s.expires < Date.now()) {
      await this.ctx.storage.delete(`session:${hash}`);
      return null;
    }
    // Sliding expiry: used sessions stay valid.
    if (s.expires - Date.now() < (SESSION_DAYS - 7) * 86400_000) await this.ctx.storage.put(`session:${hash}`, { ...s, expires: Date.now() + SESSION_DAYS * 86400_000 });
    return { user, hash };
  }

  private companyCache: { at: number; value: CompanyInfo } | null = null;

  /** This workspace's company (from the register, kept for a minute). */
  private async company(): Promise<CompanyInfo> {
    if (this.companyCache && Date.now() - this.companyCache.at < 60_000) return this.companyCache.value;
    const res = await this.directory('/company', {});
    if (!res.ok) throw new AuthError('Virksomheden findes ikke.', 404);
    const value = (await res.json()) as CompanyInfo;
    this.companyCache = { at: Date.now(), value };
    return value;
  }

  /** A call to the register of companies about this company. */
  private async directory(path: string, body: Record<string, unknown>): Promise<Response> {
    const companyId = (await this.ctx.storage.get<string>('companyId')) ?? 'main';
    const stub = this.env.DIRECTORY.get(this.env.DIRECTORY.idFromName('directory'));
    const res = await stub.fetch(`https://directory${path}?company=${encodeURIComponent(companyId)}`, { method: 'POST', body: JSON.stringify({ ...body, companyId }) });
    if (path === '/update') this.companyCache = null;
    return new Response(res.body, { status: res.status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...CORS } });
  }

  private async users(): Promise<WorkspaceUser[]> {
    const rows = await this.ctx.storage.list<WorkspaceUser>({ prefix: 'user:' });
    return [...rows.values()].sort((a, b) => a.createdAt - b.createdAt);
  }

  private async changeUser(id: string, patch: Partial<Pick<WorkspaceUser, 'role' | 'status'>> | null): Promise<Response> {
    const target = await this.ctx.storage.get<WorkspaceUser>(`user:${id}`);
    if (!target) return fail('Brugeren findes ikke.', 404);
    const admins = (await this.users()).filter((u) => u.role === 'admin' && u.status === 'active');
    const losesAdmin = target.role === 'admin' && (patch === null || patch.role === 'member' || patch.status === 'pending');
    if (losesAdmin && admins.length <= 1) return fail('Der skal være mindst én administrator.', 409);

    if (patch === null) {
      await this.ctx.storage.delete(`user:${id}`);
      await this.dropSessions(id);
      await this.directory('/removed', { email: target.email });
    } else {
      const next: WorkspaceUser = {
        ...target,
        ...(patch.role === 'admin' || patch.role === 'member' ? { role: patch.role } : {}),
        ...(patch.status === 'active' || patch.status === 'pending' ? { status: patch.status } : {}),
      };
      await this.ctx.storage.put(`user:${id}`, next);
      if (next.status !== 'active') await this.dropSessions(id, true);
    }
    return json({ users: await this.users() });
  }

  /** Signs a person out everywhere (or only closes their live connections). */
  private async dropSessions(userId: string, socketsOnly = false) {
    if (!socketsOnly) {
      const sessions = await this.ctx.storage.list<Session>({ prefix: 'session:' });
      const mine = [...sessions].filter(([, s]) => s.userId === userId).map(([k]) => k);
      if (mine.length) await this.ctx.storage.delete(mine);
    }
    for (const ws of this.ctx.getWebSockets(userId)) {
      try {
        ws.close(4003, 'Ingen adgang');
      } catch {
        /* already closed */
      }
    }
  }

  /* --------------------------- shared connections --------------------------- */

  /** A reader of the Google Ads account; the access token is kept here until shortly before it runs out. */
  private googleReader(conn: { auth: GoogleAuth | null; customerId: string; loginCustomerId: string | null; version: string | null }): GoogleAdsReader {
    const fetchFn = (input: string, init?: RequestInit) => fetch(input, init);
    const auth = conn.auth;
    if (!auth) throw new GoogleAdsError('Google Ads-forbindelsen mangler sine nøgler – forbind den igen.', 'auth');
    const who = authIdentity(auth);
    const token = async () => {
      const t = this.googleToken;
      if (t && t.who === who && t.expiresAt - 300_000 > Date.now()) return t.value;
      const fresh = await accessTokenFor(fetchFn, auth, Date.now());
      this.googleToken = { ...fresh, who };
      return fresh.value;
    };
    return new GoogleAdsReader(fetchFn, token, conn);
  }

  /** Drops stored Google reads older than `keepMs` (0 = all of them). */
  private async clearGoogleCache(keepMs: number) {
    const stored = await this.ctx.storage.list<GoogleCampaignsCache>({ prefix: 'gads:' });
    const old = [...stored].filter(([, v]) => !keepMs || Date.now() - (v?.fetchedAt ?? 0) > keepMs).map(([k]) => k);
    // At most 128 keys per delete.
    for (let i = 0; i < old.length; i += 128) await this.ctx.storage.delete(old.slice(i, i + 128));
  }

  private async info(): Promise<WorkspaceInfo> {
    const [ads, keys, inv, google, notes, stock, report] = await Promise.all([
      this.ctx.storage.get<AdsConnection>('ads'),
      this.ctx.storage.get<Keys>('keys'),
      this.ctx.storage.get<InventarlandConnection>('inventarland'),
      this.ctx.storage.get<GoogleConnection>('google'),
      this.ctx.storage.get<NoteSheetConnection>('notesheet'),
      this.ctx.storage.get<StockSheetConnection>('stocksheet'),
      this.ctx.storage.get<ReportSheetConnection>('reportsheet'),
    ]);
    const keyInfo = (k?: { value: string; by: string; at: number }) => (k ? { hint: hint(k.value), by: k.by, at: k.at } : null);
    return {
      ads: {
        connected: !!ads,
        accountName: ads?.accountName || null,
        clientId: ads?.clientId ?? null,
        tenant: ads?.tenant ?? 'common',
        hasDeveloperToken: !!ads?.developerToken,
        hasClientSecret: !!ads?.clientSecret,
        hasRefreshToken: !!ads?.refreshToken,
        accountId: ads?.accountId ?? null,
        customerId: ads?.customerId ?? null,
        accounts: ads?.accounts ?? null,
        connectedBy: ads?.connectedBy ?? null,
        connectedAt: ads?.connectedAt ?? null,
        error: ads?.error ?? null,
      },
      keys: { anthropic: keyInfo(keys?.anthropic), google: keyInfo(keys?.google) },
      inventarland: {
        connected: !!inv,
        url: inv?.url ?? INVENTARLAND_URL,
        email: inv?.email ?? null,
        connectedBy: inv?.connectedBy ?? null,
        connectedAt: inv?.connectedAt ?? null,
        error: inv?.error ?? null,
      },
      google: google
        ? {
            connected: true,
            method: google.oauth ? ('oauth' as const) : ('service_account' as const),
            serviceAccount: google.key?.clientEmail ?? null,
            projectId: google.key?.projectId ?? null,
            customerId: google.customerId,
            loginCustomerId: google.loginCustomerId,
            accountName: google.account.name,
            currency: google.account.currency,
            timeZone: google.account.timeZone,
            connectedBy: google.connectedBy,
            connectedAt: google.connectedAt,
          }
        : { connected: false, method: null, serviceAccount: null, projectId: null, customerId: null, loginCustomerId: null, accountName: null, currency: null, timeZone: null, connectedBy: null, connectedAt: null },
      notesheet: notes
        ? {
            connected: true,
            name: notes.sheet.name,
            tab: notes.sheet.title,
            url: `https://docs.google.com/spreadsheets/d/${notes.sheet.spreadsheetId}/edit#gid=${notes.sheet.sheetId}`,
            serviceAccount: (notes.key ?? google?.key)?.clientEmail ?? null,
            columns: Object.keys(notes.sheet.columns),
            connectedBy: notes.sheet.connectedBy,
            connectedAt: notes.sheet.connectedAt,
            lastWrite: notes.sheet.lastWrite ?? null,
            error: notes.sheet.error ?? null,
          }
        : { connected: false, name: null, tab: null, url: null, serviceAccount: google?.key?.clientEmail ?? null, columns: [], connectedBy: null, connectedAt: null, lastWrite: null, error: null },
      stocksheet: stock
        ? {
            connected: true,
            name: stock.sheet.name,
            tab: stock.sheet.title,
            url: `https://docs.google.com/spreadsheets/d/${stock.sheet.spreadsheetId}/edit#gid=${stock.sheet.sheetId}`,
            serviceAccount: (stock.key ?? notes?.key ?? google?.key)?.clientEmail ?? null,
            connectedBy: stock.sheet.connectedBy,
            connectedAt: stock.sheet.connectedAt,
            error: stock.sheet.error ?? null,
          }
        : { connected: false, name: null, tab: null, url: null, serviceAccount: (notes?.key ?? google?.key)?.clientEmail ?? null, connectedBy: null, connectedAt: null, error: null },
      reportsheet: report
        ? {
            connected: true,
            name: report.sheet.name,
            url: `https://docs.google.com/spreadsheets/d/${report.sheet.spreadsheetId}/edit`,
            serviceAccount: (report.key ?? notes?.key ?? stock?.key ?? google?.key)?.clientEmail ?? null,
            accountId: report.sheet.accountId,
            accountName: report.sheet.accountName ?? null,
            auto: report.sheet.auto,
            tabs: report.sheet.tabs,
            written: report.sheet.written,
            hasOverview: !!report.sheet.overview,
            connectedBy: report.sheet.connectedBy,
            connectedAt: report.sheet.connectedAt,
            error: report.sheet.error ?? null,
          }
        : {
            connected: false,
            name: null,
            url: null,
            serviceAccount: (notes?.key ?? stock?.key ?? google?.key)?.clientEmail ?? null,
            accountId: null,
            accountName: null,
            auto: false,
            tabs: [],
            written: {},
            hasOverview: false,
            connectedBy: null,
            connectedAt: null,
            error: null,
          },
    };
  }

  /* ------------------------------ the stored days ------------------------------ */

  /** Plans the one report an account needs now, if any (adsDaily.ts → planSync), and wakes the alarm for it. */
  private async planDaily(accountId: string, want: DateRange, manual: boolean, ads: AdsConnection) {
    const sql = this.ctx.storage.sql;
    const now = Date.now();
    const cph = copenhagen(now);
    const state = stateOf(sql, accountId);
    const plan = planSync({
      now,
      today: cph.date,
      office: officeHours(cph),
      want,
      coverage: coverageOf(sql, accountId),
      state,
      active: !!activeJob(sql, accountId, now),
      blocked: !!ads.error,
      manual,
    });
    if (!plan) return;
    let customerId = state?.customerId ?? null;
    if (!customerId) {
      try {
        customerId = await this.adsCustomerOf(accountId, ads);
      } catch (e) {
        recordError(sql, accountId, e instanceof Error ? e.message : 'Kontoen kunne ikke findes hos Microsoft.', now);
        return;
      }
    }
    if (enqueue(this.ctx.storage, { accountId, customerId, ...plan }, now)) await this.wakeDaily(now);
  }

  /** The morning schedule: the last 30 days of every account that has stored days. */
  private async planDailyAll(): Promise<number> {
    const ads = await this.ctx.storage.get<AdsConnection>('ads');
    if (!ads) return 0;
    const today = copenhagen(Date.now()).date;
    let planned = 0;
    for (const { accountId } of knownAccounts(this.ctx.storage.sql)) {
      if (ads.accountId && accountId !== ads.accountId) continue;
      if (!coverageOf(this.ctx.storage.sql, accountId)) continue;
      await this.planDaily(accountId, { from: addDays(today, -TRAILING_DAYS), to: today }, false, ads);
      planned++;
    }
    return planned;
  }

  /**
   * The customer an ad account belongs to (a report has to name both). From the stored
   * Konto-ID/Kunde-ID when they match, else looked up once and kept for a day – and an
   * account that was not there is not looked up again for an hour.
   */
  private async adsCustomerOf(accountId: string, ads: AdsConnection): Promise<string> {
    if (ads.accountId === accountId && ads.customerId) return ads.customerId;
    const cached = await this.ctx.storage.get<{ at: number; map: Record<string, string> }>('ads:customers');
    const age = cached ? Date.now() - cached.at : Infinity;
    const hit = cached?.map[accountId];
    if (hit && age < 24 * 3600_000) return hit;
    if (!hit && age < 3600_000) throw new AuthError(`Konto ${accountId} findes ikke for den forbundne Microsoft-bruger.`, 404);
    const token = await this.adsAccessToken(false);
    let map: Map<string, string>;
    try {
      map = await adsAccountCustomers((input, init) => fetch(input, init), ads, token);
    } catch (e) {
      if (e instanceof AdsKeyError) throw new AuthError(e.message, e.kind === 'auth' ? 409 : 502);
      throw e;
    }
    await this.ctx.storage.put('ads:customers', { at: Date.now(), map: Object.fromEntries(map) });
    const found = map.get(accountId);
    if (!found) throw new AuthError(`Konto ${accountId} findes ikke for den forbundne Microsoft-bruger.`, 404);
    return found;
  }

  private async wakeDaily(at: number) {
    const current = await this.ctx.storage.getAlarm();
    if (current === null || current > at) await this.ctx.storage.setAlarm(at);
  }

  /** One step of the next due report (adsDaily.ts → stepJob), then the alarm for the step after. */
  override async alarm() {
    const sql = this.ctx.storage.sql;
    const job = nextJob(sql);
    if (!job) return;
    if (job.nextAt <= Date.now()) {
      await stepJob(
        this.ctx.storage,
        {
          fetch: (input, init) => fetch(input, init),
          now: () => Date.now(),
          access: async (fresh) => {
            const ads = await this.ctx.storage.get<AdsConnection>('ads');
            if (!ads) throw new AuthError('Microsoft Advertising er ikke forbundet.', 409);
            return { accessToken: await this.adsAccessToken(fresh), developerToken: ads.developerToken };
          },
        },
        job,
      );
    }
    const next = nextJob(sql);
    if (next) await this.ctx.storage.setAlarm(Math.max(next.nextAt, Date.now()));
  }

  /** A Microsoft Advertising access token from the shared sign-in (refreshed here). */
  private adsAccessToken(fresh: boolean): Promise<string> {
    if (!fresh && this.adsToken && this.adsToken.expiresAt > Date.now() + 120_000) return Promise.resolve(this.adsToken.value);
    this.adsPending ??= (async () => {
      try {
        const ads = await this.ctx.storage.get<AdsConnection>('ads');
        if (!ads) throw new AuthError('Microsoft Advertising er ikke forbundet.', 409);
        let token: Awaited<ReturnType<typeof adsRefresh>>;
        try {
          token = await adsRefresh((input, init) => fetch(input, init), ads);
        } catch (e) {
          if (!(e instanceof AdsKeyError)) throw e;
          if (e.kind === 'auth') {
            const error = `${e.message} Ret det under Indstillinger → Forbindelser → Microsoft Advertising.`;
            await this.ctx.storage.put('ads', { ...ads, error });
            throw new AuthError(error, 409);
          }
          throw new AuthError(e.message, 502);
        }
        // Microsoft rotates refresh tokens – keep the newest one.
        const current = await this.ctx.storage.get<AdsConnection>('ads');
        if (current && current.refreshToken === ads.refreshToken) {
          await this.ctx.storage.put('ads', { ...current, refreshToken: token.refreshToken, error: null });
        }
        this.adsToken = { value: token.accessToken, expiresAt: Date.now() + token.expiresIn * 1000 };
        return token.accessToken;
      } finally {
        this.adsPending = null;
      }
    })();
    return this.adsPending;
  }

  /* ------------------------------- Meta Ads ------------------------------- */

  private async metaRoute(req: Request, url: URL, sub: string, user: WorkspaceUser): Promise<Response> {
    const state = await this.ctx.storage.get<ConnState>('conn:meta_ads');
    if (isArchivedConnector('meta_ads')) return fail('Meta Ads er arkiveret.', 410);
    if (!state || state.status === 'not_connected' || !state.secrets.accessToken) return fail('Meta Ads er ikke forbundet – Indstillinger → Forbindelser → Meta Ads.', 409);
    const client = new MetaClient({ accessToken: state.secrets.accessToken, appSecret: state.secrets.appSecret, adAccountId: state.config.adAccountId ?? '', apiVersion: state.config.apiVersion });
    const q = url.searchParams;
    const range = () => {
      const r = validRange(q.get('from'), q.get('to'));
      if (!r) throw new MetaError('Ugyldig periode.', 'invalid');
      return r;
    };
    const id = (name: string) => {
      const v = q.get(name);
      if (v && !/^\d{5,25}$/.test(v)) throw new MetaError(`Ugyldigt ${name}.`, 'invalid');
      return v ?? undefined;
    };
    // Reads are kept 5 minutes (Meta's rate limits) unless the app asks again with refresh=1.
    const cached = async (fn: () => Promise<unknown>) => {
      const key = `${sub}?${[...q].filter(([k]) => k !== 'refresh').sort().map(([k, v]) => `${k}=${v}`).join('&')}`;
      const hit = this.metaCache.get(key);
      if (hit && Date.now() - hit.at < 5 * 60_000 && q.get('refresh') !== '1') return json({ ...(hit.body as object), fetchedAt: hit.at });
      const body = await fn();
      if (this.metaCache.size > 200) this.metaCache.clear();
      this.metaCache.set(key, { at: Date.now(), body });
      return json({ ...(body as object), fetchedAt: Date.now() });
    };
    try {
      if (req.method === 'GET' && sub === 'account') return await cached(async () => ({ account: await client.readAccount() }));
      if (req.method === 'GET' && (sub === 'campaigns' || sub === 'adsets' || sub === 'ads')) {
        const level = sub === 'campaigns' ? 'campaign' : sub === 'adsets' ? 'adset' : 'ad';
        const r = range();
        const parent = { campaignId: id('campaign'), adsetId: id('adset') };
        return await cached(async () => ({ account: await client.readAccount(), objects: await client.objects(level, r, parent) }));
      }
      if (req.method === 'GET' && sub === 'daily') {
        const r = range();
        return await cached(async () => ({ days: await client.daily(r, id('campaign')) }));
      }
      if (req.method === 'GET' && sub === 'breakdown') {
        const by = q.get('by') ?? '';
        if (!isMetaBreakdown(by)) return fail('Ukendt opdeling.', 400);
        const r = range();
        return await cached(async () => ({ rows: await client.breakdown(r, by, id('campaign')) }));
      }
      if (req.method === 'GET' && sub === 'snapshot') {
        const r = range();
        return await cached(async () => ({ snapshot: await readSnapshot(client, r) }));
      }
      if (req.method === 'GET' && sub === 'preview') {
        const format = q.get('format') ?? 'MOBILE_FEED_STANDARD';
        if (!(PREVIEW_FORMATS as readonly string[]).includes(format)) return fail('Ukendt placering.', 400);
        const ad = id('ad');
        if (!ad) return fail('Angiv annoncen.', 400);
        return await cached(async () => ({ src: await readPreview(client, ad, format as PreviewFormat) }));
      }
      if (req.method === 'GET' && sub === 'feed') {
        const set = id('productset');
        if (!set) return fail('Angiv produktsættet.', 400);
        return await cached(async () => ({ feed: await readFeedSample(client, set) }));
      }
      if (req.method === 'GET' && sub === 'adset-days') {
        const r = range();
        return await cached(async () => ({ rows: await readAdsetDays(client, r) }));
      }
      if (req.method === 'GET' && sub === 'day') {
        const date = q.get('date') ?? '';
        return await cached(async () => ({ day: await readDay(client, date) }));
      }
      if (req.method === 'GET' && sub === 'products') {
        const r = range();
        return await cached(async () => ({ products: await readProductRows(client, r) }));
      }
      if (req.method === 'GET' && sub === 'adlibrary') {
        const terms = (q.get('q') ?? '').trim();
        const pages = (q.get('pages') ?? '').split(',').map((x) => x.trim()).filter((x) => /^\d{3,25}$/.test(x));
        const country = /^[A-Z]{2}$/.test(q.get('country') ?? '') ? q.get('country')! : 'DK';
        return await cached(async () => ({ ads: await readAdLibrary(client, { terms, pageIds: pages, country }) }));
      }
      if (req.method === 'POST' && sub === 'ad-variant') {
        const body = (await req.json()) as { sourceAdId?: string; name?: string; body?: string; title?: string; description?: string; status?: string };
        const name = String(body.name ?? '').trim().slice(0, 200);
        if (!name) return fail('Angiv et navn til annoncen.', 400);
        const text = (v: unknown, max: number) => (typeof v === 'string' ? v.slice(0, max) : undefined);
        const res = await createAdVariant(client, { sourceAdId: String(body.sourceAdId ?? ''), name, body: text(body.body, 2200), title: text(body.title, 255), description: text(body.description, 255), status: body.status === 'ACTIVE' ? 'ACTIVE' : 'PAUSED' });
        this.metaCache.clear();
        return json({ ...res, object: await client.object(res.adId, 'ad'), changedBy: user.name });
      }
      if (req.method === 'POST' && sub === 'duplicate-adset') {
        const body = (await req.json()) as { adsetId?: string; audienceId?: string; suffix?: string };
        const res = await duplicateAdset(client, { adsetId: String(body.adsetId ?? ''), audienceId: body.audienceId ? String(body.audienceId) : undefined, suffix: typeof body.suffix === 'string' ? body.suffix.slice(0, 60) : undefined });
        this.metaCache.clear();
        return json({ ...res, object: await client.object(res.adsetId, 'adset'), changedBy: user.name });
      }
      if (req.method === 'GET' && sub === 'object') {
        const level = q.get('level');
        if (level !== 'campaign' && level !== 'adset' && level !== 'ad') return fail('Ukendt niveau.', 400);
        return json({ object: await client.object(id('id') ?? '', level) });
      }
      if (req.method === 'POST' && sub === 'update') {
        const body = (await req.json()) as { id?: string; level?: string; status?: string; dailyBudget?: number };
        const level = body.level;
        if (level !== 'campaign' && level !== 'adset' && level !== 'ad') return fail('Ukendt niveau.', 400);
        if (body.status !== undefined && body.status !== 'ACTIVE' && body.status !== 'PAUSED') return fail('Status kan kun være ACTIVE eller PAUSED.', 400);
        if (body.dailyBudget !== undefined && !(typeof body.dailyBudget === 'number' && body.dailyBudget > 0)) return fail('Ugyldigt budget.', 400);
        await client.update(String(body.id ?? ''), level, { status: body.status as 'ACTIVE' | 'PAUSED' | undefined, dailyBudget: body.dailyBudget });
        this.metaCache.clear();
        // Read back what Meta now has.
        return json({ object: await client.object(String(body.id), level), changedBy: user.name });
      }
      return fail('Ukendt Meta-forespørgsel.', 404);
    } catch (e) {
      if (e instanceof MetaError) return fail(e.message, e.kind === 'invalid' ? 400 : e.kind === 'throttled' ? 429 : 502);
      throw e;
    }
  }

  /* ------------------------------- data sources ------------------------------- */

  private async connectionRoute(req: Request, id: ConnectorId, action: string, user: WorkspaceUser): Promise<Response> {
    const key = `conn:${id}`;
    const def = connectorDef(id);
    const state = (await this.ctx.storage.get<ConnState>(key)) ?? emptyState();
    const reply = async (next: ConnState, ok: boolean, message: string) => {
      await this.ctx.storage.put(key, next);
      const body: ConnectorSaveResult = { connector: toSummary(id, next), ok, message };
      return json(body);
    };
    const test = async (s: ConnState) => {
      const r = await runTest(id, s, (input, init) => fetch(input, init));
      return reply(r.state, r.ok, r.message);
    };

    if (req.method === 'PUT' && !action) {
      const body = (await req.json()) as { config?: Record<string, unknown>; secrets?: Record<string, unknown> };
      let merged: { config: Record<string, string>; secrets: Record<string, string> };
      try {
        merged = mergeInput(def, state, body);
      } catch (e) {
        if (e instanceof ConnectorError) return fail(e.message, 400);
        throw e;
      }
      const next: ConnState = { ...state, ...merged, connectedBy: user.name, connectedAt: state.connectedAt ?? Date.now() };
      // Daisycon: the refresh token comes from the login that follows.
      if (def.oauth && !next.secrets.refreshToken) return reply({ ...next, status: 'needs_login', lastError: null }, false, `Gemt. Klik "Log ind hos ${def.name}" for at afslutte.`);
      return test(next);
    }
    if (req.method === 'POST' && action === '/test') {
      if (state.status === 'not_connected') return fail(`${def.name} er ikke sat op endnu.`, 409);
      return test(state);
    }
    if (req.method === 'DELETE' && !action) {
      await this.ctx.storage.delete([key, `oauth:${id}`]);
      return json({ connector: toSummary(id, undefined), ok: true, message: `${def.name} er afbrudt.` } satisfies ConnectorSaveResult);
    }
    if (req.method === 'POST' && action === '/login/start' && id === 'daisycon') {
      if (!state.secrets.clientId) return fail('Gem først client ID.', 400);
      const { verifier, challenge } = await pkcePair();
      const stateToken = randomToken(24);
      await this.ctx.storage.put(`oauth:${id}`, { verifier, state: stateToken, expires: Date.now() + 10 * 60_000 });
      return json({ url: daisyconAuthorizeUrl(state.secrets.clientId, challenge, stateToken, DAISYCON_REDIRECT_URI) });
    }
    if (req.method === 'POST' && action === '/login/complete' && id === 'daisycon') {
      const { code } = (await req.json()) as { code?: string };
      const pending = await this.ctx.storage.get<{ verifier: string; expires: number }>(`oauth:${id}`);
      await this.ctx.storage.delete(`oauth:${id}`);
      if (!pending || pending.expires < Date.now()) return fail('Login er udløbet eller ikke startet – klik "Log ind hos Daisycon" igen.', 400);
      // Daisycon's page may show the whole redirect URL – take the code from it.
      const raw = (code ?? '').trim();
      const cleaned = raw.includes('code=') ? (new URL(raw, 'https://x').searchParams.get('code') ?? raw) : raw;
      try {
        const refreshToken = await daisyconExchange((input, init) => fetch(input, init), {
          clientId: state.secrets.clientId ?? '',
          clientSecret: state.secrets.clientSecret,
          code: cleaned,
          verifier: pending.verifier,
          redirectUri: DAISYCON_REDIRECT_URI,
        });
        return test({ ...state, secrets: { ...state.secrets, refreshToken }, connectedBy: user.name });
      } catch (e) {
        if (e instanceof ConnectorError) return fail(e.message, 400);
        throw e;
      }
    }
    return fail('Ikke fundet.', 404);
  }

  /** Weekday mornings: tests every saved connection again (keeps refresh tokens alive, shows broken ones). */
  private async checkConnections() {
    const results: Record<string, string> = {};
    // Microsoft Advertising: a refresh keeps the token alive (it lapses after 90 unused days).
    if (await this.ctx.storage.get('ads')) results.microsoft_ads = await this.adsAccessToken(true).then(() => 'ok', (e: unknown) => (e instanceof Error ? e.message : 'fejl'));
    // The day's first sync of the stored days, so the first person in has fresh numbers at once.
    if (results.microsoft_ads === 'ok') results.daily = String(await this.planDailyAll());
    // Archived connectors are not tested: no call goes out for a channel nobody uses.
    for (const id of ACTIVE_CONNECTOR_IDS) {
      const state = await this.ctx.storage.get<ConnState>(`conn:${id}`);
      if (!state || state.status === 'not_connected' || (state.status === 'needs_login' && !state.secrets.refreshToken && connectorDef(id).oauth)) continue;
      if (connectorDef(id).paidTest) continue;
      const r = await runTest(id, state, (input, init) => fetch(input, init));
      await this.ctx.storage.put(`conn:${id}`, r.state);
      results[id] = r.ok ? 'ok' : r.state.status;
    }
    return results;
  }

  /* ------------------------------- Inventarland ------------------------------- */

  /** Signs in to Inventarland's API (POST /api/v1/auth/login) and returns the session token. */
  private async inventarlandLogin(conn: Pick<InventarlandConnection, 'url' | 'email' | 'password'>): Promise<string> {
    let res: Response;
    try {
      res = await fetch(`${conn.url}/api/v1/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: conn.email, password: conn.password, deviceName: 'XavierOS (Cloudflare)' }),
      });
    } catch {
      throw new AuthError('Kunne ikke nå Inventarlands API. Tjek adressen.', 502);
    }
    const body = (await res.json().catch(() => ({}))) as { token?: string; error?: { message?: string } };
    if (!res.ok || !body.token) throw new AuthError(`Inventarland afviste login: ${body.error?.message ?? `HTTP ${res.status}`}`, res.status === 401 || res.status === 429 ? 409 : 502);
    return body.token;
  }

  /** One read-only view from Inventarland (kept 5 minutes – the data is daily totals). */
  private async inventarland(view: InventarlandView, params: URLSearchParams): Promise<Response> {
    const conn = await this.ctx.storage.get<InventarlandConnection>('inventarland');
    if (!conn) return fail('Inventarland er ikke forbundet. Forbind det under Indstillinger → Forbindelser.', 409);
    const query = new URLSearchParams();
    for (const k of ['from', 'to', 'compare', 'granularity', 'provider']) {
      const v = params.get(k);
      if (v) query.set(k, v.slice(0, 40));
    }
    const target = `${conn.url}/api/v1/${view}?${query}`;
    const hit = this.invCache.get(target);
    if (hit && Date.now() - hit.at < 300_000) return new Response(hit.body, { headers: { 'Content-Type': 'application/json', ...CORS } });

    const call = (token: string | null) => fetch(target, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
    let token = conn.token;
    let res = await call(token).catch(() => null);
    if (res?.status === 401) {
      // Sessions there last 30 days (90 at most): sign in again.
      try {
        token = await this.inventarlandLogin(conn);
      } catch (e) {
        const error = e instanceof Error ? e.message : String(e);
        await this.ctx.storage.put('inventarland', { ...conn, token: null, error });
        throw e;
      }
      await this.ctx.storage.put('inventarland', { ...conn, token, error: null });
      res = await call(token).catch(() => null);
    }
    if (!res) return fail('Kunne ikke nå Inventarlands API.', 502);
    const text = await res.text();
    if (!res.ok) {
      let message = `Inventarland svarede ${res.status}.`;
      try {
        message = (JSON.parse(text) as { error?: { message?: string } }).error?.message ?? message;
      } catch {
        /* not JSON */
      }
      return fail(`Inventarland: ${message}`, res.status === 400 ? 400 : 502);
    }
    if (this.invCache.size > 60) this.invCache.clear();
    this.invCache.set(target, { at: Date.now(), body: text });
    return new Response(text, { headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...CORS } });
  }

  /* --------------------------------- boards --------------------------------- */

  private async boardRoute(req: Request, url: URL, action: string, user: WorkspaceUser): Promise<Response> {
    const version = this.boardMeta.version;
    // Everyone gets only the boards they may see (private and selected boards stay with their people).
    const memberId = memberIdOf(user.id);
    const mine = (d: BoardData | null) => (d ? dataFor(d, memberId) : null);
    switch (action) {
      case 'socket': {
        if (req.headers.get('Upgrade') !== 'websocket') return fail('Forventede en WebSocket.', 426);
        const pair = new WebSocketPair();
        this.ctx.acceptWebSocket(pair[1], [user.id]);
        pair[1].send(JSON.stringify({ type: 'hello', version }));
        return new Response(null, { status: 101, webSocket: pair[0], headers: { 'Sec-WebSocket-Protocol': 'bac' } });
      }
      case 'state':
        return json({ version, data: mine(this.boards) });
      case 'seed': {
        // The first app to connect brings its boards (e.g. a team shared with invite codes before).
        if (req.method !== 'POST') return fail('Brug POST.', 405);
        if (this.boards) return json({ version, data: mine(this.boards), seeded: false });
        const text = await req.text();
        if (text.length > MAX_DATA) return fail('Tavlerne er for store.', 413);
        const body = JSON.parse(text || '{}') as { data?: unknown };
        if (!isBoardData(body.data)) return fail('Mangler tavlerne.', 400);
        this.boards = body.data;
        this.boardMeta = { version: version + 1 };
        await this.ctx.storage.put({ 'boards:meta': this.boardMeta, 'boards:data': this.boards });
        this.broadcast();
        return json({ version: this.boardMeta.version, data: mine(this.boards), seeded: true });
      }
      case 'changes': {
        const since = Number(url.searchParams.get('since') ?? 0);
        if (!(since >= 0) || since >= version) return json({ version, ops: [] });
        // Too far behind (or the ops are gone): send everything.
        if (version - since > KEEP_OPS || !this.boards) return json({ version, data: mine(this.boards) });
        const rows = await this.ctx.storage.list<BoardOp>({ start: pad(since + 1), end: pad(version + 1) });
        if (rows.size !== version - since) return json({ version, data: mine(this.boards) });
        const all = [...rows.values()];
        // Who can see a board changed: send what this person sees now instead of the ops.
        if (all.some((o) => o.type === 'setBoardAccess')) return json({ version, data: mine(this.boards) });
        const current = this.boards;
        const visible = all.filter((o) => {
          const boardId = boardOfOp(o, current);
          if (!boardId) return true;
          const board = current.boards.find((b) => b.id === boardId) ?? (o.type === 'createBoard' ? o.board : undefined);
          return board ? canSeeBoard(board, memberId) : o.type === 'deleteBoard';
        });
        return json({ version, ops: visible });
      }
      case 'ops': {
        if (req.method !== 'POST') return fail('Brug POST.', 405);
        if (!this.boards) return fail('Tavlerne er ikke klar endnu.', 409);
        const body = (await req.json().catch(() => null)) as { ops?: BoardOp[] } | null;
        const ops = Array.isArray(body?.ops) ? body.ops.slice(0, MAX_BATCH) : [];
        const accepted: string[] = [];
        const duplicates: string[] = [];
        let data = this.boards;
        let next = version;
        const writes: Record<string, unknown> = {};
        for (const sent of ops) {
          if (!sent || typeof sent.id !== 'string' || typeof sent.type !== 'string' || sent.id.length > 80) continue;
          if (accepted.includes(sent.id) || (await this.ctx.storage.get(`seen:${sent.id}`))) {
            duplicates.push(sent.id);
            continue;
          }
          // Changes are made in the sender's name, and only on boards they may see.
          const op = { ...sent, actor: memberId } as BoardOp;
          if (!mayApply(op, data, memberId)) {
            duplicates.push(op.id);
            continue;
          }
          let applied: BoardData;
          try {
            applied = applyOp(data, op);
          } catch {
            continue;
          }
          next += 1;
          data = applied;
          accepted.push(op.id);
          writes[pad(next)] = op;
          writes[`seen:${op.id}`] = next;
        }
        if (!accepted.length) return json({ version, accepted, duplicates });
        if (JSON.stringify(data).length > MAX_DATA) return fail('Tavlerne er blevet for store. Arkivér eller slet gamle kort.', 413);

        this.boards = data;
        this.boardMeta = { version: next };
        await this.ctx.storage.put({ ...writes, 'boards:meta': this.boardMeta, 'boards:data': data });
        // Forget ops (and their ids) that are older than what we keep.
        const old = next - KEEP_OPS;
        if (old > 0) {
          const stale = await this.ctx.storage.list<BoardOp>({ start: pad(Math.max(1, old - MAX_BATCH)), end: pad(old + 1) });
          if (stale.size) await this.ctx.storage.delete([...stale.keys(), ...[...stale.values()].map((o) => `seen:${o.id}`)]);
        }
        this.broadcast();
        return json({ version: next, accepted, duplicates });
      }
    }
    return fail('Ikke fundet.', 404);
  }

  private broadcast() {
    const msg = JSON.stringify({ type: 'changed', version: this.boardMeta.version });
    for (const ws of this.ctx.getWebSockets()) {
      try {
        ws.send(msg);
      } catch {
        /* closed */
      }
    }
  }

  webSocketMessage(ws: WebSocket, message: string | ArrayBuffer) {
    if (message === 'ping') ws.send('pong');
  }

  webSocketClose(ws: WebSocket, code: number) {
    try {
      ws.close(code === 1005 ? 1000 : code, 'Lukket');
    } catch {
      /* already closed */
    }
  }
}
