import { applicationDefault, initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { inspectDeliveryReadiness, setDeliveryPolicyState, startSharedDeliveryWorker } from './sharing-delivery-worker.mjs';

try {
  const projectId = process.env.LIFLOW_FIREBASE_PROJECT_ID;
  const localEmulator = process.env.FIRESTORE_EMULATOR_HOST;
  const emulatorAllowed = process.env.NODE_ENV !== 'production' && projectId?.startsWith('demo-') && /^127\.0\.0\.1:\d+$/u.test(localEmulator ?? '');
  if (!projectId || !/^[a-z][a-z0-9-]{4,62}$/u.test(projectId)
    || Boolean(localEmulator) !== Boolean(emulatorAllowed) || projectId.startsWith('demo-') && !emulatorAllowed
    || [process.env.GCLOUD_PROJECT, process.env.GOOGLE_CLOUD_PROJECT].some(value => value && value !== projectId)) {
    throw new Error('Delivery Firestore target is invalid');
  }
  const [mode, ...argumentsAfterMode] = process.argv.slice(2);
  const invitationsOnly = mode === '--invitations-only';
  const [command, kind, scopeId, ...extra] = invitationsOnly ? [] : [mode, ...argumentsAfterMode];
  if (invitationsOnly && argumentsAfterMode.length) throw new Error('Invalid invitation worker command');
  if (extra.length || (command && !['--status', '--enroll', '--enable', '--pause'].includes(command))
    || (!command || command === '--status') && (kind || scopeId)) throw new Error('Invalid delivery command');
  const eraseExpiredInvitations = process.env.LIFLOW_ENABLE_INVITATION_ERASURE === '1';
  if (invitationsOnly && !eraseExpiredInvitations) throw new Error('Invitation erasure has not been enabled');
  if (!command && !invitationsOnly && process.env.LIFLOW_ENABLE_DELIVERY_ERASURE !== '1') {
    throw new Error('Delivery erasure has not been enabled');
  }
  const app = initializeApp({ projectId, credential: applicationDefault() }, 'liflow-sharing-delivery');
  const firestore = getFirestore(app);
  const report = value => process.stdout.write(JSON.stringify(value) + '\n');
  if (command) {
    try {
      report(command === '--status' ? await inspectDeliveryReadiness(firestore, projectId)
        : await setDeliveryPolicyState(firestore, { kind, scopeId, action: command.slice(2) }, projectId));
    } finally { await firestore.terminate(); }
  } else {
    const stop = startSharedDeliveryWorker(firestore, report, projectId, {
      eraseDeliveries: !invitationsOnly,
      eraseExpiredInvitations,
    });
    for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, async () => {
      stop();
      await firestore.terminate();
    });
  }
} catch {
  process.stderr.write(JSON.stringify({ event: 'delivery_worker_command_refused' }) + '\n');
  process.exitCode = 1;
}
