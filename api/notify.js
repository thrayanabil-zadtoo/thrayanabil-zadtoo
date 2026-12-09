const crypto = require('crypto');

let _cachedWebPush = null;
async function getWebPush() {
  if (_cachedWebPush) return _cachedWebPush;
  let mod = null;
  try {
    mod = require('web-push');
  } catch {
    mod = await import('web-push');
  }
  const resolved = mod && typeof mod.setVapidDetails === 'function'
    ? mod
    : (mod && mod.default && typeof mod.default.setVapidDetails === 'function' ? mod.default : mod);
  if (!resolved || typeof resolved.setVapidDetails !== 'function' || typeof resolved.sendNotification !== 'function') {
    throw new Error('تعذر تحميل مكتبة web-push');
  }
  _cachedWebPush = resolved;
  return _cachedWebPush;
}

function setCorsHeaders(req, res) {
  const origin = req.headers.origin || '*';
  res.setHeader('Access-Control-Allow-Origin', origin);
  res.setHeader('Vary', 'Origin');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader(
    'Access-Control-Allow-Headers',
    'Content-Type, Authorization, x-zad-relay-secret'
  );
  res.setHeader('Cache-Control', 'no-store');
}

function getVapidConfig() {
  const publicKey = String(process.env.VAPID_PUBLIC_KEY || '')
    .trim()
    .replace(/^["']|["']$/g, '')
    .replace(/\s+/g, '');
  const privateKey = String(process.env.VAPID_PRIVATE_KEY || '')
    .trim()
    .replace(/^["']|["']$/g, '')
    .replace(/\s+/g, '');
  const subject = String(process.env.VAPID_SUBJECT || 'mailto:support@zadtoo.com').trim();
  const relaySecret = String(process.env.RELAY_SECRET || '').trim();

  let vapidReady = false;
  if (publicKey.length >= 80 && privateKey.length >= 30) {
    try {
      const padding = '='.repeat((4 - (publicKey.length % 4)) % 4);
      const b64 = (publicKey + padding).replace(/-/g, '+').replace(/_/g, '/');
      const raw = Buffer.from(b64, 'base64');
      vapidReady = raw.length === 65 && raw[0] === 0x04;
    } catch {
      vapidReady = false;
    }
  }

  return { publicKey, privateKey, subject, relaySecret, vapidReady };
}

function timingSafeMatch(expected, actual) {
  if (!expected) return true;
  if (!actual) return false;
  const a = Buffer.from(String(expected));
  const b = Buffer.from(String(actual));
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function sanitizeSubscription(sub) {
  if (!sub || typeof sub !== 'object') return null;
  const endpoint = typeof sub.endpoint === 'string' ? sub.endpoint.trim() : '';
  const p256dh = typeof sub.keys?.p256dh === 'string' ? sub.keys.p256dh.trim() : '';
  const auth = typeof sub.keys?.auth === 'string' ? sub.keys.auth.trim() : '';
  if (!endpoint.startsWith('https://') || !p256dh || !auth) return null;
  return {
    endpoint,
    ...(sub.expirationTime !== undefined ? { expirationTime: sub.expirationTime } : {}),
    keys: { p256dh, auth }
  };
}

function maskEndpoint(endpoint) {
  try {
    const u = new URL(endpoint);
    return {
      host: u.hostname,
      idSuffix: endpoint.length > 8 ? `...${endpoint.slice(-8)}` : '***'
    };
  } catch {
    return { host: 'unknown', idSuffix: '***' };
  }
}

module.exports = async function handler(req, res) {
  setCorsHeaders(req, res);

  if (req.method === 'OPTIONS') {
    res.status(204).end();
    return;
  }

  const cfg = getVapidConfig();

  if (req.method === 'GET') {
    res.status(200).json({
      ok: cfg.vapidReady,
      service: 'zad-push-relay',
      stateless: true,
      vapidReady: cfg.vapidReady,
      publicKey: cfg.vapidReady ? cfg.publicKey : '',
      requiresSecret: Boolean(cfg.relaySecret),
      message: cfg.vapidReady
        ? 'حلقة وصل الإشعارات تعمل بنجاح دون تخزين'
        : 'يرجى ضبط VAPID_PUBLIC_KEY و VAPID_PRIVATE_KEY في إعدادات Vercel'
    });
    return;
  }

  if (req.method !== 'POST') {
    res.status(405).json({ ok: false, error: 'Method Not Allowed' });
    return;
  }

  if (!cfg.vapidReady) {
    res.status(503).json({
      ok: false,
      error: 'مفاتيح VAPID غير مضبوطة في متغيرات البيئة على Vercel'
    });
    return;
  }

  let body = {};
  try {
    body = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {});
  } catch {
    res.status(400).json({ ok: false, error: 'صيغة JSON غير صالحة' });
    return;
  }
  const providedSecret =
    req.headers['x-zad-relay-secret'] ||
    (typeof body.secret === 'string' ? body.secret : '');

  if (cfg.relaySecret && !timingSafeMatch(cfg.relaySecret, providedSecret)) {
    res.status(401).json({ ok: false, error: 'رمز التحقق غير صحيح (Unauthorized)' });
    return;
  }

  const rawSubs = Array.isArray(body.subscriptions) ? body.subscriptions.slice(0, 25) : [];
  const validSubs = rawSubs.map(sanitizeSubscription).filter(Boolean);

  if (validSubs.length === 0) {
    res.status(200).json({
      ok: false,
      sent: 0,
      failed: 0,
      expiredEndpoints: [],
      results: [],
      error: 'لا توجد اشتراكات متصفح صالحة للإرسال'
    });
    return;
  }

  const rawPayloadObj = body.payload && typeof body.payload === 'object' ? body.payload : {};
  const safePhotoUrl = (val) => {
    const s = String(val || '').trim();
    return s && !s.startsWith('data:') ? s.slice(0, 300) : '';
  };
  const cleanSenderPhoto = safePhotoUrl(rawPayloadObj.senderPhoto);
  const cleanCallerPhoto = safePhotoUrl(rawPayloadObj.callerPhoto);
  const payloadObj = {
    type: String(rawPayloadObj.type || 'new_message').slice(0, 40),
    eventId: String(rawPayloadObj.eventId || `vrl_${Date.now()}`).slice(0, 80),
    title: String(rawPayloadObj.title || 'إشعار جديد').slice(0, 120),
    body: String(rawPayloadObj.body || 'لديك إشعار جديد').slice(0, 240),
    url: String(rawPayloadObj.url || '/').slice(0, 300),
    sentAt: String(rawPayloadObj.sentAt || Date.now()),
    ...(rawPayloadObj.messageId ? { messageId: String(rawPayloadObj.messageId).slice(0, 90) } : {}),
    ...(rawPayloadObj.requestId ? { requestId: String(rawPayloadObj.requestId).slice(0, 90) } : {}),
    ...(rawPayloadObj.storyId ? { storyId: String(rawPayloadObj.storyId).slice(0, 90) } : {}),
    ...(rawPayloadObj.conversationId ? { conversationId: String(rawPayloadObj.conversationId).slice(0, 90) } : {}),
    ...(rawPayloadObj.groupId ? { groupId: String(rawPayloadObj.groupId).slice(0, 90) } : {}),
    ...(rawPayloadObj.senderUid ? { senderUid: String(rawPayloadObj.senderUid).slice(0, 90) } : {}),
    ...(rawPayloadObj.senderName ? { senderName: String(rawPayloadObj.senderName).slice(0, 80) } : {}),
    ...(cleanSenderPhoto ? { senderPhoto: cleanSenderPhoto } : {}),
    ...(rawPayloadObj.receiverUid ? { receiverUid: String(rawPayloadObj.receiverUid).slice(0, 90) } : {}),
    ...(rawPayloadObj.callId ? { callId: String(rawPayloadObj.callId).slice(0, 90) } : {}),
    ...(rawPayloadObj.callerUid ? { callerUid: String(rawPayloadObj.callerUid).slice(0, 90) } : {}),
    ...(rawPayloadObj.callerName ? { callerName: String(rawPayloadObj.callerName).slice(0, 80) } : {}),
    ...(cleanCallerPhoto ? { callerPhoto: cleanCallerPhoto } : {}),
    ...(rawPayloadObj.status ? { status: String(rawPayloadObj.status).slice(0, 40) } : {})
  };

  let payloadStr = JSON.stringify(payloadObj);
  if (Buffer.byteLength(payloadStr, 'utf8') > 3500) {
    delete payloadObj.senderPhoto;
    delete payloadObj.callerPhoto;
    payloadObj.body = payloadObj.body.slice(0, 120);
    payloadStr = JSON.stringify(payloadObj);
  }

  const opts = body.options && typeof body.options === 'object' ? body.options : {};
  const defaultTtl = payloadObj.type === 'incoming_call' ? 45 : 86400;
  const ttl = Math.max(10, Math.min(86400, Number(opts.TTL || defaultTtl) || defaultTtl));
  const allowedUrgency = ['very-low', 'low', 'normal', 'high'];
  const urgency = allowedUrgency.includes(opts.urgency) ? opts.urgency : 'high';

  let webpush;
  try {
    webpush = await getWebPush();
    webpush.setVapidDetails(cfg.subject, cfg.publicKey, cfg.privateKey);
  } catch (err) {
    res.status(500).json({
      ok: false,
      error: `خطأ في إعداد مفاتيح VAPID: ${err?.message || 'غير معروف'}`
    });
    return;
  }

  let sent = 0;
  let failed = 0;
  const expiredEndpoints = [];
  const results = [];

  await Promise.all(
    validSubs.map(async (sub) => {
      const { host, idSuffix } = maskEndpoint(sub.endpoint);
      try {
        const pushRes = await webpush.sendNotification(sub, payloadStr, {
          TTL: ttl,
          urgency
        });
        sent++;
        results.push({
          channel: 'webpush',
          hostOrSource: host,
          idSuffix,
          ok: true,
          statusCode: Number(pushRes?.statusCode || 201)
        });
      } catch (err) {
        failed++;
        const statusCode = Number(err?.statusCode || err?.status || 0) || undefined;
        const errMsg = String(err?.body || err?.message || 'Push send failed');
        if (statusCode === 404 || statusCode === 410 || (statusCode === 403 && /vapid/i.test(errMsg))) {
          expiredEndpoints.push(sub.endpoint);
        }
        results.push({
          channel: 'webpush',
          hostOrSource: host,
          idSuffix,
          ok: false,
          statusCode,
          errorCode: statusCode ? `HTTP_${statusCode}` : 'WEBPUSH_ERR',
          errorReason: String(err?.body || err?.message || 'Push send failed').slice(0, 140)
        });
      }
    })
  );

  res.status(200).json({
    ok: sent > 0,
    stateless: true,
    sent,
    failed,
    expiredEndpoints,
    results
  });
};
