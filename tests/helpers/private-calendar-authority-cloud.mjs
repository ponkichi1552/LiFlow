import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { createPrivateCalendarPairingService } from '../../server/account-device-api/src/private-calendar-pairing.mjs';
import { createPrivateCalendarAuthorityService } from '../../server/account-device-api/src/private-calendar-authority.mjs';

const require = createRequire(new URL('../../server/account-device-api/package.json', import.meta.url));
const { initializeApp, deleteApp } = require('firebase-admin/app');
const { getFirestore } = require('firebase-admin/firestore');

export function privateCalendarAuthorityFixture(projectId = 'demo-liflow-sharing', { allowHybridActivation = false, now = Date.now } = {}) {
  if (!projectId.startsWith('demo-') || !/^127\.0\.0\.1:\d+$/u.test(process.env.FIRESTORE_EMULATOR_HOST ?? '')) {
    throw new Error('Private calendar integration requires the isolated emulator');
  }
  const app = initializeApp({ projectId }, `private-authority-${randomUUID()}`);
  const firestore = getFirestore(app);
  const service = createPrivateCalendarAuthorityService({ firestore, allowHybridActivation, now });
  const exchange = createPrivateCalendarPairingService({ firestore, now });
  return {
    service: { writePrivateCalendarAuthority: service, exchangePrivateCalendarPairing: exchange },
    writer: uid => async (authorityJson, guard) => {
      guard();
      return service({ uid, provider: 'google.com' }, { authorityJson });
    },
    close: async () => { await firestore.terminate(); await deleteApp(app); },
  };
}
