import type { Host } from '../types';
import { uiCount, uiText } from '../i18n/ui-text';

/**
 * What the Keys page says about an identity: the type badge (`ED25519`,
 * `RSA 4096`), which hosts use it, and when it was made. Pure.
 */

/** The bits of the modulus of an `ssh-rsa` public key line, or null when it cannot be read. */
export function rsaBits(publicKey: string): number | null {
  const encoded = publicKey.split(/\s+/u)[1];
  if (!encoded) return null;
  let blob: Uint8Array;
  try {
    blob = Uint8Array.from(atob(encoded), (char) => char.charCodeAt(0));
  } catch {
    return null;
  }
  const fields: Uint8Array[] = [];
  let at = 0;
  while (at + 4 <= blob.length && fields.length < 3) {
    const length =
      ((blob[at] << 24) | (blob[at + 1] << 16) | (blob[at + 2] << 8) | blob[at + 3]) >>> 0;
    at += 4;
    if (at + length > blob.length) return null;
    fields.push(blob.subarray(at, at + length));
    at += length;
  }
  const modulus = fields[2];
  if (!modulus || modulus.length === 0) return null;
  let start = 0;
  while (start < modulus.length - 1 && modulus[start] === 0) start += 1;
  const lead = modulus[start] ?? 0;
  return (modulus.length - start - 1) * 8 + (32 - Math.clz32(lead));
}

/** `ED25519`, `RSA 4096`, `ECDSA 256`: the badge of a key. */
export function keyTypeLabel(algorithm: string, publicKey = ''): string {
  if (algorithm === 'ssh-ed25519') return 'ED25519';
  if (algorithm === 'ssh-rsa') {
    const bits = rsaBits(publicKey);
    return bits ? `RSA ${bits}` : 'RSA';
  }
  const curve = /^ecdsa-sha2-nistp(\d+)$/u.exec(algorithm);
  if (curve) return `ECDSA ${curve[1]}`;
  return algorithm.replace(/^(sk-)?ssh-/u, '').toUpperCase();
}

/** The hosts that sign in with an identity, by name. */
export function usedBy(identityId: string, hosts: readonly Host[]): Host[] {
  return hosts.filter(
    (host) =>
      !host.deleted && host.auth.type === 'private_key' && host.auth.identity_id === identityId,
  );
}

/** `Used by 2 hosts`, `Used by 1 host`, `Not used yet`. */
export function usedText(count: number): string {
  if (count === 0) return uiText('Not used yet');
  return `${uiText('Used by')} ${uiCount(count, 'host')}`;
}

/** `Nov 14, 2026`: when an identity was made. */
export function createdText(iso: string): string {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return '';
  return new Intl.DateTimeFormat('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  }).format(at);
}
