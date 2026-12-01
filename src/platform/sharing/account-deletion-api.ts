import { AccountDeviceRequestError, createAccountDeviceTransport } from './account-device-api.ts';
import { ACCOUNT_DELETION_HANDOVER_MAX_BYTES, type AccountDeletionGroupAction, type AccountDeletionHandoverPosition } from '../../features/sharing/account-deletion-handover.ts';

export type AccountDeletionState = {
  status: 'blocked' | 'ready' | 'pending' | 'completed';
  reason?: string;
  groupAction?: 'owner' | 'member' | 'manual';
  groupId?: string;
  appleAuthorizationRequired?: boolean;
  receiptToken?: string;
  retainsSharedHistory?: boolean;
};

const validStatuses: ReadonlySet<string> = new Set(['blocked', 'ready', 'pending', 'completed']);
const groupActions: ReadonlySet<string> = new Set(['owner', 'member', 'manual']);

function readDeletionState(value: unknown): AccountDeletionState {
  if (!value || typeof value !== 'object') throw new AccountDeviceRequestError('invalid_response');
  const result = value as AccountDeletionState;
  if (!validStatuses.has(result.status)
    || result.reason !== undefined && (typeof result.reason !== 'string' || !/^[a-z_]{1,80}$/u.test(result.reason))
    || result.groupAction !== undefined && !groupActions.has(result.groupAction)
    || result.groupId !== undefined && (typeof result.groupId !== 'string' || !/^[A-Za-z0-9_.:@-]{1,200}$/u.test(result.groupId))
    || result.receiptToken !== undefined && (typeof result.receiptToken !== 'string' || !/^[a-f0-9]{64}$/u.test(result.receiptToken))
    || result.appleAuthorizationRequired !== undefined && typeof result.appleAuthorizationRequired !== 'boolean'
    || result.retainsSharedHistory !== undefined && typeof result.retainsSharedHistory !== 'boolean') {
    throw new AccountDeviceRequestError('invalid_response');
  }
  return result;
}

/** The unguessable receipt grants status only, even after Firebase removes the account. */
export async function readAccountDeletionReceipt(url: string, receiptToken: string, transport = fetch) {
  const base = new URL(url);
  if (base.protocol !== 'https:' || base.username || base.password || base.search || base.hash || base.pathname !== '/'
    || !/^[a-f0-9]{64}$/u.test(receiptToken)) throw new AccountDeviceRequestError('invalid_receipt');
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const task = (async () => {
      const response = await transport(new URL('/v1/account-deletion/receipt', base).href, { method: 'POST', redirect: 'error',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify({ receiptToken }), signal: controller.signal });
      if (controller.signal.aborted) throw new AccountDeviceRequestError('request_timeout');
      if (response.status === 404) throw new AccountDeviceRequestError('receipt_expired');
      if (!response.ok || response.redirected || response.url && new URL(response.url).origin !== base.origin
        || !/^application\/json\b/iu.test(response.headers.get('content-type') ?? '')) throw new AccountDeviceRequestError('invalid_response');
      const raw = await response.text();
      if (controller.signal.aborted) throw new AccountDeviceRequestError('request_timeout');
      if (raw.length > 1024) throw new AccountDeviceRequestError('invalid_response');
      const state = readDeletionState(JSON.parse(raw));
      if (state.status !== 'completed' && state.status !== 'pending') throw new AccountDeviceRequestError('invalid_response');
      return state.status;
    })();
    return await Promise.race([task, new Promise<never>((_, reject) => { timer = setTimeout(() => {
      controller.abort(); reject(new AccountDeviceRequestError('request_timeout'));
    }, 15_000); })]);
  } catch (error) {
    if (error instanceof AccountDeviceRequestError) throw error;
    throw new AccountDeviceRequestError('retry_later');
  } finally { clearTimeout(timer); }
}

export function createAccountDeletionApi(options: Parameters<typeof createAccountDeviceTransport>[0]) {
  const post = createAccountDeviceTransport(options);
  return {
    read: async () => readDeletionState(await post('/v1/account-deletion/status', {})),
    async prepareTransfer(groupId: string) {
      const position = await post('/v1/account-deletion/resolve-group', { action: 'prepare-transfer', groupId }) as AccountDeletionHandoverPosition;
      if (!position || typeof position.rosterDigest !== 'string' || !/^[a-f0-9]{64}$/u.test(position.rosterDigest)
        || !Number.isSafeInteger(position.headSequence) || position.headSequence < 0
        || position.snapshotId !== null && (typeof position.snapshotId !== 'string' || !/^[A-Za-z0-9_.:@-]{1,200}$/u.test(position.snapshotId))) {
        throw new AccountDeviceRequestError('invalid_response');
      }
      return position;
    },
    resolveGroup: async (action: AccountDeletionGroupAction) => {
      const result = await post('/v1/account-deletion/resolve-group', action, action.action === 'transfer' ? ACCOUNT_DELETION_HANDOVER_MAX_BYTES : undefined);
      if ((result as { status?: string } | null)?.status !== 'resolved') throw new AccountDeviceRequestError('invalid_response');
    },
    request: async (appleAuthorizationCode?: string) => {
      const result = readDeletionState(await post('/v1/account-deletion/request', appleAuthorizationCode ? { appleAuthorizationCode } : {}));
      if (result.status !== 'pending' && result.status !== 'completed') throw new AccountDeviceRequestError('invalid_response');
      return result;
    },
  };
}
