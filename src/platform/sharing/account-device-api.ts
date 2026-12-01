import type { Auth } from 'firebase/auth';
import type { WriteRecoveryLock } from './firestore-context';
import { SharingCloudChangedError } from '../../features/sharing/cloud-contract.ts';
import { canonicalJson } from '../../features/sharing/operations.ts';
import { parseAccountDeviceRestoreReceipts } from '../../features/sharing/account-device-restore.ts';
import type { AccountDeviceRestoreApi } from '../../features/sharing/account-device-controller.ts';

export class AccountDeviceRequestError extends Error {
  readonly code: string;
  readonly retryAt?: number;
  constructor(code: string, retryAt?: number) {
    super('共有グループを復元できませんでした。接続後に再試行します。'); this.code = code; this.retryAt = retryAt;
  }
}
/** Never redirects an identity token or includes a provider response in an error. */
type AccountDeviceTransportOptions = { url: string; assertCurrent(): void;
  getToken(): Promise<string>; fetch?: typeof fetch; budgetMs?: number; testLoopback?: boolean };

export function createAccountDeviceTransport(input: AccountDeviceTransportOptions) {
  const base = new URL(input.url);
  if (base.username || base.password || base.search || base.hash || base.pathname !== '/'
    || !(base.protocol === 'https:' || input.testLoopback === true && base.protocol === 'http:' && ['127.0.0.1', '[::1]'].includes(base.hostname))) throw new Error('Invalid account restoration endpoint');
  const transport = input.fetch ?? fetch, budgetMs = Math.max(1000, Math.min(input.budgetMs ?? 15_000, 20_000));
  return async function post(path: `/v1/${string}`, body: unknown, maxRequestBytes = 256_000) {
    input.assertCurrent(); const controller = new AbortController(); let timedOut = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const check = () => {
      input.assertCurrent();
      if (timedOut) throw new AccountDeviceRequestError('request_timeout');
    };
    try {
      const task = (async () => {
        const token = await input.getToken(); check();
        if (!token || token.length > 12000 || !/^[A-Za-z0-9._-]+$/u.test(token)) throw new AccountDeviceRequestError('identity_required');
        const encoded = canonicalJson(body);
        if (new TextEncoder().encode(encoded).length > maxRequestBytes) throw new AccountDeviceRequestError('request_too_large');
        const response = await transport(new URL(path, base).href, { method: 'POST', redirect: 'error',
          headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json' }, body: encoded, signal: controller.signal });
        check();
        if (response.redirected || response.url && new URL(response.url).origin !== base.origin) throw new AccountDeviceRequestError('endpoint_changed');
        const raw = await response.text(); check();
        // A read may contain four separately bounded encrypted grants.
        if (raw.length > 1_048_576 || !/^application\/json\b/iu.test(response.headers.get('content-type') ?? '')) throw new AccountDeviceRequestError('invalid_response');
        let result: unknown;
        try { result = JSON.parse(raw); } catch { throw new AccountDeviceRequestError('invalid_response'); }
        if (!response.ok) {
          const code = (result as { code?: unknown })?.code;
          const hint = response.status === 429 || response.status === 503 ? response.headers.get('retry-after') : null;
          const at = Date.now();
          const supplied = !hint ? NaN : /^\d{1,8}$/u.test(hint) ? at + Number(hint) * 1000 : Date.parse(hint);
          throw new AccountDeviceRequestError(typeof code === 'string' && (/^[a-z_]{1,80}$/u.test(code) || code === 'private-calendar/conflict') ? code : 'retry_later',
            Number.isFinite(supplied) && supplied > at ? supplied : undefined);
        }
        return result;
      })();
      return await Promise.race([task, new Promise<never>((_, reject) => { timer = setTimeout(() => {
        timedOut = true; controller.abort(); reject(new AccountDeviceRequestError('request_timeout'));
      }, budgetMs); })]);
    } catch (error) {
      if (error instanceof AccountDeviceRequestError) throw error;
      throw new AccountDeviceRequestError('retry_later');
    } finally { clearTimeout(timer); }
  };
}

export function createAccountDeviceApi(input: AccountDeviceTransportOptions & { userId: string }): AccountDeviceRestoreApi {
  const post = createAccountDeviceTransport(input);
  const status = async (method: string, body: unknown, expected: string) => {
    const result = await post(`/v1/restore/${method}`, body);
    if (!result || typeof result !== 'object' || Object.keys(result).join(',') !== 'status'
      || (result as { status: unknown }).status !== expected) throw new AccountDeviceRequestError('invalid_response');
  };
  return {
    read: async groupId => parseAccountDeviceRestoreReceipts(await post('/v1/restore/read', { groupId }), input.userId, groupId),
    request: body => status('request', body, 'requested'), accept: body => status('accept', body, 'accepted'),
    acknowledge: body => status('acknowledge', body, 'acknowledged'),
  };
}

export function nativeRecoveryLockWriter(auth: Auth, userId: string): WriteRecoveryLock {
  return async (action, lock, checkCurrent) => {
    const user = auth.currentUser;
    const url = process.env.EXPO_PUBLIC_SHARING_ACCOUNT_DEVICE_API_URL?.trim();
    if (!user || user.uid !== userId || !url) throw new Error('復旧サービスに接続できません。');
    const post = createAccountDeviceTransport({
      url,
      assertCurrent() {
        checkCurrent();
        if (auth.currentUser !== user) throw new Error('共有アカウントが切り替わりました。');
      },
      getToken: () => user.getIdToken(),
    });
    try {
      const result = await post(`/v1/sharing-recovery/${action}`, { lock });
      if ((result as { status?: string } | null)?.status !== (action === 'start' ? 'started' : 'cancelled')) {
        throw new AccountDeviceRequestError('invalid_response');
      }
    } catch (error) {
      checkCurrent();
      if (auth.currentUser !== user || !(error instanceof AccountDeviceRequestError)) throw error;
      if (error.code === 'recovery_cancelled') throw new SharingCloudChangedError('この復旧操作は中断済みです。');
      if (error.code === 'recovery_active') throw new SharingCloudChangedError('別の復旧確認が進行中です。');
      if (error.code === 'group_changed') throw new SharingCloudChangedError('共有の内容が変わりました。復旧内容を確認し直してください。');
      if (error.code === 'owner_required' || error.code === 'owner_signature_required') throw new Error('復旧は管理者の端末で行ってください。');
      throw new Error('復旧サービスに接続できません。');
    }
  };
}
