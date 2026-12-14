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
