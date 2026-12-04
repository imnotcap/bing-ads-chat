/**
 * Meta Ads (Facebook and Instagram) through the workspace's Worker (cloudflare/src/metaAds.ts):
 * the token stays on Cloudflare, the app reads and – after approval – changes status and budget.
 * The types mirror the Worker's.
 */
import { api } from '@/workspace/api';

export type MetaLevel = 'campaign' | 'adset' | 'ad';
export type MetaBreakdown = 'age' | 'gender' | 'age_gender' | 'placement' | 'device' | 'country' | 'region' | 'hour';

export interface MetaMetrics {
  spend: number;
  impressions: number;
  clicks: number;
  reach: number;
  purchases: number;
  revenue: number;
  linkClicks: number;
}

export interface MetaAccount {
  id: string;
  name: string;
  currency: string;
  timeZone: string;
  status: number;
}

export interface MetaObject {
  id: string;
  name: string;
  level: MetaLevel;
  status: string;
  effectiveStatus: string;
  objective?: string;
  dailyBudget: number | null;
  lifetimeBudget: number | null;
  bidStrategy?: string;
  campaignId?: string;
  adsetId?: string;
  metrics: MetaMetrics;
}

export interface MetaObjectState {
  id: string;
  name: string;
  level: MetaLevel;
  status: string;
  effectiveStatus: string;
  dailyBudget: number | null;
  lifetimeBudget: number | null;
}

export interface Period {
  from: string;
  to: string;
}

const qs = (p: Record<string, string | undefined | boolean>) =>
  Object.entries(p)
    .filter(([, v]) => v !== undefined && v !== false)
    .map(([k, v]) => `${k}=${encodeURIComponent(v === true ? '1' : String(v))}`)
    .join('&');

export const metaAccount = () => api<{ account: MetaAccount; fetchedAt: number }>('/workspace/meta/account');

export function metaObjects(level: MetaLevel, period: Period, parent: { campaignId?: string; adsetId?: string } = {}, refresh = false) {
  const path = level === 'campaign' ? 'campaigns' : level === 'adset' ? 'adsets' : 'ads';
  return api<{ account: MetaAccount; objects: MetaObject[]; fetchedAt: number }>(`/workspace/meta/${path}?${qs({ ...period, campaign: parent.campaignId, adset: parent.adsetId, refresh })}`);
}

export const metaDaily = (period: Period, campaignId?: string) => api<{ days: { date: string; metrics: MetaMetrics }[]; fetchedAt: number }>(`/workspace/meta/daily?${qs({ ...period, campaign: campaignId })}`);

export const metaBreakdown = (period: Period, by: MetaBreakdown, campaignId?: string) =>
  api<{ rows: { key: string; metrics: MetaMetrics }[]; fetchedAt: number }>(`/workspace/meta/breakdown?${qs({ ...period, by, campaign: campaignId })}`);

export const metaObject = (id: string, level: MetaLevel) => api<{ object: MetaObjectState }>(`/workspace/meta/object?${qs({ id, level })}`);

export const metaUpdate = (id: string, level: MetaLevel, change: { status?: 'ACTIVE' | 'PAUSED'; dailyBudget?: number }) =>
  api<{ object: MetaObjectState }>('/workspace/meta/update', { method: 'POST', body: JSON.stringify({ id, level, ...change }) });

/** ROAS and other derived numbers. */
export function derived(m: MetaMetrics) {
  return {
    roas: m.spend > 0 ? m.revenue / m.spend : null,
    cpa: m.purchases > 0 ? m.spend / m.purchases : null,
    ctr: m.impressions > 0 ? m.clicks / m.impressions : null,
    cpc: m.clicks > 0 ? m.spend / m.clicks : null,
    cpm: m.impressions > 0 ? (m.spend / m.impressions) * 1000 : null,
    frequency: m.reach > 0 ? m.impressions / m.reach : null,
  };
}

export const META_STATUS_DA: Record<string, string> = {
  ACTIVE: 'Aktiv',
  PAUSED: 'Pauset',
  CAMPAIGN_PAUSED: 'Kampagnen er pauset',
  ADSET_PAUSED: 'Annoncesættet er pauset',
  ARCHIVED: 'Arkiveret',
  DELETED: 'Slettet',
  IN_PROCESS: 'Behandles',
  WITH_ISSUES: 'Har problemer',
  PENDING_REVIEW: 'Afventer gennemgang',
  DISAPPROVED: 'Afvist',
  PREAPPROVED: 'Forhåndsgodkendt',
  PENDING_BILLING_INFO: 'Mangler betalingsoplysninger',
};

export const metaStatus = (s: string) => META_STATUS_DA[s] ?? s;

/* -------------------------------------------- snapshot -------------------------------------------- */

export type { MetaSnapshot, MetaFeedSample } from './types';
import type { MetaFeedSample, MetaSnapshot } from './types';

/** The whole account for a period (campaigns, ad sets, ads with creatives, audiences, days) – kept 5 min by the Worker. */
export const metaSnapshot = (period: Period, refresh = false) => api<{ snapshot: MetaSnapshot; fetchedAt: number }>(`/workspace/meta/snapshot?${qs({ ...period, refresh })}`);

export type MetaPreviewFormat = 'MOBILE_FEED_STANDARD' | 'INSTAGRAM_STANDARD' | 'INSTAGRAM_STORY' | 'INSTAGRAM_REELS' | 'FACEBOOK_STORY_MOBILE' | 'FACEBOOK_REELS_MOBILE' | 'DESKTOP_FEED_STANDARD';

/** Meta's own preview of an ad in a placement: an iframe address on facebook.com (null when Meta gave none). */
export const metaPreview = (adId: string, format: MetaPreviewFormat) => api<{ src: string | null }>(`/workspace/meta/preview?${qs({ ad: adId, format })}`);

/** A product set's first 100 products (the feed check) – needs access to the catalog. */
export const metaFeed = (productSetId: string) => api<{ feed: MetaFeedSample }>(`/workspace/meta/feed?${qs({ productset: productSetId })}`);

/* ------------------------------------- per day, products, library, changes ------------------------------------- */

export interface AdsetDay {
  date: string;
  adsetId: string;
  spend: number;
  impressions: number;
  linkClicks: number;
  purchases: number;
  revenue: number;
}
export interface MetaDayDetail {
  date: string;
  ads: { adId: string; name: string; adsetId: string; spend: number; purchases: number; revenue: number; linkClicks: number }[];
  products: { product: string; spend: number; purchases: number; revenue: number }[] | null;
}
export interface MetaProductRow {
  product: string;
  spend: number;
  purchases: number;
  revenue: number;
  linkClicks: number;
  impressions: number;
}
export interface LibraryAd {
  id: string;
  pageName: string;
  pageId: string;
  bodies: string[];
  titles: string[];
  descriptions: string[];
  started?: string;
  snapshotUrl?: string;
  platforms: string[];
  reachEu?: number;
}

export const metaAdsetDays = (period: Period) => api<{ rows: AdsetDay[]; fetchedAt: number }>(`/workspace/meta/adset-days?${qs({ ...period })}`);
export const metaDay = (date: string) => api<{ day: MetaDayDetail; fetchedAt: number }>(`/workspace/meta/day?${qs({ date })}`);
export const metaProducts = (period: Period) => api<{ products: MetaProductRow[]; fetchedAt: number }>(`/workspace/meta/products?${qs({ ...period })}`);
export const metaAdLibrary = (query: { terms?: string; pageIds?: string[]; country?: string }) =>
  api<{ ads: LibraryAd[]; fetchedAt: number }>(`/workspace/meta/adlibrary?${qs({ q: query.terms, pages: query.pageIds?.join(','), country: query.country ?? 'DK' })}`);

export const metaCreateAdVariant = (input: { sourceAdId: string; name: string; body?: string; title?: string; description?: string; status: 'ACTIVE' | 'PAUSED' }) =>
  api<{ adId: string; creativeId: string; object: MetaObjectState }>('/workspace/meta/ad-variant', { method: 'POST', body: JSON.stringify(input) });
export const metaDuplicateAdset = (input: { adsetId: string; audienceId?: string; suffix?: string }) =>
  api<{ adsetId: string; object: MetaObjectState }>('/workspace/meta/duplicate-adset', { method: 'POST', body: JSON.stringify(input) });
