import { describe, expect, it } from 'vitest';
import { newHost } from '../host-form.svelte';
import type { Host } from '../types';
import { createdText, keyTypeLabel, rsaBits, usedBy, usedText } from './keys-view';

/** An ssh-rsa public key line with a modulus of `bits` bits. */
function rsaKey(bits: number): string {
  const field = (bytes: number[]) => [
    (bytes.length >>> 24) & 0xff,
    (bytes.length >>> 16) & 0xff,
    (bytes.length >>> 8) & 0xff,
    bytes.length & 0xff,
    ...bytes,
  ];
  const modulus = [0, 0x80, ...new Array<number>(bits / 8 - 1).fill(0x11)];
  const blob = [
    ...field([...'ssh-rsa'].map((c) => c.charCodeAt(0))),
    ...field([1, 0, 1]),
    ...field(modulus),
  ];
  return `ssh-rsa ${btoa(String.fromCharCode(...blob.map((byte) => byte & 0xff)))} me`;
}

const host = (id: string, auth: Host['auth'], over: Partial<Host> = {}): Host => ({
  ...newHost(),
  id,
  name: id,
  auth,
  ...over,
});

describe('the Keys page view', () => {
  it('labels a key by its type, reading the size of an RSA modulus', () => {
    expect(keyTypeLabel('ssh-ed25519')).toBe('ED25519');
    expect(keyTypeLabel('ecdsa-sha2-nistp256')).toBe('ECDSA 256');
    expect(rsaBits(rsaKey(2048))).toBe(2048);
    expect(rsaBits(rsaKey(4096))).toBe(4096);
    expect(keyTypeLabel('ssh-rsa', rsaKey(4096))).toBe('RSA 4096');
    expect(keyTypeLabel('ssh-rsa', 'ssh-rsa not-base64')).toBe('RSA');
    expect(rsaBits('')).toBeNull();
  });

  it('finds the hosts that sign in with an identity', () => {
    const hosts = [
      host('a', { type: 'private_key', identity_id: 'k1' }),
      host('b', { type: 'private_key', identity_id: 'k2' }),
      host('c', { type: 'private_key', identity_id: 'k1' }, { deleted: true }),
      host('d', { type: 'password' }),
    ];
    expect(usedBy('k1', hosts).map((entry) => entry.id)).toEqual(['a']);
    expect(usedText(0)).toBe('Not used yet');
    expect(usedText(1)).toBe('Used by 1 host');
    expect(usedText(3)).toBe('Used by 3 hosts');
  });

  it('writes the creation date, and nothing for a bad one', () => {
    expect(createdText('2026-11-14T10:00:00Z')).toMatch(/^Nov 1[34], 2026$/u);
    expect(createdText('not a date')).toBe('');
  });
});
