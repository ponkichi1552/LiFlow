import { applicationDefault, cert, getApps, initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore } from 'firebase-admin/firestore';
import { createPublicApiAccess, PUBLIC_API_POLICY } from './public-access.mjs';
import { createFirestoreUsageStore } from './firestore-usage-store.mjs';
import { createFirebaseSubscriptionRuntime } from './firebase-subscription-runtime.mjs';
import { createFirestoreEntitlementReader } from './firestore-subscription-store.mjs';
import { readAnalysisQueueKeys } from './analysis-queue-input.mjs';
import { readManualUploadAdmission, readManualUploadKeyIds, readManualUploadPrivateKeys } from './manual-upload-server.mjs';
import { configureAppleApplianceDevice } from './apple-appliance-device.mjs';
import { configureAndroidApplianceDevice } from './android-appliance-device.mjs';
import { createNativeDeviceAuthorization } from './native-device-authorization.mjs';
import { createSupabaseAnalysisInputStore } from './supabase-analysis-input.mjs';
import { QueuedAnalysisAuthorizationError } from './analysis-queue-worker.mjs';
import { SubscriptionError } from './subscription-service.mjs';
import { hostedAnalysisRouting } from './analysis-worker-routing.mjs';

function firebasePublicApp(env) {
  const projectId = env.APPLIANCE_CARE_FIREBASE_PROJECT_ID;
  if (typeof projectId !== 'string' || !/^[a-z][a-z0-9-]{4,62}$/u.test(projectId)) throw new Error('Public API Firebase project is required');
  if (env.NODE_ENV?.trim().toLowerCase() === 'production' && (env.FIREBASE_AUTH_EMULATOR_HOST || env.FIRESTORE_EMULATOR_HOST)) {
    throw new Error('Production authentication cannot use an emulator');
  }
  const name = 'liflow-appliance-api';
  const hostedCredential = env.APPLIANCE_CARE_ANALYSIS_ROUTING === hostedAnalysisRouting && env.APPLIANCE_CARE_HOSTED_FIREBASE_ADC_JSON;
  const app = getApps().find(value => value.name === name) ?? initializeApp({ projectId,
    credential: hostedCredential ? cert(JSON.parse(hostedCredential)) : applicationDefault() }, name);
  if (app.options.projectId !== projectId) throw new Error('Public API Firebase project changed during execution');
  return app;
}

export function createFirebaseHostedModalIntake(env = process.env) {
  if (env.APPLIANCE_CARE_ANALYSIS_ROUTING !== hostedAnalysisRouting) throw new Error('Hosted routing is required');
  return createFirestoreUsageStore({ firestore: getFirestore(firebasePublicApp(env)) });
}

export function createFirebasePublicRuntime(env = process.env, { worker = false, dispatcher = false } = {}) {
  const hostedAnalysis = env.APPLIANCE_CARE_ANALYSIS_ROUTING === hostedAnalysisRouting;
  const billingPolicy = env.LIFLOW_APPLIANCE_BILLING_POLICY ?? 'sharing';
  if (billingPolicy !== 'sharing' && billingPolicy !== 'appliance') {
    throw new Error('Invalid appliance billing policy');
  }
  const separateAppliancePolicy = billingPolicy === 'appliance';
  if (env.APPLIANCE_CARE_ANALYSIS_ROUTING && !hostedAnalysis || dispatcher && (!hostedAnalysis || worker)) {
    throw new Error('Invalid analysis routing configuration');
  }
  const app = firebasePublicApp(env);
  if (env.NODE_ENV?.trim().toLowerCase() === 'production' && env.LIFLOW_SUBSCRIPTIONS_ENABLED !== 'true') {
    throw new Error('Verified subscriptions are required for the public service');
  }
  const firestore = getFirestore(app); const auth = getAuth(app);
  const policy = { ...PUBLIC_API_POLICY };
  for (const [setting, key, maximum] of [
    ['APPLIANCE_CARE_MONTHLY_LIMIT', 'monthlyLimit', 100], ['APPLIANCE_CARE_GLOBAL_DAILY_LIMIT', 'dailyGlobalLimit', 1000],
    ['APPLIANCE_CARE_MAX_CONCURRENT', 'maxConcurrent', 10],
  ]) {
    if (env[setting] === undefined) continue;
    const value = Number(env[setting]);
    if (!Number.isSafeInteger(value) || value < 1 || value > maximum) throw new Error('Invalid public API limit: ' + setting);
    policy[key] = value;
  }
  const uploadKeyIds = worker ? [] : readManualUploadKeyIds(env);
  const analysisQueueKeys = worker ? readAnalysisQueueKeys(env) : undefined;
  const manualUploadPrivateKeys = worker ? readManualUploadPrivateKeys(env) : undefined;
  const analysisInputStore = createSupabaseAnalysisInputStore(env);
  const analysisQueueReady = (worker ? Boolean(hostedAnalysis ? manualUploadPrivateKeys?.size : analysisQueueKeys || manualUploadPrivateKeys?.size)
    : uploadKeyIds.length > 0) && (!hostedAnalysis || Boolean(analysisInputStore));
  const store = createFirestoreUsageStore({ firestore, policy, analysisQueueKeys, manualUploadPrivateKeys, analysisInputStore,
    hostedAnalysis, dispatchKeyIds: dispatcher ? uploadKeyIds : [],
    allowedUploadOwners: worker || dispatcher ? undefined : readManualUploadAdmission(env) });
  if (dispatcher) return Object.freeze({ store, analysisQueueReady });
  const billingEnabled = env.LIFLOW_SUBSCRIPTIONS_ENABLED === 'true';
  if (worker) {
    const entitlements = billingEnabled ? createFirestoreEntitlementReader({ firestore, separateAppliancePolicy }) : null;
    return Object.freeze({ store, analysisQueueReady, entitlements, async authorizeQueuedAnalysis(uid, authTimeMs) {
      if (!Number.isSafeInteger(authTimeMs) || authTimeMs <= 0) throw new QueuedAnalysisAuthorizationError();
      const user = await auth.getUser(uid).catch(error => {
        if (error?.code === 'auth/user-not-found') throw new QueuedAnalysisAuthorizationError();
        throw error;
      });
      const validAfter = user.tokensValidAfterTime === undefined ? 0 : Date.parse(user.tokensValidAfterTime);
      if (user.disabled || !Number.isFinite(validAfter) || validAfter > authTimeMs || !entitlements) {
        throw new QueuedAnalysisAuthorizationError();
      }
      try {
        await entitlements.assertActive(uid);
      } catch (error) {
        if (error instanceof SubscriptionError && error.code === 'SUBSCRIPTION_REQUIRED') throw new QueuedAnalysisAuthorizationError();
        throw error;
      }
    } });
  }
  const subscriptions = billingEnabled ? createFirebaseSubscriptionRuntime({ firestore, auth, separateAppliancePolicy, env }) : undefined;
  const ios = configureAppleApplianceDevice({ firestore, env });
  const android = configureAndroidApplianceDevice({ firestore, env });
  const nativeDevice = ios || android ? createNativeDeviceAuthorization({ secret: env.APPLIANCE_CARE_DEVICE_SECRET,
    providers: { ...(ios ? { ios } : {}), ...(android ? { android } : {}) } }) : undefined;
  const access = createPublicApiAccess({ async verifyIdToken(token, checkRevoked) {
    const decoded = await auth.verifyIdToken(token, checkRevoked);
    if (!Number.isSafeInteger(decoded.auth_time) || !Number.isSafeInteger(decoded.auth_time * 1000) || decoded.auth_time <= 0) {
      throw new Error('Missing Firebase authentication time');
    }
    return decoded;
  },
    verifyDevice: nativeDevice?.verifyDevice, store, subscriptions });
  return Object.freeze({ ...access, uploadKeyIds, analysisQueueReady, nativeDevice });
}
