import './helpers/typescript-loader.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { ml_kem768_x25519 as xwing } from '@noble/post-quantum/hybrid.js';
import { sharingTestCrypto as crypto } from './helpers/sharing-crypto.mjs';
import { createDeviceIdentity } from '../src/features/sharing/crypto.ts';
import { createXWingDeviceKeyVault, openXWingDelivery, sealXWingDelivery, verifyXWingDeviceCapability } from '../src/features/sharing/xwing-key-delivery.ts';

const kem = {
  async publicKey(seed) {
    const result = xwing.keygen(seed);
    result.secretKey.fill(0);
    return result.publicKey;
  },
  async encapsulate(publicKey) {
    const { cipherText, sharedSecret } = xwing.encapsulate(publicKey);
    try { return Uint8Array.from([...cipherText, ...sharedSecret]); }
    finally { sharedSecret.fill(0); }
  },
  async decapsulate(ciphertext, seed) { return xwing.decapsulate(ciphertext, seed); },
};

test('device enrollment survives restarts, keeps separate scoped keys and does not replace a lost registered seed', async () => {
  const identity = await createDeviceIdentity(crypto);
  const storage = new Map();
  const vault = { async getItem(key) { return storage.get(key) ?? null; }, async setItem(key, value) { storage.set(key, value); } };
  const keys = createXWingDeviceKeyVault(vault, crypto, kem);
  const family = await keys.create('family', 'owner', identity);
  const calendar = await keys.create('private-calendar', 'owner', identity);
  assert.equal(storage.size, 2);
  assert.notEqual(family.body.publicKey, calendar.body.publicKey);
  const recovered = createXWingDeviceKeyVault(vault, crypto, kem);
  const seed = await recovered.loadSeed(family);
  assert.deepEqual(family, verifyXWingDeviceCapability(family, 'family', 'owner', identity));
  assert.throws(() => verifyXWingDeviceCapability(family, 'private-calendar', 'owner', identity), /different device or scope/);
  assert.throws(() => verifyXWingDeviceCapability(family, 'family', 'other-user', identity), /different device or scope/);
  const key = await crypto.randomBytes(32);
  const context = { groupId: 'family', keyVersion: 2, deviceId: identity.deviceId };
  const sealed = await sealXWingDelivery(crypto, kem, await kem.publicKey(seed), context, key);
  assert.deepEqual(await openXWingDelivery(crypto, kem, seed, context, sealed, key.length), key);
  for (const coordinate of ['groupId', 'keyVersion', 'deviceId']) {
    await assert.rejects(openXWingDelivery(crypto, kem, seed, { ...context, [coordinate]: 'other' }, sealed, key.length));
  }
  await assert.rejects(openXWingDelivery(crypto, kem, seed, context, { ...sealed, ciphertext: '0'.repeat(sealed.ciphertext.length) }, key.length));
  await assert.rejects(openXWingDelivery(crypto, kem, seed, context, sealed, key.length + 1), /Invalid X-Wing encrypted delivery/);
  const [familySlot, calendarSlot] = storage.keys();
  storage.set(familySlot, storage.get(calendarSlot));
  await assert.rejects(recovered.loadSeed(family), /does not match/);
  storage.delete(familySlot);
  assert.equal(await recovered.loadSeed(family), null);
  assert.equal(storage.size, 1);
});

test('a capability is published only after the generated seed is durably saved', async () => {
  let outputSeed;
  const source = { async randomBytes(length) { outputSeed = await crypto.randomBytes(length); return outputSeed; } };
  const offline = {
    async getItem() { return null; },
    async setItem() { throw new Error('secure storage interrupted'); },
  };
  const keys = createXWingDeviceKeyVault(offline, source, kem);
  const identity = await createDeviceIdentity(crypto);
  await assert.rejects(keys.create('family', 'owner', identity), /secure storage interrupted/);
  assert.ok(outputSeed.every(value => value === 0));
});
