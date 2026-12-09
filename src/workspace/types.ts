/**
 * What the app and the Cloudflare Worker (cloudflare/src/workspace.ts) send each other.
 * Keep this file free of app imports: the Worker bundles it on its own.
 */
import type { PlanId } from './plans';

export type Role = 'admin' | 'member';
/** 'pending': signed in, but an admin has to let them in first. */
export type UserStatus = 'active' | 'pending';

export interface WorkspaceUser {
  id: string;
  email: string;
  name: string;
  role: Role;
  status: UserStatus;
  createdAt: number;
  lastSeenAt: number;
}

/** A company using XavierOS – one workspace each (cloudflare/src/directory.ts). */
export interface CompanyInfo {
  id: string;
  name: string;
  plan: PlanId;
  createdAt: number;
  /** People with this e-mail domain join without an invitation (e.g. "inventarland.dk"). */
  domains: string[];
}

export interface Invitation {
  email: string;
  role: Role;
  invitedBy: string;
  at: number;
}

/** Signed in with Microsoft, but not part of a company yet: create one, or ask for an invitation. */
export interface NeedsCompany {
  needsCompany: true;
  email: string;
  name: string;
  /** Short-lived proof of the Microsoft sign-in, used to create the company. */
  ticket: string;
}

export interface BillingPurchase {
  at: number;
  priceUsd: number;
  creditUsd: number;
  /** Who bought it. */
  by: string;
}

/** The company's subscription and shared AI-usage pool this month (cloudflare/src/billing.ts). */
export interface BillingState {
  month: string;
  plan: PlanId;
  /** Billed seats (the plan's minimum, or the number of people). */
  seats: number;
  people: number;
  priceMonthlyUsd: number;
  pricePerSeatUsd: number;
  /** AI use in the pool this month (seats × the plan's included use). */
  includedUsd: number;
  usedUsd: number;
  includedLeftUsd: number;
  /** Bought credits not used yet. */
  creditUsd: number;
  remainingUsd: number;
  pack: { priceUsd: number; creditUsd: number };
  byPerson: { name: string; usedUsd: number }[];
  /** This month's purchases. */
  purchases: BillingPurchase[];
}

export interface SharedKeyInfo {
  /** Last four characters, so people can tell keys apart. */
  hint: string;
  by: string;
  at: number;
}

export type SharedKeyName = 'anthropic' | 'google';

/** A row of the sold-out sheet (cloudflare/src/stocksheet.ts). */
export type StockStatus = 'soldout' | 'removed' | 'instock' | 'unknown';

export interface StockRow {
  /** 1-based row in the sheet. */
  row: number;
  itemId: string;
  title: string;
  status: StockStatus;
  /** The status as written in the sheet. */
  statusText: string;
  /** Column E as ISO date (yyyy-mm-dd), when it is one. */
  date: string | null;
}

/** Per item id (lower case): the status the app last acted on in Microsoft (excluded or re-activated). */
export type StockDone = Record<string, { status: StockStatus; at: number; by: string }>;

/** The connections everyone in the app shares. Never contains the secrets themselves. */
export interface WorkspaceInfo {
  ads: {
    connected: boolean;
    /** The Microsoft user whose sign-in the workspace uses for Microsoft Advertising. */
    accountName: string | null;
    clientId: string | null;
    tenant: string;
    hasDeveloperToken: boolean;
    hasClientSecret: boolean;
    hasRefreshToken: boolean;
    /** Konto-ID and Kunde-ID (like Inventarland), when set. */
    accountId: string | null;
    customerId: string | null;
    /** Ad accounts the user behind the keys had when they were saved. */
    accounts: number | null;
    connectedBy: string | null;
    connectedAt: number | null;
    /** Set when Microsoft stopped accepting the stored sign-in. */
    error: string | null;
  };
  keys: Record<SharedKeyName, SharedKeyInfo | null>;
  /** Inventarland's API (webshop sales and the other ad channels), read with a shared Inventarland user. */
  inventarland: {
    connected: boolean;
    url: string;
    email: string | null;
    connectedBy: string | null;
    connectedAt: number | null;
    error: string | null;
  };
  /** Google Ads for the audit – read only, with a service account (cloudflare/src/googleAds.ts). */
  google: {
    connected: boolean;
    /** How it signs in: OAuth as in Inventarland Dashboard, or a service account. */
    method: 'oauth' | 'service_account' | null;
    /** The service account's e-mail (the private key never leaves Cloudflare). */
    serviceAccount: string | null;
    projectId: string | null;
    customerId: string | null;
    loginCustomerId: string | null;
    accountName: string | null;
    currency: string | null;
    timeZone: string | null;
    connectedBy: string | null;
    connectedAt: number | null;
  };
  /**
   * The team's notes sheet in Google Sheets: a row is added after every confirmed change
   * (cloudflare/src/notesheet.ts – append only). `serviceAccount`: who must be an editor.
   */
  notesheet: {
    connected: boolean;
    name: string | null;
    tab: string | null;
    url: string | null;
    serviceAccount: string | null;
    columns: string[];
    connectedBy: string | null;
    connectedAt: number | null;
    lastWrite: { at: number; rows: number } | null;
    error: string | null;
  };
  /**
   * The sold-out sheet in Google Sheets (cloudflare/src/stocksheet.ts – read only): item id
   * and name in A–C, status in D (Udsolgt / Fjernet / På lager), a date in E. Missing on
   * Workers older than the sheet.
   */
  stocksheet?: {
    connected: boolean;
    name: string | null;
    tab: string | null;
    url: string | null;
    serviceAccount: string | null;
    connectedBy: string | null;
    connectedAt: number | null;
    error: string | null;
  };
  /**
   * The monthly report sheet (cloudflare/src/reportsheet.ts): a tab per month ("November 26")
   * with a row per campaign and the totals, picked up by its Oversigt. The app fetches the
   * month from Microsoft and the Worker writes it. Missing on Workers older than the sheet.
   */
  reportsheet?: {
    connected: boolean;
    name: string | null;
    url: string | null;
    serviceAccount: string | null;
    accountId: string | null;
    accountName: string | null;
    auto: boolean;
    /** The month tabs in the sheet ("2026-11"), as last read. */
    tabs: ReportSheetTab[];
    written: Record<string, ReportSheetWrite>;
    hasOverview: boolean;
    connectedBy: string | null;
    connectedAt: number | null;
    error: string | null;
  };
}

export interface ReportSheetTab {
  month: string;
  title: string;
  sheetId: number;
  hidden?: boolean;
}

/** The app's last write of a month: when, by whom, how many campaigns, and the last day covered. */
export interface ReportSheetWrite {
  at: number;
  by: string;
  rows: number;
  through: string;
  auto?: boolean;
  created?: boolean;
}

/** What writing a month did. */
export interface ReportMonthResult {
  month: string;
  title: string;
  created: boolean;
  rows: number;
  through: string;
  overview: string | null;
  skipped?: boolean;
}

export interface AdsAccess {
  accessToken: string;
  expiresAt: number;
  developerToken: string;
}

export interface SessionResponse {
  session: string;
  user: WorkspaceUser;
}

export interface PublicConfig {
  /** The app registration used for "Log ind med Microsoft". */
  clientId: string | null;
  tenant: string;
  /** Local development only: sign in with just an e-mail address. */
  devLogin: boolean;
}

/** Microsoft Advertising scope (the workspace's shared connection). */
export const ADS_SCOPE = 'https://ads.microsoft.com/msads.manage offline_access';

/** Inventarland's Cloudflare API (inventarland-dashboard, apps/worker). */
export const INVENTARLAND_URL = 'https://inventarland-api.scj-981.workers.dev';

/** Read-only views of Inventarland's API that the workspace passes on. */
export const INVENTARLAND_VIEWS = ['dashboard', 'channels', 'campaigns', 'sales', 'products'] as const;
export type InventarlandView = (typeof INVENTARLAND_VIEWS)[number];
