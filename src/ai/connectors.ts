/**
 * Connectors: the data sources and abilities the assistant may use in a chat.
 * Switched on/off in the chat field (like Claude's "Search and tools"); a disabled
 * connector's tools are left out of the request entirely, and the assistant is told
 * so it can say what to switch on.
 */
import { BarChart3, Globe, PenLine, Search, ShoppingBag, Terminal, type LucideIcon } from '@/components/icons';
import type { Brand } from '@/components/brand/BrandIcon';
import type { AnyTool } from './tools/context';
import { ALL_TOOLS } from './tools';
import { INVENTARLAND_TOOL_NAMES } from './tools/inventarland';
import { META_TOOL_NAMES } from './tools/meta';
import { META_EXPERT_TOOL_NAMES } from './tools/metaExpert';
import { META_MORE_TOOL_NAMES } from './tools/metaMore';

export type ConnectorId = 'msads_read' | 'msads_write' | 'msads_api' | 'meta' | 'inventarland' | 'visuals' | 'web';

export interface Connector {
  id: ConnectorId;
  label: string;
  description: string;
  icon: LucideIcon;
  /** Platform logo shown instead of the icon. */
  brand?: Brand;
  defaultOn: boolean;
  /** Only some AI providers can do it (web search is a Claude server tool). */
  providers?: ('anthropic' | 'google')[];
}

export const CONNECTORS: Connector[] = [
  { id: 'msads_read', label: 'Microsoft Advertising · data', description: 'Kampagner, søgeord, rapporter og forbrug', icon: Search, brand: 'microsoft_ads', defaultOn: true },
  { id: 'msads_write', label: 'Microsoft Advertising · ændringer', description: 'Budgetter, bud, søgeord, annoncer – du godkender hver ændring', icon: PenLine, brand: 'microsoft_ads', defaultOn: true },
  { id: 'msads_api', label: 'Avanceret API-adgang', description: 'Direkte kald til Microsoft Advertising REST API (kræver altid godkendelse)', icon: Terminal, brand: 'microsoft_ads', defaultOn: true },
  { id: 'meta', label: 'Meta Ads · Facebook og Instagram', description: 'Forbrug, køb og ROAS – og pause, aktivering og budget, du godkender', icon: BarChart3, brand: 'meta', defaultOn: true },
  { id: 'inventarland', label: 'Inventarland · webshop', description: 'Webshoppens salg og produkter', icon: ShoppingBag, defaultOn: true },
  { id: 'visuals', label: 'Grafer og tabeller', description: 'Nøgletal, grafer og tabeller i svarene', icon: BarChart3, defaultOn: true },
  { id: 'web', label: 'Websøgning', description: 'Søg og læs på nettet: landingssider, priser, konkurrenter og trends (koster lidt ekstra pr. søgning)', icon: Globe, defaultOn: true, providers: ['anthropic'] },
];

const DISPLAY_ALWAYS = new Set(['suggest_next_steps', 'create_file', 'schedule_follow_up']);
/** Not tied to a connector: training needs approval like every change. */
const ALWAYS = new Set(['train_playbook']);

/** Which connector a tool belongs to (null = always available). */
export function connectorOf(tool: AnyTool): ConnectorId | null {
  if (ALWAYS.has(tool.name)) return null;
  if (tool.name === 'microsoft_ads_api') return 'msads_api';
  if (INVENTARLAND_TOOL_NAMES.has(tool.name)) return 'inventarland';
  if (META_TOOL_NAMES.has(tool.name) || META_EXPERT_TOOL_NAMES.has(tool.name) || META_MORE_TOOL_NAMES.has(tool.name)) return 'meta';
  if (tool.kind === 'write') return 'msads_write';
  if (tool.kind === 'display') return DISPLAY_ALWAYS.has(tool.name) ? null : 'visuals';
  return 'msads_read';
}

export function isConnectorOn(state: Partial<Record<ConnectorId, boolean>>, id: ConnectorId): boolean {
  return state[id] ?? CONNECTORS.find((c) => c.id === id)!.defaultOn;
}

export function enabledTools(state: Partial<Record<ConnectorId, boolean>>): AnyTool[] {
  return ALL_TOOLS.filter((t) => {
    const c = connectorOf(t);
    return c === null || isConnectorOn(state, c);
  });
}

/** Line for the context block, so the assistant knows what is switched off. */
export function connectorContext(state: Partial<Record<ConnectorId, boolean>>, provider: 'anthropic' | 'google'): string {
  const off = CONNECTORS.filter((c) => !isConnectorOn(state, c.id) || (c.providers && !c.providers.includes(provider)));
  if (!off.length) return 'Connectors: all on.';
  return `Connectors switched OFF by the user (their tools are unavailable – don't try to work around it; if one is needed, say which to switch on under the connectors button in the chat field): ${off.map((c) => c.label).join('; ')}.`;
}
