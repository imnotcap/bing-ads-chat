import { describe, expect, it } from 'vitest';
import { adExtensionType, mergeReadParts, normalizeRawBody, oversizedIdList } from '@/ai/tools/write';
import { findOperation } from '@/bing/msOperations';
import { plainError, rawCallLabel } from '@/ai/userErrors';

const query = findOperation('campaign', 'POST', 'AdExtensionsAssociations/Query')!;

describe('raw Microsoft calls are fixed before they are sent', () => {
  it('fixes field case, ids as text and the extension/association type spellings', () => {
    const out = normalizeRawBody(query, { accountId: '139051382', adExtensionType: 'Sitelink', associationType: 'campaigns', entityIds: ['1', '2'] }, true);
    expect(out).toEqual({ AccountId: 139051382, AdExtensionType: 'SitelinkAdExtension', AssociationType: 'Campaign', EntityIds: [1, 2] });
  });
  it('knows the old and the free-text names of extension types', () => {
    expect(adExtensionType('Sitelink2AdExtension')).toBe('SitelinkAdExtension');
    expect(adExtensionType('sitelinks')).toBe('SitelinkAdExtension');
    expect(adExtensionType('Callout')).toBe('CalloutAdExtension');
    expect(adExtensionType('PromotionAdExtension')).toBe('PromotionAdExtension');
    expect(adExtensionType('Banana')).toBeNull();
    expect(normalizeRawBody(query, { AccountId: 1, AdExtensionType: 'Sitelink, Callout', AssociationType: 'Campaign', EntityIds: [1] }, true)!.AdExtensionType).toBe('SitelinkAdExtension, CalloutAdExtension');
  });
  it('refuses an unknown value with the valid ones instead of sending it', () => {
    expect(() => normalizeRawBody(query, { AccountId: 1, AdExtensionType: 'Banana', AssociationType: 'Campaign', EntityIds: [1] }, true)).toThrow(/SitelinkAdExtension/);
    expect(() => normalizeRawBody(query, { AccountId: 1, AdExtensionType: 'Sitelink', AssociationType: 'Keyword', EntityIds: [1] }, true)).toThrow(/Account, Campaign, AdGroup/);
  });
  it('converts nested ids too, but leaves other text alone', () => {
    const del = findOperation('campaign', 'DELETE', 'AdExtensionsAssociations')!;
    const out = normalizeRawBody(del, { AccountId: 1, AssociationType: 'Campaign', AdExtensionIdToEntityIdAssociations: [{ AdExtensionId: '55', EntityId: '66' }] }, false);
    expect(out!.AdExtensionIdToEntityIdAssociations).toEqual([{ AdExtensionId: 55, EntityId: 66 }]);
  });
  it('sends a read with more than 100 ids in parts', () => {
    expect(oversizedIdList(query, { EntityIds: Array.from({ length: 150 }, (_, i) => i) })).toEqual({ key: 'EntityIds', max: 100 });
    expect(oversizedIdList(query, { EntityIds: [1, 2] })).toBeNull();
    expect(mergeReadParts([{ AdExtensionAssociationCollection: [1], PartialErrors: [] }, { AdExtensionAssociationCollection: [2], PartialErrors: [] }])).toEqual({ AdExtensionAssociationCollection: [1, 2], PartialErrors: [] });
  });
});

describe('errors and labels the user understands', () => {
  it('puts Microsoft errors in plain Danish and keeps the technical message', () => {
    const e = plainError('Microsoft Advertising (400): The request message is null. (NullRequest)');
    expect(e.text).toMatch(/kunne ikke læse kaldet/);
    expect(e.technical).toMatch(/NullRequest/);
    expect(plainError('Microsoft Advertising (400): Something odd (1234)').text).toMatch(/Microsoft afviste kaldet/);
    expect(plainError('Kampagnen findes ikke.')).toEqual({ text: 'Kampagnen findes ikke.', technical: null });
  });
  it('names raw calls by what they do', () => {
    expect(rawCallLabel('POST', 'AdExtensionsAssociations/Query')).toBe('Microsoft Ads · Læser udvidelsernes tilknytninger (sitelinks m.m.)');
    expect(rawCallLabel('DELETE', 'AdExtensionsAssociations')).toMatch(/Fjerner/);
    expect(rawCallLabel('POST', 'AdExtensionsAssociations/Set')).toMatch(/Tilknytter/);
    expect(rawCallLabel('POST', 'CampaignCriterions')).toBe('Microsoft Ads · Tilføjer kampagnens målretning');
  });
});

describe('sitelinks are not changed through the raw API', () => {
  it('refuses adding a sitelink extension or attaching one, and points to the sitelink tools', async () => {
    const { getTool } = await import('@/ai/tools');
    const { DemoBackend } = await import('@/bing/demo/backend');
    const { DEFAULT_SPEND_RULES } = await import('@/stores/settings');
    const demo = new DemoBackend(0);
    const backend = Object.assign(Object.create(Object.getPrototypeOf(demo)), demo, {
      rawRequest: async (_a: string, _s: string, path: string) => (path === 'AdExtensions/QueryByIds' ? { AdExtensions: [{ Id: 55, Type: 'SitelinkAdExtension' }] } : {}),
    });
    const ctx = { backend, accountId: '1000001', currency: 'DKK', rules: DEFAULT_SPEND_RULES, defaultPreset: 'last30' as const, memo: new Map() };
    const t = getTool('microsoft_ads_api')!;
    if (t.kind !== 'write') throw new Error('x');
    await expect(
      t.plan(t.schema.parse({ service: 'campaign', method: 'POST', path: 'AdExtensionsAssociations/Set', body: { AccountId: 1000001, AssociationType: 'Campaign', AdExtensionIdToEntityIdAssociations: [{ AdExtensionId: '55', EntityId: '101' }] }, reason: 'x' }), ctx),
    ).rejects.toThrow(/add_sitelinks, add_callouts, add_price_extension og remove_sitelinks/);
    await expect(
      t.plan(t.schema.parse({ service: 'campaign', method: 'POST', path: 'AdExtensions', body: { AccountId: 1000001, AdExtensions: [{ Type: 'SitelinkAdExtension', DisplayText: 'X', FinalUrls: ['https://a.dk'] }] }, reason: 'x' }), ctx),
    ).rejects.toThrow(/add_sitelinks/);
  });
});
