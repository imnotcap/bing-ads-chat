import { describe, expect, it } from 'vitest';
import type { ProductTreeNode } from '@/bing/types';
import { excludedInGroup } from '@/features/products/exclusions';
import { adGroupLink, campaignLink } from '@/lib/adsLinks';

const node = (o: Partial<ProductTreeNode>): ProductTreeNode => ({ id: '1', parentId: null, group: 'g', unit: true, excluded: false, operand: 'Id', attribute: '', ...o });

describe('excludedInGroup', () => {
  it('uses the product\'s own node first, case-insensitively', () => {
    const nodes = [node({ attribute: 'ABC', excluded: true }), node({ id: '2', attribute: 'x', excluded: false }), node({ id: '3', attribute: '', excluded: false })];
    expect(excludedInGroup(nodes, 'abc')).toBe(true);
    expect(excludedInGroup(nodes, 'x')).toBe(false);
  });
  it('falls back to an excluded "alt andet"', () => {
    expect(excludedInGroup([node({ attribute: 'a' }), node({ id: '2', attribute: '', excluded: true })], 'zzz')).toBe(true);
    expect(excludedInGroup([node({ attribute: 'a' })], 'zzz')).toBe(false);
  });
});

describe('ads links', () => {
  it('builds links with account and customer ids', () => {
    const ids = { accountId: '11', customerId: '22' };
    expect(campaignLink(ids, '5')).toContain('aid=11&cid=22&campaignId=5');
    expect(adGroupLink(ids, '5', '6')).toContain('adGroupId=6');
  });
});
