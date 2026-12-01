import { parseArgs } from 'node:util';
import { deleteApp, initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { stepAccountSharingHistoryIndex } from './account-sharing-history-index.mjs';

async function main() {
  const { values } = parseArgs({ options: { project: { type: 'string' }, pages: { type: 'string', default: '1' } } });
  const host = process.env.FIRESTORE_EMULATOR_HOST;
  const projectId = values.project;
  const pages = Number(values.pages);
  if (process.env.NODE_ENV === 'production' || !/^demo-[a-z0-9-]{1,24}$/u.test(projectId ?? '')
    || !/^127\.0\.0\.1:[1-9][0-9]{0,4}$/u.test(host ?? '') || Number(host.split(':')[1]) > 65535
    || [process.env.GCLOUD_PROJECT, process.env.GOOGLE_CLOUD_PROJECT].some(value => value && value !== projectId)
    || !/^\d{1,2}$/u.test(values.pages) || pages < 1 || pages > 64) {
    throw new Error('An explicit demo project, loopback Firestore emulator and 1–64 pages are required');
  }

  const app = initializeApp({ projectId });
  const firestore = getFirestore(app);
  try {
    for (let page = 1; page <= pages; page++) {
      const phase = await stepAccountSharingHistoryIndex(firestore);
      if (phase === 'caught_up' || page === pages) {
        process.stdout.write(JSON.stringify({ pages: page, phase }) + '\n');
        break;
      }
    }
  } finally {
    await firestore.terminate();
    await deleteApp(app);
  }
}

try {
  await main();
} catch (error) {
  process.stderr.write(JSON.stringify({ event: 'account_sharing_history_demo_failed',
    ...(typeof error?.code === 'number' && { firestoreCode: error.code }) }) + '\n');
  process.exitCode = 1;
}
