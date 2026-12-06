import { describe, expect, it } from 'vitest';
import { hostHue, hostInitials } from './host-avatar';

describe('the avatar of a host', () => {
  it('takes two letters from the first two words, or the first two of one word', () => {
    expect(hostInitials('atlas-prod')).toBe('AP');
    expect(hostInitials('db-replica-2')).toBe('DR');
    expect(hostInitials('pi garage')).toBe('PG');
    expect(hostInitials('archive')).toBe('AR');
    expect(hostInitials('x')).toBe('X');
    expect(hostInitials('---')).toBe('?');
  });

  it('keeps non-Latin letters whole', () => {
    expect(hostInitials('сервер-один')).toBe('СО');
  });

  it('gives the same name the same hue, in range, whatever its case', () => {
    expect(hostHue('atlas-prod')).toBe(hostHue('Atlas-Prod '));
    for (const name of ['a', 'atlas-prod', 'db-replica-2', 'сервер']) {
      const hue = hostHue(name);
      expect(hue).toBeGreaterThanOrEqual(0);
      expect(hue).toBeLessThan(360);
    }
    expect(hostHue('atlas-prod')).not.toBe(hostHue('relay-edge'));
  });
});
