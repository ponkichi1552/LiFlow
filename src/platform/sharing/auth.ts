import { GoogleAuthProvider, OAuthProvider, linkWithCredential, onAuthStateChanged, reauthenticateWithCredential, signInAnonymously, signInWithCredential, signOut } from 'firebase/auth';
import type { AuthCredential, User } from 'firebase/auth';
import * as AppleAuthentication from 'expo-apple-authentication';
import { digestStringAsync, CryptoDigestAlgorithm, getRandomBytesAsync } from 'expo-crypto';
import { Platform } from 'react-native';
import { authorizeGoogleSharingIdentity } from '../google-tasks/google-sign-in-gateway';
import { getSharingServices } from './firebase-services.ts';
import { loadOrCreateSharingDeviceIdentity, sharingSecureVault } from './secure-store.ts';

// Binding failure never blocks ordinary sharing. Paid AI still fails closed until the backend verifies the device.
async function bindPaidAiIdentity(uid: string) {
  if (!process.env.EXPO_PUBLIC_APPLIANCE_CARE_API_URL?.trim()) return;
  try {
    const { bindApplianceAccount } = await import('../appliance-care/auth');
    await bindApplianceAccount(uid);
  }
  catch { /* The AI screen shows unresolved bindings; no quota or identity is fabricated locally. */ }
}

let signingIn: { kind: string; promise: Promise<User> } | null = null;
let signingOut: Promise<void> | null = null;
let signingOutOwner: string | null | undefined;
let reauthenticating = false;
const linkedObservers = new Set<(user: User) => void>();
function oneSignIn(kind: string, operation: () => Promise<User>): Promise<User> {
  if (signingOut) return Promise.reject(new Error('ログアウトが終わってから再度ログインしてください。'));
  if (reauthenticating) return Promise.reject(new Error('本人確認が終わってから再試行してください。'));
  if (signingIn) return signingIn.kind === kind ? signingIn.promise : Promise.reject(new Error('アカウントの操作が終わってから再試行してください。'));
  const pending = operation(); signingIn = { kind, promise: pending };
  void pending.finally(() => { if (signingIn?.promise === pending) signingIn = null; }).catch(() => undefined);
  return pending;
}

async function finishSharingIdentity(user: User) {
  await loadOrCreateSharingDeviceIdentity(user.uid);
  await sharingSecureVault.setItem('sharing-enabled', 'true');
  void import('./workspaces.ts').then(module => module.notifySharingWorkspaceChanged()).catch(() => undefined);
  if (!user.isAnonymous) void bindPaidAiIdentity(user.uid);
  return user;
}

export function startSharingOnDevice(): Promise<User> {
  return oneSignIn('device', async () => {
    const { auth } = getSharingServices();
    await auth.authStateReady();
    const user = auth.currentUser ?? (await signInAnonymously(auth)).user;
    if (auth.currentUser?.uid !== user.uid) throw new Error('利用者が切り替わりました。');
    return finishSharingIdentity(user);
  });
}

async function applySharingCredential(previous: User | null, credential: AuthCredential, selectAccount = false): Promise<User> {
  const { auth } = getSharingServices();
  if ((auth.currentUser?.uid ?? null) !== (previous?.uid ?? null)) throw new Error('アカウントが変わりました。もう一度確認してください。');
  if (previous?.isAnonymous) {
    if (selectAccount) throw new Error('グループを保つには、機種変更用アカウントを連携してください。');
    let linked: User;
    try { ({ user: linked } = await linkWithCredential(previous, credential)); }
    catch (error) {
      if (['auth/credential-already-in-use', 'auth/account-exists-with-different-credential', 'auth/email-already-in-use'].includes((error as { code?: string }).code ?? '')) {
        throw new Error('このアカウントは別のLiFlowに登録済みです。現在のグループを連携するには別のアカウントを選んでください。');
      }
      throw error;
    }
    if (linked.uid !== previous.uid || auth.currentUser?.uid !== previous.uid) throw new Error('アカウントのひも付きを確認できません。');
    try { return await finishSharingIdentity(linked); }
    finally {
      if (auth.currentUser?.uid === linked.uid && !auth.currentUser.isAnonymous) {
        for (const listener of linkedObservers) try { listener(linked); } catch { /* An unmounted observer cannot invalidate a completed link. */ }
      }
    }
  }
  const guard = auth.beforeAuthStateChanged(async user => {
    if (user?.uid !== auth.currentUser?.uid) await sharingSecureVault.removeItem('active-workspace');
  });
  let user: User;
  try { ({ user } = await signInWithCredential(auth, credential)); }
  finally { guard(); }
  return finishSharingIdentity(user);
}

export function signInSharingWithGoogle(options: { selectAccount?: boolean; existingSubject?: string } = {}): Promise<User> {
  const selectAccount = options.selectAccount === true;
  if (selectAccount && (signingIn || signingOut)) return Promise.reject(new Error('アカウントの操作が終わってから再試行してください。'));
  return oneSignIn(selectAccount ? 'choose-google' : options.existingSubject ? `google:${options.existingSubject}` : 'google', async () => {
    const { auth } = getSharingServices();
    await auth.authStateReady();
    const previous = auth.currentUser;
    if (options.existingSubject && previous && !previous.isAnonymous) return previous;
    const { idToken } = await authorizeGoogleSharingIdentity(selectAccount ? { selectAccount: true }
      : options.existingSubject ? { existingSubject: options.existingSubject } : undefined);
    return applySharingCredential(previous, GoogleAuthProvider.credential(idToken), selectAccount);
  });
}

/** A user-selected account replaces the session; it never links two accounts or deletes their saved data. */
export function switchSharingGoogleAccount(): Promise<User> {
  return signInSharingWithGoogle({ selectAccount: true });
}

export async function sharingAccountProviders(userId: string): Promise<readonly string[]> {
  const auth = getSharingServices().auth; await auth.authStateReady();
  return auth.currentUser?.uid === userId ? auth.currentUser.providerData.map(provider => provider.providerId) : [];
}

/** Explicitly add a Google sign-in to an Apple account; never merge two LiFlow UIDs or move a purchase. */
export async function linkSharingWithGoogle(): Promise<User> {
  if (signingIn || signingOut) throw new Error('アカウントの操作が終わってから再試行してください。');
  return oneSignIn('link-google', async () => {
    const auth = getSharingServices().auth; await auth.authStateReady();
    const user = auth.currentUser;
    if (!user || user.isAnonymous) throw new Error('現在のLiFlowアカウントでログインしてください。');
    if (user.providerData.some(provider => provider.providerId === 'google.com')) return user;
    const assertOwner = () => { if (auth.currentUser?.uid !== user.uid) throw new Error('アカウントが切り替わりました。もう一度確認してください。'); };
    const { idToken } = await authorizeGoogleSharingIdentity(); assertOwner();
    try {
      const result = await linkWithCredential(user, GoogleAuthProvider.credential(idToken));
      assertOwner();
      if (result.user.uid !== user.uid) throw new Error('元のアカウントとの紐づけを確認できません。');
      return result.user;
    } catch (error) {
      if ((error as { code?: string }).code === 'auth/credential-already-in-use') throw new Error('このGoogleは別のLiFlowアカウントに紐づいています。別アカウントの契約やデータは統合しません。');
      throw error;
    }
  });
}

export async function isSharingAppleSignInAvailable(): Promise<boolean> {
  return Platform.OS === 'ios' && process.env.EXPO_PUBLIC_APPLE_SHARING_ENABLED === 'true'
    && await AppleAuthentication.isAvailableAsync();
}

async function requestAppleSharingCredential(requestedScopes?: AppleAuthentication.AppleAuthenticationScope[]) {
  const random = await getRandomBytesAsync(32);
  const rawNonce = Array.from(random, (byte) => byte.toString(16).padStart(2, '0')).join('');
  const nonce = await digestStringAsync(CryptoDigestAlgorithm.SHA256, rawNonce);
  const apple = await AppleAuthentication.signInAsync({ nonce, requestedScopes });
  if (!apple.identityToken) throw new Error('Appleログインを完了できませんでした。');
  const credential = new OAuthProvider('apple.com').credential({ idToken: apple.identityToken, rawNonce });
  return { apple, credential };
}

export function signInSharingWithApple(): Promise<User> {
  return oneSignIn('apple', async () => {
    if (!await isSharingAppleSignInAvailable()) throw new Error('このビルドではAppleログインを利用できません。');
    const { auth } = getSharingServices();
    await auth.authStateReady();
    const previous = auth.currentUser;
    const { credential } = await requestAppleSharingCredential([AppleAuthentication.AppleAuthenticationScope.FULL_NAME]);
    return applySharingCredential(previous, credential);
  });
}

type SharingDeletionAuthorization = { userId: string; firebaseIdToken: string } & (
  { provider: 'apple.com'; appleAuthorizationCode: string } | { provider: 'google.com' }
);

/** Obtain in-memory proof for the specified linked account, using Firebase reauthentication. */
export async function reauthenticateSharingAccountForDeletion(expectedUserId: string): Promise<SharingDeletionAuthorization> {
  if (signingIn || signingOut || reauthenticating) throw new Error('アカウントの操作が終わってから再試行してください。');
  reauthenticating = true;
  try {
    const { auth } = getSharingServices();
    await auth.authStateReady();
    const user = auth.currentUser;
    if (!user || user.uid !== expectedUserId) throw new Error('アカウントが変わりました。もう一度確認してください。');
    if (user.isAnonymous) throw new Error('この端末で使っている共有データには、端末での確認が必要です。');
    const ensureCurrent = () => {
      if (auth.currentUser !== user) throw new Error('アカウントが変わりました。もう一度確認してください。');
    };
    const reauthenticate = async (credential: AuthCredential) => {
      ensureCurrent();
      const result = await reauthenticateWithCredential(user, credential).catch(() => {
        throw new Error('本人確認を完了できませんでした。');
      });
      ensureCurrent();
      if (result.user !== user) throw new Error('本人確認したアカウントが一致しません。');
      const firebaseIdToken = await result.user.getIdToken();
      ensureCurrent();
      return { userId: expectedUserId, firebaseIdToken };
    };
    const appleProvider = user.providerData.find(provider => provider.providerId === 'apple.com');
    if (appleProvider) {
      if (!await isSharingAppleSignInAvailable()) throw new Error('Appleでの本人確認が必要です。');
      ensureCurrent();
      const { apple, credential } = await requestAppleSharingCredential();
      if (!appleProvider.uid || apple.user !== appleProvider.uid || !apple.authorizationCode) throw new Error('削除するLiFlowアカウントのApple認証を確認できませんでした。');
      return { ...await reauthenticate(credential), provider: 'apple.com', appleAuthorizationCode: apple.authorizationCode };
    }
    const google = user.providerData.find(provider => provider.providerId === 'google.com');
    if (!google?.uid) throw new Error('本人確認に使える連携アカウントを確認できませんでした。');
    const { idToken, googleUserId } = await authorizeGoogleSharingIdentity({ existingSubject: google.uid });
    if (googleUserId !== google.uid) throw new Error('削除するLiFlowアカウントのGoogle認証を確認できませんでした。');
    return { ...await reauthenticate(GoogleAuthProvider.credential(idToken)), provider: 'google.com' };
  } finally {
    reauthenticating = false;
  }
}

export function signOutSharing(options: { expectedUserId?: string | null } = {}): Promise<void> {
  if (reauthenticating) return Promise.reject(new Error('本人確認が終わってから再試行してください。'));
  if (signingOut) return options.expectedUserId !== undefined && options.expectedUserId !== signingOutOwner
    ? Promise.reject(new Error('ログアウトするアカウントが変わりました。')) : signingOut;
  // No Google revokeAccess/signOut and no deletion of personal SQLite data or device keys.
  const pending = (signingIn?.promise ?? Promise.resolve()).catch(() => undefined).then(async () => {
    const auth = getSharingServices().auth; await auth.authStateReady();
    if (options.expectedUserId !== undefined && (auth.currentUser?.uid ?? null) !== options.expectedUserId) throw new Error('ログアウトするアカウントが変わりました。');
    await sharingSecureVault.removeItem('active-workspace');
    return signOut(auth);
  });
  signingOut = pending; signingOutOwner = options.expectedUserId;
  void pending.finally(() => { if (signingOut === pending) {
    signingOut = null;
    signingOutOwner = undefined;
  } }).catch(() => undefined);
  return pending;
}

export function observeSharingUser(listener: (user: User | null) => void): () => void {
  const stop = onAuthStateChanged(getSharingServices().auth, listener);
  linkedObservers.add(listener);
  return () => { linkedObservers.delete(listener); stop(); };
}
