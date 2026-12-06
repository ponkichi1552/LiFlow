import { applicationDefault, initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore } from 'firebase-admin/firestore';
import { createAccountDeviceService, sharingBillingMode } from './service.mjs';
import { createAccountDeviceHttpServer } from './http.mjs';
import { createPrivateCalendarPairingService } from './private-calendar-pairing.mjs';
import { createPrivateCalendarAuthorityService } from './private-calendar-authority.mjs';
import { createAccountDeletionService } from './account-deletion.mjs';
import { createAppleAccountNotificationVerifier, createAppleAccountRevocation } from './account-deletion-apple.mjs';
import { createAccountDeletionTree } from './account-deletion-tree.mjs';
import { startAccountRetirementWorker } from './account-retirement-worker.mjs';

function workerConfig(projectId, firestore, auth, emulatorAllowed) {
  // The worker uses this process's CPU between requests. The deployment must keep it running.
  const continuousWorker = emulatorAllowed || process.env.LIFLOW_ACCOUNT_RETIREMENT_CONTINUOUS_WORKER === 'true';
  const manualEnabled = continuousWorker && process.env.LIFLOW_ACCOUNT_DELETION_ENABLED === 'true';
  const automaticEnabled = continuousWorker && process.env.LIFLOW_ACCOUNT_AUTO_RETIREMENT_ENABLED === 'true';
  const appleVerified = process.env.LIFLOW_ACCOUNT_DELETION_APPLE_REVOCATION_VERIFIED === 'true';
  const revokeApple = appleVerified && manualEnabled && !emulatorAllowed ? createAppleAccountRevocation({
    clientId: process.env.LIFLOW_ACCOUNT_DELETION_APPLE_CLIENT_ID,
    teamId: process.env.LIFLOW_ACCOUNT_DELETION_APPLE_TEAM_ID,
    keyId: process.env.LIFLOW_ACCOUNT_DELETION_APPLE_KEY_ID,
    privateKey: process.env.LIFLOW_ACCOUNT_DELETION_APPLE_PRIVATE_KEY,
  }) : undefined;
  const appleNotificationAudience = process.env.LIFLOW_ACCOUNT_RETIREMENT_APPLE_NOTIFICATION_AUDIENCE;
  const verifyAppleNotification = appleNotificationAudience && !emulatorAllowed
    ? createAppleAccountNotificationVerifier({ audience: appleNotificationAudience }) : undefined;
  const appleAutomaticEnabled = automaticEnabled && Boolean(verifyAppleNotification)
    && process.env.LIFLOW_ACCOUNT_RETIREMENT_APPLE_NOTIFICATION_VERIFIED === 'true';
  const enabled = manualEnabled || automaticEnabled;
  const root = `projects/${projectId}/databases/(default)/documents/`;
  const emulatorPaths = emulatorAllowed ? {
    async listCollectionIds({ parent, pageSize }) {
      const rows = await firestore.doc(parent.slice(root.length)).listCollections();
      return [rows.slice(0, pageSize).map(row => row.id)];
    },
    async listDocuments({ parent, collectionId, pageSize }) {
      const rows = await firestore.doc(parent.slice(root.length)).collection(collectionId).listDocuments();
      return [rows.slice(0, pageSize).map(row => ({ name: root + row.path }))];
    },
    close: async () => {},
  } : undefined;
  const tree = enabled ? createAccountDeletionTree(projectId, emulatorPaths) : undefined;
  const deletion = createAccountDeletionService({ firestore, auth, tree, revokeApple, manualEnabled, automaticEnabled,
    verifyAppleNotification, appleNotificationAudience, appleAutomaticEnabled });
  if (!enabled) return { deletion, stop: () => Promise.resolve() };

  const stopWorker = startAccountRetirementWorker(firestore, deletion, {
    automaticEnabled,
    report: event => process.stderr.write(JSON.stringify({ event }) + '\n'),
  });
  return { deletion, async stop() { await stopWorker(); await tree.close(); } };
}

try {
  const projectId = process.env.LIFLOW_FIREBASE_PROJECT_ID, port = Number(process.env.PORT ?? '8080');
  if (typeof projectId !== 'string' || !/^[a-z][a-z0-9-]{4,62}$/u.test(projectId) || !Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid runtime configuration');
  const authEmulator = process.env.FIREBASE_AUTH_EMULATOR_HOST, firestoreEmulator = process.env.FIRESTORE_EMULATOR_HOST;
  const emulatorAllowed = process.env.NODE_ENV !== 'production' && projectId.startsWith('demo-')
    && [authEmulator, firestoreEmulator].every(value => /^127\.0\.0\.1:\d+$/u.test(value ?? ''));
  const bindAddress = process.env.LIFLOW_HTTP_BIND_ADDRESS ?? (emulatorAllowed ? '127.0.0.1' : '0.0.0.0');
  if (!['127.0.0.1', '0.0.0.0'].includes(bindAddress)) throw new Error('Invalid account device bind address');
  if (Boolean(authEmulator || firestoreEmulator) !== emulatorAllowed || projectId.startsWith('demo-') && !emulatorAllowed
    || [process.env.GCLOUD_PROJECT, process.env.GOOGLE_CLOUD_PROJECT].some(value => value && value !== projectId)) {
    throw new Error('Account device authority target is invalid');
  }
  const app = initializeApp({ projectId, credential: applicationDefault() }, 'liflow-account-device-api');
  const firestore = getFirestore(app), auth = getAuth(app);
  const billing = (await firestore.doc('serviceConfiguration/billing').get()).data();
  if (sharingBillingMode(billing) === 'unconfigured') throw new Error('Sharing billing policy is required');
  const { deletion, stop } = workerConfig(projectId, firestore, auth, emulatorAllowed);
  const service = {
    ...createAccountDeviceService({ firestore }),
    ...deletion,
    exchangePrivateCalendarPairing: createPrivateCalendarPairingService({ firestore }),
    writePrivateCalendarAuthority: createPrivateCalendarAuthorityService({ firestore,
      allowHybridActivation: process.env.LIFLOW_PRIVATE_CALENDAR_KEY_ACTIVATION_ENABLED === 'true' }),
  };
  const server = createAccountDeviceHttpServer({ service, verifyIdToken: (token, revoked) => auth.verifyIdToken(token, revoked) });
  server.listen(port, bindAddress);
  process.once('SIGTERM', () => { server.close(() => { void stop().finally(() => firestore.terminate()); }); });
} catch {
  process.stderr.write(JSON.stringify({ event: 'account_device_service_startup_refused' }) + '\n');
  process.exitCode = 1;
}
