import './helpers/typescript-loader.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { ml_kem768_x25519 as xwing } from '@noble/post-quantum/hybrid.js';
import { sharingTestCrypto as crypto } from './helpers/sharing-crypto.mjs';
import { createDeviceIdentity, decryptSharedOperation, encryptSharedOperation, sharedDocumentDigest, signSharedDocument, unwrapGroupKey, wrapGroupKey } from '../src/features/sharing/crypto.ts';
import { approveSharedDevice, createSharedRoster, removeSharedDevice } from '../src/features/sharing/roster.ts';
import { createXWingDeviceCapability } from '../src/features/sharing/xwing-key-delivery.ts';
import { commitFamilyKeyGeneration, confirmFamilyKeyGeneration, openCommittedFamilyKey, prepareFamilyKeyGeneration } from '../src/features/sharing/family-key-generation.ts';

const kem = {
  async publicKey(seed) { return xwing.keygen(seed).publicKey; },
  async encapsulate(publicKey) {
    const { cipherText, sharedSecret } = xwing.encapsulate(publicKey);
    try { return new Uint8Array([...cipherText, ...sharedSecret]); }
    finally { sharedSecret.fill(0); }
  },
  async decapsulate(ciphertext, seed) { return xwing.decapsulate(ciphertext, seed); },
};

async function setup() {
  const devices = [];
  for (const userId of ['owner', 'family', 'family']) {
    const identity = await createDeviceIdentity(crypto);
    const seed = await crypto.randomBytes(32);
    const capability = createXWingDeviceCapability('family', userId, identity, await kem.publicKey(seed));
    devices.push({ userId, identity, seed, capability });
  }
  const owner = devices[0].identity;
  let current = createSharedRoster('group-a', 'owner', owner, { schemaVersion: 2 });
  for (const device of devices.slice(1)) current = approveSharedDevice(current, owner, device.userId, device.identity);
  const capabilities = devices.map(device => device.capability);
  return { crypto, kem, current, owner, devices, capabilities, enrollmentId: 'a'.repeat(64) };
}
async function round(family) {
  const proposal = await prepareFamilyKeyGeneration(family);
  const receipts = await Promise.all(family.devices.map(device => confirmFamilyKeyGeneration({ ...family, proposal, ...device })));
  const commit = commitFamilyKeyGeneration({ ...family, proposal, receipts });
  return { proposal, receipts, commit, pinnedCommitDigest: sharedDocumentDigest(commit) };
}

test('every device of every member confirms the same fresh hybrid key; old generations remain recoverable on the old reader', async () => {
  const family = await setup();
  const member = family.devices[1];
  const oldKey = await crypto.randomBytes(32);
  const oldEnvelope = await wrapGroupKey(crypto, 'group-a', family.current.body.keyVersion, oldKey, family.owner, member.identity, member.userId);
  const accepted = await round(family);
  const keys = await Promise.all(family.devices.map(device => openCommittedFamilyKey({ ...family, ...device, ...accepted })));
  assert.deepEqual(keys[0], keys[1]);
  assert.deepEqual(keys[1], keys[2]);
  assert.notDeepEqual(keys[0], oldKey);
  const epoch = accepted.proposal.body.keyVersion;
  const operation = { schemaVersion: 1, operationId: 'chore-created', groupId: 'group-a', authorUserId: 'owner',
    authorDeviceId: family.owner.deviceId, deviceSequence: 1, logicalClock: 1, context: {}, keyVersion: epoch,
    entityType: 'chore', entityId: 'dishwashing', operationType: 'patch', payload: { name: '食器を洗う', enabled: true } };
  const encrypted = await encryptSharedOperation(crypto, operation, keys[0], family.owner);
  assert.deepEqual(await decryptSharedOperation(crypto, encrypted, keys[1], family.owner, 'group-a', epoch), operation);
  await assert.rejects(decryptSharedOperation(crypto, encrypted, oldKey, family.owner, 'group-a', epoch));
  assert.equal(accepted.proposal.body.keyVersion, family.current.body.keyVersion + 1);
  assert.equal(accepted.proposal.body.recipients.length, 3);
  assert.equal(new Set(accepted.receipts.map(row => row.body.challenge)).size, 3);
  assert.equal(JSON.stringify(accepted).includes(Buffer.from(keys[0]).toString('hex')), false);
  assert.equal(JSON.stringify(accepted.proposal).includes('ephemeralPublicKey'), false);
  assert.deepEqual(await unwrapGroupKey(crypto, oldEnvelope, member.identity, member.userId, family.owner, 'group-a', family.current.body.keyVersion), oldKey);
  const competing = await round(family);
  await assert.rejects(openCommittedFamilyKey({ ...family, ...member, ...competing, pinnedCommitDigest: accepted.pinnedCommitDigest }), /trusted commit/);
  const newKey = await openCommittedFamilyKey({ ...family, ...member, ...competing });
  assert.notDeepEqual(newKey, keys[0]);
});

test('staging stops before generating any family key if one approved device is old, duplicated, substituted, or advertises another scope', async () => {
  const family = await setup();
  const [first, second, third] = family.capabilities;
  const wrong = createXWingDeviceCapability('private-calendar', 'family', family.devices[2].identity, await kem.publicKey(family.devices[2].seed));
  const substituted = structuredClone(third);
  substituted.body.publicKey = second.body.publicKey;
  let randomCalls = 0;
  const noRandom = { ...crypto, async randomBytes() { randomCalls++; throw new Error('early generation'); } };
  for (const capabilities of [[first, second], [first, second, second], [first, second, wrong], [first, second, substituted]]) {
    await assert.rejects(prepareFamilyKeyGeneration({ ...family, crypto: noRandom, capabilities }));
  }
  await assert.rejects(prepareFamilyKeyGeneration({ ...family, crypto: noRandom, owner: family.devices[1].identity }));
  assert.equal(randomCalls, 0);
  const zeroRandom = { ...crypto, async randomBytes() { return new Uint8Array(32); } };
  await assert.rejects(prepareFamilyKeyGeneration({ ...family, crypto: zeroRandom }), /randomness unavailable/);
  const repeatedRandom = { ...crypto, async randomBytes() { return new Uint8Array(32).fill(1); } };
  await assert.rejects(prepareFamilyKeyGeneration({ ...family, crypto: repeatedRandom }), /Repeated family key randomness/);
});

test('a lost seed, substituted envelope, foreign signer, or legacy delivery cannot confirm the candidate', async () => {
  const family = await setup();
  const member = family.devices[1];
  const proposal = await prepareFamilyKeyGeneration(family);
  await assert.rejects(confirmFamilyKeyGeneration({ ...family, ...member, proposal, seed: family.devices[2].seed }));
  const changed = structuredClone(proposal);
  changed.body.recipients[1].delivery = proposal.body.recipients[2].delivery;
  await assert.rejects(confirmFamilyKeyGeneration({ ...family, ...member, proposal: changed }));
  changed.signature = signSharedDocument({ domain: 'liflow-family-key-proposal-v1', body: changed.body }, family.owner);
  await assert.rejects(confirmFamilyKeyGeneration({ ...family, ...member, proposal: changed }));
  const legacy = structuredClone(proposal);
  legacy.body.recipients[1].delivery = await wrapGroupKey(crypto, 'group-a', proposal.body.keyVersion, await crypto.randomBytes(32),
    family.owner, member.identity, member.userId);
  legacy.signature = signSharedDocument({ domain: 'liflow-family-key-proposal-v1', body: legacy.body }, family.owner);
  await assert.rejects(confirmFamilyKeyGeneration({ ...family, ...member, proposal: legacy }));
  const otherSigner = { ...proposal, signature: signSharedDocument({ domain: 'liflow-family-key-proposal-v1', body: proposal.body }, member.identity) };
  await assert.rejects(confirmFamilyKeyGeneration({ ...family, ...member, proposal: otherSigner }));
});

test('commit requires individually signed decryption proofs for precisely this proposal and the unchanged roster', async () => {
  const family = await setup();
  const accepted = await round(family);
  const input = { ...family, ...accepted };
  const [first, second, third] = accepted.receipts;
  const substituted = { body: { ...third.body, challenge: second.body.challenge }, signature: third.signature };
  const wrongSigner = { body: third.body, signature: signSharedDocument({ domain: 'liflow-family-key-receipt-v1', body: third.body }, family.devices[1].identity) };
  for (const receipts of [[first, second], [second, third, third], [first, second, substituted], [first, second, wrongSigner]]) {
    assert.throws(() => commitFamilyKeyGeneration({ ...input, receipts }));
  }
  assert.throws(() => commitFamilyKeyGeneration({ ...input, enrollmentId: 'b'.repeat(64) }));
  assert.throws(() => commitFamilyKeyGeneration({ ...input, owner: family.devices[1].identity }));
  const otherRound = await prepareFamilyKeyGeneration(family);
  assert.throws(() => commitFamilyKeyGeneration({ ...input, proposal: otherRound }));
  const current = removeSharedDevice(family.current, family.owner, family.devices[2].identity.deviceId);
  assert.throws(() => commitFamilyKeyGeneration({ ...input, current }));
  const missingReceipt = structuredClone(accepted.commit);
  missingReceipt.body.receipts.pop();
  missingReceipt.signature = signSharedDocument({ domain: 'liflow-family-key-commit-v1', body: missingReceipt.body }, family.owner);
  await assert.rejects(openCommittedFamilyKey({ ...input, ...family.devices[0], commit: missingReceipt, pinnedCommitDigest: sharedDocumentDigest(missingReceipt) }));
});
