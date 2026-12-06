import type { PrivateCalendarEnrollmentCloud } from '../../../platform/sharing/private-calendar-key-enrollment.ts';
import type { DevicePublicIdentity, DeviceSecretIdentity, SharingCryptoGateway } from '../crypto.ts';
import { sharedDocumentDigest } from '../crypto.ts';
import { verifyXWingDeviceCapability, type XWingKemGateway } from '../xwing-key-delivery.ts';
import type { VerifiedPrivateCalendarAuthority } from './authority.ts';
import type { PrivateCalendarPairingRequest } from './pairing.ts';
import { privateCalendarPairingCapability, verifyPrivateCalendarPairingOffer } from './pairing-enrollment.ts';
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
  function watchPairing(request: PrivateCalendarPairingRequest, needReceipt: boolean) {
    const key = sharedDocumentDigest(request) + ':' + needReceipt;
    if (!listeners.size || waiting.has(key)) return;
    const finish = () => {
      waiting.get(key)?.();
      waiting.delete(key);
      for (const listener of listeners) listener();
    };
    const stop = cloud.watchPairing(request, needReceipt, finish);
    const expires = setTimeout(finish, Math.max(1, request.body.enrollment!.expiresAt - Date.now()));
    waiting.set(key, () => { clearTimeout(expires); stop(); });
  }
  async function confirmPairing(current: VerifiedPrivateCalendarAuthority, issuer: DeviceSecretIdentity, request: PrivateCalendarPairingRequest,
    control: PrivateCalendarWorkControl) {
    const cap = privateCalendarPairingCapability(request, current, Date.now());
    const device = request.body.device;
    let saved = await privateCalendarWork(() => cloud.readPairing(request), control);
    if (!saved) {
      const challenge = await issuePrivateCalendarKeyChallenge(crypto, kem, current, issuer, device, cap, sharedDocumentDigest(request));
      await privateCalendarWork(() => cloud.exchangePairing({ request, challenge }), control);
      saved = await privateCalendarWork(() => cloud.readPairing(request), control);
    }
    if (!saved) throw new Error('本人端末の鍵確認を再試行してください。');
    const challenge = verifyPrivateCalendarPairingOffer(request, saved.challenge, current, Date.now());
    if (challenge.body.issuerDeviceId !== issuer.deviceId) throw new Error('この接続を承認した端末で再試行してください。');
    if (!saved.receipt) { watchPairing(request, true); return null; }
    return verifyPrivateCalendarKeyConfirmation(saved.receipt, challenge, current, device, cap);
  }
  async function answerPairing(current: VerifiedPrivateCalendarAuthority, identity: DeviceSecretIdentity, request: PrivateCalendarPairingRequest,
    control: PrivateCalendarWorkControl) {
    const cap = privateCalendarPairingCapability(request, current, Date.now());
    if (identity.deviceId !== request.body.device.deviceId) throw new Error('本人端末の確認先が異なります。');
    const saved = await privateCalendarWork(() => cloud.readPairing(request), control);
    if (!saved) { watchPairing(request, false); return; }
    const challenge = verifyPrivateCalendarPairingOffer(request, saved.challenge, current, Date.now());
    if (saved.receipt) { verifyPrivateCalendarKeyConfirmation(saved.receipt, challenge, current, identity, cap); return; }
    const seed = await secrets.readReceivingSeed(current.anchor.ownerUserId, cap);
    if (!seed) throw new Error('本人端末の登録済みの受信鍵が見つかりません。');
    try {
      const receipt = await privateCalendarWork(() => answerPrivateCalendarKeyChallenge(crypto, kem, seed, current, identity, cap, challenge), control);
      await privateCalendarWork(() => cloud.exchangePairing({ request, receipt }), control);
    } finally { seed.fill(0); }
  }
  return { kem, capability, confirm, answer, observe, confirmPairing, answerPairing,
    async preparePairing(current: VerifiedPrivateCalendarAuthority, identity: DeviceSecretIdentity, control: PrivateCalendarWorkControl) {
      // Previously revoked devices must recover their original seed. First-time recipients keep their new key local until approval.
      const registered = await privateCalendarWork(() => cloud.read('keyCapabilities', identity.deviceId), control);
      return privateCalendarWork(() => secrets.ensureReceivingCapability(current.anchor.ownerUserId, registered), control);
    }, stage: port.stage, async prepareRotation(current: VerifiedPrivateCalendarAuthority, identity: DeviceSecretIdentity, control: PrivateCalendarWorkControl) {
    if (current.signed.body.schemaVersion === 2 || port.stage === 'read') return null;
    const policy = await privateCalendarWork(() => cloud.policy(), control);
    if (!policy.enabled) return null;
    const self = await secrets.publicState(current.anchor.ownerUserId);
    if (!self?.hasCurrentKey || self.authority?.digest !== current.digest || !current.signed.body.devices.some(row => row.deviceId === identity.deviceId)) return null;
    if (current.signed.body.mainDeviceId !== identity.deviceId) { await answer(current, identity, control); return null; }
    await register(current, identity, control);
    const keyConfirmations = [];
    for (const device of current.signed.body.devices) {
      const receipt = await confirm(current, identity, device, control);
      if (receipt) keyConfirmations.push(receipt);
    }
    if (keyConfirmations.length !== current.signed.body.devices.length || port.stage !== 'activate' || !policy.activate) return null;
    return { mainDeviceId: current.signed.body.mainDeviceId, devices: [...current.signed.body.devices], keyVersion: current.signed.body.keyVersion + 1, keyConfirmations };
  } };
}
export type PrivateCalendarEnrollment = ReturnType<typeof createPrivateCalendarEnrollment>;
