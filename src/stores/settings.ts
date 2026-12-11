import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import type { ConnectorId } from '@/ai/connectors';
import type { Effort, ModelId, ModelInfo } from '@/ai/models';
import type { DatePreset } from '@/lib/format';
import { DEFAULT_LIMITS, type BranchLimits } from '@/ai/branchLimits';
import { DEFAULT_PRODUCT_COLUMNS } from '@/features/products/defaults';
import type { RoasScale } from '@/features/dashboard/daily';

/**
 * Microsoft Advertising's budget and limits – a local mirror of the shared branch limits
 * (src/ai/branchLimits.ts, Indstillinger → Budget og grænser), so the guardrails, the
 * budget watch and the insights keep working offline. Every change needs the user's
 * approval on an approval card – there is no mode where the assistant acts on its own.
 */
export type SpendRules = BranchLimits;

export interface AiSettings {
  model: ModelId;
  effort: Effort;
  showThinking: boolean;
  usdToDkk: number;
  maxToolRounds: number;
  /** Models users may pick (set by the admin). Empty = all. */
  enabledModels: ModelId[];
  /** Gemini models added by the admin (with their prices). */
  customModels: ModelInfo[];
  /** Connectors switched on/off in the chat field. */
  connectors: Partial<Record<ConnectorId, boolean>>;
  /** Offer a follow-up (planning card + Outlook reminder) after the assistant changes something. */
  followUps: boolean;
  /** Also add follow-ups to the Outlook calendar (pre-ticked on the follow-up card). */
  followUpOutlook: boolean;
  /** Also mail follow-ups to the signed-in user (pre-ticked on the follow-up card). */
  followUpMail: boolean;
}

export interface BusinessProfile {
  companyName: string;
  website: string;
  description: string;
  targetCpa: number | null;
  targetRoas: number | null;
  grossMarginPct: number | null;
  /** Days from click to (nearly all) conversions – how long to wait after a change, and the newest days left out of CPA/ROAS. Missing = 7. */
  conversionCycleDays?: number | null;
  toneOfVoice: string;
  instructions: string;
}

export interface Appearance {
  animations: 'system' | 'full' | 'reduced';
  clickSpark: boolean;
  insightsPanel: boolean;
  /** Which sections of the insights panel are expanded. */
  insightSections: Record<string, boolean>;
  sidebarCollapsed: boolean;
  /** Closing the window keeps the app running in the system tray. */
  closeToTray: boolean;
  /** Dashboard sidebar: collapsed categories. */
  navCollapsed: Record<string, boolean>;
  /** Dashboard sidebar: categories hidden with the eye (e.g. Paid for the SEO team). */
  navHidden: string[];
  /** Planning board cards: compact (text and icons) or detailed (description, checklist, people). */
  boardCards: 'simple' | 'detailed';
  /** Produkter: the table's columns, in order (see features/products/columns.tsx). */
  productColumns: string[];
}

export const DEFAULT_SPEND_RULES: SpendRules = DEFAULT_LIMITS;

/** The agents that run in the app each weekday morning (src/agents). */
export interface AgentSettings {
  followUp: boolean;
  searchTerms: boolean;
  periods: boolean;
  rejections: boolean;
  stock: boolean;
  /** Meta-vagt: tired ads, limited learning, tracking and the monthly budget in Meta Ads. */
  meta: boolean;
}

interface SettingsState {
  agents: AgentSettings;
  setAgents: (patch: Partial<AgentSettings>) => void;
  spend: SpendRules;
  ai: AiSettings;
  business: BusinessProfile;
  appearance: Appearance;
  datePreset: DatePreset;
  onboarded: boolean;
  /** Overblik and Dagligt overblik: without the brand campaigns, and (Overblik) what a period is compared with. */
  excludeBrand: boolean;
  setExcludeBrand: (v: boolean) => void;
  compareWith: 'previous' | 'lastYear';
  setCompareWith: (v: 'previous' | 'lastYear') => void;
  /** Dagligt overblik "Ekskl. brand": the brand campaigns per ad account (missing = names containing "brand"). */
  brandCampaigns: Record<string, string[]>;
  setBrandCampaigns: (accountId: string, ids: string[] | null) => void;
  /** Dagligt overblik: where ROAS turns from red to green, per ad account (features/dashboard/daily.ts). */
  roasScales: Record<string, RoasScale>;
  setSpend: (patch: Partial<SpendRules>) => void;
  setAi: (patch: Partial<AiSettings>) => void;
  setBusiness: (patch: Partial<BusinessProfile>) => void;
  setAppearance: (patch: Partial<Appearance>) => void;
  setDatePreset: (p: DatePreset) => void;
  setOnboarded: (v: boolean) => void;
  /** null = back to the default scale. */
  setRoasScale: (accountId: string, scale: RoasScale | null) => void;
}

export const useSettings = create<SettingsState>()(
  persist(
    (set) => ({
      agents: { followUp: true, searchTerms: true, periods: true, rejections: true, stock: true, meta: true },
      setAgents: (patch) => set((s) => ({ agents: { ...s.agents, ...patch } })),
      spend: DEFAULT_SPEND_RULES,
      ai: { model: 'claude-opus-5-5', effort: 'medium', showThinking: true, usdToDkk: 6.9, maxToolRounds: 30, enabledModels: [], customModels: [], connectors: {}, followUps: true, followUpOutlook: true, followUpMail: true },
      business: {
        companyName: '',
        website: '',
        description: '',
        targetCpa: null,
        targetRoas: null,
        grossMarginPct: null,
        conversionCycleDays: 7,
        toneOfVoice: '',
        instructions: '',
      },
      appearance: {
        animations: 'full',
        clickSpark: false,
        insightsPanel: true,
        insightSections: { kpis: true, budget: true, alerts: true, campaigns: false },
        sidebarCollapsed: false,
        closeToTray: true,
        navCollapsed: {},
        navHidden: [],
        boardCards: 'detailed',
        productColumns: DEFAULT_PRODUCT_COLUMNS,
      },
      datePreset: 'last30',
      onboarded: false,
      roasScales: {},
      setSpend: (patch) => set((s) => ({ spend: { ...s.spend, ...patch } })),
      setAi: (patch) => set((s) => ({ ai: { ...s.ai, ...patch } })),
      setBusiness: (patch) => set((s) => ({ business: { ...s.business, ...patch } })),
      setAppearance: (patch) => set((s) => ({ appearance: { ...s.appearance, ...patch } })),
      setDatePreset: (datePreset) => set({ datePreset }),
      setOnboarded: (onboarded) => set({ onboarded }),
      excludeBrand: false,
      setExcludeBrand: (excludeBrand) => set({ excludeBrand }),
      compareWith: 'previous',
      setCompareWith: (compareWith) => set({ compareWith }),
      brandCampaigns: {},
      setBrandCampaigns: (accountId, ids) =>
        set((s) => {
          const { [accountId]: _old, ...rest } = s.brandCampaigns;
          return { brandCampaigns: ids ? { ...rest, [accountId]: ids } : rest };
        }),
      setRoasScale: (accountId, scale) =>
        set((s) => {
          const { [accountId]: _old, ...rest } = s.roasScales;
          return { roasScales: scale ? { ...rest, [accountId]: scale } : rest };
        }),
    }),
    {
      name: 'bac.settings',
      version: 6,
      // v2: simpler design – click sparks are opt-in.
      // v3: the aurora background is gone, and animations no longer follow Windows by
      //     default (with Windows' animation effects off the orb and ASCII stood still).
      // v4: web search back on – the assistant checks landing pages and competitors online.
      // v5: Produkter has a Budstrategi column – put it after Status in a saved column list.
      // v6: Produkter has an Ekskluderet column – put it after Status in a saved column list.
      migrate: (persisted, version) => {
        const p = (persisted ?? {}) as Partial<SettingsState>;
        if (version < 2 && p.appearance) p.appearance = { ...p.appearance, clickSpark: false };
        if (version < 3 && p.appearance) {
          const { auroraBackground: _removed, ...appearance } = p.appearance as SettingsState['appearance'] & { auroraBackground?: boolean };
          p.appearance = { ...appearance, animations: appearance.animations === 'reduced' ? 'reduced' : 'full' };
        }
        if (version < 4 && p.ai?.connectors) {
          const { web: _web, ...connectors } = p.ai.connectors;
          p.ai = { ...p.ai, connectors };
        }
        if (version < 5 && p.appearance?.productColumns && !p.appearance.productColumns.includes('bidStrategy')) {
          const cols = [...p.appearance.productColumns];
          const at = cols.indexOf('status');
          cols.splice(at >= 0 ? at + 1 : cols.length, 0, 'bidStrategy');
          p.appearance = { ...p.appearance, productColumns: cols };
        }
        if (version < 6 && p.appearance?.productColumns && !p.appearance.productColumns.includes('exclusion')) {
          const cols = [...p.appearance.productColumns];
          const at = cols.indexOf('status');
          cols.splice(at >= 0 ? at + 1 : cols.length, 0, 'exclusion');
          p.appearance = { ...p.appearance, productColumns: cols };
        }
        return p as SettingsState;
      },
      merge: (persisted, current) => {
        const p = (persisted ?? {}) as Partial<SettingsState>;
        return {
          ...current,
          ...p,
          spend: { ...current.spend, ...p.spend },
          agents: { ...current.agents, ...p.agents },
          ai: { ...current.ai, ...p.ai },
          business: { ...current.business, ...p.business },
          appearance: { ...current.appearance, ...p.appearance },
          brandCampaigns: { ...current.brandCampaigns, ...p.brandCampaigns },
        };
      },
    },
  ),
);
