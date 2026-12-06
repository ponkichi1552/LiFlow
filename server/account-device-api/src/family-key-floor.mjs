import { FieldValue } from 'firebase-admin/firestore';
import { verifyFamilyActivationCandidate, verifyFamilyKeyFloor } from '../../../src/features/sharing/active-family-keys.ts';
import { sharedRosterDigest } from '../../../src/features/sharing/roster.ts';
import { canonicalJson } from '../../../src/features/sharing/operations.ts';
import { parseSharedCloudGroup, rosterCloudFields } from '../../../src/features/sharing/cloud-contract.ts';
import { sharedDocumentDigest } from '../../../src/features/sharing/crypto.ts';
import { verifiedDeliveryAuthority } from './delivery-authority.mjs';

export const familyFloorRef = root => root.collection('familyKeyFloor').doc('current');

/** Called after the current group's complete signed history has been verified. These history rows are immutable. */
export async function readFamilyKeyFloor(tx, root) {
  const saved = await tx.get(familyFloorRef(root));
  if (!saved.exists) return null;
  const data = saved.data();
  if (typeof data.proofJson !== 'string' || data.proofJson.length > 500000) throw new Error('Invalid family floor');
  const proof = JSON.parse(data.proofJson);
  if (!Number.isSafeInteger(proof.firstVersion) || proof.firstVersion < 2 || data.firstVersion !== proof.firstVersion
    || data.commitDigest !== proof.commitDigest) throw new Error('Invalid family activation version');
  const source = await tx.get(root.collection('rosters').doc(String(proof.firstVersion - 1)));
  return verifyFamilyKeyFloor(proof, JSON.parse(source.get('rosterJson')));
}

/** Operator-only import; no public route. The operator must separately enable the exact signed candidate for one group. */
export async function activateConfirmedFamilyGeneration(firestore, packet) {
  const { groupId, proof, next, baseSnapshotId, manifest } = packet;
  const root = firestore.collection('sharingGroups').doc(groupId);
  return firestore.runTransaction(async tx => {
    const [groupRow, existing, policy, stage, recovery] = await Promise.all([
      tx.get(root), tx.get(familyFloorRef(root)), tx.get(root.collection('familyKeyEnrollment').doc('policy')),
      tx.get(root.collection('familyKeyStages').doc(proof.proposal.body.enrollmentId)), tx.get(root.collection('recoveryLocks').doc('current')),
    ]);
    if (existing.exists) {
      if (existing.get('proofJson') !== canonicalJson(proof) || existing.get('rosterDigest') !== sharedRosterDigest(next)
        || existing.get('manifestDigest') !== sharedDocumentDigest(manifest)) throw new Error('A different family floor already exists');
      return proof.commitDigest;
    }
    const { group, roster } = parseSharedCloudGroup(groupRow.data(), groupId);
    const verified = await verifiedDeliveryAuthority(firestore, root, groupRow.data(), 'shared');
    if (verified?.digest !== sharedRosterDigest(roster) || group.rotationRequired || group.closed || recovery.exists
      || policy.get('enabled') !== true || policy.get('activationCommitDigest') !== proof.commitDigest
      || policy.get('enrollmentId') !== proof.proposal.body.enrollmentId || policy.get('baseRosterDigest') !== proof.baseRosterDigest
      || policy.get('keyVersion') !== group.keyVersion || stage.get('recordJson') !== canonicalJson(proof.proposal)) {
      throw new Error('Family activation lacks current operator and roster authorization');
    }
    const { manifest: signed } = verifyFamilyActivationCandidate(roster, packet);
    const published = await tx.get(stage.ref.collection('activation').doc('current'));
    if (policy.get('activationPacketDigest') !== sharedDocumentDigest(packet) || published.get('recordJson') !== canonicalJson(packet)) {
      throw new Error('Unapproved family activation candidate');
    }
    const body = signed.body;
    if (baseSnapshotId !== group.snapshotId || body.throughSequence !== group.headSequence || body.snapshotId === group.snapshotId || body.keyVersion !== proof.firstVersion
      || body.retentionCutoff !== group.retentionCutoff || body.retentionThroughSequence !== group.retentionThroughSequence
      || body.retentionKeyVersion !== group.retentionKeyVersion) throw new Error('Stale family activation snapshot');
    const checks = await Promise.all(proof.commit.body.receipts.map(receipt =>
      tx.get(stage.ref.collection('receipts').doc(receipt.body.deviceId))));
    if (checks.some((row, index) => row.get('recordJson') !== canonicalJson(proof.commit.body.receipts[index]))) throw new Error('Missing persisted device readiness');
    for (const descriptor of body.chunks) {
      const row = await tx.get(root.collection('snapshotChunks').doc(descriptor.id));
      const data = row.data();
      if (!data || data.keyVersion !== proof.firstVersion || data.snapshotId !== body.snapshotId
        || sharedDocumentDigest(JSON.parse(data.envelopeJson)) !== descriptor.digest) throw new Error('Missing prepared hybrid snapshot chunk');
    }
    const createdAt = FieldValue.serverTimestamp();
    tx.create(familyFloorRef(root), { firstVersion: proof.firstVersion, commitDigest: proof.commitDigest, proofJson: canonicalJson(proof),
      rosterDigest: sharedRosterDigest(next), manifestDigest: sharedDocumentDigest(signed), createdAt });
    tx.create(root.collection('rosters').doc(String(next.body.revision)), { rosterJson: canonicalJson(next), createdAt });
    tx.create(root.collection('snapshots').doc(body.snapshotId), { keyVersion: body.keyVersion, throughSequence: body.throughSequence,
      ...(body.retentionCutoff !== undefined && { retentionCutoff: body.retentionCutoff, retentionThroughSequence: body.retentionThroughSequence,
        retentionKeyVersion: body.retentionKeyVersion }), manifestJson: canonicalJson(signed), createdAt });
    tx.update(root, { ...rosterCloudFields(next), snapshotId: body.snapshotId, snapshotThroughSequence: body.throughSequence, updatedAt: createdAt });
    return proof.commitDigest;
  });
}

/** The operator reviews the immutable candidate and authorizes its exact digest on the group-scoped policy. */
export async function activatePublishedFamilyGeneration(firestore, groupId, enrollmentId, expectedDigest) {
  if (!/^[0-9a-f]{64}$/u.test(enrollmentId) || !/^[0-9a-f]{64}$/u.test(expectedDigest)) throw new Error('Invalid family activation reference');
  const row = await firestore.collection('sharingGroups').doc(groupId).collection('familyKeyStages').doc(enrollmentId)
    .collection('activation').doc('current').get();
  const json = row.get('recordJson');
  if (typeof json !== 'string' || json.length > 700000 || row.get('digest') !== expectedDigest) throw new Error('Unexpected published family activation record');
  const packet = JSON.parse(json);
  if (packet.groupId !== groupId || packet.proof.proposal.body.enrollmentId !== enrollmentId || sharedDocumentDigest(packet) !== expectedDigest) {
    throw new Error('Published family activation digest mismatch');
  }
  return activateConfirmedFamilyGeneration(firestore, packet);
}
