import { bytesToHex } from '@noble/hashes/utils.js';
import {
  signSharedDocument, validateDevicePublicIdentity, validateDeviceSecretIdentity, verifySharedDocument,
  type DevicePublicIdentity, type DeviceSecretIdentity,
} from './crypto.ts';
import { assertJsonRecord, assertSharedIdentifier } from './operations.ts';

export const xwingPublicKeyBytes = 1216;
const capabilitySuite = 'liflow-device-xwing-v1';
export type XWingScope = 'family' | 'private-calendar';

export interface XWingDeviceCapability {
  body: { schemaVersion: 1; suite: typeof capabilitySuite; scope: XWingScope; userId: string; deviceId: string; publicKey: string };
  signature: string;
}

export function isLowerHexKey(value: unknown, length: number): value is string {
  return typeof value === 'string' && value.length === length * 2 && /^[0-9a-f]+$/u.test(value);
}
export function validateXWingScope(scope: unknown): asserts scope is XWingScope {
  if (scope !== 'family' && scope !== 'private-calendar') throw new Error('Invalid X-Wing device scope');
}
export function snapshotXWingDeviceCapability(value: unknown): XWingDeviceCapability {
  assertJsonRecord(value);
  if (Object.keys(value).sort().join(',') !== 'body,signature' || !isLowerHexKey(value.signature, 64)) {
    throw new Error('Invalid signed X-Wing capability');
  }
  const { body, signature } = value;
  assertJsonRecord(body);
  if (Object.keys(body).sort().join(',') !== 'deviceId,publicKey,schemaVersion,scope,suite,userId'
    || body.schemaVersion !== 1 || body.suite !== capabilitySuite || !isLowerHexKey(body.publicKey, xwingPublicKeyBytes)
    || /^0+$/u.test(body.publicKey)) throw new Error('Invalid X-Wing capability body');
  validateXWingScope(body.scope);
  assertSharedIdentifier(body.userId);
  assertSharedIdentifier(body.deviceId);
  return { body: { schemaVersion: 1, suite: capabilitySuite, scope: body.scope, userId: body.userId,
    deviceId: body.deviceId, publicKey: body.publicKey }, signature };
}
export function createXWingDeviceCapability(scope: XWingScope, userId: string, identity: DeviceSecretIdentity,
  publicKey: Uint8Array): XWingDeviceCapability {
  validateXWingScope(scope);
  assertSharedIdentifier(userId);
  const device = validateDeviceSecretIdentity(identity);
  if (!(publicKey instanceof Uint8Array) || publicKey.length !== xwingPublicKeyBytes || !publicKey.some(value => value !== 0)) throw new Error('Invalid X-Wing public key');
  const body: XWingDeviceCapability['body'] = { schemaVersion: 1, suite: capabilitySuite, scope, userId,
    deviceId: device.deviceId, publicKey: bytesToHex(publicKey) };
  return { body, signature: signSharedDocument(body, device) };
}
export function verifyXWingDeviceCapability(value: unknown, scope: XWingScope, userId: string,
  trusted: DevicePublicIdentity): XWingDeviceCapability {
  const capability = snapshotXWingDeviceCapability(value);
  const device = validateDevicePublicIdentity(trusted);
  if (capability.body.scope !== scope || capability.body.userId !== userId || capability.body.deviceId !== device.deviceId) {
    throw new Error('X-Wing capability is for a different device or scope');
  }
  verifySharedDocument(capability.body, capability.signature, device);
  return capability;
}
