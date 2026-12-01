import { createFirebaseHostedModalIntake } from './firebase-public-runtime.mjs';
import { validHostedAnalysisTicket } from './analysis-worker-routing.mjs';

process.env.NODE_ENV = 'production';
try {
  const ticket = process.argv[2];
  if (!validHostedAnalysisTicket(ticket)) throw new Error('Invalid hosted dispatch ticket');
  const store = createFirebaseHostedModalIntake();
  if (!await store.takeHostedModalSubmission(ticket)) process.exitCode = 1;
} catch {
  process.exitCode = 1;
}
