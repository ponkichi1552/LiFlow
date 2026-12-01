import { v2MemberLabels } from '../../features/sharing/v2-ui/member-labels';
import { createAccountDeletionApi, readAccountDeletionReceipt, type AccountDeletionState } from './account-deletion-api';
import { reauthenticateSharingAccountForDeletion } from './auth';
import { getSharingServices } from './firebase-services';
import { sharingSecureVault } from './secure-store';
import { openSharedWorkspace } from './workspaces';
import { accountDeletionEnabled } from './account-deletion-config';

const receiptKey = 'last-account-deletion-receipt';
const deletionUrl = () => process.env.EXPO_PUBLIC_SHARING_ACCOUNT_DEVICE_API_URL?.trim();

type Successor = { userId: string; deviceId: string; label: string };
export type AccountDeletionGroupChoice = { kind: 'leave' | 'close' } | { kind: 'transfer'; successor: Successor };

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
  return {
    read: async () => saveReceipt(await access.read()),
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
      const status = await access.read(); assertCurrent();
      if (status.status === 'pending' || status.status === 'completed') return saveReceipt(status);
      if (choice?.kind === 'leave' ? status.groupAction !== 'member'
        : choice ? status.groupAction !== 'owner' : status.status !== 'ready') throw new Error('共有グループの状態を確認し直してください。');
      const proof = user!.isAnonymous ? { firebaseIdToken: await user!.getIdToken(true) }
        : await reauthenticateSharingAccountForDeletion(userId);
      assertCurrent();
      if (choice) {
        const { manager } = await group(status);
        if (choice.kind === 'close') await manager!.closeAndLeave();
        else if (choice.kind === 'transfer') await manager!.transferOwnershipAndLeave(choice.successor);
        else await manager!.leave();
        assertCurrent();
      }
      const secured = createAccountDeletionApi({ url: url!, assertCurrent, getToken: async () => proof.firebaseIdToken });
      return saveReceipt(await secured.request('appleAuthorizationCode' in proof ? proof.appleAuthorizationCode : undefined));
    },
  };
}
