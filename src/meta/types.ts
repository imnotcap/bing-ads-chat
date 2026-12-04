/**
 * One read of a Meta ad account for a period – what the Worker sends (cloudflare/src/metaAds.ts →
 * snapshot) and what the analysis (analysis.ts), the Meta page and the assistant's tools work on.
 * Money in the account currency (Meta's minor units converted). No app imports: the Worker
 * bundles this file too.
 */

export interface MetaMetricsLite {
  spend: number;
  impressions: number;
  reach: number;
  clicks: number;
  linkClicks: number;
  purchases: number;
  revenue: number;
}

export type MetaRanking = 'ABOVE_AVERAGE' | 'AVERAGE' | 'BELOW_AVERAGE_35' | 'BELOW_AVERAGE_20' | 'BELOW_AVERAGE_10' | 'UNKNOWN';

export interface MetaAdMetrics extends MetaMetricsLite {
  frequency: number | null;
  qualityRanking?: MetaRanking;
  engagementRanking?: MetaRanking;
  conversionRanking?: MetaRanking;
}

export interface SnapCampaign {
  id: string;
  name: string;
  status: string;
  effectiveStatus: string;
  objective?: string;
  dailyBudget: number | null;
  lifetimeBudget: number | null;
  bidStrategy?: string;
  /** AUTOMATED_SHOPPING_ADS = Advantage+ shopping. */
  smartPromotionType?: string;
}

export interface SnapAudienceRef {
  id: string;
  name: string;
}

export interface SnapTargeting {
  ageMin?: number;
  ageMax?: number;
  genders?: number[];
  countries?: string[];
  regions?: string[];
  cities?: string[];
  customAudiences: SnapAudienceRef[];
  excludedAudiences: SnapAudienceRef[];
  interests: string[];
  publisherPlatforms?: string[];
  positions?: string[];
  advantageAudience: boolean;
}

export interface SnapAdset {
  id: string;
  name: string;
  campaignId: string;
  status: string;
  effectiveStatus: string;
  dailyBudget: number | null;
  lifetimeBudget: number | null;
  optimizationGoal?: string;
  billingEvent?: string;
  bidStrategy?: string;
  destinationType?: string;
  /** LEARNING, SUCCESS (out of learning) or FAIL (learning limited). */
  learningStatus?: string;
  learningConversions?: number;
  lastSignificantEdit?: string;
  targeting: SnapTargeting;
}

export type CreativeFormat = 'image' | 'video' | 'carousel' | 'catalog' | 'flexible' | 'other';

export interface SnapCreative {
  id: string;
  format: CreativeFormat;
  /** Primary text (the text above the image). */
  body?: string;
  /** Headline. */
  title?: string;
  description?: string;
  /** The CTA button, e.g. SHOP_NOW. */
  cta?: string;
  link?: string;
  imageUrl?: string;
  thumbnailUrl?: string;
  /** Carousel cards / several images. */
  cards: { title?: string; imageUrl?: string; link?: string }[];
  productSetId?: string;
  /** Image hashes in the creative (for their sizes). */
  imageHashes: string[];
  /** Placement-specific assets (e.g. a 9:16 image for Stories and Reels). */
  placementRules: number;
  /** Width / height of the main image or video thumbnail when known. */
  aspect?: number;
  /** Aspects of all images in the creative, when known. */
  aspects: number[];
  pageName?: string;
}

export interface SnapAd {
  id: string;
  name: string;
  adsetId: string;
  campaignId: string;
  status: string;
  effectiveStatus: string;
  createdTime?: string;
  creative: SnapCreative | null;
  now: MetaAdMetrics;
  before: MetaAdMetrics;
  /** Spend by placement (publisher_platform · platform_position) this period. */
  placements: { key: string; spend: number; impressions: number }[];
}

export interface SnapAudience {
  id: string;
  name: string;
  /** WEBSITE, CUSTOM (customer list), LOOKALIKE, ENGAGEMENT, APP, OFFLINE_CONVERSION … */
  subtype: string;
  sizeLower?: number;
  sizeUpper?: number;
  retentionDays?: number;
  /** Lookalike: share of the country, 0.01 = 1 %. */
  lookalikeRatio?: number;
  lookalikeCountry?: string;
}

export interface MetaSnapshot {
  account: { id: string; name: string; currency: string; timeZone: string };
  range: { from: string; to: string };
  previous: { from: string; to: string };
  campaigns: SnapCampaign[];
  adsets: SnapAdset[];
  ads: SnapAd[];
  /** null: not readable with this token (the reason in `notes`). */
  audiences: SnapAudience[] | null;
  days: { date: string; spend: number; purchases: number; revenue: number; clicks: number; impressions: number }[];
  /** What could not be read, in Danish. */
  notes: string[];
  fetchedAt: number;
}

export interface MetaFeedProduct {
  id: string;
  name: string;
  price?: string;
  salePrice?: string;
  brand?: string;
  url?: string;
  imageUrl?: string;
  availability?: string;
  customLabel0?: string;
}

export interface MetaFeedSample {
  productSet: { id: string; name: string; productCount?: number; catalogName?: string };
  products: MetaFeedProduct[];
}
