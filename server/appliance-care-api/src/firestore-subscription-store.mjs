import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from 'node:crypto';
import { newSubscriptionAccount, SubscriptionError, subscriptionUserId, subscriptionHash, appleSandboxAllowed, assertSubscriptionEntitlement,
  assertSubscriptionPurchaseLimit, displacesPreviousPurchase, MAX_SUBSCRIPTION_PURCHASES_PER_ENVIRONMENT } from './subscription-service.mjs';

export function createFirestoreEntitlementReader({ firestore }) {
  const policy = firestore.collection('serviceConfiguration').doc('billing');
  return {
    async ready() {
      const config = (await policy.get()).data();
      if (config?.enforced !== true) throw new Error('Paid Firestore access must be enabled before public startup');
    },
    async assertActive(userId) {
      const ref = firestore.collection('billingEntitlements').doc(subscriptionUserId(userId));
      const [document] = await firestore.getAll(ref, { fieldMask: ['schemaVersion', 'userId', 'status', 'store', 'expiresAt', 'validUntil', 'appleEnvironment'] });
      const entitlement = document.data();
      const sandboxAllowed = entitlement?.appleEnvironment === 'Sandbox' && appleSandboxAllowed((await policy.get()).data(), userId);
      assertSubscriptionEntitlement(entitlement, userId, Date.now(), sandboxAllowed);
    },
  };
}

/** Admin SDK only. Neither clients nor shared-group members can write these collections. */
export function createFirestoreSubscriptionStore({ firestore, tokenKey }) {
  if (!Buffer.isBuffer(tokenKey) || tokenKey.length !== 32) throw new Error('A separate 32-byte billing token-encryption key is required');
  const accounts = firestore.collection('billingAccounts');
  const purchases = firestore.collection('billingPurchases');
  const entitlements = firestore.collection('billingEntitlements');
  const acknowledgements = firestore.collection('billingAcknowledgements');
  const notifications = firestore.collection('billingNotifications');
  const policy = firestore.collection('serviceConfiguration').doc('billing');
  const noticeTtl = 24 * 60 * 60_000;
  async function canUseAppleSandbox(userId) {
    return appleSandboxAllowed((await policy.get()).data(), userId);
  }
  function encrypt(key, value) {
    const nonce = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', tokenKey, nonce, { authTagLength: 16 });
    cipher.setAAD(Buffer.from(key));
    const bytes = Buffer.concat([cipher.update(JSON.stringify(value)), cipher.final()]);
    return { nonce: nonce.toString('base64'), bytes: bytes.toString('base64'), tag: cipher.getAuthTag().toString('base64') };
  }
  function decrypt(key, value) {
    if (!value || typeof value.nonce !== 'string' || typeof value.tag !== 'string' || typeof value.bytes !== 'string') throw new Error('Invalid encrypted purchase proof');
    const nonce = Buffer.from(value.nonce, 'base64'); const tag = Buffer.from(value.tag, 'base64');
    if (nonce.length !== 12 || tag.length !== 16) throw new Error('Invalid encrypted purchase proof');
    const cipher = createDecipheriv('aes-256-gcm', tokenKey, nonce, { authTagLength: 16 });
    cipher.setAAD(Buffer.from(key)); cipher.setAuthTag(tag);
    return JSON.parse(Buffer.concat([cipher.update(Buffer.from(value.bytes, 'base64')), cipher.final()]).toString());
  }
  return {
    ready: createFirestoreEntitlementReader({ firestore }).ready,
    canUseAppleSandbox,
    async appleSandboxAccount(appAccountToken) {
      if (typeof appAccountToken !== 'string' || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/iu.test(appAccountToken)) return null;
      const { docs } = await accounts.where('appAccountToken', '==', appAccountToken.toLowerCase()).limit(1).get();
      const account = docs[0];
      return account && account.id === account.data().userId && await canUseAppleSandbox(account.id) ? account.id : null;
    },
    async begin(userId) {
      const ref = accounts.doc(subscriptionUserId(userId));
      return firestore.runTransaction(async tx => {
        const saved = (await tx.get(ref)).data();
        const account = saved ?? newSubscriptionAccount(userId);
        if (account.userId !== userId || !Number.isSafeInteger(account.generation) || !Number.isSafeInteger(account.revision)) throw new Error('Invalid subscription account');
        const generation = account.generation + 1;
        tx.set(ref, { ...account, generation }); return { account, generation };
      });
    },
    async purchases(userId) {
      const account = (await accounts.doc(subscriptionUserId(userId)).get()).data();
      if (!account) return [];
      if (!Array.isArray(account.purchaseKeys) || account.purchaseKeys.length > 2 * MAX_SUBSCRIPTION_PURCHASES_PER_ENVIRONMENT) {
        throw new Error('Invalid purchase index');
      }
      const snapshots = account.purchaseKeys.length ? await firestore.getAll(...account.purchaseKeys.map(key => purchases.doc(key))) : [];
      return snapshots.map(snapshot => {
        const record = snapshot.data();
        if (!record || record.userId !== userId) throw new Error('Invalid purchase owner');
        return { ...decrypt(snapshot.id, record.encryptedProof), key: snapshot.id };
      });
    },
    async commit(userId, generation, records, entitlement, at) {
      const accountRef = accounts.doc(subscriptionUserId(userId));
      return firestore.runTransaction(async tx => {
        const account = (await tx.get(accountRef)).data();
        if (!account || account.generation !== generation) throw new SubscriptionError(409, 'SUBSCRIPTION_RETRY_REQUIRED', '契約の確認が更新されました。もう一度確認してください。');
        const keys = new Set(records.flatMap(record => [record.key, ...(record.linkedPurchaseId ? [`${record.store}-${subscriptionHash(record.linkedPurchaseId)}`] : [])]));
        const old = keys.size ? await tx.getAll(...[...keys].map(key => purchases.doc(key))) : [];
        const queued = keys.size ? await tx.getAll(...[...keys].map(key => acknowledgements.doc(key))) : [];
        if (old.some(snapshot => snapshot.exists && snapshot.data().userId !== userId)) {
          throw new SubscriptionError(409, 'PURCHASE_ALREADY_BOUND', 'この購入は別のLiFlowアカウントに紐づいています。購入時のアカウントでログインしてください。');
        }
        const linked = new Set(records.filter(record => displacesPreviousPurchase(record, at)).map(record => `${record.store}-${subscriptionHash(record.linkedPurchaseId)}`));
        const current = records.filter(record => !linked.has(record.key));
        const sandboxAllowed = current.some(record => record.appleEnvironment === 'Sandbox')
          && appleSandboxAllowed((await tx.get(policy)).data(), userId);
        // Remove only old pointers. Permanent purchase ownership records still prevent token reuse by another UID.
        const indexed = current.filter(record => record.retired !== true
          && (!['expired', 'revoked'].includes(record.status) || record.expiresAt > at - 60 * 24 * 60 * 60_000));
        assertSubscriptionPurchaseLimit(indexed);
        const nextKeys = indexed.map(record => record.key);
        const body = entitlement(at, current, sandboxAllowed);
        if (body.revision !== account.revision + 1) throw new Error('Invalid subscription revision');
        const pending = new Set(current.filter(record => record.store === 'google' && record.acknowledgementPending === true
          && ['active', 'grace'].includes(record.status) && record.expiresAt > at).map(record => record.key));
        for (const key of keys) {
          const previous = queued.find(snapshot => snapshot.id === key)?.data();
          if (pending.has(key)) {
            // Preserve retry/lease state on ordinary client refreshes. The token remains only in encryptedProof.
            if (!previous) tx.set(acknowledgements.doc(key), { userId, firstQueuedAt: at, nextAttemptAt: at, attempts: 0, lease: null });
            else if (previous.userId !== userId) throw new Error('Invalid acknowledgement owner');
          } else if (previous) tx.delete(acknowledgements.doc(key));
        }
        for (const record of records) tx.set(purchases.doc(record.key), { userId, store: record.store,
          ...(record.appleEnvironment === undefined ? {} : { appleEnvironment: record.appleEnvironment }),
          ...(nextKeys.includes(record.key) ? { encryptedProof: encrypt(record.key, record), updatedAt: at } : {}) });
        for (const key of linked) if (!records.some(record => record.key === key) && old.some(row => row.exists && row.id === key)) {
          tx.set(purchases.doc(key), { userId, store: key.split('-')[0] });
        }
        tx.set(accountRef, { ...account, revision: body.revision, purchaseKeys: nextKeys });
        tx.set(entitlements.doc(userId), body);
        return body;
      });
    },
    async entitlement(userId) { return (await entitlements.doc(subscriptionUserId(userId)).get()).data() ?? null; },
    async account(userId) { return (await accounts.doc(subscriptionUserId(userId)).get()).data() ?? null; },
    async owner(key) { return (await purchases.doc(key).get()).data()?.userId ?? null; },
    async recordNotification(key, event, at) {
      if (!/^(apple|google)-[a-f0-9]{64}$/u.test(key) || !/^[a-f0-9]{64}$/u.test(event) || !Number.isSafeInteger(at)) throw new Error('Invalid purchase notification');
      const ref = notifications.doc(key);
      return firestore.runTransaction(async transaction => {
        const saved = (await transaction.get(ref)).data();
        const live = saved?.expiresAt?.toMillis() > at;
        const completed = !live ? [] : Array.isArray(saved.completed)
          ? saved.completed.filter(item => item?.until > at)
          : saved.pending === false ? [{ event: saved.event, until: saved.expiresAt.toMillis() }] : [];
        if (completed.some(item => item.event === event) || live && saved.event === event && saved.pending === false) return null;
        if (live && saved.event === event) return event;
        transaction.set(ref, { event, pending: true, completed, expiresAt: new Date(at + noticeTtl) });
        return event;
      });
    },
    async pendingNotification(key, at) {
      const value = (await notifications.doc(key).get()).data();
      return value?.pending === true && value.expiresAt?.toMillis() > at ? value.event : null;
    },
    async settleNotification(key, event, at) {
      const ref = notifications.doc(key);
      await firestore.runTransaction(async transaction => {
        const saved = (await transaction.get(ref)).data();
        if (!(saved?.expiresAt?.toMillis() > at)) return;
        const completed = Array.isArray(saved.completed) ? saved.completed.filter(item => item?.until > at && item.event !== event) : [];
        completed.push({ event, until: at + noticeTtl });
        transaction.update(ref, { completed: completed.slice(-16), ...(saved.event === event ? { pending: false } : {}) });
      });
    },
    async pruneNotifications(at) {
      const expired = await notifications.where('expiresAt', '<=', new Date(at)).select('expiresAt').limit(32).get();
      if (expired.empty) return;
      const batch = firestore.batch();
      for (const row of expired.docs) batch.delete(row.ref, { lastUpdateTime: row.updateTime });
      await batch.commit();
    },
    async dueAcknowledgements(at, limit = 10) {
      if (!Number.isSafeInteger(at) || !Number.isInteger(limit) || limit < 1 || limit > 20) throw new Error('Invalid acknowledgement batch');
      const result = await acknowledgements.where('nextAttemptAt', '<=', at).orderBy('nextAttemptAt').limit(limit).get();
      return result.docs.map(snapshot => snapshot.id);
    },
    async claimAcknowledgement(key, at) {
      if (!/^google-[a-f0-9]{64}$/u.test(key) || !Number.isSafeInteger(at)) throw new Error('Invalid acknowledgement claim');
      return firestore.runTransaction(async tx => {
        const ref = acknowledgements.doc(key); const pending = (await tx.get(ref)).data();
        if (!pending || pending.nextAttemptAt > at) return null;
        const purchase = (await tx.get(purchases.doc(key))).data();
        const account = purchase?.encryptedProof ? (await tx.get(accounts.doc(subscriptionUserId(purchase.userId)))).data() : null;
        if (!purchase?.encryptedProof || pending.userId !== purchase.userId || !account?.purchaseKeys.includes(key)) {
          tx.delete(ref); return null;
        }
        const record = decrypt(key, purchase.encryptedProof);
        if (record.store !== 'google' || record.acknowledgementPending !== true
          || !['active', 'grace'].includes(record.status) || record.expiresAt <= at) {
          tx.delete(ref); return null;
        }
        if (!Number.isSafeInteger(pending.attempts) || pending.attempts < 0 || !Number.isSafeInteger(pending.firstQueuedAt)) throw new Error('Invalid acknowledgement state');
        const lease = randomUUID();
        tx.set(ref, { ...pending, lease, attempts: pending.attempts + 1, nextAttemptAt: at + 120_000 });
        return { key, userId: purchase.userId, lease, firstQueuedAt: pending.firstQueuedAt };
      });
    },
    async finishAcknowledgement(claim, success, at, random = Math.random) {
      return firestore.runTransaction(async tx => {
        const ref = acknowledgements.doc(claim.key); const pending = (await tx.get(ref)).data();
        if (!pending || pending.lease !== claim.lease || pending.userId !== claim.userId) return false;
        const purchaseRef = purchases.doc(claim.key);
        const purchase = success ? (await tx.get(purchaseRef)).data() : null;
        if (success) {
          if (purchase?.userId !== claim.userId) throw new Error('Invalid acknowledgement owner');
          const record = decrypt(claim.key, purchase.encryptedProof);
          tx.set(purchaseRef, { ...purchase, encryptedProof: encrypt(claim.key, { ...record, acknowledgementPending: false }) });
          tx.delete(ref);
        } else {
          const jitter = Math.max(0, Math.min(1, random()));
          const delay = Math.floor(Math.min(3600_000, 30_000 * 2 ** Math.min(7, pending.attempts - 1)) * (0.8 + 0.2 * jitter));
          tx.set(ref, { ...pending, lease: null, nextAttemptAt: at + delay });
        }
        return true;
      });
    },
    async ownsAcknowledgement(claim) {
      return firestore.runTransaction(async tx => {
        const pending = (await tx.get(acknowledgements.doc(claim.key))).data();
        const account = (await tx.get(accounts.doc(subscriptionUserId(claim.userId)))).data();
        return Boolean(pending?.lease === claim.lease && pending.userId === claim.userId && account?.purchaseKeys.includes(claim.key));
      });
    },
  };
}
