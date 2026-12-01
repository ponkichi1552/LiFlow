import { v2MemberLabels } from '../../features/sharing/v2-ui/member-labels';
import { removeSharedMembers } from '../../features/sharing/roster';
import { verifyWorkspaceArchive } from '../../features/sharing/workspace-protocol';
import { readSharingWorkspace, updateSharingWorkspace } from '../storage/sharing-registry';
import { refreshSubscription, subscriptionRequired, subscriptionSnapshot } from '../subscription/runtime';
import { createAccountDeletionApi, readAccountDeletionReceipt, type AccountDeletionState } from './account-deletion-api';
import { reauthenticateSharingAccountForDeletion } from './auth';
import { getSharingServices } from './firebase-services';
import { loadOrCreateSharingDeviceIdentity, sharingSecureVault } from './secure-store';
import { notifySharingWorkspaceChanged, openSharedWorkspace, sharingRegistryDatabase } from './workspaces';
import { accountDeletionEnabled } from './account-deletion-config';

const receiptKey = 'last-account-deletion-receipt';
const deletionUrl = () => process.env.EXPO_PUBLIC_SHARING_ACCOUNT_DEVICE_API_URL?.trim();

type Successor = { userId: string; deviceId: string; label: string };
export type AccountDeletionGroupChoice = { groupId: string } & ({ kind: 'leave' | 'close' } | { kind: 'transfer'; successor: Successor });

export function readSavedAccountDeletionReceipt() { return sharingSecureVault.getItem(receiptKey); }
export async function refreshAccountDeletionReceipt(receipt: string) {
  const url = deletionUrl();
  if (!accountDeletionEnabled || !url) throw new Error('退会受付に接続できません。');
  return readAccountDeletionReceipt(url, receipt);
}

export async function openAccountDeletion(userId: string) {
  const url = deletionUrl();
  if (!accountDeletionEnabled || !url) throw new Error('退会受付に接続できません。');
  const { auth } = getSharingServices();
  await auth.authStateReady();
  const user = auth.currentUser;
  const assertCurrent = () => {
    if (!user || user.uid !== userId || auth.currentUser !== user) throw new Error('アカウントが変わりました。');
  };
  assertCurrent();
  const access = createAccountDeletionApi({ url, assertCurrent, getToken: () => user!.getIdToken() });
  async function readStatus() {
    const status = await access.read();
    const subscription = subscriptionSnapshot();
    const entitlement = subscription.entitlement?.body;
    if (status.reason !== 'billing_review_required' || subscription.userId !== userId || entitlement?.store !== 'google'
      || !['expired', 'revoked'].includes(entitlement.status)) return status;
    await refreshSubscription({ force: true });
    assertCurrent();
    return access.read();
  }
  async function saveReceipt(result: AccountDeletionState) {
    if (result.receiptToken) await sharingSecureVault.setItem(receiptKey, result.receiptToken).catch(() => undefined);
    return result;
  }
  async function group(status: AccountDeletionState) {
    if (!status.groupId || !status.groupAction || status.groupAction === 'manual') throw new Error('共有グループの状態を確認してください。');
    assertCurrent();
    const workspace = await openSharedWorkspace({ userId, groupId: status.groupId });
    assertCurrent();
    if (!workspace.manager) throw new Error('共有グループの管理を完了してください。');
    return workspace;
  }
  async function readLocalGroup(groupId: string) {
    const registry = await sharingRegistryDatabase();
    const record = await readSharingWorkspace(registry, userId, groupId);
    assertCurrent();
    return { registry, record };
  }
  type LocalGroup = Awaited<ReturnType<typeof readLocalGroup>>;
  async function signedClosure(record: LocalGroup['record']) {
    const roster = record && verifyWorkspaceArchive(record)?.at(-1);
    if (!record || !roster || roster.body.ownerUserId !== userId || roster.body.closed) throw new Error('管理者として登録した端末から手続きしてください。');
    const device = await loadOrCreateSharingDeviceIdentity(userId, record.localGeneration);
    assertCurrent();
    if (roster.body.ownerDeviceId !== device.deviceId) throw new Error('管理者として登録した端末から手続きしてください。');
    return removeSharedMembers(roster, device, roster.body.members.map(member => member.userId));
  }
  async function markLocalDeparture(groupId: string, local: LocalGroup | null) {
    if (!local?.record) return;
    const generation = local.record.localGeneration;
    try {
      assertCurrent();
      await updateSharingWorkspace(local.registry, userId, groupId, current => {
        assertCurrent();
        return current.localGeneration === generation ? { ...current, status: 'left', lastErrorCode: null } : current;
      }, assertCurrent);
      notifySharingWorkspaceChanged();
    } catch { /* Cloud departure is authoritative and retirement can still continue. */ }
  }
  return {
    read: async () => saveReceipt(await readStatus()),
    async successors(status: AccountDeletionState): Promise<Successor[]> {
      if (status.groupAction !== 'owner') return [];
      const workspace = await group(status);
      const roster = workspace.roster();
      if (!roster || roster.body.ownerUserId !== userId || roster.body.ownerDeviceId !== workspace.identity.deviceId) throw new Error('管理者として登録した端末から手続きしてください。');
      const overview = await workspace.readOverview(); assertCurrent();
      const label = v2MemberLabels(overview.members.map(member => ({ userId: member.id, displayName: member.displayName })));
      return roster.body.members.flatMap(member => member.userId === userId ? [] : member.devices.map((device, index) => ({
        userId: member.userId, deviceId: device.identity.deviceId, label: member.devices.length === 1 ? label(member.userId) : `${label(member.userId)}（端末${index + 1}）`,
      })));
    },
    async request(choice?: AccountDeletionGroupChoice) {
      const status = await readStatus(); assertCurrent();
      if (status.status === 'pending' || status.status === 'completed') return saveReceipt(status);
      if (choice && choice.groupId !== status.groupId || (choice?.kind === 'leave' ? status.groupAction !== 'member'
        : choice ? status.groupAction !== 'owner' : status.status !== 'ready')) throw new Error('共有グループの状態を確認し直してください。');
      const proof = user!.isAnonymous ? { firebaseIdToken: await user!.getIdToken(true) }
        : await reauthenticateSharingAccountForDeletion(userId);
      assertCurrent();
      const secured = createAccountDeletionApi({ url: url!, assertCurrent, getToken: async () => proof.firebaseIdToken });
      if (choice) {
        const { groupId } = choice;
        if (choice.kind === 'transfer') {
          const { manager } = await group(status);
          if (!subscriptionRequired || subscriptionSnapshot().phase === 'active') await manager!.transferOwnershipAndLeave(choice.successor);
          else {
            const local = await readLocalGroup(groupId).catch(() => null);
            const position = await secured.prepareTransfer(groupId);
            await secured.resolveGroup(await manager!.prepareAccountDeletionHandover(choice.successor, position));
            await markLocalDeparture(groupId, local);
          }
        } else {
          const local = await readLocalGroup(groupId).catch(() => null);
          await secured.resolveGroup(choice.kind === 'close' ? { action: 'close', groupId, roster: await signedClosure(local?.record ?? null) } : { action: 'leave', groupId });
          await markLocalDeparture(groupId, local);
        }
        assertCurrent();
      }
      return saveReceipt(await secured.request('appleAuthorizationCode' in proof ? proof.appleAuthorizationCode : undefined));
    },
  };
}
