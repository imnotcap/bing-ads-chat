/**
 * One read of the Meta ad account for a period (MetaSnapshot, src/meta/types.ts): campaigns, ad
 * sets with targeting and learning phase, ads with their creatives and metrics for the period and
 * the one before, spend by placement, audiences, image sizes and the days. About ten Graph calls;
 * the Worker keeps the result 5 minutes. Parts the token may not read (audiences, image sizes)
 * are left out with a note instead of failing the whole read.
 *
 * Also: Meta's own ad preview (an iframe on facebook.com) and a sample of a product set (feed check).
 */
import type { CreativeFormat, MetaAdMetrics, MetaFeedSample, MetaRanking, MetaSnapshot, SnapAd, SnapAdset, SnapAudience, SnapCampaign, SnapCreative, SnapTargeting } from '../../src/meta/types';
import { MetaClient, MetaError, minorUnits, pickAction, type Range } from './metaAds';

type Json = Record<string, unknown>;
const num = (v: unknown) => {
  const n = typeof v === 'number' ? v : typeof v === 'string' ? Number(v) : NaN;
  return Number.isFinite(n) ? n : 0;
};
const str = (v: unknown) => (typeof v === 'string' ? v : v === undefined || v === null ? '' : String(v));
const arr = <T = Json>(v: unknown): T[] => (Array.isArray(v) ? (v as T[]) : []);
const obj = (v: unknown): Json => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : {});

/** The period just before, of the same length. */
export function previousRange(r: Range): Range {
  const day = 86_400_000;
  const from = Date.parse(`${r.from}T00:00:00Z`);
  const to = Date.parse(`${r.to}T00:00:00Z`);
  const len = Math.round((to - from) / day) + 1;
  const iso = (t: number) => new Date(t).toISOString().slice(0, 10);
  return { from: iso(from - len * day), to: iso(from - day) };
}

const RANKINGS = new Set(['ABOVE_AVERAGE', 'AVERAGE', 'BELOW_AVERAGE_35', 'BELOW_AVERAGE_20', 'BELOW_AVERAGE_10']);
const ranking = (v: unknown): MetaRanking | undefined => (RANKINGS.has(str(v)) ? (str(v) as MetaRanking) : str(v) ? 'UNKNOWN' : undefined);

export function adMetrics(row: Json | undefined): MetaAdMetrics {
  const r = row ?? {};
  const impressions = num(r.impressions);
  const reach = num(r.reach);
  return {
    spend: num(r.spend),
    impressions,
    reach,
    clicks: num(r.clicks),
    linkClicks: num(r.inline_link_clicks) || pickAction(r.actions as never, ['link_click']),
    purchases: pickAction(r.actions as never),
    revenue: pickAction(r.action_values as never),
    frequency: r.frequency !== undefined ? num(r.frequency) : reach > 0 ? impressions / reach : null,
    ...(ranking(r.quality_ranking) ? { qualityRanking: ranking(r.quality_ranking) } : {}),
    ...(ranking(r.engagement_rate_ranking) ? { engagementRanking: ranking(r.engagement_rate_ranking) } : {}),
    ...(ranking(r.conversion_rate_ranking) ? { conversionRanking: ranking(r.conversion_rate_ranking) } : {}),
  };
}

export const emptyAdMetrics = (): MetaAdMetrics => ({ spend: 0, impressions: 0, reach: 0, clicks: 0, linkClicks: 0, purchases: 0, revenue: 0, frequency: null });

export function parseTargeting(t: Json | undefined): SnapTargeting {
  const x = t ?? {};
  const geo = obj(x.geo_locations);
  const refs = (v: unknown) => arr(v).map((a) => ({ id: str(a.id), name: str(a.name) || str(a.id) }));
  const interests = arr(x.flexible_spec).flatMap((f) => [...arr(f.interests), ...arr(f.behaviors)].map((i) => str(i.name))).concat(arr(x.interests).map((i) => str(i.name)));
  const auto = obj(x.targeting_automation);
  return {
    ...(x.age_min !== undefined ? { ageMin: num(x.age_min) } : {}),
    ...(x.age_max !== undefined ? { ageMax: num(x.age_max) } : {}),
    ...(arr(x.genders).length ? { genders: arr<number>(x.genders).map(num) } : {}),
    ...(arr(geo.countries).length ? { countries: arr<string>(geo.countries).map(str) } : {}),
    ...(arr(geo.regions).length ? { regions: arr(geo.regions).map((r) => str(r.name) || str(r.key)) } : {}),
    ...(arr(geo.cities).length ? { cities: arr(geo.cities).map((r) => str(r.name) || str(r.key)) } : {}),
    customAudiences: refs(x.custom_audiences),
    excludedAudiences: refs(x.excluded_custom_audiences),
    interests: interests.filter(Boolean),
    ...(arr(x.publisher_platforms).length ? { publisherPlatforms: arr<string>(x.publisher_platforms).map(str) } : {}),
    ...([...arr(x.facebook_positions), ...arr(x.instagram_positions)].length ? { positions: [...arr<string>(x.facebook_positions).map((p) => `facebook ${str(p)}`), ...arr<string>(x.instagram_positions).map((p) => `instagram ${str(p)}`)] } : {}),
    advantageAudience: num(auto.advantage_audience) === 1,
  };
}

/** A creative's essentials: texts, CTA, link, images and its format. */
export function parseCreative(c: Json): SnapCreative {
  const spec = obj(c.object_story_spec);
  const link = obj(spec.link_data);
  const video = obj(spec.video_data);
  const template = obj(spec.template_data);
  const feed = obj(c.asset_feed_spec);
  const children = arr(link.child_attachments);
  const feedImages = arr(feed.images);
  const firstText = (v: unknown) => str(arr(v)[0]?.text) || undefined;
  const format: CreativeFormat = c.product_set_id || Object.keys(template).length || str(c.object_type) === 'DYNAMIC'
    ? 'catalog'
    : children.length > 1
      ? 'carousel'
      : Object.keys(feed).length
        ? 'flexible'
        : c.video_id || Object.keys(video).length || str(c.object_type) === 'VIDEO'
          ? 'video'
          : c.image_url || link.picture || link.image_hash || c.image_hash
            ? 'image'
            : 'other';
  const hashes = [str(c.image_hash), str(link.image_hash), ...children.map((ch) => str(ch.image_hash)), ...feedImages.map((i) => str(i.hash))].filter(Boolean);
  const cta = str(c.call_to_action_type) || str(obj(link.call_to_action).type) || str(obj(video.call_to_action).type) || str(arr(feed.call_to_action_types)[0]) || undefined;
  const linkUrl =
    str(c.link_url) || str(link.link) || str(obj(obj(video.call_to_action).value).link) || str(obj(template).link) || str(arr(feed.link_urls)[0]?.website_url) || undefined;
  return {
    id: str(c.id),
    format,
    body: str(c.body) || str(link.message) || str(video.message) || str(template.message) || firstText(feed.bodies),
    title: str(c.title) || str(link.name) || str(video.title) || str(template.name) || firstText(feed.titles),
    description: str(link.description) || str(template.description) || firstText(feed.descriptions),
    cta,
    link: linkUrl,
    imageUrl: str(c.image_url) || str(link.picture) || str(video.image_url) || undefined,
    thumbnailUrl: str(c.thumbnail_url) || undefined,
    cards: children.map((ch) => ({ title: str(ch.name) || undefined, imageUrl: str(ch.picture) || undefined, link: str(ch.link) || undefined })),
    ...(c.product_set_id ? { productSetId: str(c.product_set_id) } : {}),
    imageHashes: [...new Set(hashes)],
    placementRules: arr(feed.asset_customization_rules).length,
    aspects: [],
  };
}

const CAMPAIGN_FIELDS = 'id,name,status,effective_status,objective,daily_budget,lifetime_budget,bid_strategy,smart_promotion_type';
const ADSET_FIELDS = 'id,name,campaign_id,status,effective_status,daily_budget,lifetime_budget,optimization_goal,billing_event,bid_strategy,destination_type,targeting,learning_stage_info';
const AD_FIELDS = 'id,name,adset_id,campaign_id,status,effective_status,created_time,creative{id}';
const CREATIVE_FIELDS = 'id,title,body,image_url,thumbnail_url,image_hash,object_type,call_to_action_type,link_url,object_story_spec,asset_feed_spec,product_set_id,video_id';
const AD_INSIGHTS = 'ad_id,spend,impressions,reach,frequency,clicks,inline_link_clicks,actions,action_values,quality_ranking,engagement_rate_ranking,conversion_rate_ranking';
const MAX_ADS = 300;

export async function readSnapshot(client: MetaClient, range: Range): Promise<MetaSnapshot> {
  const notes: string[] = [];
  const timeRange = (r: Range) => JSON.stringify({ since: r.from, until: r.to });
  const previous = previousRange(range);
  const account = await client.readAccount();
  const unit = minorUnits(account.currency);
  const money = (v: unknown) => (v === undefined || v === null || v === '' || v === '0' ? null : num(v) / unit);

  const [campaignRows, adsetRows, adRows] = await Promise.all([
    client.all<Json>(`${client.account}/campaigns`, { fields: CAMPAIGN_FIELDS }),
    client.all<Json>(`${client.account}/adsets`, { fields: ADSET_FIELDS }),
    client.all<Json>(`${client.account}/ads`, { fields: AD_FIELDS }, 10),
  ]);

  const campaigns: SnapCampaign[] = campaignRows.map((c) => ({
    id: str(c.id),
    name: str(c.name),
    status: str(c.status),
    effectiveStatus: str(c.effective_status || c.status),
    ...(c.objective ? { objective: str(c.objective) } : {}),
    dailyBudget: money(c.daily_budget),
    lifetimeBudget: money(c.lifetime_budget),
    ...(c.bid_strategy ? { bidStrategy: str(c.bid_strategy) } : {}),
    ...(c.smart_promotion_type ? { smartPromotionType: str(c.smart_promotion_type) } : {}),
  }));
  const adsets: SnapAdset[] = adsetRows.map((a) => {
    const learning = obj(a.learning_stage_info);
    return {
      id: str(a.id),
      name: str(a.name),
      campaignId: str(a.campaign_id),
      status: str(a.status),
      effectiveStatus: str(a.effective_status || a.status),
      dailyBudget: money(a.daily_budget),
      lifetimeBudget: money(a.lifetime_budget),
      ...(a.optimization_goal ? { optimizationGoal: str(a.optimization_goal) } : {}),
      ...(a.billing_event ? { billingEvent: str(a.billing_event) } : {}),
      ...(a.bid_strategy ? { bidStrategy: str(a.bid_strategy) } : {}),
      ...(a.destination_type ? { destinationType: str(a.destination_type) } : {}),
      ...(learning.status ? { learningStatus: str(learning.status) } : {}),
      ...(learning.conversions !== undefined ? { learningConversions: num(learning.conversions) } : {}),
      ...(learning.last_sig_edit_ts ? { lastSignificantEdit: new Date(num(learning.last_sig_edit_ts) * 1000).toISOString() } : {}),
      targeting: parseTargeting(obj(a.targeting)),
    };
  });

  // Ads: the active and paused ones first, at most MAX_ADS.
  const ads0 = [...adRows].sort((x, y) => Number(str(y.effective_status) === 'ACTIVE') - Number(str(x.effective_status) === 'ACTIVE')).slice(0, MAX_ADS);
  if (adRows.length > MAX_ADS) notes.push(`Kontoen har ${adRows.length} annoncer – de ${MAX_ADS} første (aktive først) er læst.`);

  // Creatives, 50 ids per call, with a usable thumbnail size.
  const creativeIds = [...new Set(ads0.map((a) => str(obj(a.creative).id)).filter(Boolean))];
  const creatives = new Map<string, SnapCreative>();
  for (let i = 0; i < creativeIds.length; i += 50) {
    const part = creativeIds.slice(i, i + 50);
    const res = await client.get<Record<string, Json>>('', { ids: part.join(','), fields: CREATIVE_FIELDS, thumbnail_width: '600', thumbnail_height: '600' }).catch((e: unknown) => {
      notes.push(`Nogle creatives kunne ikke læses (${e instanceof Error ? e.message : String(e)}).`);
      return {} as Record<string, Json>;
    });
    for (const c of Object.values(res)) creatives.set(str(c.id), parseCreative(c));
  }

  // Image sizes (for the 9:16 check).
  const hashes = [...new Set([...creatives.values()].flatMap((c) => c.imageHashes))];
  const sizes = new Map<string, number>();
  for (let i = 0; i < hashes.length; i += 50) {
    try {
      const rows = await client.all<Json>(`${client.account}/adimages`, { hashes: JSON.stringify(hashes.slice(i, i + 50)), fields: 'hash,width,height' }, 2);
      for (const r of rows) if (num(r.width) && num(r.height)) sizes.set(str(r.hash), num(r.width) / num(r.height));
    } catch {
      notes.push('Billedstørrelser kunne ikke læses – 9:16-tjekket bruger kun placeringsregler.');
      break;
    }
  }
  for (const c of creatives.values()) {
    c.aspects = c.imageHashes.map((h) => sizes.get(h)).filter((v): v is number => v !== undefined);
    if (c.aspects.length) c.aspect = c.aspects[0];
  }

  // Metrics per ad, this period and the one before, and spend per placement.
  const insights = (r: Range, extra: Record<string, string> = {}) => client.all<Json>(`${client.account}/insights`, { level: 'ad', time_range: timeRange(r), fields: AD_INSIGHTS, ...extra });
  const [nowRows, beforeRows, placementRows, dayRows] = await Promise.all([
    insights(range),
    insights(previous, { fields: 'ad_id,spend,impressions,reach,frequency,clicks,inline_link_clicks,actions,action_values' }),
    client.all<Json>(`${client.account}/insights`, { level: 'ad', time_range: timeRange(range), breakdowns: 'publisher_platform,platform_position', fields: 'ad_id,spend,impressions' }).catch(() => {
      notes.push('Forbrug pr. placering kunne ikke læses.');
      return [] as Json[];
    }),
    client.all<Json>(`${client.account}/insights`, { level: 'account', time_range: timeRange(range), time_increment: '1', fields: 'spend,impressions,clicks,actions,action_values' }),
  ]);
  const byAd = (rows: Json[]) => new Map(rows.map((r) => [str(r.ad_id), r]));
  const nowBy = byAd(nowRows);
  const beforeBy = byAd(beforeRows);
  const placementsBy = new Map<string, { key: string; spend: number; impressions: number }[]>();
  for (const r of placementRows) {
    const list = placementsBy.get(str(r.ad_id)) ?? [];
    list.push({ key: `${str(r.publisher_platform)} · ${str(r.platform_position)}`, spend: num(r.spend), impressions: num(r.impressions) });
    placementsBy.set(str(r.ad_id), list);
  }

  const ads: SnapAd[] = ads0.map((a) => ({
    id: str(a.id),
    name: str(a.name),
    adsetId: str(a.adset_id),
    campaignId: str(a.campaign_id),
    status: str(a.status),
    effectiveStatus: str(a.effective_status || a.status),
    ...(a.created_time ? { createdTime: str(a.created_time) } : {}),
    creative: creatives.get(str(obj(a.creative).id)) ?? null,
    now: nowBy.has(str(a.id)) ? adMetrics(nowBy.get(str(a.id))) : emptyAdMetrics(),
    before: beforeBy.has(str(a.id)) ? adMetrics(beforeBy.get(str(a.id))) : emptyAdMetrics(),
    placements: (placementsBy.get(str(a.id)) ?? []).sort((x, y) => y.spend - x.spend),
  }));

  // Audiences: needs access the token may not have.
  let audiences: SnapAudience[] | null = null;
  try {
    const rows = await client.all<Json>(`${client.account}/customaudiences`, { fields: 'id,name,subtype,approximate_count_lower_bound,approximate_count_upper_bound,retention_days,lookalike_spec' }, 5);
    audiences = rows.map((r) => {
      const spec = obj(r.lookalike_spec);
      return {
        id: str(r.id),
        name: str(r.name),
        subtype: str(r.subtype),
        ...(r.approximate_count_lower_bound !== undefined ? { sizeLower: num(r.approximate_count_lower_bound) } : {}),
        ...(r.approximate_count_upper_bound !== undefined ? { sizeUpper: num(r.approximate_count_upper_bound) } : {}),
        ...(r.retention_days !== undefined ? { retentionDays: num(r.retention_days) } : {}),
        ...(spec.ratio !== undefined ? { lookalikeRatio: num(spec.ratio) } : {}),
        ...(spec.country ? { lookalikeCountry: str(spec.country) } : {}),
      };
    });
  } catch (e) {
    notes.push(`Målgrupperne kunne ikke læses${e instanceof MetaError && e.kind === 'auth' ? ' – tokenet mangler adgang (ads_management)' : ''}.`);
  }

  const days = dayRows
    .map((r) => ({ date: str(r.date_start), spend: num(r.spend), purchases: pickAction(r.actions as never), revenue: pickAction(r.action_values as never), clicks: num(r.clicks), impressions: num(r.impressions) }))
    .sort((a, b) => a.date.localeCompare(b.date));

  return { account: { id: account.id, name: account.name, currency: account.currency, timeZone: account.timeZone }, range, previous, campaigns, adsets, ads, audiences, days, notes, fetchedAt: Date.now() };
}

export const PREVIEW_FORMATS = ['MOBILE_FEED_STANDARD', 'INSTAGRAM_STANDARD', 'INSTAGRAM_STORY', 'INSTAGRAM_REELS', 'FACEBOOK_STORY_MOBILE', 'FACEBOOK_REELS_MOBILE', 'DESKTOP_FEED_STANDARD'] as const;
export type PreviewFormat = (typeof PREVIEW_FORMATS)[number];

/** The iframe address of Meta's own preview of an ad in a placement – only a facebook.com address is returned. */
export function previewSrc(body: string): string | null {
  const m = /src="([^"]+)"/.exec(body);
  if (!m) return null;
  const src = m[1]!.replace(/&amp;/g, '&');
  try {
    const u = new URL(src);
    return u.protocol === 'https:' && /(^|\.)facebook\.com$/.test(u.hostname) ? u.toString() : null;
  } catch {
    return null;
  }
}

export async function readPreview(client: MetaClient, adId: string, format: PreviewFormat): Promise<string | null> {
  if (!/^\d{5,25}$/.test(adId)) throw new MetaError('Ugyldigt annonce-id.', 'invalid');
  const res = await client.get<{ data?: { body?: string }[] }>(`${adId}/previews`, { ad_format: format });
  return previewSrc(str(res.data?.[0]?.body));
}

/** A product set's name and size, and its first 100 products (needs access to the catalog). */
export async function readFeedSample(client: MetaClient, productSetId: string): Promise<MetaFeedSample> {
  if (!/^\d{5,25}$/.test(productSetId)) throw new MetaError('Ugyldigt produktsæt-id.', 'invalid');
  const set = await client.get<Json>(productSetId, { fields: 'id,name,product_count,product_catalog{name}' });
  const rows = await client.all<Json>(`${productSetId}/products`, { fields: 'id,retailer_id,name,price,sale_price,brand,url,image_url,availability,custom_label_0', limit: '100' }, 1);
  return {
    productSet: { id: str(set.id), name: str(set.name), ...(set.product_count !== undefined ? { productCount: num(set.product_count) } : {}), ...(obj(set.product_catalog).name ? { catalogName: str(obj(set.product_catalog).name) } : {}) },
    products: rows.map((p) => ({
      id: str(p.retailer_id) || str(p.id),
      name: str(p.name),
      ...(p.price ? { price: str(p.price) } : {}),
      ...(p.sale_price ? { salePrice: str(p.sale_price) } : {}),
      ...(p.brand ? { brand: str(p.brand) } : {}),
      ...(p.url ? { url: str(p.url) } : {}),
      ...(p.image_url ? { imageUrl: str(p.image_url) } : {}),
      ...(p.availability ? { availability: str(p.availability) } : {}),
      ...(p.custom_label_0 ? { customLabel0: str(p.custom_label_0) } : {}),
    })),
  };
}

/* ------------------------------------------- per day and per product ------------------------------------------- */

export interface AdsetDay {
  date: string;
  adsetId: string;
  spend: number;
  impressions: number;
  linkClicks: number;
  purchases: number;
  revenue: number;
}

/** Every ad set's numbers per day (Dagligt overblik with or without retargeting). */
export async function readAdsetDays(client: MetaClient, range: Range): Promise<AdsetDay[]> {
  const rows = await client.all<Json>(`${client.account}/insights`, {
    level: 'adset',
    time_range: JSON.stringify({ since: range.from, until: range.to }),
    time_increment: '1',
    fields: 'adset_id,spend,impressions,inline_link_clicks,actions,action_values',
  });
  return rows.map((r) => ({
    date: str(r.date_start),
    adsetId: str(r.adset_id),
    spend: num(r.spend),
    impressions: num(r.impressions),
    linkClicks: num(r.inline_link_clicks),
    purchases: pickAction(r.actions as never),
    revenue: pickAction(r.action_values as never),
  }));
}

export interface DayDetail {
  date: string;
  ads: { adId: string; name: string; adsetId: string; spend: number; purchases: number; revenue: number; linkClicks: number }[];
  /** Catalog ads: which products sold (null when Meta gave no product breakdown). */
  products: { product: string; spend: number; purchases: number; revenue: number }[] | null;
}

/** One day: the ads that spent and sold – and, for catalog ads, the products. */
export async function readDay(client: MetaClient, date: string): Promise<DayDetail> {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new MetaError('Ugyldig dato.', 'invalid');
  const tr = JSON.stringify({ since: date, until: date });
  const rows = await client.all<Json>(`${client.account}/insights`, { level: 'ad', time_range: tr, fields: 'ad_id,ad_name,adset_id,spend,inline_link_clicks,actions,action_values' });
  const products = await readProductRows(client, { from: date, to: date }).catch(() => null);
  return {
    date,
    ads: rows
      .map((r) => ({ adId: str(r.ad_id), name: str(r.ad_name), adsetId: str(r.adset_id), spend: num(r.spend), purchases: pickAction(r.actions as never), revenue: pickAction(r.action_values as never), linkClicks: num(r.inline_link_clicks) }))
      .sort((a, b) => b.revenue - a.revenue || b.spend - a.spend),
    products,
  };
}

/** Catalog ads per product (Meta's product_id breakdown – "retailer id, name"). */
export async function readProductRows(client: MetaClient, range: Range): Promise<{ product: string; spend: number; purchases: number; revenue: number; linkClicks: number; impressions: number }[]> {
  const rows = await client.all<Json>(`${client.account}/insights`, {
    level: 'account',
    time_range: JSON.stringify({ since: range.from, until: range.to }),
    breakdowns: 'product_id',
    fields: 'spend,impressions,inline_link_clicks,actions,action_values',
  }, 10);
  return rows
    .map((r) => ({ product: str(r.product_id), spend: num(r.spend), impressions: num(r.impressions), linkClicks: num(r.inline_link_clicks), purchases: pickAction(r.actions as never), revenue: pickAction(r.action_values as never) }))
    .filter((r) => r.product)
    .sort((a, b) => b.spend - a.spend);
}

/* --------------------------------------------- Meta's ad library --------------------------------------------- */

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

/**
 * Active ads in Meta's ad library (all ads shown in the EU are there, DSA). Needs an app with
 * Ad Library API access (identity confirmed) – a clear message when the token has none.
 */
export async function readAdLibrary(client: MetaClient, query: { terms?: string; pageIds?: string[]; country: string }): Promise<LibraryAd[]> {
  const params: Record<string, string> = {
    ad_reached_countries: JSON.stringify([query.country]),
    ad_active_status: 'ACTIVE',
    ad_type: 'ALL',
    fields: 'id,page_name,page_id,ad_creative_bodies,ad_creative_link_titles,ad_creative_link_descriptions,ad_delivery_start_time,ad_snapshot_url,publisher_platforms,eu_total_reach',
    limit: '50',
  };
  if (query.pageIds?.length) params.search_page_ids = JSON.stringify(query.pageIds.slice(0, 10));
  else if (query.terms) params.search_terms = query.terms.slice(0, 100);
  else throw new MetaError('Angiv et søgeord eller en side.', 'invalid');
  try {
    const rows = await client.all<Json>('ads_archive', params, 2);
    return rows.map((r) => ({
      id: str(r.id),
      pageName: str(r.page_name),
      pageId: str(r.page_id),
      bodies: arr<string>(r.ad_creative_bodies).map(str),
      titles: arr<string>(r.ad_creative_link_titles).map(str),
      descriptions: arr<string>(r.ad_creative_link_descriptions).map(str),
      ...(r.ad_delivery_start_time ? { started: str(r.ad_delivery_start_time).slice(0, 10) } : {}),
      ...(r.ad_snapshot_url ? { snapshotUrl: str(r.ad_snapshot_url) } : {}),
      platforms: arr<string>(r.publisher_platforms).map(str),
      ...(r.eu_total_reach !== undefined ? { reachEu: num(r.eu_total_reach) } : {}),
    }));
  } catch (e) {
    if (e instanceof MetaError && (e.kind === 'auth' || e.kind === 'invalid'))
      throw new MetaError(`Metas annoncebibliotek svarede ikke – appen skal have adgang til Ad Library API (identitetsbekræftelse på facebook.com/ID og "Ad Library API" i appens indstillinger). Meta: ${e.message}`, 'auth');
    throw e;
  }
}

/* ------------------------------------------------ changes ------------------------------------------------ */

/**
 * A new ad next to an existing one, with new texts (A/B test): the existing ad is not touched, so
 * its learning goes on (Qwestyon: test without resetting the learning phase). Only single-image
 * and single-video ads – a catalog, carousel or flexible creative is refused with the reason.
 */
export async function createAdVariant(
  client: MetaClient,
  input: { sourceAdId: string; name: string; body?: string; title?: string; description?: string; status: 'ACTIVE' | 'PAUSED' },
): Promise<{ adId: string; creativeId: string }> {
  if (!/^\d{5,25}$/.test(input.sourceAdId)) throw new MetaError('Ugyldigt annonce-id.', 'invalid');
  const src = await client.get<Json>(input.sourceAdId, { fields: 'id,name,account_id,adset_id,creative{id,object_story_spec,url_tags}' });
  if (str(src.account_id) !== client.account.slice(4)) throw new MetaError('Annoncen hører ikke til den forbundne annoncekonto.', 'invalid');
  const creative = obj(src.creative);
  const spec = obj(creative.object_story_spec);
  const link = obj(spec.link_data);
  const video = obj(spec.video_data);
  if (!spec.page_id) throw new MetaError('Annoncens creative har ingen side (page_id) at bygge videre på – lav varianten i Ads Manager.', 'invalid');
  if (arr(link.child_attachments).length > 1) throw new MetaError('Karruselannoncer kan ikke kopieres med nye tekster herfra – lav varianten i Ads Manager.', 'invalid');
  if (!Object.keys(link).length && !Object.keys(video).length) throw new MetaError('Kun annoncer med ét billede eller én video kan få en tekstvariant herfra (katalog- og fleksible annoncer laves i Ads Manager).', 'invalid');
  const newSpec: Json = { page_id: spec.page_id, ...(spec.instagram_user_id ? { instagram_user_id: spec.instagram_user_id } : {}), ...(spec.instagram_actor_id ? { instagram_actor_id: spec.instagram_actor_id } : {}) };
  if (Object.keys(link).length) {
    const { child_attachments: _c, ...rest } = link;
    newSpec.link_data = { ...rest, ...(input.body !== undefined ? { message: input.body } : {}), ...(input.title !== undefined ? { name: input.title } : {}), ...(input.description !== undefined ? { description: input.description } : {}) };
  } else {
    newSpec.video_data = { ...video, ...(input.body !== undefined ? { message: input.body } : {}), ...(input.title !== undefined ? { title: input.title } : {}), ...(input.description !== undefined ? { link_description: input.description } : {}) };
  }
  const form = (o: Record<string, unknown>) => new URLSearchParams(Object.entries(o).map(([k, v]) => [k, typeof v === 'string' ? v : JSON.stringify(v)]));
  const created = await client.post<{ id?: string }>(`${client.account}/adcreatives`, form({ name: `${input.name} – creative`, object_story_spec: newSpec, ...(creative.url_tags ? { url_tags: str(creative.url_tags) } : {}) }));
  if (!created.id) throw new MetaError('Meta oprettede ikke creativet.', 'api');
  const ad = await client.post<{ id?: string }>(`${client.account}/ads`, form({ name: input.name, adset_id: str(src.adset_id), creative: { creative_id: created.id }, status: input.status }));
  if (!ad.id) throw new MetaError('Meta oprettede ikke annoncen.', 'api');
  return { adId: ad.id, creativeId: created.id };
}

/**
 * A copy of an ad set with its ads (paused), optionally aimed at another custom audience – to
 * take a winner to a new audience without touching the original.
 */
export async function duplicateAdset(client: MetaClient, input: { adsetId: string; audienceId?: string; suffix?: string }): Promise<{ adsetId: string }> {
  if (!/^\d{5,25}$/.test(input.adsetId)) throw new MetaError('Ugyldigt annoncesæt-id.', 'invalid');
  const src = await client.get<Json>(input.adsetId, { fields: 'id,account_id' });
  if (str(src.account_id) !== client.account.slice(4)) throw new MetaError('Annoncesættet hører ikke til den forbundne annoncekonto.', 'invalid');
  const res = await client.post<{ copied_adset_id?: string; ad_object_ids?: unknown }>(
    `${input.adsetId}/copies`,
    new URLSearchParams({ deep_copy: 'true', status_option: 'PAUSED', rename_options: JSON.stringify({ rename_suffix: input.suffix ?? ' – kopi', rename_strategy: 'ONLY_TOP_LEVEL_RENAME' }) }),
  );
  const id = str(res.copied_adset_id);
  if (!id) throw new MetaError('Meta kopierede ikke annoncesættet.', 'api');
  if (input.audienceId) {
    if (!/^\d{5,25}$/.test(input.audienceId)) throw new MetaError('Ugyldigt målgruppe-id.', 'invalid');
    const copy = await client.get<Json>(id, { fields: 'targeting' });
    const targeting = { ...obj(copy.targeting), custom_audiences: [{ id: input.audienceId }] };
    await client.post(`${id}`, new URLSearchParams({ targeting: JSON.stringify(targeting) }));
  }
  return { adsetId: id };
}
