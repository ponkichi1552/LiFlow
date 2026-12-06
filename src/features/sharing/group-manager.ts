import type { SharedSyncDependencies, SharingSyncResult } from './synchronizer.ts';
import { verifyCloudMembership } from './synchronizer.ts';
import { rotateSharedEncryptionKey, upgradeSharedScheduler, approveSharedDevice, removeSharedDevice, removeSharedMembers, transferSharedOwnership, sharedAuthorIdentity, sharedRosterDigest } from './roster.ts';
import type { SignedSharedRoster, VerifiedSharedRoster } from './roster.ts';
import { createEncryptedSharedSnapshot } from './snapshots.ts';
import { createSharedInvitation, encodeCompactSharedInvitation, verifySharedJoinRequest } from './invitations.ts';
import type { SharedJoinRequest, SignedSharedInvitation } from './invitations.ts';
import { sharedDocumentDigest, signSharedDocument, unwrapGroupKey, wrapGroupKey } from './crypto.ts';
import { SharingAccessError, SharingCloudChangedError, SharingKeyVersionError } from './cloud-contract.ts';
import { loadPublishedSharedReplica, loadSharedFacts, readSharingCheckpoint } from '../../platform/storage/sharing-ledger.ts';
import type { SharedReplica } from './replica';
import type { AuthenticatedSharedOperation, WrappedGroupKey } from './crypto';
import type { EncryptedSharedSnapshot } from './snapshots';
import type { SharedCloudGroup } from './cloud-contract';
import type { SignedWorkspaceCopy } from './v2/workspace-copy-source';
import { ACCOUNT_DELETION_HANDOVER_MAX_CHUNKS, type AccountDeletionGroupAction, type AccountDeletionHandoverPosition } from './account-deletion-handover.ts';
import { verifyWorkspaceArchive } from './workspace-protocol.ts';
import type { ActiveFamilyKey } from './active-family-keys.ts';
import type { ActiveFamilyKeys } from '../../platform/sharing/active-family-keys.ts';
type FamilyEnvelope = WrappedGroupKey | ActiveFamilyKey;
type SnapshotTransform = (replica: SharedReplica, context: { group: SharedCloudGroup; archive: readonly VerifiedSharedRoster[]; facts: AuthenticatedSharedOperation[] }) => Promise<SharedReplica>;
type OwnershipSuccessor = { userId: string; deviceId: string };

/** Continuing membership epochs atomically publish a signed snapshot and forward keys. */
export function createSharedGroupManager(deps: SharedSyncDependencies & {
  activeFamilyKeys?: ActiveFamilyKeys;
  sync: (options?: { force?: boolean; budgetMs?: number }) => Promise<SharingSyncResult>;
  makeId: () => string; markLeft: () => Promise<void>;
  verifyMembership?: (current: SignedSharedRoster) => Promise<VerifiedSharedRoster[]>;
  withMaintenance?: <T>(work: () => Promise<T>) => Promise<T>;
  workspaceCopyForSnapshot?: () => Promise<SignedWorkspaceCopy | undefined>;
}) {
  let tail: Promise<unknown> = Promise.resolve();
  let staged: { basis: string; snapshot: EncryptedSharedSnapshot; keys: FamilyEnvelope[]; local: { wrapped: WrappedGroupKey } | { key: Uint8Array } } | undefined;
  let stageExpiry: ReturnType<typeof setTimeout> | undefined;
  const clearStage = () => {
    if (staged && 'key' in staged.local) staged.local.key.fill(0);
    staged = undefined;
    if (stageExpiry !== undefined) clearTimeout(stageExpiry);
    stageExpiry = undefined;
  };
  function serial<T>(work: () => Promise<T>): Promise<T> {
    const next = tail.then(work, work);
    tail = next.catch(() => undefined);
    return next;
  }
  const now = deps.now ?? Date.now;
  const verifyMembership = deps.verifyMembership ?? ((roster: SignedSharedRoster) => verifyCloudMembership(deps, roster));
  const exclusive = <T>(work: () => Promise<T>): Promise<T> => deps.withMaintenance ? deps.withMaintenance(work) : work();
  async function current() {
    const metadata = await deps.cloud.readGroup(deps.groupId);
    const archive = await verifyMembership(metadata.roster);
    const roster = archive.at(-1)!;
    if (roster.body.ownerUserId !== deps.userId || roster.body.ownerDeviceId !== deps.identity.deviceId) throw new SharingAccessError('この操作は管理者の端末から行ってください。');
    return { ...metadata, roster, archive };
  }
  async function membershipSnapshot(next: VerifiedSharedRoster, archive: readonly VerifiedSharedRoster[], key: Uint8Array, through: number,
    transform?: (replica: SharedReplica, facts: AuthenticatedSharedOperation[]) => Promise<SharedReplica>) {
    const published = await loadPublishedSharedReplica(deps.database, deps.groupId);
    const facts = await loadSharedFacts(deps.database, deps.groupId);
    const replica = transform ? await transform(published, facts) : published;
    const history = [...archive, next];
    return createEncryptedSharedSnapshot(deps.crypto, replica, facts, next, deps.identity, key, `snapshot.${deps.makeId()}`, through,
      (uid, device, version) => {
        const epoch = history.find(item => item.body.keyVersion === version);
        if (!epoch) throw new Error('Missing historical membership');
        return sharedAuthorIdentity(epoch, uid, device, version);
      }, history, await deps.workspaceCopyForSnapshot?.());
  }
  async function rotate(change: (roster: VerifiedSharedRoster, revoked: string[]) => VerifiedSharedRoster,
    approval?: { invitation: SignedSharedInvitation; request: SharedJoinRequest }, maintenance?: { budgetMs: number; transform: SnapshotTransform }) {
    const deadline = Date.now() + (maintenance?.budgetMs ?? 120_000);
    const remaining = () => {
      const left = deadline - Date.now();
      if (left < 1000) throw new Error('共有鍵の更新は次の同期で続けます。');
      return left;
    };
    try { await deps.sync({ force: true, budgetMs: remaining() }); }
    catch (error) { if (!(error instanceof SharingKeyVersionError)) throw error; }
    const result = await exclusive(async () => {
      remaining(); const { roster, group, archive } = await current(); remaining();
      const checkpoint = await readSharingCheckpoint(deps.database, deps.groupId);
      if (checkpoint.sequence !== group.headSequence) throw new SharingCloudChangedError('最新の共有データを受信してから再試行してください。');
      const next = change(roster, group.revokedUserIds);
      if (next === roster) {
        clearStage();
        return { digest: sharedRosterDigest(roster), synchronize: false };
      }
      if (next.body.closed) {
        clearStage();
        remaining();
        await deps.cloud.commitMembership(roster, next, [], group.headSequence);
        await deps.saveArchive([...archive, next]); deps.changed();
        return { digest: sharedRosterDigest(next), synchronize: false };
      }
      const basis = JSON.stringify([sharedRosterDigest(roster), sharedRosterDigest(next), group.headSequence,
        approval?.invitation.body.inviteId, approval?.request.body.userId]);
      if (staged?.basis !== basis || maintenance) clearStage();
      const pending = staged;
      const key = pending
        ? ('key' in pending.local ? Uint8Array.from(pending.local.key) : await unwrapGroupKey(deps.crypto, pending.local.wrapped, deps.identity, deps.userId, deps.identity, deps.groupId, next.body.keyVersion))
        : await deps.crypto.randomBytes(32);
      try {
        const keys = pending?.keys ?? await deps.activeFamilyKeys?.wrap(roster, next, key) ?? await Promise.all(next.body.members.flatMap((member) => member.devices.map((device) =>
          wrapGroupKey(deps.crypto, deps.groupId, next.body.keyVersion, key, deps.identity, device.identity, member.userId))));
        let snapshot = pending?.snapshot;
        if (!snapshot) {
          snapshot = await membershipSnapshot(next, archive, key, group.headSequence, async (replica, facts) => {
            const result = maintenance ? await maintenance.transform(replica, { group, archive, facts }) : replica;
            remaining();
            return result;
          });
          if (!maintenance) {
            const own = keys.find(wrapped => wrapped.recipientDeviceId === deps.identity.deviceId);
            const local = keys[0]?.schemaVersion === 2 ? { key: Uint8Array.from(key) }
              : { wrapped: own?.schemaVersion === 1 ? own : await wrapGroupKey(deps.crypto, deps.groupId, next.body.keyVersion, key, deps.identity, deps.identity, deps.userId) };
            staged = { basis, snapshot, keys, local };
            stageExpiry = setTimeout(clearStage, 2 * 60_000);
            // Node verification should be allowed to exit with abandoned staging.
            (stageExpiry as unknown as { unref?: () => void }).unref?.();
          }
        }
        await deps.cloud.prepareSnapshot(snapshot, next, remaining, remaining());
        remaining();
        await deps.cloud.commitMembership(roster, next, keys, group.headSequence, snapshot.manifest, approval);
        clearStage();
        // Only a successful commit makes this an authoritative key epoch. Failed preparations never overwrite a working key.
        await deps.saveKey(next.body.keyVersion, key);
        await deps.saveArchive([...archive, next]); deps.changed();
        return { digest: sharedRosterDigest(next), synchronize: true };
      } finally { key.fill(0); }
    });
    // Adoption runs after the network barrier, so it cannot join a listener
    // whose metadata predates this locally committed membership epoch.
    if (result.synchronize && deadline - Date.now() >= 1000) await deps.sync({ force: true, budgetMs: deadline - Date.now() });
    return result.digest;
  }
  async function finishDeparture() {
    await deps.markLeft(); deps.changed();
  }
  const repairDepartures = () => rotate((previous, revoked) => revoked.length ? removeSharedMembers(previous, deps.identity, revoked) : previous);
  const transferOwnership = (successor: OwnershipSuccessor) => rotate((previous, revoked) => {
    if (revoked.length) throw new SharingKeyVersionError('退出したメンバーの鍵を更新してから引き継いでください。');
    return transferSharedOwnership(previous, deps.identity, successor);
  });
  return {
    upgradeScheduler: () => serial(() => rotate((previous, revoked) => {
      if (revoked.length) throw new SharingKeyVersionError('退出したメンバーの鍵を更新してから互換更新してください。');
      return upgradeSharedScheduler(previous, deps.identity);
    })),
    createInvitation: () => serial(async () => {
      await deps.sync({ force: true }); const { roster, group } = await current();
      if (group.rotationRequired) throw new SharingKeyVersionError('共有鍵を更新してから招待してください。');
      const link = await createSharedInvitation(deps.crypto, roster, deps.identity, `invite.${deps.makeId()}`, now());
      await deps.cloud.createInvitation(link.invitation);
      return { ...link, url: encodeCompactSharedInvitation(link) };
    }),
    approve: (invitation: SignedSharedInvitation, request: SharedJoinRequest) => serial(async () => {
      verifySharedJoinRequest(request, invitation, request.body.userId, now());
      await rotate((previous, revoked) => {
        if (revoked.length) throw new SharingKeyVersionError('退出したメンバーの鍵を更新してから承認してください。');
        const existing = previous.body.members.find((member) => member.userId === request.body.userId)?.devices.find((device) => device.identity.deviceId === request.body.identity.deviceId);
        if (existing) {
          if (existing.identity.signingPublicKey !== request.body.identity.signingPublicKey || existing.identity.agreementPublicKey !== request.body.identity.agreementPublicKey) throw new Error('Device key changed');
          return previous;
        }
        return approveSharedDevice(previous, deps.identity, request.body.userId, request.body.identity);
      }, { invitation, request });
    }),
    removeMembers: (userIds: readonly string[]) => serial(() => rotate((previous, revoked) =>
      removeSharedMembers(previous, deps.identity, [...new Set([...revoked, ...userIds])]))),
    removeDevice: (deviceId: string) => serial(() => rotate((previous, revoked) => {
      if (revoked.length) throw new SharingKeyVersionError('退出したメンバーの鍵を更新してから端末を解除してください。');
      return removeSharedDevice(previous, deps.identity, deviceId);
    })),
    repairDepartures: () => serial(repairDepartures),
    transferOwnership: (successor: OwnershipSuccessor) => serial(() => transferOwnership(successor)),
    prepareFamilyActivation: () => serial(() => exclusive(async () => {
      if (!deps.activeFamilyKeys) throw new Error('Family activation is not enabled');
      const { roster, group, archive } = await current();
      const checkpoint = await readSharingCheckpoint(deps.database, deps.groupId);
      if (group.rotationRequired || checkpoint.sequence !== group.headSequence || checkpoint.snapshotId !== group.snapshotId) {
        throw new SharingCloudChangedError('最新の共有履歴を受信してください。');
      }
      const { proof, key } = await deps.activeFamilyKeys.activationCandidate(roster);
      try {
        const next = rotateSharedEncryptionKey(roster, deps.identity);
        const snapshot = await membershipSnapshot(next, archive, key, group.headSequence);
        await deps.cloud.prepareSnapshot(snapshot, next);
        const ownerSignature = signSharedDocument({ domain: 'liflow-family-activate-v1', groupId: deps.groupId, floorDigest: proof.commitDigest,
          baseSnapshotId: group.snapshotId, rosterDigest: sharedRosterDigest(next), manifestDigest: sharedDocumentDigest(snapshot.manifest) }, deps.identity);
        return { groupId: deps.groupId, proof, next, baseSnapshotId: group.snapshotId, manifest: snapshot.manifest, ownerSignature };
      } finally { key.fill(0); }
    })),
    prepareAccountDeletionHandover: (successor: OwnershipSuccessor, expected: AccountDeletionHandoverPosition) => serial(() => exclusive(async (): Promise<Extract<AccountDeletionGroupAction, { action: 'transfer' }>> => {
      if (successor.userId === deps.userId) throw new SharingAccessError('別のメンバーを引き継ぎ先に選んでください。');
      const archive = verifyWorkspaceArchive(await deps.readRecord());
      const previous = archive?.at(-1);
      if (!archive || !previous || previous.body.ownerUserId !== deps.userId || previous.body.ownerDeviceId !== deps.identity.deviceId) {
        throw new SharingAccessError('管理者として登録した端末から手続きしてください。');
      }
      const checkpoint = await readSharingCheckpoint(deps.database, deps.groupId);
      if (sharedRosterDigest(previous) !== expected.rosterDigest || checkpoint.sequence !== expected.headSequence
        || checkpoint.snapshotId !== expected.snapshotId) throw new SharingCloudChangedError('この端末に最新の共有データがありません。');
      const next = transferSharedOwnership(previous, deps.identity, successor);
      const key = await deps.crypto.randomBytes(32);
      try {
        if (expected.familyFloor && !deps.activeFamilyKeys) throw new SharingKeyVersionError('共有鍵の引き継ぎにはLiFlowを更新してください。');
        const hybrid = expected.familyFloor && await deps.activeFamilyKeys!.wrapForDeletion(previous, next, key, expected.familyFloor);
        const keys = hybrid ?? await Promise.all(next.body.members.filter(member => member.userId !== deps.userId).flatMap(member => member.devices.map(device =>
          wrapGroupKey(deps.crypto, deps.groupId, next.body.keyVersion, key, deps.identity, device.identity, member.userId))));
        const snapshot = await membershipSnapshot(next, archive, key, checkpoint.sequence);
        if (snapshot.chunks.length > ACCOUNT_DELETION_HANDOVER_MAX_CHUNKS) throw Object.assign(new Error('共有履歴がこの手続きで扱える容量を超えています。'), { code: 'request_too_large' });
        return { action: 'transfer', groupId: deps.groupId, previousSnapshotId: checkpoint.snapshotId, roster: next, keys, snapshot };
      } finally { key.fill(0); }
    })),
    transferOwnershipAndLeave: (successor: OwnershipSuccessor) => serial(async () => {
      if (successor.userId === deps.userId) throw new Error('別のメンバーを引き継ぎ先に選んでください。');
      const { group, roster } = await deps.cloud.readGroup(deps.groupId);
      const current = (await verifyMembership(roster)).at(-1)!;
      if (current.body.ownerUserId === deps.userId) {
        if (group.revokedUserIds.includes(successor.userId)) throw new SharingCloudChangedError('引き継ぎ先のメンバーが退出しました。');
        if (group.revokedUserIds.length) await repairDepartures();
        await transferOwnership(successor);
      } else if (current.body.ownerUserId !== successor.userId) {
        throw new SharingCloudChangedError('管理者が変わりました。最新の共有状態を確認してください。');
      }
      await deps.cloud.leaveGroup(deps.groupId);
      await finishDeparture();
    }),
    closeAndLeave: () => serial(async () => {
      await rotate(previous => removeSharedMembers(previous, deps.identity, previous.body.members.map(member => member.userId)));
      await finishDeparture();
    }),
    leave: () => serial(async () => {
      const { group } = await deps.cloud.readGroup(deps.groupId);
      if (group.ownerUserId === deps.userId) {
        if (group.memberIds.length !== 1) throw new Error('退出する前に管理者権限を別のメンバーへ引き継いでください。');
        await rotate((previous) => removeSharedMembers(previous, deps.identity, [deps.userId]));
      } else await deps.cloud.leaveGroup(deps.groupId);
      await finishDeparture();
    }),
    publishSnapshot: (budgetMs = 120_000, transform?: SnapshotTransform) => {
      if (transform) return serial(() => rotate(previous => rotateSharedEncryptionKey(previous, deps.identity), undefined, { budgetMs, transform }));
      const deadline = Date.now() + budgetMs;
      const remaining = () => {
        const budgetMs = deadline - Date.now();
        if (budgetMs < 1000) throw new Error('Snapshotの処理時間を使い切りました。保存済みの変更は次回同期します。');
        return budgetMs;
      };
      return serial(async () => {
      await deps.sync({ force: true, budgetMs: remaining() });
      remaining();
      const { roster, group, archive } = await current();
      remaining();
      const checkpoint = await readSharingCheckpoint(deps.database, deps.groupId);
      if (checkpoint.sequence !== group.headSequence) throw new SharingCloudChangedError('最新の共有データを受信してください。');
      remaining();
      const key = await deps.readKey(roster.body.keyVersion);
      if (!key) throw new Error('共有鍵が見つかりません。');
      try {
        remaining();
        const published = await loadPublishedSharedReplica(deps.database, deps.groupId);
        const facts = await loadSharedFacts(deps.database, deps.groupId);
        remaining(); const snapshot = await createEncryptedSharedSnapshot(deps.crypto, published,
          facts, roster, deps.identity, key, `snapshot.${deps.makeId()}`, group.headSequence,
          (uid, device, version) => sharedAuthorIdentity(archive.find((item) => item.body.keyVersion === version)!, uid, device, version), archive,
          await deps.workspaceCopyForSnapshot?.());
        await deps.cloud.prepareSnapshot(snapshot, roster, remaining, remaining());
        remaining(); await deps.cloud.publishSnapshot(snapshot.manifest, roster, remaining);
        await deps.sync({ force: true, budgetMs: remaining() }); return sharedRosterDigest(roster);
      } finally { key.fill(0); }
    }); },
  };
}
