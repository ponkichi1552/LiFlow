import './helpers/typescript-loader.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { initializeTestEnvironment } from '@firebase/rules-unit-testing';
import { doc, setDoc } from 'firebase/firestore';
import { ml_kem768_x25519 as xwing } from '@noble/post-quantum/hybrid.js';
import { privateCalendarAuthorityFixture } from './helpers/private-calendar-authority-cloud.mjs';
import { configureSharingPreview } from './helpers/sharing-billing-fixture.mjs';
import { sharingTestCrypto as crypto } from './helpers/sharing-crypto.mjs';
import { createDeviceIdentity, signSharedDocument } from '../src/features/sharing/crypto.ts';
import { createPrivateCalendarRoot, advancePrivateCalendarAuthority } from '../src/features/sharing/private-calendar/authority.ts';
import { issuePrivateCalendarKeyChallenge, answerPrivateCalendarKeyChallenge } from '../src/features/sharing/private-calendar/hybrid-readiness.ts';
import { createXWingDeviceCapability } from '../src/features/sharing/xwing-device-capability.ts';
import { createPrivateCalendarEnrollmentCloud } from '../src/platform/sharing/private-calendar-key-enrollment.ts';
import { canonicalJson } from '../src/features/sharing/operations.ts';

test('private authority service refuses production cutover and commits an isolated transition only after matching all immutable issuer challenges and confirmations', async t => {
  if (!/^127\.0\.0\.1:\d+$/u.test(process.env.FIRESTORE_EMULATOR_HOST ?? '')) throw new Error('Requires the local Firestore emulator.');
  const projectId = 'demo-liflow-sharing';
  const uid = 'private-authority-' + randomUUID();
  const env = await initializeTestEnvironment({projectId, firestore: {rules: readFileSync(new URL('../firestore.rules', import.meta.url), 'utf8')}});
  const production = privateCalendarAuthorityFixture(projectId);
  const isolated = privateCalendarAuthorityFixture(projectId, {allowHybridActivation: true});
  t.after(async () => { await Promise.all([production.close(), isolated.close(), env.cleanup()]); });
  await configureSharingPreview(env);
  const firestore = env.authenticatedContext(uid).firestore();
  await env.withSecurityRulesDisabled(ctx => setDoc(doc(ctx.firestore(), 'privateCalendars', uid, 'keyEnrollmentControl', 'policy'), {enabled: true}));
  const wire = createPrivateCalendarEnrollmentCloud(firestore, uid, () => {});
  const write = (service, authority) => service.writer(uid)(canonicalJson(authority.signed), () => {});
  const main = await createDeviceIdentity(crypto), peer = await createDeviceIdentity(crypto);
  const root = await createPrivateCalendarRoot(crypto, uid, main);
  const current = advancePrivateCalendarAuthority(root, {mainDeviceId: main.deviceId, keyVersion: 1, devices: [main, peer]}, main);
  await write(production, root); await write(production, current);
  const kem = { publicKey: seed => xwing.getPublicKey(seed),
    encapsulate(key) { const {cipherText, sharedSecret} = xwing.encapsulate(key); try { return Uint8Array.from([...cipherText, ...sharedSecret]); } finally { sharedSecret.fill(0); } },
    decapsulate: (ciphertext, seed) => xwing.decapsulate(ciphertext, seed) };
  const confirmations = [];
  for (const device of [main, peer]) {
    const seed = await crypto.randomBytes(32);
    try {
      const cap = createXWingDeviceCapability('private-calendar', uid, device, await kem.publicKey(seed));
      await wire.put('keyCapabilities', device.deviceId, cap);
      const challenge = await issuePrivateCalendarKeyChallenge(crypto, kem, current, main, device, cap);
      await wire.put('keyChallenges', device.deviceId, challenge, current.digest);
      const receipt = await answerPrivateCalendarKeyChallenge(crypto, kem, seed, current, device, cap, challenge);
      confirmations.push(receipt);
      if (device === main) await wire.put('keyConfirmations', device.deviceId, receipt, current.digest);
    } finally { seed.fill(0); }
  }
  const rotate = keyConfirmations => advancePrivateCalendarAuthority(current, {mainDeviceId: main.deviceId, keyVersion: 2, devices: [main, peer], keyConfirmations}, main);
  const next = rotate(confirmations);
  await assert.rejects(write(isolated, next), {code: 'private-calendar/conflict'});
  const {signature: oldSignature, ...fake} = {...confirmations[1], response: '01'.repeat(32)};
  const otherReceipt = {...fake, signature: signSharedDocument({suite:'liflow-private-calendar-xwing-confirmation-v1', ...current.anchor, ...fake}, peer)};
  const forged = rotate([confirmations[0], otherReceipt]);
  await wire.put('keyConfirmations', peer.deviceId, confirmations[1], current.digest);
  await assert.rejects(write(isolated, forged), {code: 'private-calendar/conflict'});
  await assert.rejects(write(production, next), {code: 'private-calendar/conflict'});
  const accepted = await write(isolated, next);
  assert.equal(accepted.head.authorityDigest, next.digest);
  assert.equal(accepted.head.keyVersion, 2);
  assert.equal((await write(production, next)).head.authorityDigest, next.digest, 'already committed fixture state remains recoverable');
});
