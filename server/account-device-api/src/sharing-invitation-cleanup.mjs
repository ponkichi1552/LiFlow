const requestBatch = 32;
const oldestTimestamp = new Date('0001-01-01T00:00:00.000Z');

export function nextSharingInvitation(firestore) {
  return firestore.collection('sharingInvites').where('expiresAt', '>=', oldestTimestamp).orderBy('expiresAt').limit(1);
}

/** Re-read the invitation and erase its direct requests before removing the parent. */
export function eraseExpiredSharingInvitation(firestore, ref) {
  return firestore.runTransaction(async transaction => {
    const [invite] = await transaction.getAll(ref, { fieldMask: ['expiresAt'] });
    const expiry = invite.get('expiresAt');
    if (typeof expiry?.toMillis !== 'function') return { deleted: 0, retryIn: null };

    // Use Firestore's time so a fast worker clock cannot erase a still-valid invitation.
    const readAt = invite.readTime;
    const untilExpiry = (expiry.seconds - readAt.seconds) * 1000 + (expiry.nanoseconds - readAt.nanoseconds) / 1e6;
    if (untilExpiry > 0) return { deleted: 0, retryIn: Math.ceil(untilExpiry) };

    const requests = await transaction.get(ref.collection('requests').limit(requestBatch + 1).select());
    const moreRequests = requests.size > requestBatch;
    for (const request of requests.docs.slice(0, requestBatch)) transaction.delete(request.ref);
    if (!moreRequests) transaction.delete(ref);
    return { deleted: Math.min(requests.size, requestBatch) + Number(!moreRequests), retryIn: moreRequests ? 50 : null };
  });
}
