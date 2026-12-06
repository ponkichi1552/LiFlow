import { verifyActiveFamilyKey } from '../../../src/features/sharing/active-family-keys.ts';
import { readFamilyKeyFloor } from './family-key-floor.mjs';
import { FieldValue } from 'firebase-admin/firestore';
import { ACCOUNT_DELETION_HANDOVER_MAX_BYTES, ACCOUNT_DELETION_HANDOVER_MAX_CHUNKS } from '../../../src/features/sharing/account-deletion-handover.ts';
import { rosterCloudFields } from '../../../src/features/sharing/cloud-contract.ts';
import { sharedDocumentDigest, verifySharedDocument } from '../../../src/features/sharing/crypto.ts';
import { canonicalJson } from '../../../src/features/sharing/operations.ts';
import { verifySharedSnapshotManifest } from '../../../src/features/sharing/snapshots.ts';
import { AccountDeviceApiError } from './service.mjs';

export function accountDeletionHandoverPosition(group) {
  if (group.rotationRequired) throw new AccountDeviceApiError(409, 'group_rekey_required');
  return { rosterDigest: sharedDocumentDigest(JSON.parse(group.rosterJson)), headSequence: group.headSequence, snapshotId: group.snapshotId };
}

function validateWrap(key, roster, recipients) {
  if (!key || Object.keys(key).sort().join(',') !== 'encryptedKey,ephemeralPublicKey,groupId,keyVersion,nonce,recipientDeviceId,recipientUserId,salt,schemaVersion,senderDeviceId,signature,suite') {
    throw new Error('Unexpected group key fields');
  }
  const { signature, ...body } = key;
  if (body.schemaVersion !== 1 || body.suite !== 'liflow-x25519-hkdfsha256-aes256gcm-ed25519-v1'
    || body.groupId !== roster.body.groupId || body.keyVersion !== roster.body.keyVersion || body.senderDeviceId !== roster.signer.deviceId
    || typeof body.recipientUserId !== 'string' || recipients.get(body.recipientDeviceId) !== body.recipientUserId
    || !/^[a-f0-9]{96}$/u.test(body.encryptedKey) || !/^[a-f0-9]{64}$/u.test(body.ephemeralPublicKey)
    || !/^[a-f0-9]{64}$/u.test(body.salt) || !/^[a-f0-9]{24}$/u.test(body.nonce)) throw new Error('Unexpected group key envelope');
  verifySharedDocument(body, signature, roster.signer);
  recipients.delete(body.recipientDeviceId);
}

function validateChunk(chunk, descriptor, index, manifest, signer) {
  if (!chunk || Object.keys(chunk).sort().join(',') !== 'chunkIndex,encryptedPayload,groupId,keyVersion,nonce,ownerDeviceId,salt,schemaVersion,signature,snapshotId,suite') {
    throw new Error('Unexpected snapshot chunk fields');
  }
  const { signature, ...body } = chunk;
  const expected = manifest.body;
  if (body.schemaVersion !== 1 || body.suite !== 'liflow-snapshot-aes256gcm-hkdfsha256-ed25519-v1' || body.groupId !== expected.groupId
    || body.keyVersion !== expected.keyVersion || body.snapshotId !== expected.snapshotId || body.ownerDeviceId !== signer.deviceId
    || body.chunkIndex !== index || !/^[a-f0-9]{64}$/u.test(body.salt) || !/^[a-f0-9]{24}$/u.test(body.nonce)
    || typeof body.encryptedPayload !== 'string' || body.encryptedPayload.length < 32 || body.encryptedPayload.length % 2 !== 0
    || !/^[a-f0-9]+$/u.test(body.encryptedPayload) || Buffer.byteLength(canonicalJson(chunk)) !== descriptor.bytes
    || sharedDocumentDigest(chunk) !== descriptor.digest) throw new Error('Unexpected snapshot chunk');
  verifySharedDocument(body, signature, signer);
}

/** Preserve the same roster, encrypted ledger and invitation formats that ordinary sharing reads. */
export async function commitAccountDeletionHandover({ firestore, tx, root, membership, retirements, group, previous, next, input, uid, at }) {
  const position = accountDeletionHandoverPosition(group);
  const { ownerUserId, ownerDeviceId } = next.body;
  const recipients = new Map(next.body.members.filter(member => member.userId !== uid)
    .flatMap(member => member.devices.map(device => [device.identity.deviceId, member.userId])));
  const floor = await readFamilyKeyFloor(tx, root);
  let manifest;
  try {
    if (input.previousSnapshotId !== position.snapshotId || next.body.closed || ownerUserId === uid
      || next.body.accountDeviceRestore || next.body.schedulerVersion !== previous.body.schedulerVersion
      || next.body.schemaVersion !== previous.body.schemaVersion || canonicalJson(next.body.members) !== canonicalJson(previous.body.members)
      || recipients.get(ownerDeviceId) !== ownerUserId || !Array.isArray(input.keys) || input.keys.length !== recipients.size
      || !input.snapshot || Object.keys(input.snapshot).sort().join(',') !== 'chunks,manifest'
      || !Array.isArray(input.snapshot.chunks) || input.snapshot.chunks.length > ACCOUNT_DELETION_HANDOVER_MAX_CHUNKS
      || Buffer.byteLength(canonicalJson(input)) > ACCOUNT_DELETION_HANDOVER_MAX_BYTES) throw new Error('Unexpected ownership handover');
    manifest = verifySharedSnapshotManifest(input.snapshot.manifest, next);
    const body = manifest.body;
    if (body.ownerDeviceId !== group.ownerDeviceId || body.throughSequence !== position.headSequence
      || body.snapshotId === position.snapshotId || body.snapshotId.length > 150
      || body.retentionCutoff !== group.retentionCutoff || body.retentionThroughSequence !== group.retentionThroughSequence
      || body.retentionKeyVersion !== group.retentionKeyVersion || input.snapshot.chunks.length !== body.chunks.length
      || Buffer.byteLength(canonicalJson(manifest)) > 100_000) throw new Error('Unexpected handover snapshot');
    if (floor) {
      const keyDigest = input.keys[0]?.keyDigest;
      for (const key of input.keys) {
        if (recipients.get(key.recipientDeviceId) !== key.recipientUserId || key.keyDigest !== keyDigest) throw new Error('Different family key recipients');
        verifyActiveFamilyKey(floor, previous, next, key, key.recipientUserId, key.recipientDeviceId);
        recipients.delete(key.recipientDeviceId);
      }
      if (recipients.size) throw new Error('Missing family key recipient');
    } else {
      for (const key of input.keys) validateWrap(key, next, recipients);
    }
    for (const [index, chunk] of input.snapshot.chunks.entries()) validateChunk(chunk, body.chunks[index], index, manifest, next.signer);
  } catch {
    throw new AccountDeviceApiError(409, 'group_changed');
  }
  const [successor, retirement, invitations] = await Promise.all([
    tx.get(firestore.doc(`sharingUsers/${ownerUserId}/memberships/current`)), tx.get(retirements.doc(ownerUserId)),
    tx.get(firestore.collection('sharingInvites').where('groupId', '==', root.id).where('status', '==', 'open')
      .where('expiresAt', '>', new Date(at)).limit(129).select('ownerUserId')),
  ]);
  if (successor.get('groupId') !== root.id || successor.get('invitationId') !== null || retirement.exists || invitations.size > 128) {
    throw new AccountDeviceApiError(409, 'group_changed');
  }
  const { body } = manifest;
  const createdAt = FieldValue.serverTimestamp();
  tx.create(root.collection('rosters').doc(String(next.body.revision)), { rosterJson: canonicalJson(next), createdAt });
  tx.create(root.collection('snapshots').doc(body.snapshotId), { keyVersion: body.keyVersion, throughSequence: body.throughSequence,
    ...(body.retentionCutoff !== undefined && { retentionCutoff: body.retentionCutoff, retentionThroughSequence: body.retentionThroughSequence, retentionKeyVersion: body.retentionKeyVersion }),
    manifestJson: canonicalJson(manifest), createdAt });
  for (const [index, chunk] of input.snapshot.chunks.entries()) {
    tx.create(root.collection('snapshotChunks').doc(body.chunks[index].id), { snapshotId: body.snapshotId, keyVersion: body.keyVersion,
      envelopeJson: canonicalJson(chunk), createdAt });
  }
  for (const key of input.keys) {
    tx.create(root.collection(floor ? 'familyHybridKeys' : 'keyEnvelopes').doc(`${key.keyVersion}_${key.recipientDeviceId}`), {
      ...(floor && { floorDigest: floor.commitDigest }),
      userId: key.recipientUserId, deviceId: key.recipientDeviceId, keyVersion: key.keyVersion, wrappedKeyJson: canonicalJson(key), createdAt });
  }
  for (const invite of invitations.docs) {
    if (invite.get('ownerUserId') === uid) tx.update(invite.ref, { status: 'revoked', usedBy: null });
  }
  tx.update(root, { ...rosterCloudFields(next), snapshotId: body.snapshotId, snapshotThroughSequence: body.throughSequence,
    revokedUserIds: [uid], rotationRequired: true, updatedAt: createdAt });
  tx.delete(membership);
}
