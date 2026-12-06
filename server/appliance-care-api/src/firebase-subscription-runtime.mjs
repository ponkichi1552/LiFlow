import { readFileSync } from 'node:fs';
import { AppStoreServerAPIClient, SignedDataVerifier, Environment } from '@apple/app-store-server-library';
import { GoogleAuth, OAuth2Client } from 'google-auth-library';
import { createAppleSubscriptionProvider, createGoogleSubscriptionProvider } from './subscription-providers.mjs';
import { createFirestoreSubscriptionStore } from './firestore-subscription-store.mjs';
import { createSubscriptionService, createSubscriptionSigner } from './subscription-service.mjs';
import { createSubscriptionHttp } from './subscription-http.mjs';
import iosStoreIdentity from './ios-store-identity.json' with { type: 'json' };

class BoundedAppleSubscriptionClient extends AppStoreServerAPIClient {
  makeFetchRequest(path, parameters, method, body, headers) {
    const base = new URL(this.urlBase);
    const url = new URL(path, base); url.search = parameters.toString();
    if (url.origin !== base.origin || url.protocol !== 'https:') throw new Error('Invalid Apple subscription endpoint');
    return fetch(url, { method, body, headers, signal: AbortSignal.timeout(10_000), redirect: 'error' });
  }
}

export function createFirebaseSubscriptionRuntime({ firestore, auth, separateAppliancePolicy = false, env = process.env }) {
  const required = name => {
    const value = env[name]?.trim();
    if (!value) throw new Error(`Subscription configuration is required: ${name}`);
    return value;
  };
  const production = env.NODE_ENV?.trim().toLowerCase() === 'production';
  const signer = createSubscriptionSigner(readFileSync(required('LIFLOW_SUBSCRIPTION_SIGNING_KEY_FILE')));
  const tokenKey = readFileSync(required('LIFLOW_BILLING_TOKEN_KEY_FILE'));
  const store = createFirestoreSubscriptionStore({ firestore, tokenKey, separateAppliancePolicy });
  const providers = {};
  let appleSandboxProvider;
  const appleProduct = env.LIFLOW_APPLE_SUBSCRIPTION_PRODUCT_ID?.trim();
  if (appleProduct) {
    const bundleId = iosStoreIdentity.bundleIdentifier;
    const environment = required('LIFLOW_APPLE_STORE_ENVIRONMENT');
    if (![Environment.PRODUCTION, Environment.SANDBOX].includes(environment)) throw new Error('Invalid Apple subscription environment');
    if (production && environment !== Environment.PRODUCTION) throw new Error('Production requires App Store production purchase verification');
    const appleId = environment === Environment.PRODUCTION ? Number(required('LIFLOW_APPLE_APPLICATION_ID')) : undefined;
    if (appleId !== undefined && (!Number.isSafeInteger(appleId) || appleId <= 0)) throw new Error('Invalid Apple application ID');
    const roots = required('LIFLOW_APPLE_ROOT_CERTIFICATE_FILES').split(',').map(path => readFileSync(path.trim()));
    const key = readFileSync(required('LIFLOW_APPLE_IAP_KEY_FILE'), 'utf8');
    const keyId = required('LIFLOW_APPLE_IAP_KEY_ID');
    const issuerId = required('LIFLOW_APPLE_IAP_ISSUER_ID');
    const provider = (storeEnvironment, sandboxProvider) => createAppleSubscriptionProvider({
      client: new BoundedAppleSubscriptionClient(key, keyId, issuerId, bundleId, storeEnvironment),
      verifier: new SignedDataVerifier(roots, true, storeEnvironment, bundleId, storeEnvironment === Environment.PRODUCTION ? appleId : undefined),
      bundleId, productId: appleProduct, environment: storeEnvironment, sandboxProvider,
    });
    appleSandboxProvider = provider(Environment.SANDBOX);
    providers.apple = environment === Environment.PRODUCTION ? provider(environment, appleSandboxProvider) : appleSandboxProvider;
  }
  const googleProduct = env.LIFLOW_GOOGLE_SUBSCRIPTION_PRODUCT_ID?.trim();
  if (googleProduct) {
    if (production && env.LIFLOW_GOOGLE_ALLOW_TEST_PURCHASES === 'true') throw new Error('Production cannot accept Google Play test purchases');
    const google = new GoogleAuth({ scopes: ['https://www.googleapis.com/auth/androidpublisher'] });
    const audience = required('LIFLOW_GOOGLE_PUBSUB_AUDIENCE');
    const email = required('LIFLOW_GOOGLE_PUBSUB_SERVICE_ACCOUNT');
    const oidc = new OAuth2Client();
    providers.google = createGoogleSubscriptionProvider({ request: async options => (await google.getClient()).request(options), packageName: 'jp.jphacks.tkb2633', productId: googleProduct,
      basePlanId: required('LIFLOW_GOOGLE_SUBSCRIPTION_BASE_PLAN_ID'), allowTestPurchases: env.LIFLOW_GOOGLE_ALLOW_TEST_PURCHASES === 'true',
      async verifyPushIdentity(header) {
        if (typeof header !== 'string' || !/^Bearer [A-Za-z0-9._-]{1,16384}$/u.test(header)) throw new Error('Invalid store notification identity');
        const payload = (await oidc.verifyIdToken({ idToken: header.slice(7), audience })).getPayload();
        if (payload?.email !== email || payload.email_verified !== true) throw new Error('Invalid store notification identity');
      } });
  }
  if (!providers.apple && !providers.google) throw new Error('At least one real subscription verifier is required');
  const service = createSubscriptionService({ store, providers, signer });
  return createSubscriptionHttp({ service, providers, appleSandboxProvider, verifyIdToken: (token, revoked) => auth.verifyIdToken(token, revoked) });
}
