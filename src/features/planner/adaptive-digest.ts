import { sharedDocumentDigest } from '../sharing/crypto.ts';

const digestsByPersistedJson = new Map<string, string>();
const maximumCachedCharacters = 256 * 1024;
let cachedCharacters = 0;

/** Private optional fields use their persisted JSON representation. Shared signed-payload validation stays strict. */
export function adaptivePersonalDigest(value: unknown): string {
  const encoded = JSON.stringify(value, (_key, part: unknown) => {
    if (typeof part === 'number' && !Number.isFinite(part) || typeof part === 'function' || typeof part === 'symbol' || typeof part === 'bigint') throw new Error('個人予定の計算値を確認してください。');
    return part;
  });
  if (encoded === undefined) throw new Error('個人予定の計算値を確認してください。');
  // Replaying stored history supplies the same serialized events and revisions.
  // Validate each serialization as usual and reuse canonicalization only for identical bytes.
  const cached = digestsByPersistedJson.get(encoded);
  if (cached !== undefined) return cached;
  const digest = sharedDocumentDigest(JSON.parse(encoded));
  if (encoded.length <= 4096) {
    while (digestsByPersistedJson.size >= 1024 || cachedCharacters + encoded.length > maximumCachedCharacters) {
      const oldest = digestsByPersistedJson.keys().next().value!;
      digestsByPersistedJson.delete(oldest);
      cachedCharacters -= oldest.length;
    }
    digestsByPersistedJson.set(encoded, digest);
    cachedCharacters += encoded.length;
  }
  return digest;
}
