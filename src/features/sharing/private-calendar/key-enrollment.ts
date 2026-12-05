import type { PrivateCalendarEnrollmentCloud } from '../../../platform/sharing/private-calendar-key-enrollment.ts';
import type { DevicePublicIdentity, DeviceSecretIdentity, SharingCryptoGateway } from '../crypto.ts';
import { sharedDocumentDigest } from '../crypto.ts';
import { verifyXWingDeviceCapability, type XWingKemGateway } from '../xwing-key-delivery.ts';
import type { VerifiedPrivateCalendarAuthority } from './authority.ts';
import type { createPrivateCalendarSecretStore } from './secret-store.ts';
import { answerPrivateCalendarKeyChallenge, issuePrivateCalendarKeyChallenge } from './hybrid-readiness.ts';
import { authenticatePrivateCalendarKeyChallenge, verifyPrivateCalendarKeyConfirmation } from './key-challenge.ts';
import { privateCalendarWork, type PrivateCalendarWorkControl } from './sync-deadline.ts';

export function createPrivateCalendarEnrollment(port: { crypto: SharingCryptoGateway; kem: XWingKemGateway;
  secrets: ReturnType<typeof createPrivateCalendarSecretStore>; cloud: PrivateCalendarEnrollmentCloud; stage: 'read' | 'enroll' | 'activate' }) {
  const { crypto, kem, secrets, cloud } = port;
  const listeners = new Set<() => void>();
  const waiting = new Map<string, () => void>();
  function watchOnce(kind: 'keyCapabilities' | 'keyChallenges' | 'keyConfirmations', id: string, digest?: string) {
    if (!listeners.size) return;
    const key = [kind, id, digest].join(':');
    if (waiting.has(key)) return;
    waiting.set(key, cloud.watch(kind, id, digest, () => {
      waiting.get(key)?.();
      waiting.delete(key);
      for (const listener of listeners) listener();
    }));
  }
  function observe(listener: () => void) {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
      if (!listeners.size) { for (const stop of waiting.values()) stop(); waiting.clear(); }
    };
  }
  async function capability(current: VerifiedPrivateCalendarAuthority, deviceId: string) {
    const device = current.signed.body.devices.find(row => row.deviceId === deviceId);
    if (!device) throw new Error('この本人端末の承認がありません。');
    return verifyXWingDeviceCapability(await cloud.read('keyCapabilities', deviceId), 'private-calendar', current.anchor.ownerUserId, device);
  }
  async function register(current: VerifiedPrivateCalendarAuthority, identity: DeviceSecretIdentity, control: PrivateCalendarWorkControl) {
    const uid = current.anchor.ownerUserId;
    const remote = await privateCalendarWork(() => cloud.read('keyCapabilities', identity.deviceId), control);
    const local = await privateCalendarWork(() => secrets.ensureReceivingCapability(uid, remote), control);
    if (!remote) {
      const result = await privateCalendarWork(() => cloud.put('keyCapabilities', identity.deviceId, local), control);
      const accepted = verifyXWingDeviceCapability(result, 'private-calendar', uid, identity);
      if (sharedDocumentDigest(accepted) !== sharedDocumentDigest(local)) throw new Error('この本人端末の受信鍵は登録済みです。');
    }
    return local;
  }
  async function answer(current: VerifiedPrivateCalendarAuthority, identity: DeviceSecretIdentity, control: PrivateCalendarWorkControl) {
    const id = identity.deviceId;
    const cap = await register(current, identity, control);
    const challenge = await privateCalendarWork(() => cloud.read('keyChallenges', id, current.digest), control);
    if (!challenge) { if (current.signed.body.schemaVersion === 2) watchOnce('keyChallenges', id, current.digest); return; }
    const saved = await privateCalendarWork(() => cloud.read('keyConfirmations', id, current.digest), control);
    if (saved) { verifyPrivateCalendarKeyConfirmation(saved, challenge, current, identity, cap); return; }
    const seed = await secrets.readReceivingSeed(current.anchor.ownerUserId, cap);
    if (!seed) throw new Error('本人端末の登録済みの受信鍵が見つかりません。');
    try {
      const receipt = await privateCalendarWork(() => answerPrivateCalendarKeyChallenge(crypto, kem, seed, current, identity, cap, challenge), control);
      const accepted = await privateCalendarWork(() => cloud.put('keyConfirmations', id, receipt, current.digest), control);
      verifyPrivateCalendarKeyConfirmation(accepted, challenge, current, identity, cap);
    } finally { seed.fill(0); }
  }
  async function confirm(current: VerifiedPrivateCalendarAuthority, issuer: DeviceSecretIdentity, device: DevicePublicIdentity, control: PrivateCalendarWorkControl) {
    const id = device.deviceId;
    const raw = await privateCalendarWork(() => cloud.read('keyCapabilities', id), control);
    if (!raw) { if (current.signed.body.schemaVersion === 2) watchOnce('keyCapabilities', id); return null; }
    const cap = verifyXWingDeviceCapability(raw, 'private-calendar', current.anchor.ownerUserId, device);
    let challenge = await privateCalendarWork(() => cloud.read('keyChallenges', id, current.digest), control);
    if (!challenge) {
      const candidate = await issuePrivateCalendarKeyChallenge(crypto, kem, current, issuer, device, cap);
      challenge = await privateCalendarWork(() => cloud.put('keyChallenges', id, candidate, current.digest), control);
    }
    authenticatePrivateCalendarKeyChallenge(challenge, current, device, cap);
    if (id === issuer.deviceId) await answer(current, issuer, control);
    const receipt = await privateCalendarWork(() => cloud.read('keyConfirmations', id, current.digest), control);
    if (!receipt && current.signed.body.schemaVersion === 2) watchOnce('keyConfirmations', id, current.digest);
    return receipt && verifyPrivateCalendarKeyConfirmation(receipt, challenge, current, device, cap);
  }
  return { kem, capability, confirm, answer, observe, stage: port.stage, async prepareRotation(current: VerifiedPrivateCalendarAuthority, identity: DeviceSecretIdentity, control: PrivateCalendarWorkControl) {
    if (current.signed.body.schemaVersion === 2 || port.stage === 'read') return null;
    if (!await privateCalendarWork(() => cloud.enrollmentEnabled(), control)) return null;
    const self = await secrets.publicState(current.anchor.ownerUserId);
    if (!self?.hasCurrentKey || self.authority?.digest !== current.digest || !current.signed.body.devices.some(row => row.deviceId === identity.deviceId)) return null;
    if (current.signed.body.mainDeviceId !== identity.deviceId) { await answer(current, identity, control); return null; }
    await register(current, identity, control);
    const keyConfirmations = [];
    for (const device of current.signed.body.devices) {
      const receipt = await confirm(current, identity, device, control);
      if (receipt) keyConfirmations.push(receipt);
    }
    if (keyConfirmations.length !== current.signed.body.devices.length || port.stage !== 'activate') return null;
    return { mainDeviceId: current.signed.body.mainDeviceId, devices: [...current.signed.body.devices], keyVersion: current.signed.body.keyVersion + 1, keyConfirmations };
  } };
}
export type PrivateCalendarEnrollment = ReturnType<typeof createPrivateCalendarEnrollment>;
