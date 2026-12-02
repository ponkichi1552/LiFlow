import { createHash, randomBytes } from 'node:crypto';
import { AccountDeviceApiError, sharingBillingMode } from './service.mjs';
import { inspectAccountSharing } from './account-deletion-groups.mjs';
import { InvalidAppleAccountNotification } from './account-deletion-apple.mjs';
import { createAccountDeletionGroupAction } from './account-deletion-group-action.mjs';

const minute = 60_000;
const day = 1440 * minute;
const authWindow = 5 * minute;
const billingWindow = 15 * minute;
const uidPattern = /^[A-Za-z0-9_.:@-]{1,128}$/u;
const receiptPattern = /^[a-f0-9]{64}$/u;
const appleCodePattern = /^[A-Za-z0-9._-]{8,4096}$/u;
const hash = text => createHash('sha256').update(text).digest('hex');
const capability = () => randomBytes(32).toString('hex');
const refuse = (status, code) => { throw new AccountDeviceApiError(status, code); };
const blocked = reason => ({ status: 'blocked', reason });
const cleanInput = input => input !== null && typeof input === 'object' && !Array.isArray(input);
const terminal = new Set(['expired', 'revoked']);
const providers = new Set(['apple.com', 'google.com']);

export function sixMonthsAfter(at) {
  if (!Number.isSafeInteger(at) || at < 1 || at > 8_640_000_000_000_000) return NaN;
  const date = new Date(at);
  const dayOfMonth = date.getUTCDate();
  date.setUTCDate(1);
  date.setUTCMonth(date.getUTCMonth() + 6);
  const end = new Date(date);
  end.setUTCMonth(end.getUTCMonth() + 1, 0);
  date.setUTCDate(Math.min(dayOfMonth, end.getUTCDate()));
  return date.getTime();
}

export function accountBillingDeletionAllowed({ uid, mode, policy, account, entitlement, purchase, acknowledgement, type, at }) {
  if (mode === 'unconfigured' || Array.isArray(policy?.appleSandboxUserIds) && policy.appleSandboxUserIds.includes(uid) || acknowledgement) return false;
  if (!account && !entitlement && !purchase) return type === 'manual';
  if (account?.userId !== uid || account.generation < 1 || !Number.isSafeInteger(account.generation)
    || entitlement?.userId !== uid || entitlement.schemaVersion !== 1 || entitlement.revision !== account.revision
    || !Array.isArray(account.purchaseKeys) || entitlement.appleEnvironment === 'Sandbox') return false;
  const empty = entitlement.status === 'none' && entitlement.store === null && entitlement.productId === null && entitlement.expiresAt === 0
    && entitlement.validUntil === 0 && entitlement.autoRenew === false;
  if (type === 'manual' && !purchase && !account.purchaseKeys.length && empty
    && (account.lastCommittedGeneration ?? account.revision) === account.generation) return true;
  if (type === 'manual' && mode === 'paid' && purchase && ['active', 'grace'].includes(entitlement.status)
    && ['apple', 'google'].includes(entitlement.store) && typeof entitlement.autoRenew === 'boolean'
    && (account.lastCommittedGeneration ?? account.revision) === account.generation
    && Number.isSafeInteger(entitlement.expiresAt) && entitlement.expiresAt > at
    && Number.isSafeInteger(entitlement.validUntil) && entitlement.validUntil > at && entitlement.validUntil <= entitlement.expiresAt) return true;
  if (mode !== 'paid' || !purchase || account.dormancyHistoryKnown !== true || !(terminal.has(entitlement.status) || empty)
    || entitlement.autoRenew !== false
    || !Number.isSafeInteger(entitlement.expiresAt) || entitlement.expiresAt > at
    || !Number.isSafeInteger(entitlement.validUntil) || entitlement.validUntil > at) return false;
  const endedAt = account.verifiedEntitlementEndedAt;
  const checkedAt = account.verifiedEntitlementEndCheckedAt;
  if (!Number.isSafeInteger(endedAt) || endedAt < 1 || endedAt > at || !Number.isSafeInteger(checkedAt)
    || checkedAt < endedAt || checkedAt > at || at - checkedAt > billingWindow
    || account.verifiedEntitlementEndGeneration !== account.generation) return false;
  const due = sixMonthsAfter(endedAt);
  return type === 'manual' || Number.isSafeInteger(due) && account.accountRetirementEligibleAt === due && at >= due;
}

function authIdentity(user) {
  const linked = user.providerData.map(provider => [provider.providerId, provider.uid]).sort(([a], [b]) => a.localeCompare(b));
  if (typeof user.metadata.creationTime !== 'string' || !Number.isFinite(Date.parse(user.metadata.creationTime))
    || linked.some(([provider, subject]) => !providers.has(provider) || typeof subject !== 'string' || !subject)
    || new Set(linked.map(([provider]) => provider)).size !== linked.length) refuse(403, 'identity_required');
  return { linked: new Map(linked), digest: hash(JSON.stringify([user.metadata.creationTime, linked])) };
}

function appleEventFollowsAuthActivity(user, eventAt, at) {
  const { creationTime, lastSignInTime, lastRefreshTime } = user.metadata;
  const lastActivity = Math.max(Date.parse(creationTime), Date.parse(lastSignInTime),
    lastRefreshTime == null ? 0 : Date.parse(lastRefreshTime));
  // Firebase publishes whole seconds. Keep ambiguous activity in the same second protected.
  return Number.isSafeInteger(eventAt) && eventAt <= at && eventAt >= lastActivity + 1000;
}

// A gateway cannot turn an expired pre-upload reservation into a job. Accepted
// runs and reservations without a verifiable expiry still need reconciliation.
function expiredUpload(item, at) {
  return typeof item.uploadDay === 'string' && /^\d{4}-\d{2}-\d{2}$/u.test(item.uploadDay)
    && Number.isSafeInteger(item.deadlineAt) && item.deadlineAt > 0 && item.deadlineAt <= at;
}

function accountQuotaRefs(firestore, uid, at) {
  const refs = [];
  const seenMonths = new Set();
  for (let offset = 0; offset <= 125; offset++) {
    const date = new Date(at - offset * day).toISOString();
    refs.push(firestore.doc(`applianceApi/v1/dailyUsage/${hash(JSON.stringify([date.slice(0, 10), 'account', uid]))}`));
    const month = date.slice(0, 7);
    if (!seenMonths.has(month)) {
      seenMonths.add(month);
      refs.push(firestore.doc(`applianceApi/v1/usage/${hash(JSON.stringify([uid, month]))}`));
    }
    if (offset <= 3) refs.push(firestore.doc(`accountDeviceServiceUsage/${hash(JSON.stringify({ day: date.slice(0, 10), uid }))}`));
  }
  return refs;
}

export function createAccountDeletionService({ firestore, auth, tree, revokeApple, now = Date.now, manualEnabled = false,
  automaticEnabled = false, verifyAppleNotification, appleNotificationAudience, appleAutomaticEnabled = false,
  inspectSharing = inspectAccountSharing }) {
  const retirements = firestore.collection('accountRetirements');
  const receipts = firestore.collection('accountRetirementReceipts');
  const accounts = firestore.collection('billingAccounts');
  const purchases = firestore.collection('billingPurchases');
  const acknowledgements = firestore.collection('billingAcknowledgements');
  const policyRef = firestore.doc('serviceConfiguration/billing');
  const analysis = firestore.doc('applianceApi/v1');
  const jobs = uid => analysis.collection('jobs').where('owner', '==', uid);
  const admissions = uid => analysis.collection('admissions').where('owner', '==', uid);
  const ownedDevices = uid => analysis.collection('deviceUsage').where('firstAccountUid', '==', uid);
  const receiptRef = token => receipts.doc(hash(token));
  const entitlementRef = uid => firestore.doc(`billingEntitlements/${uid}`);

  async function readUser(uid) {
    if (!uidPattern.test(uid)) refuse(403, 'identity_required');
    try { return await auth.getUser(uid); } catch (error) {
      if (error?.code === 'auth/user-not-found') return null;
      throw error;
    }
  }
  async function hasCurrentAppleProof(uid, identityDigest, proof) {
    if (!appleAutomaticEnabled || !verifyAppleNotification || proof?.audience !== appleNotificationAudience
      || proof?.identityDigest !== identityDigest) return false;
    const user = await readUser(uid);
    if (!user || user.uid !== uid || user.disabled || !appleEventFollowsAuthActivity(user, proof.eventAt, now())) return false;
    try { return authIdentity(user).digest === identityDigest; } catch { return false; }
  }

  async function identity(actor, recent) {
    const user = await readUser(actor?.uid ?? '');
    if (!user || user.uid !== actor.uid || user.disabled) refuse(403, 'identity_required');
    const value = authIdentity(user);
    const anonymous = actor.provider === 'anonymous' && value.linked.size === 0;
    if (!anonymous && !value.linked.has(actor.provider)) refuse(403, 'identity_required');
    const validAfter = user.tokensValidAfterTime === undefined ? 0 : Date.parse(user.tokensValidAfterTime);
    if (!Number.isFinite(validAfter) || !Number.isSafeInteger(actor.authTime) || actor.authTime < validAfter) refuse(401, 'identity_required');
    if (recent) {
      const timestamp = anonymous ? actor.issuedAt : actor.authTime;
      const at = now();
      if (!Number.isSafeInteger(timestamp) || timestamp <= 0 || timestamp > at || at - timestamp > authWindow) refuse(401, 'recent_auth_required');
    }
    return { ...value, anonymous };
  }
  function savedStatus(row) {
    if (row.stage === 'completed') return { status: 'completed' };
    if (!['queued', 'processing'].includes(row.stage)) refuse(503, 'retry_later');
    return { status: 'pending', ...(row.receiptToken && { receiptToken: row.receiptToken }),
      ...(row.retainsSharedHistory && { retainsSharedHistory: true }) };
  }

  async function inspect(tx, uid, type, at, anonymous) {
    const [policy, account, entitlement, purchase, sandboxPurchase, acknowledgement, active, savedJobs] = await Promise.all([
      tx.get(policyRef), tx.get(accounts.doc(uid)), tx.get(entitlementRef(uid)),
      tx.get(purchases.where('userId', '==', uid).limit(1).select()),
      tx.get(purchases.where('userId', '==', uid).where('appleEnvironment', '==', 'Sandbox').limit(1).select()),
      tx.get(acknowledgements.where('userId', '==', uid).limit(1).select()),
      tx.get(analysis.collection('control').doc('global')),
      tx.get(jobs(uid).limit(33).select('done', 'inputObject', 'inputManifest', 'queueVersion')),
    ]);
    const mode = sharingBillingMode(policy.data());
    if (sandboxPurchase.size || anonymous && (account.exists || entitlement.exists || purchase.size || acknowledgement.size)
      || !accountBillingDeletionAllowed({ uid, type, at, mode, policy: policy.data(), account: account.data(), entitlement: entitlement.data(),
        purchase: purchase.size > 0, acknowledgement: acknowledgement.size > 0 })) return blocked('billing_review_required');
    const inProgress = active.get('active') ?? [];
    if (!Array.isArray(inProgress) || inProgress.some(item => item.owner === uid && !expiredUpload(item, at)) || savedJobs.size > 32
      || savedJobs.docs.some(item => item.get('done') !== true || item.get('inputObject') || item.get('inputManifest'))) {
      return blocked('analysis_review_required');
    }
    const sharing = await inspectSharing(firestore, tx, uid, at);
    if (sharing.reason) return { status: 'blocked', ...sharing };
    if (type === 'automatic' && (sharing.retainsSharedHistory || sharing.hasOtherParticipants)) return blocked('group_review_required');
    return { status: 'ready', sharing, hasBillingAccount: account.exists, appleProof: account.get('appleAccountDeletionProof') };
  }

  function applySharing(tx, uid, sharing) {
    const { groupTrees, ownedInviteTrees, joinRequests, usedInvites, closedMemberships, detachedRestores } = sharing;
    for (const path of [...groupTrees, ...ownedInviteTrees, ...joinRequests, ...closedMemberships]) tx.delete(firestore.doc(path));
    for (const path of usedInvites) tx.update(firestore.doc(path), { usedBy: null });
    return [`privateCalendars/${uid}`, `privateGoogleTaskClaims/${uid}`, `sharingUsers/${uid}`, ...groupTrees, ...ownedInviteTrees, ...detachedRestores];
  }

  async function prepare(uid, authState, { type, expectedApple, commit }) {
    return firestore.runTransaction(async tx => {
      const ref = retirements.doc(uid);
      const saved = (await tx.get(ref)).data();
      if (saved) return savedStatus(saved);
      const at = now();
      const decision = await inspect(tx, uid, type, at, authState.anonymous);
      if (decision.status !== 'ready') return decision;
      const apple = authState.linked.get('apple.com');
      if (apple && type === 'manual' && (!revokeApple || commit && expectedApple !== apple)) return blocked('apple_revocation_required');
      const confirmAppleRetirement = Boolean(apple && type === 'automatic');
      if (confirmAppleRetirement && !await hasCurrentAppleProof(uid, authState.digest, decision.appleProof)) return blocked('apple_revocation_required');
      const { retainsSharedHistory, awaitingGroup } = decision.sharing;
      const retained = retainsSharedHistory ? { retainsSharedHistory: true } : {};
      if (!commit) return { status: 'ready', ...(apple && { appleAuthorizationRequired: true }), ...retained };

      const trees = awaitingGroup || confirmAppleRetirement ? [] : applySharing(tx, uid, decision.sharing);
      const token = type === 'manual' ? capability() : null;
      tx.create(ref, { schemaVersion: 1, type, stage: 'queued', identityDigest: authState.digest, queuedAt: at,
        nextAttemptAt: at + minute, trees, receiptToken: token, awaitingGroup, ...(confirmAppleRetirement && { confirmAppleRetirement }), ...retained });
      if (token) tx.create(receiptRef(token), { status: 'pending' });
      if (decision.hasBillingAccount && !confirmAppleRetirement) tx.update(accounts.doc(uid), { nextDormancyCheckAt: null });
      return { status: 'pending', ...(token && { receiptToken: token }), ...retained };
    }, commit ? undefined : { readOnly: true });
  }

  async function claim(ref, at) {
    return firestore.runTransaction(async tx => {
      const row = (await tx.get(ref)).data();
      if (!row || row.nextAttemptAt > at) return null;
      if (row.stage === 'completed') { tx.delete(ref); return null; }
      if (row.schemaVersion !== 1 || !['queued', 'processing'].includes(row.stage) || !uidPattern.test(ref.id)
        || !Array.isArray(row.trees) || row.trees.length > 60 || !Number.isSafeInteger(row.queuedAt)) throw new Error('Invalid account retirement');
      const lease = capability();
      tx.update(ref, { stage: 'processing', lease, nextAttemptAt: at + 2 * minute });
      return { ...row, lease, ref, uid: ref.id };
    });
  }

  async function advance(row, operation) {
    return firestore.runTransaction(async tx => {
      const current = (await tx.get(row.ref)).data();
      if (current?.stage !== 'processing' || current.lease !== row.lease || current.nextAttemptAt <= now()) return false;
      await operation(tx);
      return true;
    });
  }
  const soon = (tx, row) => tx.update(row.ref, { nextAttemptAt: now(), lease: null });

  async function serviceOne(row) {
    if (row.type === 'automatic' && row.confirmAppleRetirement === true) {
      // The nominated row fences writes while the worker confirms the latest authority.
      // Removing it here releases that fence before any user data has been removed.
      await advance(row, async tx => {
        const decision = await inspect(tx, row.uid, 'automatic', now(), false);
        if (decision.status !== 'ready' || !await hasCurrentAppleProof(row.uid, row.identityDigest, decision.appleProof)) {
          tx.delete(row.ref);
          return;
        }
        const trees = applySharing(tx, row.uid, decision.sharing);
        tx.update(accounts.doc(row.uid), { nextDormancyCheckAt: null });
        tx.update(row.ref, { trees, confirmAppleRetirement: false, nextAttemptAt: now(), lease: null });
      });
      return;
    }
    const user = await readUser(row.uid);
    if (user && authIdentity(user).digest !== row.identityDigest) throw new Error('Account identity changed during retirement');
    if (row.awaitingGroup) {
      await advance(row, async tx => {
        const sharing = await inspectSharing(firestore, tx, row.uid, now());
        if (sharing.reason || sharing.awaitingGroup) {
          tx.update(row.ref, { nextAttemptAt: now() + billingWindow, lease: null });
          return;
        }
        const trees = applySharing(tx, row.uid, sharing);
        tx.update(row.ref, { trees, awaitingGroup: false, nextAttemptAt: now(), lease: null });
      });
      return;
    }
    if (row.trees.length) {
      const [path, ...remaining] = row.trees;
      const [, collection, group, restoreCollection, userId] = /^(sharingGroups|sharingInvites)\/([A-Za-z0-9_.:@-]{1,200})(?:\/(accountDeviceRestores)\/([A-Za-z0-9_.:@-]{1,128}))?$/u.exec(path) ?? [];
      if (![ `privateCalendars/${row.uid}`, `privateGoogleTaskClaims/${row.uid}`, `sharingUsers/${row.uid}` ].includes(path)
        && (!group || restoreCollection && (collection !== 'sharingGroups' || userId !== row.uid))) throw new Error('Invalid retirement tree scope');
      const leaves = await tree.leafPaths(path);
      if (!leaves.length || leaves.length > 8 || leaves.some(item => item !== path && !item.startsWith(`${path}/`))) throw new Error('Invalid retirement leaf scope');
      await advance(row, async tx => {
        for (const leaf of leaves) tx.delete(firestore.doc(leaf));
        tx.update(row.ref, { ...((leaves.length === 1 && leaves[0] === path) && { trees: remaining }), nextAttemptAt: now(), lease: null });
      });
      return;
    }

    if (!row.analysisComplete) {
      await advance(row, async tx => {
        const [jobRows, admissionRows, deviceRows, global] = await Promise.all([
          tx.get(jobs(row.uid).limit(16).select('done', 'inputObject', 'inputManifest')),
          tx.get(admissions(row.uid).limit(16).select()), tx.get(ownedDevices(row.uid).limit(16).select()),
          tx.get(analysis.collection('control').doc('global')),
        ]);
        const active = global.get('active') ?? [];
        const at = now();
        if (active.some(item => item.owner === row.uid && !expiredUpload(item, at))
          || jobRows.docs.some(item => item.get('done') !== true || item.get('inputObject') || item.get('inputManifest'))) throw new Error('Analysis remains active');
        const remaining = active.filter(item => item.owner !== row.uid);
        if (remaining.length !== active.length) tx.update(global.ref, { active: remaining });
        for (const job of jobRows.docs) tx.delete(job.ref);
        // Keep the existing replay fence without its UID or previous job pointer.
        for (const admission of admissionRows.docs) tx.set(admission.ref, { expired: true });
        for (const device of deviceRows.docs) tx.update(device.ref, { firstAccountUid: '#retired' });
        if (!jobRows.size && !admissionRows.size && !deviceRows.size) {
          for (const ref of accountQuotaRefs(firestore, row.uid, row.queuedAt)) tx.delete(ref);
          tx.update(row.ref, { analysisComplete: true });
        }
        soon(tx, row);
      });
      return;
    }

    if (!row.billingComplete) {
      await advance(row, async tx => {
        const [purchaseRows, ackRows] = await Promise.all([
          tx.get(purchases.where('userId', '==', row.uid).limit(16)),
          tx.get(acknowledgements.where('userId', '==', row.uid).limit(16).select()),
        ]);
        for (const purchase of purchaseRows.docs) {
          const { store, terminalExpiresAt, encryptedProof } = purchase.data();
          if (store === 'google' && !encryptedProof && Number.isSafeInteger(terminalExpiresAt)
            && terminalExpiresAt > 0 && terminalExpiresAt <= now() - 60 * day) tx.delete(purchase.ref);
          else tx.set(purchase.ref, { detachedAt: now() });
          tx.delete(firestore.doc(`billingNotifications/${purchase.id}`));
        }
        for (const acknowledgement of ackRows.docs) tx.delete(acknowledgement.ref);
        if (!purchaseRows.size && !ackRows.size) {
          tx.delete(accounts.doc(row.uid));
          tx.delete(entitlementRef(row.uid));
          tx.update(row.ref, { billingComplete: true });
        }
        soon(tx, row);
      });
      return;
    }

    // A lease retry after a lost delete response verifies Auth absence and issues the same receipt.
    if (!await advance(row, async () => {})) return;
    if (user) {
      try { await auth.deleteUser(row.uid); } catch (error) { if (error?.code !== 'auth/user-not-found') throw error; }
      if (await readUser(row.uid)) throw new Error('Firebase account remains');
    }
    await advance(row, async tx => {
      const at = now();
      // Older Firebase ID tokens can still be valid in Rules even after Auth deletion.
      tx.set(row.ref, { schemaVersion: 1, stage: 'completed', nextAttemptAt: at + 2 * 60 * minute });
      if (row.receiptToken) tx.set(receiptRef(row.receiptToken), { status: 'completed', expiresAt: new Date(at + 30 * day) });
    });
  }

  async function workOnce() {
    const at = now();
    const rows = await retirements.where('nextAttemptAt', '<=', at).orderBy('nextAttemptAt').limit(1).select().get();
    const queued = rows.docs[0];
    if (queued) {
      const row = await claim(queued.ref, at);
      if (row) await serviceOne(row);
    }
    const expired = await receipts.where('expiresAt', '<=', new Date(at)).limit(4).select().get();
    if (expired.size) {
      const batch = firestore.batch();
      for (const row of expired.docs) batch.delete(row.ref, { lastUpdateTime: row.updateTime });
      await batch.commit();
    }
  }
  let automaticCursor;
  async function nominateAutomatic() {
    if (!automaticEnabled) return;
    const at = now();
    const due = accounts.where('accountRetirementEligibleAt', '>', 0).where('accountRetirementEligibleAt', '<=', at)
      .orderBy('accountRetirementEligibleAt').limit(4).select('accountRetirementEligibleAt');
    const rows = await (automaticCursor ? due.startAfter(automaticCursor) : due).get();
    automaticCursor = rows.size === 4 ? rows.docs.at(-1) : undefined;
    for (const account of rows.docs) {
      if (!uidPattern.test(account.id)) continue;
      const user = await readUser(account.id);
      if (!user || user.disabled) continue;
      let authState;
      try { authState = authIdentity(user); } catch { continue; }
      if (!authState.linked.size || authState.linked.has('apple.com') && !appleAutomaticEnabled) continue;
      await prepare(account.id, { ...authState, anonymous: false }, { type: 'automatic', commit: true });
    }
  }

  async function receiveAppleAccountNotification(_actor, input) {
    if (!cleanInput(input) || Object.keys(input).length !== 1 || !Object.hasOwn(input, 'payload')) refuse(400, 'invalid_request');
    let event;
    try {
      event = await verifyAppleNotification(input.payload);
    } catch (error) {
      if (error instanceof InvalidAppleAccountNotification) refuse(401, 'invalid_apple_notification');
      throw error;
    }
    const accepted = { status: 'accepted' };
    if (!event || event.audience !== appleNotificationAudience) return accepted;

    let user;
    try {
      user = await auth.getUserByProviderUid('apple.com', event.subject);
    } catch (error) {
      if (error?.code === 'auth/user-not-found') return accepted;
      throw error;
    }
    if (!user || user.disabled || !uidPattern.test(user.uid) || !appleEventFollowsAuthActivity(user, event.eventAt, now())) return accepted;
    let observed;
    try { observed = authIdentity(user); } catch { return accepted; }
    if (observed.linked.get('apple.com') !== event.subject) return accepted;

    const account = accounts.doc(user.uid);
    await firestore.runTransaction(async tx => {
      const [saved, retirement] = await Promise.all([tx.get(account), tx.get(retirements.doc(user.uid))]);
      if (saved.get('userId') !== user.uid || retirement.exists) return;
      const previous = saved.get('appleAccountDeletionProof');
      if (previous?.audience === event.audience && previous.identityDigest === observed.digest && previous.eventAt >= event.eventAt) return;
      tx.update(account, { appleAccountDeletionProof: { audience: event.audience, identityDigest: observed.digest, eventAt: event.eventAt } });
    });
    return accepted;
  }

  return {
    ...(verifyAppleNotification && { receiveAppleAccountNotification }),
    resolveAccountDeletionGroup: createAccountDeletionGroupAction({ firestore, retirements, identity, inspect, now, manualEnabled }),
    async readAccountDeletion(actor, input) {
      if (!manualEnabled) refuse(503, 'retry_later');
      if (!cleanInput(input) || Object.keys(input).length) refuse(400, 'invalid_request');
      return prepare(actor.uid, await identity(actor, false), { type: 'manual', commit: false });
    },
    async requestAccountDeletion(actor, input) {
      if (!manualEnabled) refuse(503, 'retry_later');
      if (!cleanInput(input) || Object.keys(input).some(key => key !== 'appleAuthorizationCode')
        || Object.hasOwn(input, 'appleAuthorizationCode') && (typeof input.appleAuthorizationCode !== 'string'
          || !appleCodePattern.test(input.appleAuthorizationCode))) refuse(400, 'invalid_request');
      const observed = await identity(actor, false);
      const preflight = await prepare(actor.uid, observed, { type: 'manual', commit: false });
      if (preflight.status === 'blocked') refuse(409, preflight.reason);
      if (preflight.status !== 'ready') return preflight;
      await identity(actor, true);
      const apple = observed.linked.get('apple.com');
      if (apple) {
        if (!input.appleAuthorizationCode) refuse(409, 'apple_revocation_required');
        try {
          await revokeApple(input.appleAuthorizationCode, apple);
        } catch {
          const saved = await retirements.doc(actor.uid).get();
          if (saved.exists) return savedStatus(saved.data());
          refuse(409, 'apple_revocation_required');
        }
      } else if (input.appleAuthorizationCode) refuse(400, 'invalid_request');
      const current = await identity(actor, true);
      if (current.digest !== observed.digest) refuse(403, 'identity_required');
      const result = await prepare(actor.uid, current, { type: 'manual', expectedApple: apple, commit: true });
      if (result.status === 'blocked') refuse(409, result.reason);
      return result;
    },
    async readAccountDeletionReceipt(_actor, input) {
      if (!cleanInput(input) || Object.keys(input).join(',') !== 'receiptToken' || typeof input.receiptToken !== 'string'
        || !receiptPattern.test(input.receiptToken)) refuse(400, 'invalid_request');
      const value = (await receiptRef(input.receiptToken).get()).data();
      if (value?.status === 'pending' || value?.status === 'completed' && value.expiresAt?.toMillis?.() > now()) return { status: value.status };
      refuse(404, 'not_found');
    },
    workOnce,
    nominateAutomatic,
  };
}
