/** Domain model shared by the live Microsoft Advertising backend and the demo backend. */
import type { DateRange } from '@/lib/format';

export type EntityStatus = 'Active' | 'Paused' | 'Deleted' | 'BudgetPaused' | 'BudgetAndManualPaused' | 'Suspended' | 'Inactive' | (string & {});
export type CampaignType = 'Search' | 'Shopping' | 'Audience' | 'PerformanceMax' | (string & {});
export type BidStrategyType =
  | 'ManualCpc'
  | 'EnhancedCpc'
  | 'MaxClicks'
  | 'MaxConversions'
  | 'TargetCpa'
  | 'MaxConversionValue'
  | 'TargetRoas'
  | 'TargetImpressionShare'
  | (string & {});
export type MatchType = 'Exact' | 'Phrase' | 'Broad';
export type NegativeMatchType = 'Exact' | 'Phrase';

export interface Account {
  id: string;
  name: string;
  number?: string;
  customerId: string;
  currency: string;
  status?: string;
  /** AccountFinancialStatus – Hold (past due) and Proposed mean ads are not delivered. */
  financialStatus?: string;
  timeZone?: string;
}

export interface Metrics {
  impressions: number;
  clicks: number;
  spend: number;
  conversions: number;
  revenue: number;
}

export interface DerivedMetrics extends Metrics {
  ctr: number | null;
  cpc: number | null;
  cpa: number | null;
  roas: number | null;
  convRate: number | null;
}

export interface BidStrategy {
  type: BidStrategyType;
  targetCpa?: number | null;
  targetRoas?: number | null;
  maxCpc?: number | null;
}

export interface Campaign {
  id: string;
  name: string;
  status: EntityStatus;
  type: CampaignType;
  dailyBudget: number | null;
  /** Set when the campaign uses a shared budget (its daily budget cannot be edited directly). */
  sharedBudgetId?: string | null;
  bidStrategy: BidStrategy;
  /** Set when the campaign uses a portfolio bid strategy (shared across campaigns). */
  portfolioBidStrategyId?: string | null;
  /** Set for experiment campaigns – their budget and status always follow the base campaign. */
  experimentId?: string | null;
  languages?: string[];
  timeZone?: string;
}

export interface AdGroup {
  id: string;
  campaignId: string;
  name: string;
  status: EntityStatus;
  cpcBid: number | null;
  /** The days the ad group may show ads (YYYY-MM-DD, the campaign's time zone; end included). null: no limit. */
  startDate?: string | null;
  endDate?: string | null;
  /** Search: OwnedAndOperatedOnly, OwnedAndOperatedAndSyndicatedSearch (with search partners) or SyndicatedSearchOnly. */
  network?: string | null;
}

export interface Keyword {
  id: string;
  adGroupId: string;
  text: string;
  matchType: MatchType;
  status: EntityStatus;
  bid: number | null;
  qualityScore?: number | null;
  /** Editorial review: Active, ActiveLimited, Inactive (under review) or Disapproved. */
  editorialStatus?: EditorialStatus | null;
}

export interface Ad {
  id: string;
  adGroupId: string;
  type: string;
  status: EntityStatus;
  headlines: string[];
  descriptions: string[];
  headlinePins?: PinPosition[];
  descriptionPins?: PinPosition[];
  finalUrls: string[];
  path1?: string | null;
  path2?: string | null;
  editorialStatus?: EditorialStatus | null;
}

export type EditorialStatus = 'Active' | 'ActiveLimited' | 'Inactive' | 'Disapproved' | (string & {});

export interface NegativeKeyword {
  id?: string;
  text: string;
  matchType: NegativeMatchType;
}

export type NegativeEntityType = 'Account' | 'Campaign' | 'AdGroup';

/**
 * One change to a Shopping ad group's product tree (ApplyProductPartitionActions). A new
 * subdivision gets a negative `tempId` that its children use as `parentId`; an excluded
 * unit is a NegativeAdGroupCriterion, everything else a BiddableAdGroupCriterion.
 * `attribute: null` is the "everything else" node of a subdivision.
 */
export type PartitionAction =
  | {
      action: 'Add';
      adGroupId: string;
      tempId?: number;
      parentId: string | number | null;
      kind: 'subdivision' | 'unit';
      operand: string;
      attribute: string | null;
      excluded: boolean;
      bid?: number | null;
    }
  | {
      action: 'Delete';
      adGroupId: string;
      id: string;
      excluded: boolean;
      /** The node's type and parent: Performance Max reads a delete without them as an invalid AssetGroupListingType. */
      kind?: 'subdivision' | 'unit';
      parentId?: string | null;
    };

/** A shared negative keyword list a campaign uses (GetSharedEntityAssociationsByEntityIds). */
export interface NegativeKeywordList {
  id: string;
  name: string;
  keywords: NegativeKeyword[];
}

/**
 * One node of a product tree: a Shopping ad group's product partition, or a Performance
 * Max asset group's listing group. `operand` is Microsoft's (Id, Brand, ProductType1,
 * CustomLabel0, CategoryL1, Condition, All …); an empty `attribute` is "everything else".
 */
export interface ProductTreeNode {
  id: string;
  parentId: string | null;
  /** The ad group or asset group the tree belongs to. */
  group: string;
  groupId?: string;
  /** A biddable unit's CPC bid. */
  bid?: number | null;
  /** Null when Microsoft did not say (worked out from the tree instead). */
  unit: boolean | null;
  excluded: boolean;
  operand: string;
  attribute: string;
}

/* ---------------- mutations ---------------- */

export interface CampaignPatch {
  campaignId: string;
  status?: 'Active' | 'Paused';
  dailyBudget?: number;
  name?: string;
  bidStrategy?: BidStrategy;
}

export interface NewCampaign {
  name: string;
  type: 'Search' | 'Shopping' | 'Audience' | 'PerformanceMax';
  dailyBudget: number;
  bidStrategy: BidStrategy;
  languages: string[];
  status: 'Active' | 'Paused';
  timeZone?: string;
  /** Shopping: the Merchant Center store and the country its products are sold in. */
  shopping?: { storeId: string; salesCountryCode: string; /** 0 = low (default), 1 = medium, 2 = high. */ priority?: 0 | 1 | 2 };
}

export interface NewAdGroup {
  campaignId: string;
  name: string;
  cpcBid?: number | null;
  status: 'Active' | 'Paused';
  /** Only when the campaign has no language – Microsoft then needs one per ad group (e.g. "Danish"). */
  language?: string;
  /** YYYY-MM-DD – Microsoft shows the ads only between these days (the end included). */
  startDate?: string;
  endDate?: string;
  /** Search: Microsoft's own sites only, or also its search partners (Microsoft's default). */
  network?: 'OwnedAndOperatedOnly' | 'OwnedAndOperatedAndSyndicatedSearch';
}

/** Where a campaign's location targeting applies: people in the place, or also people interested in it (Microsoft's default). */
export type LocationIntent = 'PeopleIn' | 'PeopleInOrSearchingForOrViewingPages';

/** The ad extensions the app manages (Microsoft: Sitelink-, Promotion-, Callout-, PriceAdExtension). */
export type AdExtensionKind = 'sitelink' | 'promotion' | 'callout' | 'price';

/** Price extension (PriceAdExtension): what the prices are for. */
export const PRICE_TYPES = ['Brands', 'Events', 'Locations', 'Neighborhoods', 'ProductCategories', 'ProductTiers', 'Services', 'ServiceCategories', 'ServiceTiers'] as const;
export type PriceType = (typeof PRICE_TYPES)[number];
export const PRICE_QUALIFIERS = ['None', 'From', 'UpTo', 'Average'] as const;
export const PRICE_UNITS = ['None', 'PerHour', 'PerDay', 'PerWeek', 'PerMonth', 'PerYear', 'PerNight'] as const;

/** One row of a price extension (3–8 per extension). */
export interface PriceRow {
  header: string;
  description: string;
  price: number;
  qualifier?: (typeof PRICE_QUALIFIERS)[number];
  unit?: (typeof PRICE_UNITS)[number];
  finalUrl: string;
}

/** A sitelink, promotion, callout or price extension, with the days it may show. */
export type NewAdExtension =
  | { kind: 'callout'; text: string; startDate?: string; endDate?: string }
  | { kind: 'price'; type: PriceType; language: string; currency: string; rows: PriceRow[]; startDate?: string; endDate?: string }
  | { kind: 'sitelink'; text: string; description1?: string; description2?: string; finalUrl: string; startDate?: string; endDate?: string }
  | {
      kind: 'promotion';
      item: string;
      finalUrl: string;
      percentOff?: number;
      amountOff?: number;
      upTo?: boolean;
      code?: string;
      /** Microsoft's PromotionOccasion (e.g. "BlackFriday", "Christmas"); none = no occasion. */
      occasion?: string;
      /** "Ved køb over …" – in the account's currency. */
      ordersOverAmount?: number;
      language: string;
      currency: string;
      startDate?: string;
      endDate?: string;
    };

export type ExtensionLevel = 'Campaign' | 'AdGroup';
/** Also the account's own (they show on every campaign without its own – "inherited"). */
export type ExtensionReadLevel = ExtensionLevel | 'Account';

/** A sitelink or promotion as Microsoft has it – in the library, or attached to an entity. */
export interface AdExtensionInfo {
  extensionId: string;
  text: string;
  description1?: string;
  description2?: string;
  finalUrl?: string;
  /** Has its own start/end dates or hours. */
  scheduled?: boolean;
  /** Editorial status (Active, Disapproved …). */
  status?: string;
}

/** An extension attached to the account, a campaign or an ad group. */
export interface AdExtensionAttachment extends AdExtensionInfo {
  entityId: string;
}

/* ---------------- targeting (devices, ad schedule, locations) ---------------- */

export type DeviceName = 'Computers' | 'Smartphones' | 'Tablets';
export type WeekDay = 'Monday' | 'Tuesday' | 'Wednesday' | 'Thursday' | 'Friday' | 'Saturday' | 'Sunday';

/** One block of the ad schedule: whole hours, `to` 24 = midnight; adjustment in % (-90 … 900). */
export interface ScheduleBlock {
  day: WeekDay;
  from: number;
  to: number;
  adjustment: number;
}

/** Microsoft's age ranges (AgeRange) – the ones that can be targeted in Denmark. */
export type AgeRange = 'EighteenToTwentyFour' | 'TwentyFiveToThirtyFour' | 'ThirtyFiveToFortyNine' | 'FiftyToSixtyFour' | 'SixtyFiveAndAbove' | 'Unknown';
export type GenderName = 'Male' | 'Female' | 'Unknown';

/**
 * A campaign's – or an ad group's – bid adjustments by device, its ad schedule, its locations
 * and (when read) ages and genders, each with its Microsoft criterion id. An ad group's own
 * targets of a type replace the campaign's of that type for that ad group (Microsoft).
 */
export interface CampaignTargets {
  devices: { id: string; device: DeviceName; adjustment: number }[];
  schedule: (ScheduleBlock & { id: string })[];
  locations: { id: string; locationId: string; name: string; adjustment: number }[];
  ages?: { id: string; age: AgeRange; adjustment: number }[];
  genders?: { id: string; gender: GenderName; adjustment: number }[];
}

/** Where targets live: a campaign, or one of its ad groups. */
export interface TargetLevel {
  campaignId: string;
  adGroupId?: string | null;
}

export type TargetCriterion =
  | { kind: 'device'; device: DeviceName; adjustment: number }
  | ({ kind: 'schedule' } & ScheduleBlock)
  | { kind: 'location'; locationId: string; adjustment: number }
  | { kind: 'age'; age: AgeRange; adjustment: number }
  | { kind: 'gender'; gender: GenderName; adjustment: number };

/** What to change in a campaign's targeting: deletes are sent first, then updates, then additions. */
export interface TargetChanges {
  add: TargetCriterion[];
  update: (TargetCriterion & { id: string })[];
  delete: string[];
}

/** A place in Microsoft's geographical locations file. */
export interface GeoLocation {
  locationId: string;
  name: string;
  type: string;
}

export interface MerchantStore {
  id: string;
  name: string;
}

export interface AdGroupPatch {
  adGroupId: string;
  status?: 'Active' | 'Paused';
  cpcBid?: number;
  name?: string;
  /** YYYY-MM-DD. Microsoft starts and stops the ad group's ads on these days by itself. */
  startDate?: string;
  /** null removes the end date (Microsoft: a date from 2 Jan 2050 or later, read back as none). */
  endDate?: string | null;
}

export interface NewKeyword {
  text: string;
  matchType: MatchType;
  bid?: number | null;
}

export interface KeywordPatch {
  keywordId: string;
  status?: 'Active' | 'Paused';
  bid?: number;
}

/** Where an RSA text always shows (Microsoft's PinnedField); null = any position. */
export type PinPosition = 1 | 2 | 3 | null;

export interface NewResponsiveSearchAd {
  headlines: string[];
  descriptions: string[];
  /** Per headline: pinned to position 1–3, or null. */
  headlinePins?: PinPosition[];
  /** Per description: pinned to position 1–2, or null. */
  descriptionPins?: PinPosition[];
  finalUrl: string;
  path1?: string;
  path2?: string;
}

export interface AdPatch {
  adId: string;
  status: 'Active' | 'Paused';
}

export interface ItemError {
  /** Zero-based position of the item in the request (null when Microsoft did not say). */
  index: number | null;
  message: string;
  code?: string;
}

export interface MutationResult {
  /** Ids of the items that were created, in request order (failed items are left out). */
  ids?: string[];
  /** Per-item errors reported by Microsoft Advertising (partial success). */
  partialErrors?: string[];
  /** The same errors with the position of the item they belong to. */
  failed?: ItemError[];
  /**
   * The whole call came back as an error (set by `attempt`). Microsoft can still have applied
   * it, so the change is read back before anything is reported – never assume "nothing changed".
   */
  thrown?: string;
}

/* ---------------- reporting ---------------- */

export type ReportKind =
  | 'account'
  | 'campaign'
  | 'adgroup'
  | 'keyword'
  | 'searchterm'
  | 'ad'
  | 'geo'
  | 'device'
  | 'agegender'
  | 'hourofday'
  | 'dayofweek'
  | 'impressionshare'
  /** Per ad group (campaign scope): hour by hour (date + hour), device, age/gender, region – the targeting page. */
  | 'adgrouphourly'
  | 'adgroupdevice'
  | 'adgroupagegender'
  | 'adgroupgeo'
  /** Per campaign: the network (Microsoft's own sites, search partners, audience), the device, the hour of day. */
  | 'campaignnetwork'
  | 'campaigndevice'
  | 'campaignhour'
  /** Per campaign and publisher (website/app) – where the partner and audience traffic came from. */
  | 'publisher';

export type ReportAggregation = 'Summary' | 'Daily' | 'Weekly' | 'Monthly';

export interface ReportSpec {
  kind: ReportKind;
  range: DateRange;
  aggregation: ReportAggregation;
  campaignIds?: string[];
  /** Advanced (live only): raw Microsoft report column names replacing the defaults. */
  columns?: string[];
}

/**
 * Normalised report row. Dimension keys are present depending on the report kind;
 * metric keys are always present.
 */
export interface ReportRow extends Partial<DerivedMetrics> {
  date?: string;
  campaignId?: string;
  campaignName?: string;
  campaignStatus?: string;
  adGroupId?: string;
  adGroupName?: string;
  keywordId?: string;
  keyword?: string;
  matchType?: string;
  qualityScore?: number | null;
  currentMaxCpc?: number | null;
  searchTerm?: string;
  adId?: string;
  adTitle?: string;
  device?: string;
  country?: string;
  region?: string;
  city?: string;
  ageGroup?: string;
  gender?: string;
  hour?: number;
  dayOfWeek?: string;
  /** "Microsoft sites and select traffic", "Syndicated search partners", "Audience" … */
  network?: string;
  publisher?: string;
  /** Impression share report (percent, 0–100). */
  impressionShare?: number | null;
  lostToBudget?: number | null;
  lostToRank?: number | null;
  topImpressionShare?: number | null;
  absoluteTopImpressionShare?: number | null;
  clickShare?: number | null;
  [extra: string]: string | number | null | undefined;
}

export interface KeywordIdea {
  keyword: string;
  monthlySearches: number | null;
  competition: string | null;
  suggestedBid: number | null;
  source?: string | null;
}

/** Microsoft's search counts for a keyword (all devices), one value per month, oldest first. */
export interface SearchVolume {
  keyword: string;
  months: { month: string; searches: number }[];
}

/** Microsoft's bid and traffic estimate for a keyword and match type (per week). */
export interface KeywordBidEstimate {
  keyword: string;
  matchType: string;
  /** Suggested bid to reach the target position. */
  estimatedMinBid: number | null;
  averageCpc: number | null;
  ctr: number | null;
  clicksPerWeek: [number, number] | null;
  impressionsPerWeek: [number, number] | null;
  costPerWeek: [number, number] | null;
}

/** One advertiser in the auctions (Auction insights). Rates are percentages. */
export interface AuctionCompetitor {
  domain: string;
  impressionShare: number | null;
  overlapRate: number | null;
  aboveRate: number | null;
  topOfPageRate: number | null;
  absoluteTopOfPageRate: number | null;
  outrankingShare: number | null;
}

export interface BudgetOpportunity {
  campaignId: string;
  campaignName?: string;
  currentBudget: number | null;
  suggestedBudget: number | null;
  increaseInClicks?: number | null;
  increaseInImpressions?: number | null;
  increaseInConversions?: number | null;
}

export type MsService = 'campaign' | 'reporting' | 'customer' | 'adinsight' | 'bulk' | 'billing';

/**
 * Everything the assistant and the UI can do with an advertising account.
 * Implemented by LiveBackend (Microsoft Advertising REST API v13) and DemoBackend.
 */
/* ---------------- products (Shopping / Performance Max) ---------------- */

/** One campaign/ad group a product showed in, with what it did there. */
export interface ProductPlacement {
  campaignId: string;
  campaignName: string;
  adGroupId: string | null;
  adGroupName: string | null;
  metrics: Metrics;
}

/**
 * A product offer's state. Microsoft has no API for the web UI's "eligible in X of Y
 * campaigns", so the app counts the Shopping/Performance Max campaigns the product
 * actually showed in; approval and issues come from Merchant Center where available.
 */
export interface ProductStatus {
  /** 'ok' | 'warning' | 'disapproved' | 'outofstock' | 'notincatalog' | 'unknown' */
  status: string;
  /** Shopping/Performance Max campaigns the product showed in during the period … */
  servingCampaigns: number | null;
  /** … of the active ones that can show products. */
  totalCampaigns: number | null;
  issues: string[];
}

/** One product with its performance in a period and the period before. */
/** A product that showed in a campaign: the item id as Microsoft reports it, and where. */
export interface ShownProduct {
  itemId: string;
  /** The ad group (Shopping) or asset group (Performance Max). */
  adGroupId: string | null;
  impressions: number;
  clicks?: number;
  spend?: number;
  conversions?: number;
  revenue?: number;
}

export interface ProductPerformance {
  /** The merchant's product id (offer id). */
  id: string;
  title: string;
  brand: string | null;
  category: string | null;
  productType: string | null;
  price: number | null;
  imageUrl: string | null;
  link: string | null;
  metrics: Metrics;
  previous: Metrics;
  placements: ProductPlacement[];
  status: ProductStatus | null;
}

/** A conversion goal (Campaign Management GetConversionGoalsByIds). */
export interface ConversionGoalInfo {
  id: string;
  name: string;
  /** Active, Paused, Deleted. */
  status: string;
  category: string | null;
  /** All, Unique. */
  countType: string | null;
  clickWindowMinutes: number | null;
  viewWindowMinutes: number | null;
  /** Default, LastClick, LastTouch. */
  attribution: string | null;
  excludeFromBidding: boolean;
  /** FixedValue, VariableValue, NoValue. */
  revenueType: string | null;
  revenueValue: number | null;
  /** RecordingConversions, NoRecentConversions, TagUnverified, TagInactive, InactiveDueToTagUnavailable. */
  trackingStatus: string | null;
}

/** A UET tag and whether it is seen on the site (Unverified, Active, Inactive). */
export interface UetTagInfo {
  id: string;
  name: string;
  status: string;
}

export interface AdsBackend {
  readonly mode: 'live' | 'demo';
  /** Product metrics for a short period (e.g. today) – light: no catalog, no previous period. Keyed by product id in lower case. */
  productMetrics?(accountId: string, range: DateRange, signal?: AbortSignal): Promise<Map<string, { title: string; metrics: Metrics }>>;
  listAccounts(): Promise<Account[]>;
  /** Straight from the source (Microsoft) – use after changes and to confirm them. */
  listCampaigns(accountId: string): Promise<Campaign[]>;
  /** The same list from a shared cache when it is recent enough (live: Cloudflare, see bing/campaignCache.ts). */
  listCampaignsCached?(accountId: string): Promise<Campaign[]>;
  /** A change was made: the next cached read goes to Microsoft. */
  campaignsChanged?(): void;
  listAdGroups(accountId: string, campaignId: string): Promise<AdGroup[]>;
  listKeywords(accountId: string, adGroupId: string): Promise<Keyword[]>;
  listAds(accountId: string, adGroupId: string): Promise<Ad[]>;
  /** `campaignId`: the campaign the entity belongs to (Microsoft needs it for ad groups). */
  listNegativeKeywords(accountId: string, entityType: NegativeEntityType, entityId: string, campaignId: string): Promise<NegativeKeyword[]>;
  /** The shared negative keyword lists the campaign uses, with their keywords (live only). */
  listNegativeKeywordLists?(accountId: string, campaignId: string): Promise<NegativeKeywordList[]>;
  /** A Shopping ad group's product partitions – which are bid on and which are excluded (live only). */
  listProductPartitions?(accountId: string, adGroupId: string, adGroupName: string): Promise<ProductTreeNode[]>;
  /**
   * Changes one Shopping ad group's product tree in a single call (all actions for the same
   * ad group). Microsoft applies such a call as a whole: if one action fails, none is made.
   */
  applyProductPartitionActions?(accountId: string, actions: PartitionAction[]): Promise<MutationResult>;
  /** A Performance Max campaign's listing groups, for all its asset groups (live only). */
  listAssetGroupListingGroups?(accountId: string, campaignId: string): Promise<ProductTreeNode[]>;
  /** Performance Max listing groups of ONE asset group, all or nothing (adGroupId = the asset group). No bids. */
  applyAssetGroupListingGroupActions?(accountId: string, actions: PartitionAction[]): Promise<MutationResult>;

  updateCampaigns(accountId: string, patches: CampaignPatch[]): Promise<MutationResult>;
  createCampaign(accountId: string, spec: NewCampaign): Promise<MutationResult>;
  deleteCampaigns(accountId: string, campaignIds: string[]): Promise<MutationResult>;
  createAdGroup(accountId: string, spec: NewAdGroup): Promise<MutationResult>;
  /** A product ad in a Shopping ad group (it shows the products the ad group bids on). */
  createProductAd?(accountId: string, adGroupId: string): Promise<MutationResult>;
  /** The account's conversion goals (live only). */
  listConversionGoals?(accountId: string): Promise<ConversionGoalInfo[]>;
  /** The account's UET tags and their tracking status (live only). */
  listUetTags?(accountId: string): Promise<UetTagInfo[]>;
  /** Devices, ad schedule and locations of a campaign. */
  getCampaignTargets?(accountId: string, campaignId: string): Promise<CampaignTargets>;
  /** The targets of a campaign or an ad group, ages and genders included. */
  getTargets?(accountId: string, level: TargetLevel): Promise<CampaignTargets>;
  /** Changes a campaign's or an ad group's targets (deletes, then updates, then additions). */
  applyTargets?(accountId: string, level: TargetLevel, changes: TargetChanges): Promise<MutationResult>;
  /** Sends the targeting changes as Microsoft's "Targets" criterions (deletes, then updates, then additions). */
  applyCampaignTargets?(accountId: string, campaignId: string, changes: TargetChanges): Promise<MutationResult>;
  /** Places by their English names (e.g. "Denmark", "Region Zealand"), from Microsoft's locations file. */
  findLocations?(accountId: string, names: string[]): Promise<GeoLocation[]>;
  /** The location intent of a campaign (null: Microsoft's default, people in or interested in). */
  getLocationIntent?(accountId: string, campaignId: string): Promise<{ id: string | null; intent: LocationIntent }>;
  setLocationIntent?(accountId: string, campaignId: string, intent: LocationIntent): Promise<MutationResult>;
  /** Creates sitelinks / promotions in the account's library (ids in order) … */
  addAdExtensions?(accountId: string, extensions: NewAdExtension[]): Promise<MutationResult>;
  /** … and attaches them to campaigns or ad groups. */
  associateAdExtensions?(accountId: string, pairs: { extensionId: string; entityId: string }[], level: ExtensionReadLevel): Promise<MutationResult>;
  /** Detaches them again (the extension stays in the library). */
  removeAdExtensionAssociations?(accountId: string, pairs: { extensionId: string; entityId: string }[], level: ExtensionReadLevel): Promise<MutationResult>;
  /** The extensions of a kind attached to the account / these campaigns / ad groups. */
  listAdExtensionAssociations?(accountId: string, kind: AdExtensionKind, level: ExtensionReadLevel, entityIds: string[]): Promise<AdExtensionAttachment[]>;
  /** Every extension of a kind in the account's library, attached or not. */
  listAdExtensions?(accountId: string, kind: AdExtensionKind): Promise<AdExtensionInfo[]>;
  /** Every product id in the Merchant Center catalogue (lower case) with its title. */
  catalogItems?(accountId: string): Promise<Map<string, { id: string; title: string | null }>>;
  /** The whole Merchant Center feed with approval status per product – also products that never showed or sold. */
  merchantFeed?(accountId: string, signal?: AbortSignal): Promise<MerchantFeed>;
  /** The customer's Microsoft Merchant Center stores (for Shopping campaigns). */
  listStores?(accountId: string): Promise<MerchantStore[]>;
  updateAdGroups(accountId: string, campaignId: string, patches: AdGroupPatch[]): Promise<MutationResult>;
  addKeywords(accountId: string, adGroupId: string, keywords: NewKeyword[]): Promise<MutationResult>;
  updateKeywords(accountId: string, adGroupId: string, patches: KeywordPatch[]): Promise<MutationResult>;
  deleteKeywords(accountId: string, adGroupId: string, keywordIds: string[]): Promise<MutationResult>;
  addNegativeKeywords(accountId: string, entityType: NegativeEntityType, entityId: string, keywords: NegativeKeyword[]): Promise<MutationResult>;
  deleteNegativeKeywords(accountId: string, entityType: NegativeEntityType, entityId: string, ids: string[]): Promise<MutationResult>;
  createResponsiveSearchAd(accountId: string, adGroupId: string, ad: NewResponsiveSearchAd): Promise<MutationResult>;
  updateAds(accountId: string, adGroupId: string, patches: AdPatch[]): Promise<MutationResult>;

  runReport(accountId: string, spec: ReportSpec, signal?: AbortSignal): Promise<ReportRow[]>;
  /**
   * Every product that had any activity in the period or the one before (Microsoft's
   * product report, plus status from Merchant Center where available). Filtering to the
   * products worth showing happens in bing/products.ts.
   */
  productPerformance?(accountId: string, range: DateRange, signal?: AbortSignal): Promise<ProductPerformance[]>;
  /** Only the period's product report (no period before, no catalogue) – e.g. which products converted on one day. */
  productsInRange?(accountId: string, range: DateRange, signal?: AbortSignal): Promise<ProductPerformance[]>;
  /** The products one campaign showed in the period (impressions per item id and ad group / asset group). */
  shownProducts?(accountId: string, campaignId: string, range: DateRange, signal?: AbortSignal): Promise<ShownProduct[]>;
  /** `location`: a country name in English (default Denmark). */
  keywordIdeas(accountId: string, input: { queries: string[]; url?: string; language?: string; location?: string; limit?: number }): Promise<KeywordIdea[]>;
  budgetOpportunities(accountId: string, campaignId?: string): Promise<BudgetOpportunity[]>;
  /** Monthly search counts on Microsoft's network (Ad Insight GetHistoricalSearchCount). */
  searchVolumes?(accountId: string, keywords: string[], opts?: { language?: string; countryCode?: string; months?: number }): Promise<SearchVolume[]>;
  /** Suggested bids with estimated traffic (Ad Insight GetEstimatedBidByKeywords). */
  bidEstimates?(
    accountId: string,
    keywords: { text: string; matchType: string }[],
    opts?: { campaignId?: string; adGroupId?: string; language?: string; location?: string },
  ): Promise<KeywordBidEstimate[]>;
  /** Who else shows up in the same auctions (Ad Insight GetAuctionInsightData). */
  auctionInsights?(accountId: string, level: 'Account' | 'Campaign' | 'AdGroup' | 'Keyword', ids: string[], range: { from: string; to: string }): Promise<AuctionCompetitor[]>;

  /** Raw call to any Microsoft Advertising REST v13 operation (live only). */
  rawRequest(accountId: string, service: MsService, path: string, method: 'GET' | 'POST' | 'PUT' | 'DELETE', body?: unknown): Promise<unknown>;
}

export interface MerchantFeedItem {
  /** Offer id (lower case). */
  id: string;
  title: string | null;
  price: number | null;
  availability: string | null;
  link: string | null;
  status: 'approved' | 'warning' | 'disapproved';
  issues: string[];
}

export interface MerchantFeed {
  stores: MerchantStore[];
  items: MerchantFeedItem[];
  /** False when Microsoft's product status API is not open for the account – then only the catalogue is here. */
  statusesAvailable: boolean;
}
