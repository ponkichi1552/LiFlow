import { createDecipheriv, createHmac, createPrivateKey, createPublicKey, decapsulate } from 'node:crypto';
import { Buffer } from 'node:buffer';
import { ml_kem768_x25519 as xwing } from '@noble/post-quantum/hybrid.js';
import { HYBRID_MANUAL_UPLOAD, MANUAL_TAG_BYTES, manualHpkeInfo,
  manualUploadAad, manualUploadIdentity, readManualUploadFormat } from './manual-upload-contract.mjs';
import { deriveManualAead } from './manual-hpke.mjs';
import { PublicApiError, publicKey } from './public-access.mjs';

const hex = /^[a-f0-9]{64}$/u;
const nodeKdf = {
  extract: (salt, input) => createHmac('sha256', salt).update(input).digest(),
  expand: (key, info, length) => createHmac('sha256', key).update(info).update('\x01').digest().subarray(0, length),
};
export const invalidManualUpload = () => new PublicApiError(400, 'INVALID_MANUAL', '説明書PDFを確認できませんでした。もう一度選んでください。');
export const unavailableManualUpload = () => new PublicApiError(503, 'ANALYSIS_INPUT_SECURITY_UNAVAILABLE', '安全な解析受付の準備ができていません。');
export const manualPreflightErrorCodes = Object.freeze(['INVALID_MANUAL', 'TEMPORARY_NETWORK_ERROR', 'RATE_LIMITED']);

// Only the intake process creates admissions. Workers keep processing receipts during a pause.
export function readManualUploadAdmission(env) {
  const value = env.APPLIANCE_CARE_UPLOAD_ADMISSION;
  if (value === undefined || value === 'closed') return new Set();
  if (value === 'open') return undefined;
  const owners = value.split(',').map(owner => owner.trim());
  if (owners.some(owner => !hex.test(owner))) throw new Error('Invalid manual upload admission policy');
  return new Set(owners);
}

export function readManualUploadKeyIds(env = process.env) {
  const configured = env.APPLIANCE_CARE_UPLOAD_KEY_IDS?.trim();
  const ids = configured ? configured.split(',').map(value => value.trim()) : [];
  if (ids.length > 4 || ids.some(value => !hex.test(value)) || new Set(ids).size !== ids.length) throw unavailableManualUpload();
  return Object.freeze(ids);
}

function readKeySeeds(value) {
  if (value === undefined || value === '') return [];
  const entries = JSON.parse(value);
  if (!Array.isArray(entries) || !entries.length || entries.length > 4
    || entries.some(entry => typeof entry !== 'string' || !hex.test(entry) || /^0+$/u.test(entry))) {
    throw unavailableManualUpload();
  }
  return entries;
}

export function readManualUploadPrivateKeys(env = process.env) {
  if (!env.APPLIANCE_CARE_UPLOAD_PRIVATE_KEYS && !env.APPLIANCE_CARE_XWING_PRIVATE_KEYS) return undefined;
  const keys = new Map();
  const hybridKeys = [];
  try {
    const legacySeeds = readKeySeeds(env.APPLIANCE_CARE_UPLOAD_PRIVATE_KEYS);
    const hybridSeeds = readKeySeeds(env.APPLIANCE_CARE_XWING_PRIVATE_KEYS);
    if (legacySeeds.length + hybridSeeds.length > 4) throw unavailableManualUpload();
    for (const entry of legacySeeds) {
      const seed = Buffer.from(entry, 'hex');
      try {
        const key = createPrivateKey({ key: seed, format: 'raw-private', asymmetricKeyType: 'x25519' });
        const id = publicKey(createPublicKey(key).export({ format: 'raw-public' }));
        if (keys.has(id)) throw unavailableManualUpload();
        keys.set(id, key);
      } finally { seed.fill(0); }
    }
    for (const entry of hybridSeeds) {
      const seed = Buffer.from(entry, 'hex');
      try {
        const { publicKey: recipient, secretKey } = xwing.keygen(seed);
        hybridKeys.push(secretKey);
        const id = publicKey(recipient);
        if (keys.has(id)) throw unavailableManualUpload();
        keys.set(id, { format: HYBRID_MANUAL_UPLOAD, key: secretKey });
      } finally { seed.fill(0); }
    }
    return keys;
  } catch {
    for (const key of hybridKeys) key.fill(0);
    throw unavailableManualUpload();
  }
}

export function readManualUploadEnvelope(bytes, expectedFormat) {
  if (!Buffer.isBuffer(bytes)) throw invalidManualUpload();
  const format = readManualUploadFormat(bytes);
  if ((expectedFormat && expectedFormat !== format)
    || bytes.length < format.minimumBytes || bytes.length > format.maximumBytes || bytes[format.flagsOffset] > 1) {
    throw invalidManualUpload();
  }
  return {
    keyId: bytes.toString('hex', format.keyOffset, format.encapsulationOffset),
    requestKey: 'encrypted-manual-v1:' + bytes.toString('hex', format.requestOffset, format.flagsOffset),
    forceReanalysis: bytes[format.flagsOffset] === 1,
  };
}

export function encryptedManualRequestKey(owner, request) {
  return 'encrypted-manual-v1:' + publicKey(manualUploadIdentity(owner, request));
}

export function decryptManualUpload(bytes, keyId, privateKeys, context) {
  const envelope = readManualUploadEnvelope(bytes);
  if (envelope.keyId !== keyId || publicKey(envelope.requestKey) !== context.requestDigest) throw invalidManualUpload();
  const recipient = privateKeys?.get(keyId);
  if (!recipient) throw unavailableManualUpload();
  const format = readManualUploadFormat(bytes);
  const hybrid = format === HYBRID_MANUAL_UPLOAD;
  if (hybrid ? recipient.format !== HYBRID_MANUAL_UPLOAD : recipient.asymmetricKeyType !== 'x25519') throw invalidManualUpload();
  let secret;
  let key;
  let plaintext;
  try {
    const encapsulated = bytes.subarray(format.encapsulationOffset, format.requestOffset);
    secret = hybrid ? xwing.decapsulate(encapsulated, recipient.key) : decapsulate(recipient, encapsulated);
    const aead = deriveManualAead(secret, manualHpkeInfo(hybrid), nodeKdf, hybrid);
    key = aead.key;
    const decipher = createDecipheriv('aes-256-gcm', key, aead.nonce, { authTagLength: MANUAL_TAG_BYTES });
    decipher.setAAD(manualUploadAad(context.jobId, bytes.subarray(0, format.headerBytes)));
    decipher.setAuthTag(bytes.subarray(-MANUAL_TAG_BYTES));
    plaintext = decipher.update(bytes.subarray(format.headerBytes, -MANUAL_TAG_BYTES));
    decipher.final();
    return plaintext;
  } catch {
    plaintext?.fill(0);
    throw invalidManualUpload();
  } finally {
    secret?.fill(0);
    key?.fill(0);
  }
}
