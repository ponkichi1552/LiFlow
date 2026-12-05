import { requireOptionalNativeModule } from 'expo';
import { x25519 } from '@noble/curves/ed25519.js';
import { extract, expand } from '@noble/hashes/hkdf.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, hexToBytes, utf8ToBytes } from '@noble/hashes/utils.js';
import { HYBRID_MANUAL_PUBLIC_KEY_BYTES, HYBRID_MANUAL_UPLOAD, LEGACY_MANUAL_UPLOAD, MANUAL_FIELDS, MANUAL_METADATA_LIMIT,
  MANUAL_TAG_BYTES, manualHpkeInfo, manualUploadAad, manualUploadIdentity } from '../../../server/appliance-care-api/src/manual-upload-contract.mjs';
import { deriveManualAead, deriveManualKemSecret } from '../../../server/appliance-care-api/src/manual-hpke.mjs';
import { nativeSharingCrypto } from '../../platform/sharing/native-crypto';
import { verifyManualContent } from './manual-document';
import type { ApplianceCareApiRequest, UploadedManualInput } from './api-contracts';

const kdf = {
  extract: (salt: Uint8Array, input: Uint8Array) => extract(sha256, input, salt),
  expand: (key: Uint8Array, info: Uint8Array, length: number) => expand(sha256, key, info, length),
};

async function ensureCryptoRandomValues() {
  if (typeof globalThis.crypto?.getRandomValues === 'function') return;
  const { getRandomValues } = await import('expo-crypto');
  if (typeof getRandomValues !== 'function') throw new Error('Native cryptographic randomness is unavailable.');
  if (globalThis.crypto) Object.defineProperty(globalThis.crypto, 'getRandomValues', { value: getRandomValues, configurable: true });
  else Object.defineProperty(globalThis, 'crypto', { value: { getRandomValues }, configurable: true, writable: true });
}

export async function encryptManualUpload(request: ApplianceCareApiRequest & { manual: UploadedManualInput }, owner: string, admission: string) {
  const hybridConfig = process.env.EXPO_PUBLIC_APPLIANCE_CARE_XWING_PUBLIC_KEY;
  const hybrid = hybridConfig !== undefined && hybridConfig !== '';
  const format = hybrid ? HYBRID_MANUAL_UPLOAD : LEGACY_MANUAL_UPLOAD;
  const keyBytes = hybrid ? HYBRID_MANUAL_PUBLIC_KEY_BYTES : 32;
  const configuredKey = (hybrid ? hybridConfig : process.env.EXPO_PUBLIC_APPLIANCE_CARE_UPLOAD_KEY)?.trim();
  if (configuredKey?.length !== keyBytes * 2 || !/^[a-f0-9]+$/u.test(configuredKey)) {
    throw Object.assign(new Error('家電AIの暗号化設定を確認できません。'), { code: 'ANALYSIS_INPUT_SECURITY_UNAVAILABLE' });
  }
  if (!owner || !/^[a-zA-Z0-9_-]{16,100}$/u.test(admission) || request.manual.rightsConfirmed !== true) {
    throw Object.assign(new Error('PDFの受付を確認できません。'), { code: 'INVALID_MANUAL' });
  }
  const nativeKem = hybrid ? requireOptionalNativeModule<{ encapsulate(publicKey: Uint8Array): Promise<Uint8Array> }>('LiFlowXWing') : null;
  if (hybrid && !nativeKem) {
    throw Object.assign(new Error('安全に説明書を送信するにはLiFlowを更新してください。'), { code: 'ANALYSIS_INPUT_SECURITY_UNAVAILABLE' });
  }
  const recipient = hexToBytes(configuredKey);
  const identity = { ...(request.identifyFromManual === true ? { identifyFromManual: true } : {}),
    ...Object.fromEntries(MANUAL_FIELDS.flatMap(field => typeof request[field] === 'string' ? [[field, request[field]]] : [])) };
  const metadata = utf8ToBytes(JSON.stringify(identity));
  if (metadata.length > MANUAL_METADATA_LIMIT) throw Object.assign(new Error('製品の入力内容が長すぎます。'), { code: 'INVALID_REQUEST' });
  let manual: ReturnType<typeof verifyManualContent>;
  try { manual = verifyManualContent(request.manual.base64); }
  catch { throw Object.assign(new Error('取扱説明書PDFを確認してください（6MiB以内）。'), { code: 'INVALID_MANUAL' }); }

  const plaintext = new Uint8Array(4 + metadata.length + manual.byteLength);
  new DataView(plaintext.buffer).setUint32(0, metadata.length);
  plaintext.set(metadata, 4);
  plaintext.set(manual.bytes, 4 + metadata.length);
  manual.bytes.fill(0);
  let ephemeral: Uint8Array | undefined;
  let dh: Uint8Array | undefined;
  let secret: Uint8Array | undefined;
  let key: Uint8Array | undefined;
  try {
    let encapsulated: Uint8Array;
    if (nativeKem) {
      const ciphertextBytes = format.requestOffset - format.encapsulationOffset;
      const nativeResult = await nativeKem.encapsulate(recipient);
      try {
        if (nativeResult.length !== ciphertextBytes + 32) throw new Error('Invalid native X-Wing result length');
        encapsulated = nativeResult.slice(0, ciphertextBytes);
        secret = nativeResult.slice(ciphertextBytes);
      } finally { nativeResult.fill(0); }
    } else {
      await ensureCryptoRandomValues();
      ephemeral = await nativeSharingCrypto.randomBytes(32);
      encapsulated = x25519.getPublicKey(ephemeral);
      dh = x25519.getSharedSecret(ephemeral, recipient);
      secret = deriveManualKemSecret(dh, encapsulated, recipient, kdf);
    }
    const aead = deriveManualAead(secret, manualHpkeInfo(hybrid), kdf, hybrid);
    key = aead.key;

    const body = new Uint8Array(format.headerBytes + plaintext.length + MANUAL_TAG_BYTES);
    body.set(utf8ToBytes(format.headerPrefix));
    body.set(sha256(recipient), format.keyOffset);
    body.set(encapsulated, format.encapsulationOffset);
    body.set(sha256(utf8ToBytes(manualUploadIdentity(owner, { ...identity, manual: { reference: `liflow-manual://sha256/${manual.sha256}` } }))), format.requestOffset);
    body[format.flagsOffset] = request.forceReanalysis === true ? 1 : 0;
    const jobId = bytesToHex(sha256(utf8ToBytes(JSON.stringify([owner, admission]))));
    const ciphertext = await nativeSharingCrypto.encrypt(key, aead.nonce, plaintext, manualUploadAad(jobId, body.subarray(0, format.headerBytes)));
    if (ciphertext.length !== plaintext.length + MANUAL_TAG_BYTES) throw new Error('Invalid native ciphertext length');
    body.set(ciphertext, format.headerBytes);
    return { body: body.buffer, contentType: format.contentType };
  } finally {
    plaintext.fill(0);
    ephemeral?.fill(0);
    dh?.fill(0);
    secret?.fill(0);
    key?.fill(0);
  }
}
