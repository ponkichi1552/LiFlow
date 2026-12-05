import { expand, extract } from '@noble/hashes/hkdf.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils.js';
import { deriveManualAead } from '../../../server/appliance-care-api/src/manual-hpke.mjs';
import {
  sharedDocumentDigest, validateDeviceSecretIdentity, type DeviceSecretIdentity, type SharingCryptoGateway,
} from './crypto.ts';
import { assertJsonRecord, assertSharedIdentifier, canonicalJson } from './operations.ts';
import {
  createXWingDeviceCapability, isLowerHexKey, snapshotXWingDeviceCapability, validateXWingScope,
  xwingPublicKeyBytes, type XWingDeviceCapability, type XWingScope,
} from './xwing-device-capability.ts';

export { createXWingDeviceCapability, verifyXWingDeviceCapability, xwingPublicKeyBytes,
  type XWingDeviceCapability, type XWingScope } from './xwing-device-capability.ts';

export const xwingSeedBytes = 32;
export const xwingCiphertextBytes = 1120;
export const xwingResultBytes = xwingCiphertextBytes + 32;
const tagBytes = 16;
const deliverySuite = 'liflow-xwing-hpke-aes256gcm-v1';
const utf8 = new TextEncoder();

export interface XWingKemGateway {
  publicKey(seed: Uint8Array): Promise<Uint8Array>;
  encapsulate(publicKey: Uint8Array): Promise<Uint8Array>;
  decapsulate(ciphertext: Uint8Array, seed: Uint8Array): Promise<Uint8Array>;
}
export interface XWingDelivery {
  suite: typeof deliverySuite;
  encapsulation: string;
  ciphertext: string;
}

function sized(value: Uint8Array, length: number): boolean {
  return value instanceof Uint8Array && value.length === length;
}
const kdf = {
  extract: (salt: Uint8Array, input: Uint8Array) => extract(sha256, input, salt),
  expand: (key: Uint8Array, info: Uint8Array, length: number) => expand(sha256, key, info, length),
};
function deliveryContext(context: Readonly<Record<string, unknown>>) {
  assertJsonRecord(context);
  const info = utf8.encode(canonicalJson({ purpose: 'liflow-device-key-delivery-v1', suite: deliverySuite, context }));
  if (info.length > 4096) throw new Error('X-Wing delivery context is too large');
  return info;
}
function validatePlaintextLength(length: number) {
  if (!Number.isInteger(length) || length < 1 || length > 256) throw new Error('Invalid X-Wing delivery length');
}

/** The caller authenticates the envelope against the sender's current signed authority. */
export async function sealXWingDelivery(crypto: SharingCryptoGateway, kem: XWingKemGateway, recipientPublicKey: Uint8Array,
  context: Readonly<Record<string, unknown>>, plaintext: Uint8Array): Promise<XWingDelivery> {
  if (!sized(recipientPublicKey, xwingPublicKeyBytes) || !recipientPublicKey.some(value => value !== 0) || !(plaintext instanceof Uint8Array)) {
    throw new Error('Invalid X-Wing delivery input');
  }
  validatePlaintextLength(plaintext.length);
  const info = deliveryContext(context);
  const input = Uint8Array.from(plaintext);
  let packed: Uint8Array | undefined;
  let key: Uint8Array | undefined;
  try {
    packed = await kem.encapsulate(Uint8Array.from(recipientPublicKey));
    if (!sized(packed, xwingResultBytes)) throw new Error('Invalid X-Wing encapsulation result');
    const encapsulation = bytesToHex(packed.subarray(0, xwingCiphertextBytes));
    const aead = deriveManualAead(packed.subarray(xwingCiphertextBytes), info, kdf, true);
    key = aead.key;
    const sealed = await crypto.encrypt(key, aead.nonce, input, info);
    if (!sized(sealed, input.length + tagBytes)) throw new Error('Invalid X-Wing encrypted delivery');
    return { suite: deliverySuite, encapsulation, ciphertext: bytesToHex(sealed) };
  } finally {
    input.fill(0);
    packed?.fill(0);
    key?.fill(0);
  }
}
export async function openXWingDelivery(crypto: SharingCryptoGateway, kem: XWingKemGateway, recipientSeed: Uint8Array,
  context: Readonly<Record<string, unknown>>, value: unknown, expectedPlaintextBytes: number): Promise<Uint8Array> {
  validatePlaintextLength(expectedPlaintextBytes);
  assertJsonRecord(value);
  const { suite, encapsulation, ciphertext } = value;
  if (!sized(recipientSeed, xwingSeedBytes) || Object.keys(value).sort().join(',') !== 'ciphertext,encapsulation,suite'
    || suite !== deliverySuite || !isLowerHexKey(encapsulation, xwingCiphertextBytes) || !isLowerHexKey(ciphertext, expectedPlaintextBytes + tagBytes)) {
    throw new Error('Invalid X-Wing encrypted delivery');
  }
  const info = deliveryContext(context);
  const seed = Uint8Array.from(recipientSeed);
  let shared: Uint8Array | undefined;
  let key: Uint8Array | undefined;
  try {
    shared = await kem.decapsulate(hexToBytes(encapsulation), seed);
    if (!sized(shared, 32)) throw new Error('Invalid X-Wing decapsulation result');
    const aead = deriveManualAead(shared, info, kdf, true);
    key = aead.key;
    const plaintext = await crypto.decrypt(key, aead.nonce, hexToBytes(ciphertext), info);
    if (!sized(plaintext, expectedPlaintextBytes)) {
      plaintext.fill(0);
      throw new Error('Invalid X-Wing plaintext length');
    }
    return plaintext;
  } finally {
    seed.fill(0);
    shared?.fill(0);
    key?.fill(0);
  }
}

export function createXWingDeviceKeyVault(vault: { getItem(key: string): Promise<string | null>; setItem(key: string, value: string): Promise<void> },
  crypto: Pick<SharingCryptoGateway, 'randomBytes'>, kem: XWingKemGateway) {
  function key(capability: XWingDeviceCapability) {
    const { scope, userId, deviceId } = capability.body;
    return `xwing-seed:${scope}:${userId}:${deviceId}:${sharedDocumentDigest(capability.body)}`;
  }
  return {
    async create(scope: XWingScope, userId: string, identity: DeviceSecretIdentity): Promise<XWingDeviceCapability> {
      validateXWingScope(scope);
      assertSharedIdentifier(userId);
      const device = validateDeviceSecretIdentity(identity);
      const seed = await crypto.randomBytes(xwingSeedBytes);
      try {
        if (!sized(seed, xwingSeedBytes) || !seed.some(value => value !== 0)) throw new Error('Invalid secure X-Wing seed');
        const publicKey = await kem.publicKey(seed);
        const capability = createXWingDeviceCapability(scope, userId, device, publicKey);
        await vault.setItem(key(capability), bytesToHex(seed));
        return capability;
      } finally { seed.fill(0); }
    },
    async loadSeed(value: XWingDeviceCapability): Promise<Uint8Array | null> {
      const capability = snapshotXWingDeviceCapability(value);
      const saved = await vault.getItem(key(capability));
      if (saved === null) return null;
      if (!isLowerHexKey(saved, xwingSeedBytes)) throw new Error('Invalid stored X-Wing seed');
      const seed = hexToBytes(saved);
      try {
        const publicKey = await kem.publicKey(seed);
        if (!sized(publicKey, xwingPublicKeyBytes) || bytesToHex(publicKey) !== capability.body.publicKey) {
          throw new Error('Stored X-Wing seed does not match the published key');
        }
        return seed;
      } catch (error) {
        seed.fill(0);
        throw error;
      }
    },
  };
}
