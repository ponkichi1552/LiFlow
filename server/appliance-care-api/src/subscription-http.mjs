import { authenticateFirebaseUser } from './public-access.mjs';
import { SubscriptionError, subscriptionHash } from './subscription-service.mjs';
import { createFixedWindowRateLimit } from './rate-limit.mjs';

/** Mounted on the existing API listener, before AI/device admission. Buying/restoring must remain usable without AI. */
export function createSubscriptionHttp({ service, providers, appleSandboxProvider, verifyIdToken }) {
  const allowUser = createFixedWindowRateLimit({ limit: 30, maximumKeys: 5000 });
  return {
    service,
    async handle(request, response, url) {
      if (!url.pathname.startsWith('/api/subscriptions/')) return false;
      const send = (status, body) => {
        response.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
        response.end(JSON.stringify(body));
      };
      const body = async () => {
        if (!/^application\/json(?:\s*;|$)/iu.test(request.headers['content-type'] ?? '')) throw new SubscriptionError(415, 'INVALID_REQUEST', 'JSON形式で送信してください。');
        let length = 0; const chunks = [];
        for await (const chunk of request) {
          length += chunk.length;
          if (length > 100_000) throw new SubscriptionError(413, 'INVALID_REQUEST', '購入情報が大きすぎます。');
          chunks.push(chunk);
        }
        try { return JSON.parse(Buffer.concat(chunks).toString()); }
        catch { throw new SubscriptionError(400, 'INVALID_REQUEST', '購入情報の形式を確認してください。'); }
      };
      const notificationStore = /^\/api\/subscriptions\/notifications\/(apple|apple-sandbox|google)$/u.exec(url.pathname)?.[1];
      if (request.method === 'POST' && notificationStore) {
        const store = notificationStore === 'google' ? 'google' : 'apple';
        const provider = notificationStore === 'apple-sandbox' ? appleSandboxProvider : providers[store];
        if (!provider?.notification) throw new SubscriptionError(503, 'STORE_NOT_CONFIGURED', '購入確認は準備中です。');
        const notification = await body();
        const purchase = await provider.notification(notification, request.headers);
        if (purchase) {
          const event = subscriptionHash(store === 'apple' ? notification.signedPayload : notification.message.data);
          if (typeof purchase === 'string') await service.reconcile(store, purchase, event);
          else await service.reconcile(store, purchase.purchaseId, event, purchase);
        }
        send(200, { received: true }); return true;
      }
      const readStatus = request.method === 'GET' && url.pathname === '/api/subscriptions/status';
      const verifyPurchase = request.method === 'POST' && url.pathname === '/api/subscriptions/verify';
      if (!readStatus && !verifyPurchase) {
        send(404, { code: 'NOT_FOUND', message: '購入の確認先が見つかりません。' });
        return true;
      }
      const { uid } = await authenticateFirebaseUser(request, verifyIdToken);
      if (!allowUser(uid)) throw new SubscriptionError(429, 'RATE_LIMITED', '契約の確認が多すぎます。少し待ってから再試行してください。');
      const value = readStatus ? await service.status(uid, url.searchParams.get('refresh') === 'true') : await service.verify(uid, await body());
      send(200, readStatus ? { ...value, purchaseStores: { apple: Boolean(providers.apple), google: Boolean(providers.google) } } : value);
      return true;
    },
  };
}
