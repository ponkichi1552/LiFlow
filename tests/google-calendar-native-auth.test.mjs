import assert from 'node:assert/strict';
import test from 'node:test';
import './helpers/typescript-loader.mjs';
import { loadNativeModule } from './helpers/native-module.mjs';
const availability = await import('../src/features/google-sync/calendar-availability.ts');
const authorization = await import('../src/features/google-sync/calendar-authorization.ts');
const accountBinding = await import('../src/features/google-sync/account-binding.ts');
const tasksScope = 'https://www.googleapis.com/auth/tasks';
const calendarScope = availability.GOOGLE_CALENDAR_FREEBUSY_SCOPE;
const unifiedScopes = [tasksScope, 'https://www.googleapis.com/auth/calendar.events', 'https://www.googleapis.com/auth/calendar.calendarlist.readonly', calendarScope];

function harness(platform, { scopes = [tasksScope, calendarScope], cold = false, state = 'active', deny = false, expectedScopes = [calendarScope], embedded = true } = {}) {
  const freshToken = `synthetic.${Buffer.from(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 3600 })).toString('base64url')}.synthetic`;
  const events = []; let user = cold ? null : { scopes: [...scopes], user: { id: 'fixture-user' }, idToken: freshToken };
  const sdk = {
    configure: async (options) => { events.push('configure'); assert.deepEqual(options.scopes, []); },
    getCurrentUser: () => user,
    signIn: async () => {
      events.push('restore');
      user = { scopes: [...scopes], user: { id: 'fixture-user' }, idToken: freshToken };
      return { type: 'success', data: user };
    },
    getTokens: async () => { events.push('tokens'); return { accessToken: 'fixture-access-token' }; },
    requestScopes: async (requested) => {
      events.push('consent'); assert.deepEqual(requested, expectedScopes);
      if (deny) return {};
      user = { ...user, scopes: [...new Set([...user.scopes, ...requested])] };
      return { accessToken: 'fixture-access-token' };
    },
    createAccount: async () => assert.fail('noninteractive flow opened account creation'),
    presentExplicitSignIn: async () => assert.fail('noninteractive flow opened sign-in UI'),
    checkPlayServices: async () => { events.push('check-services'); },
  };
  const appState = { currentState: state };
  const gateway = loadNativeModule('src/platform/google-tasks/google-sign-in-gateway.ts', {
    'react-native': { Platform: { OS: platform }, AppState: appState },
    '@/features/google-sync/google-oauth-config': {
      getGoogleSyncOAuthConfig: () => ({ configured: true, webClientId: 'fixture-web', iosClientId: 'fixture-ios' }),
      hasEmbeddedGoogleOAuthConfig: () => embedded,
    },
    './google-tasks-api': { GOOGLE_TASKS_SCOPE: tasksScope },
    '@/features/google-sync/calendar-availability': availability,
    '@/features/google-sync/calendar-authorization': authorization,
    '@/features/google-sync/account-binding': accountBinding,
    'react-native-nitro-google-signin': { GoogleOneTapSignIn: sdk, isSuccessResponse: (value) => value?.type === 'success',
      isNoSavedCredentialFoundResponse: (value) => value?.type === 'noSavedCredentialFound', isCancelledResponse: (value) => value?.type === 'cancelled' },
  });
  return { gateway, events, sdk, appState, identityToken: freshToken, setScopes: (next) => { user = { ...user, scopes: next }; },
    changeAccount: (id) => { user = { ...user, user: { id } }; },
    expireIdentity: () => { user = { ...user, idToken: 'synthetic.eyJleHAiOjF9.synthetic' }; }, clearSession: () => { user = null; } };
}

test('missing iOS build configuration blocks Google sign-in before opening the native SDK', async () => {
  const { gateway, events } = harness('ios', { embedded: false });
  await assert.rejects(gateway.authorizeGoogleSharingIdentity(), gateway.GoogleOAuthConfigurationError);
  await assert.rejects(gateway.authorizeGoogleSyncConnection(), gateway.GoogleOAuthConfigurationError);
  await assert.rejects(gateway.readGoogleSyncConnection(), gateway.GoogleOAuthConfigurationError);
  assert.deepEqual(events, []);
});

test('iOS Google OAuth preflight uses the embedded configuration instead of trusting Metro alone', () => {
  const runtime = { configured: true, webClientId: 'fixture-web', iosClientId: 'fixture-ios' };
  let manifest;
  const { hasEmbeddedGoogleOAuthConfig } = loadNativeModule('src/features/google-sync/google-oauth-config.ts', {
    'expo-constants': { expoConfig: { extra: { googleSyncOAuth: runtime } } },
    expo: { requireOptionalNativeModule: (name) => { assert.equal(name, 'ExponentConstants'); return { manifest }; } },
  });
  assert.equal(hasEmbeddedGoogleOAuthConfig(runtime), false);
  manifest = { extra: { googleSyncOAuth: { ...runtime, iosClientId: 'another-client' } } };
  assert.equal(hasEmbeddedGoogleOAuthConfig(runtime), false);
  manifest = { extra: { googleSyncOAuth: runtime } };
  assert.equal(hasEmbeddedGoogleOAuthConfig(runtime), true);
});

for (const platform of ['ios', 'android']) {
  test(`${platform} Tasks authorization returns the selected subject and rejects changes during consent`, async () => {
    const existing = harness(platform, { scopes: [tasksScope] });
    assert.equal(await existing.gateway.authorizeGoogleTasks('fixture-user'), 'fixture-user');
    await assert.rejects(existing.gateway.authorizeGoogleTasks('other'), /アカウント/u);
    const consent = harness(platform, { scopes: [] });
    consent.sdk.requestScopes = async () => {
      consent.changeAccount('other');
      return { accessToken: 'fixture-access-token' };
    };
    await assert.rejects(consent.gateway.authorizeGoogleTasks('fixture-user'), /アカウント/u);
    assert.equal(consent.events.includes('tokens'), false);
  });
  test(`${platform} one explicit Google connection grants all sync scopes once and feature activation reuses that identity`, async () => {
    const h = harness(platform, { scopes: [], expectedScopes: unifiedScopes });
    assert.deepEqual(await h.gateway.readGoogleSyncConnection(), { subject: 'fixture-user', label: 'Googleアカウント', authorized: false });
    assert.equal(h.events.includes('tokens'), false); assert.equal(h.events.includes('consent'), false);
    assert.equal((await h.gateway.authorizeGoogleSyncConnection()).authorized, true);
    await h.gateway.authorizeGoogleTasks(); await h.gateway.authorizeGoogleCalendarEvents('fixture-user');
    await h.gateway.authorizePrivateGoogleCalendarSource('fixture-user'); await h.gateway.authorizeGoogleCalendarAvailability();
    assert.equal(h.events.filter(event => event === 'consent').length, 1);
    assert.equal(h.events.includes('restore'), false);
    const tokens = h.events.filter(event => event === 'tokens').length;
    assert.equal((await h.gateway.readGoogleSyncConnection()).authorized, true);
    assert.equal(h.events.filter(event => event === 'tokens').length, tokens);
  });
  test(`${platform} unified Google consent requests only missing scopes and rejects partial grants cancellation and account replacement`, async () => {
    const missing = unifiedScopes.filter(scope => scope !== tasksScope);
    const h = harness(platform, { scopes: [tasksScope], expectedScopes: missing });
    await h.gateway.authorizeGoogleSyncConnection(); assert.equal(h.events.filter(event => event === 'consent').length, 1);
    h.setScopes([tasksScope]); h.sdk.requestScopes = async () => ({ accessToken: 'synthetic-access-token' });
    await assert.rejects(h.gateway.authorizeGoogleSyncConnection(), availability.CalendarPermissionRequiredError);
    assert.equal((await h.gateway.readGoogleSyncConnection()).authorized, false);
    h.sdk.requestScopes = async () => ({});
    await assert.rejects(h.gateway.authorizeGoogleSyncConnection(), h.gateway.GoogleAuthorizationCancelledError);
    h.sdk.requestScopes = async () => {
      h.setScopes(unifiedScopes);
      h.changeAccount('another-account');
      return { accessToken: 'synthetic-access-token' };
    };
    await assert.rejects(h.gateway.authorizeGoogleSyncConnection(), accountBinding.GoogleAccountMismatchError);
  });
  test(`${platform} unified Google consent refuses background authorization and identity changes during token refresh`, async () => {
    const h = harness(platform, { scopes: unifiedScopes, state: 'background' });
    await assert.rejects(h.gateway.authorizeGoogleSyncConnection(), h.gateway.GoogleSignInRequiredError); assert.deepEqual(h.events, []);
    h.appState.currentState = 'active';
    h.sdk.getTokens = async () => {
      h.changeAccount('another-account');
      return { accessToken: 'synthetic-access-token' };
    };
    await assert.rejects(h.gateway.authorizeGoogleSyncConnection(), accountBinding.GoogleAccountMismatchError);
  });
  test(`${platform} Calendar native connection checks require matching identity and both scopes without tokens or consent`, async () => {
    const h = harness(platform, { scopes: ['https://www.googleapis.com/auth/calendar.events', 'https://www.googleapis.com/auth/calendar.calendarlist.readonly'] });
    assert.equal(await h.gateway.hasGoogleCalendarEventsSession('fixture-user'), true);
    assert.equal(await h.gateway.hasGoogleCalendarEventsSession('another-user'), false);
    h.setScopes([]); assert.equal(await h.gateway.hasGoogleCalendarEventsSession('fixture-user'), false);
    assert.equal(h.events.includes('tokens'), false); assert.equal(h.events.includes('consent'), false);
  });
  test(`${platform} Google logout coalesces native sign-out without revoking grants or opening authentication`, async () => {
    const h = harness(platform); h.sdk.signOut = async () => { h.events.push('sign-out'); h.clearSession(); };
    h.sdk.signIn = async () => ({ type: 'noSavedCredentialFound' });
    await Promise.all(Array.from({ length: 20 }, () => h.gateway.signOutGoogleSyncAccount()));
    assert.equal(h.events.filter(event => event === 'sign-out').length, 1); assert.equal(await h.gateway.getCurrentGoogleSubject(), null);
    assert.equal(h.events.includes('tokens'), false); assert.equal(h.events.includes('consent'), false);
  });
  test(`${platform} local Google reconnection bypasses broken saved credentials and validates the selected account without Firebase tokens`, async () => {
    const h = harness(platform, { cold: true, scopes: [] });
    h.sdk.signIn = async () => assert.fail('explicit recovery must not restore a broken saved credential');
    h.sdk.presentExplicitSignIn = async () => {
      h.events.push('explicit-picker');
      h.changeAccount('selected-user');
      return { type: 'success', data: h.sdk.getCurrentUser() };
    };
    assert.deepEqual(await h.gateway.selectGoogleSyncAccount(), { subject: 'selected-user', label: 'Googleアカウント' });
    assert.equal(h.events.filter(event => event === 'explicit-picker').length, 1);
    assert.equal(h.events.includes('tokens'), false); assert.equal(h.events.includes('consent'), false);
    h.sdk.presentExplicitSignIn = async () => ({ type: 'success', data: { user: { id: 'substituted' } } });
    await assert.rejects(h.gateway.selectGoogleSyncAccount(), accountBinding.GoogleAccountMismatchError);
    h.sdk.presentExplicitSignIn = async () => ({ type: 'cancelled' });
    await assert.rejects(h.gateway.selectGoogleSyncAccount(), h.gateway.GoogleAuthorizationCancelledError);
    assert.equal(h.sdk.getCurrentUser().user.id, 'selected-user');
    h.appState.currentState = 'background'; h.events.length = 0;
    await assert.rejects(h.gateway.selectGoogleSyncAccount(), h.gateway.GoogleSignInRequiredError); assert.deepEqual(h.events, []);
  });
  test(`${platform} Google Tasks connection status verifies its bound account without opening consent`, async () => {
    const h = harness(platform);
    assert.equal(await h.gateway.hasGoogleTasksSession('fixture-user'), true);
    assert.equal(await h.gateway.hasGoogleTasksSession('another-user'), false);
    assert.equal(h.events.includes('consent'), false); assert.equal(h.events.includes('tokens'), false);
  });
  test(`${platform} explicit Google account selection opens the account picker and returns only the selected identity`, async () => {
    const h = harness(platform, { scopes: [] });
    h.sdk.presentExplicitSignIn = async () => {
      h.events.push('explicit-picker');
      h.changeAccount('selected-user');
      return { type: 'success', data: h.sdk.getCurrentUser() };
    };
    h.sdk.getTokens = async () => { h.events.push('identity-tokens'); return { idToken: 'selected-id-token', accessToken: 'must-not-be-returned' }; };
    assert.deepEqual(await h.gateway.authorizeGoogleSharingIdentity({ selectAccount: true }), {
      idToken: platform === 'android' ? h.identityToken : 'selected-id-token', googleUserId: 'selected-user',
    });
    assert.equal(h.events.filter(value => value === 'explicit-picker').length, 1);
    assert.equal(h.events.includes('consent'), false); assert.equal(h.events.includes('restore'), false);
  });
  test(`${platform} cancelling explicit Google account selection keeps the saved account and never falls back to silently logging it in`, async () => {
    const h = harness(platform, { scopes: [] });
    h.sdk.presentExplicitSignIn = async () => { h.events.push('explicit-picker'); return { type: 'cancelled' }; };
    await assert.rejects(h.gateway.authorizeGoogleSharingIdentity({ selectAccount: true }), h.gateway.GoogleAuthorizationCancelledError);
    assert.equal(h.sdk.getCurrentUser().user.id, 'fixture-user');
    assert.equal(h.events.includes('tokens'), false); assert.equal(h.events.includes('restore'), false);
    assert.equal(h.events.includes('consent'), false);
  });
  test(`${platform} an explicit Google picker result cannot authenticate a different current native account`, async () => {
    const h = harness(platform, { scopes: [] });
    h.sdk.presentExplicitSignIn = async () => ({ type: 'success', data: { ...h.sdk.getCurrentUser(), user: { id: 'substituted-result' } } });
    await assert.rejects(h.gateway.authorizeGoogleSharingIdentity({ selectAccount: true }), accountBinding.GoogleAccountMismatchError);
    assert.equal(h.events.includes('tokens'), false);
  });
  test(`${platform} explicit account selection is unavailable from a background worker`, async () => {
    const h = harness(platform, { state: 'background' });
    await assert.rejects(h.gateway.authorizeGoogleSharingIdentity({ selectAccount: true }), h.gateway.GoogleSignInRequiredError);
    assert.deepEqual(h.events, []);
  });
  test(`${platform} account selection stops if the app backgrounds while native sign-in services are loading`, async () => {
    const h = harness(platform); let release;
    h.sdk.checkPlayServices = () => new Promise(resolve => { release = resolve; });
    const pending = h.gateway.authorizeGoogleSharingIdentity({ selectAccount: true });
    for (let i = 0; i < 20 && !release; i++) await new Promise(setImmediate);
    assert.equal(typeof release, 'function'); h.appState.currentState = 'background'; release();
    await assert.rejects(pending, h.gateway.GoogleSignInRequiredError);
  });
  test(`${platform} private Calendar consent after identity-only login adds only freebusy for the explicitly selected account`, async () => {
    const h = harness(platform, { scopes: [] }); const account = await h.gateway.getCurrentGoogleCalendarAccount();
    assert.equal(account.subject, 'fixture-user'); assert.deepEqual(Object.keys(account).sort(), ['label','subject']);
    await h.gateway.authorizePrivateGoogleCalendarSource(account.subject);
    assert.equal(h.events.filter(event => event === 'consent').length, 1); assert.equal(await h.gateway.hasGoogleTasksSession(), false);
    assert.equal(await h.gateway.getGoogleCalendarAccessToken(account.subject), 'fixture-access-token');
  });
  test(`${platform} private Calendar consent rejects a substituted account or an account change during the permission response`, async () => {
    const h = harness(platform, { scopes: [] });
    await assert.rejects(() => h.gateway.authorizePrivateGoogleCalendarSource('foreign-subject'), accountBinding.GoogleAccountMismatchError);
    assert.equal(h.events.includes('consent'), false);
    h.sdk.requestScopes = async () => {
      h.changeAccount('substituted-during-consent');
      h.setScopes([calendarScope]);
      return { accessToken: 'fixture-access-token' };
    };
    await assert.rejects(() => h.gateway.authorizePrivateGoogleCalendarSource('fixture-user'), accountBinding.GoogleAccountMismatchError);
  });
  test(`${platform} private Calendar permissions never open in background or replace a missing Google session`, async () => {
    const h = harness(platform, { scopes: [], state: 'background' });
    await assert.rejects(() => h.gateway.authorizePrivateGoogleCalendarSource('fixture-user'), availability.CalendarPermissionRequiredError);
    assert.deepEqual(h.events, []);
    if (platform === 'android') {
      const cold = harness(platform, { cold: true });
      assert.equal(await cold.gateway.getCurrentGoogleCalendarAccount(), null);
      assert.equal(cold.events.includes('restore'), false);
    }
  });
  test(`${platform} explicit private Google restore preserves an existing Native account and never requests Tasks or Calendar scopes`, async () => {
    const h = harness(platform, { scopes: [] }); assert.equal((await h.gateway.restorePrivateGoogleCalendarAccount()).subject, 'fixture-user');
    assert.equal(h.events.includes('restore'), false); assert.equal(h.events.includes('consent'), false);
    const cold = harness(platform, { cold: true, scopes: [] });
    assert.equal((await cold.gateway.restorePrivateGoogleCalendarAccount()).subject, 'fixture-user');
    assert.equal(cold.events.filter(event => event === 'restore').length, 1); assert.equal(cold.events.includes('consent'), false);
    const background = harness(platform, { cold: true, state: 'background' });
    await assert.rejects(() => background.gateway.restorePrivateGoogleCalendarAccount(), background.gateway.GoogleSignInRequiredError);
    assert.deepEqual(background.events, []);
  });
  test(`${platform} sharing identity never implicitly requests Tasks or Calendar permissions`, async () => {
    const h = harness(platform, { scopes: [] });
    h.sdk.getTokens = async () => { h.events.push('identity-token'); return { idToken: 'fixture-id-token' }; };
    assert.deepEqual(await h.gateway.authorizeGoogleSharingIdentity(), { idToken: platform === 'android' ? h.identityToken : 'fixture-id-token', googleUserId: 'fixture-user' });
    assert.deepEqual(h.events, platform === 'android' ? ['configure'] : ['configure', 'identity-token']);
    assert.equal(await h.gateway.hasGoogleTasksSession(), false);
  });
  test(`${platform} Tasks consent remains explicit after a sharing-only identity login`, async () => {
    const h = harness(platform, { scopes: [] });
    h.sdk.requestScopes = async (requested) => { assert.deepEqual(requested, [tasksScope]); h.setScopes([tasksScope]); h.events.push('tasks-consent');
      return { accessToken: 'fixture-access-token' }; };
    await h.gateway.authorizeGoogleTasks();
    assert.equal(await h.gateway.getGoogleTasksAccessToken(), 'fixture-access-token');
    assert.equal(h.events.filter((event) => event === 'tasks-consent').length, 1);
  });
  test(`${platform} sharing identity cannot open a login flow while the app is in the background`, async () => {
    const h = harness(platform, { state: 'background', cold: true });
    await assert.rejects(h.gateway.authorizeGoogleSharingIdentity(), h.gateway.GoogleSignInRequiredError);
    assert.deepEqual(h.events, []);
  });
  test(`${platform} sharing identity refreshes an expired Android ID token without adding Tasks or Calendar consent`, async () => {
    const h = harness(platform, { scopes: [] }); h.expireIdentity();
    h.sdk.getTokens = async () => ({ idToken: 'fixture-fresh-id-token' });
    await h.gateway.authorizeGoogleSharingIdentity();
    assert.equal(h.events.filter((event) => event === 'restore').length, platform === 'android' ? 1 : 0);
    assert.equal(h.events.includes('consent'), false);
  });
  for (const state of ['active', 'background', 'inactive']) {
    test(`${platform} ${state} Calendar token acquisition does not request consent or open interactive login`, async () => {
      const h = harness(platform, { state });
      assert.equal(await h.gateway.getGoogleCalendarAccessToken(), 'fixture-access-token');
      assert.deepEqual(h.events, ['configure', 'tokens']);
    });
  }
  test(`${platform} Calendar incremental consent only adds freebusy and preserves Tasks`, async () => {
    const h = harness(platform, { scopes: [tasksScope] });
    await h.gateway.authorizeGoogleCalendarAvailability();
    await h.gateway.authorizeGoogleCalendarAvailability();
    assert.equal(h.events.filter((event) => event === 'consent').length, 1);
    assert.equal(await h.gateway.getGoogleTasksAccessToken(), 'fixture-access-token');
    assert.equal(await h.gateway.getGoogleCalendarAccessToken(), 'fixture-access-token');
  });
  test(`${platform} denied Calendar consent retains Tasks and can be retried`, async () => {
    const h = harness(platform, { scopes: [tasksScope], deny: true });
    await assert.rejects(h.gateway.authorizeGoogleCalendarAvailability(), availability.CalendarPermissionRequiredError);
    assert.equal(await h.gateway.getGoogleTasksAccessToken(), 'fixture-access-token');
    assert.equal(await h.gateway.hasGoogleTasksSession(), true);
    await assert.rejects(h.gateway.getGoogleCalendarAccessToken(), availability.CalendarPermissionRequiredError);
    assert.equal(h.events.filter((event) => event === 'consent').length, 1);
  });
  for (const state of ['background', 'inactive']) {
    test(`${platform} ${state} cannot initiate Calendar permission UI`, async () => {
      const h = harness(platform, { scopes: [tasksScope], state });
      await assert.rejects(h.gateway.authorizeGoogleCalendarAvailability(), availability.CalendarPermissionRequiredError);
      assert.deepEqual(h.events, []);
    });
  }
  test(`${platform} missing Calendar scope never borrows the Tasks token`, async () => {
    const h = harness(platform, { scopes: [tasksScope] });
    await assert.rejects(h.gateway.getGoogleCalendarAccessToken(), availability.CalendarPermissionRequiredError);
    assert.equal(h.events.includes('tokens'), false);
  });
  test(`${platform} Calendar revocation during native token retrieval cannot be mistaken for a Calendar token`, async () => {
    const h = harness(platform);
    h.sdk.getTokens = async () => { h.setScopes([tasksScope]); return { accessToken: 'fixture-tasks-only' }; };
    await assert.rejects(h.gateway.getGoogleCalendarAccessToken(), availability.CalendarPermissionRequiredError);
    assert.equal(await h.gateway.getGoogleTasksAccessToken(), 'fixture-tasks-only');
  });
  test(`${platform} a revoked Tasks grant cannot return an identity-only token as a Tasks access token`, async () => {
    const h = harness(platform);
    h.sdk.getTokens = async () => { h.setScopes([]); return { accessToken: 'fixture-profile-only' }; };
    await assert.rejects(h.gateway.getGoogleTasksAccessToken(), h.gateway.GoogleSignInRequiredError);
  });
  test(`${platform} an unexpected Google subject is rejected before token retrieval for both features`, async () => {
    const h = harness(platform);
    await assert.rejects(h.gateway.getGoogleTasksAccessToken('other-account'), accountBinding.GoogleAccountMismatchError);
    await assert.rejects(h.gateway.getGoogleCalendarAccessToken('other-account'), accountBinding.GoogleAccountMismatchError);
    assert.equal(h.events.includes('tokens'), false);
  });
  test(`${platform} changing accounts during native token retrieval cannot apply a token to old task mappings`, async () => {
    const h = harness(platform);
    h.sdk.getTokens = async () => { h.changeAccount('changed-account'); return { accessToken: 'synthetic-other-account' }; };
    await assert.rejects(h.gateway.getGoogleTasksAccessToken('fixture-user'), accountBinding.GoogleAccountMismatchError);
  });
  test(`${platform} 100 concurrent session checks configure the native SDK once`, async () => {
    const h = harness(platform);
    assert.ok((await Promise.all(Array.from({ length: 100 }, () => h.gateway.hasGoogleTasksSession()))).every(Boolean));
    assert.equal(h.events.filter((event) => event === 'configure').length, 1);
  });
  test(`${platform} native configuration failure is retried after the failed attempt settles`, async () => {
    const h = harness(platform); let attempts = 0;
    h.sdk.configure = async () => { if (++attempts === 1) throw new Error('fixture configure failure'); };
    await assert.rejects(h.gateway.getGoogleCalendarAccessToken(), /fixture configure failure/u);
    assert.equal(await h.gateway.getGoogleCalendarAccessToken(), 'fixture-access-token');
    assert.equal(attempts, 2);
  });
  test(`${platform} 100 simultaneous configuration failures share one attempt and allow a later retry`, async () => {
    const h = harness(platform); let attempts = 0;
    h.sdk.configure = async () => { if (++attempts === 1) throw new Error('fixture shared failure'); };
    const results = await Promise.allSettled(Array.from({ length: 100 }, () => h.gateway.getGoogleCalendarAccessToken()));
    assert.ok(results.every((result) => result.status === 'rejected')); assert.equal(attempts, 1);
    assert.equal(await h.gateway.getGoogleCalendarAccessToken(), 'fixture-access-token'); assert.equal(attempts, 2);
  });
}

test('iOS logout waits for an in-flight Keychain restore and prevents late credentials or sign-in UI from recreating a session', async () => {
  const h = harness('ios', { cold: true }); let release;
  h.sdk.signIn = () => new Promise(resolve => { release = () => {
    h.changeAccount('restored-user');
    resolve({ type: 'success', data: h.sdk.getCurrentUser() });
  }; });
  h.sdk.signOut = async () => { h.events.push('sign-out'); h.clearSession(); };
  const restoring = h.gateway.getCurrentGoogleSubject();
  for (let n = 0; n < 15 && !release; n++) await new Promise(setImmediate);
  assert.equal(typeof release, 'function'); const logout = h.gateway.signOutGoogleSyncAccount();
  assert.equal(await h.gateway.getCurrentGoogleSubject(), null);
  await assert.rejects(h.gateway.selectGoogleSyncAccount(), h.gateway.GoogleSignInRequiredError);
  assert.equal(h.events.includes('sign-out'), false); release(); await restoring; await logout;
  assert.equal(h.sdk.getCurrentUser(), null); assert.equal(h.events.filter(event => event === 'sign-out').length, 1);
});

test('iOS explicit Tasks login recovers a failed Keychain restore once while silent background checks never open sign-in', async () => {
  const h = harness('ios', { cold: true, scopes: [tasksScope] });
  h.sdk.signIn = async () => { h.events.push('failed-restore'); throw new Error('synthetic revoked credential'); };
  h.sdk.presentExplicitSignIn = async () => {
    h.events.push('explicit-picker');
    h.changeAccount('selected-user');
    h.setScopes([tasksScope]);
    return { type: 'success', data: h.sdk.getCurrentUser() };
  };
  await assert.rejects(h.gateway.getCurrentGoogleSubject(), /revoked credential/);
  assert.equal(h.events.includes('explicit-picker'), false);
  await h.gateway.authorizeGoogleTasks();
  assert.equal(h.events.filter(event => event === 'explicit-picker').length, 1); assert.equal(h.events.includes('tokens'), true);
  const background = harness('ios', { state: 'background' });
  await assert.rejects(background.gateway.authorizeGoogleTasks(), background.gateway.GoogleSignInRequiredError);
  assert.deepEqual(background.events, []);
});

for (const action of ['identity', 'calendar', 'private-source']) test(`iOS explicit ${action} login recovers failed credential restoration without changing background behavior`, async () => {
  const h = harness('ios', { cold: true, scopes: [] });
  h.sdk.signIn = async () => { throw new Error('synthetic expired Keychain session'); };
  h.sdk.presentExplicitSignIn = async () => { h.events.push('explicit-picker'); h.changeAccount('selected-user');
    h.setScopes(['https://www.googleapis.com/auth/calendar.events', 'https://www.googleapis.com/auth/calendar.calendarlist.readonly']);
    return { type: 'success', data: h.sdk.getCurrentUser() }; };
  h.sdk.getTokens = async () => ({ idToken: 'synthetic-id-token' });
  const result = action === 'identity' ? await h.gateway.authorizeGoogleSharingIdentity()
    : action === 'calendar' ? await h.gateway.authorizeGoogleCalendarEvents('selected-user') : await h.gateway.restorePrivateGoogleCalendarAccount();
  assert.equal(action === 'identity' ? result.googleUserId : result.subject, 'selected-user');
  assert.equal(h.events.filter(event => event === 'explicit-picker').length, 1);
});

test('Android sharing succeeds with a fresh Credential Manager ID token even when OAuth authorization requires resolution', async () => {
  const h = harness('android', { scopes: [] });
  h.sdk.getTokens = async () => { throw new Error('Additional authorization requires an explicit foreground action.'); };
  assert.deepEqual(await h.gateway.authorizeGoogleSharingIdentity(), { idToken: h.identityToken, googleUserId: 'fixture-user' });
  assert.deepEqual(h.events, ['configure']);
});

test('iOS cold session restores Keychain once for 100 concurrent Calendar checks', async () => {
  const h = harness('ios', { cold: true });
  const results = await Promise.all(Array.from({ length: 100 }, () => h.gateway.getGoogleCalendarAccessToken()));
  assert.ok(results.every((token) => token === 'fixture-access-token'));
  assert.equal(h.events.filter((event) => event === 'restore').length, 1);
  assert.equal(h.events.includes('consent'), false);
});

test('Android missing saved session never attempts the potentially interactive signIn fallback', async () => {
  const h = harness('android', { cold: true });
  await assert.rejects(h.gateway.getGoogleCalendarAccessToken(), availability.CalendarPermissionRequiredError);
  await assert.rejects(h.gateway.getGoogleTasksAccessToken(), h.gateway.GoogleSignInRequiredError);
  assert.equal(h.events.includes('restore'), false);
  assert.equal(h.events.includes('consent'), false);
});

for (const platform of ['ios', 'android']) {
  const eventScopes = ['https://www.googleapis.com/auth/calendar.events', 'https://www.googleapis.com/auth/calendar.calendarlist.readonly'];
  test(`${platform} Calendar event consent reuses the selected identity and background tokens never request new scopes`, async () => {
    const f = harness(platform, { scopes: [], expectedScopes: eventScopes });
    assert.equal((await f.gateway.authorizeGoogleCalendarEvents('fixture-user')).subject, 'fixture-user');
    assert.equal(f.events.filter(event => event === 'consent').length, 1);
    f.appState.currentState = 'background'; const before = f.events.filter(event => event === 'consent').length;
    assert.equal(await f.gateway.getGoogleCalendarEventsAccessToken('fixture-user'), 'fixture-access-token');
    f.setScopes([tasksScope]); await assert.rejects(f.gateway.getGoogleCalendarEventsAccessToken('fixture-user'));
    assert.equal(f.events.filter(event => event === 'consent').length, before);
    await assert.rejects(f.gateway.authorizeGoogleCalendarEvents('fixture-user'));
  });
  test(`${platform} Calendar event token rejects account or permission substitution during native refresh`, async () => {
    const f = harness(platform, { scopes: eventScopes });
    f.sdk.getTokens = async () => { f.changeAccount('substituted'); return { accessToken: 'wrong-account-token' }; };
    await assert.rejects(f.gateway.getGoogleCalendarEventsAccessToken('fixture-user'));
    const revoked = harness(platform, { scopes: eventScopes });
    revoked.sdk.getTokens = async () => { revoked.setScopes([]); return { accessToken: 'missing-calendar-token' }; };
    await assert.rejects(revoked.gateway.getGoogleCalendarEventsAccessToken('fixture-user'));
    assert.equal(revoked.events.includes('consent'), false);
  });
}
