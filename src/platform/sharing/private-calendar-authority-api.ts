import type { Auth } from 'firebase/auth';
import { createAccountDeviceTransport } from './account-device-api';
import { PrivateCalendarCloudConflict } from '../../features/sharing/private-calendar/cloud-contract';

export function nativePrivateCalendarAuthorityWriter(auth: Auth, userId: string) {
  return async (authorityJson: string, checkCurrent: () => void) => {
    const user = auth.currentUser;
    const url = process.env.EXPO_PUBLIC_SHARING_ACCOUNT_DEVICE_API_URL?.trim();
    if (!user || user.uid !== userId || !url) throw new Error('本人用カレンダーの接続を確認してください。');
    const post = createAccountDeviceTransport({
      url,
      assertCurrent() {
        checkCurrent();
        if (auth.currentUser !== user) throw new Error('本人用カレンダーのアカウントが変わりました。');
      },
      getToken: () => user.getIdToken(),
    });
    try {
      return await post('/v1/private-calendar/authority', { authorityJson });
    } catch (error) {
      if ((error as { code?: unknown })?.code === 'private-calendar/conflict') throw new PrivateCalendarCloudConflict();
      throw Object.assign(new Error('本人用カレンダーの変更は接続後に再試行します。'), { code: 'unavailable' });
    }
  };
}
