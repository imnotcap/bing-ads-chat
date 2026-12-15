import { describe, expect, it } from 'vitest';
import { parseNumber } from '@/components/ui/input';

describe('parseNumber', () => {
  it('reads prices with comma or dot as decimal separator', () => {
    expect(parseNumber('20.05', true)).toBe(20.05);
    expect(parseNumber('20,05', true)).toBe(20.05);
    expect(parseNumber('15', true)).toBe(15);
  });
  it('keeps dots as thousands separators for ordinary numbers', () => {
    expect(parseNumber('1.500')).toBe(1500);
    expect(parseNumber('1.500,50')).toBe(1500.5);
  });
});

import { plainError } from '@/ai/userErrors';
describe('plainError after reading back', () => {
  it('keeps what reading back showed, without the hint for the assistant', () => {
    const t = plainError('Microsoft Advertising (400): The request message is null. (NullRequest) Genlæst bagefter: intet af det er slået igennem.\n\nWhat this means: Microsoft could not read the body.').text;
    expect(t).toMatch(/Genlæst bagefter: intet af det er slået igennem\.$/);
    expect(t).not.toMatch(/What this means/);
  });
});
