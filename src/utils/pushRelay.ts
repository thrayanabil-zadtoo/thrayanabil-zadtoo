export interface PushRelayPublicStatus {
  ok: boolean;
  enabled: boolean;
  relayReady: boolean;
  publicKey: string;
  subscribersCount: number;
  lastDispatchedAt?: string;
  lastError?: string;
}

function urlBase64ToUint8Array(base64String: string): Uint8Array {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = atob(base64);
  const outputArray = new Uint8Array(rawData.length);
  for (let i = 0; i < rawData.length; ++i) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}

function uint8ArrayToBase64Url(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  let binary = '';
  for (let i = 0; i < bytes.byteLength; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function isWebPushSupported(): boolean {
  return (
    typeof window !== 'undefined' &&
    'serviceWorker' in navigator &&
    'PushManager' in window &&
    'Notification' in window
  );
}

export async function fetchPushRelayStatus(): Promise<PushRelayPublicStatus> {
  const res = await fetch('/api/push-relay/status');
  return res.json();
}

export async function getCurrentBrowserPushSubscription(): Promise<PushSubscription | null> {
  if (!isWebPushSupported()) return null;
  try {
    const reg = await navigator.serviceWorker.getRegistration('/');
    if (!reg) return null;
    return await reg.pushManager.getSubscription();
  } catch {
    return null;
  }
}

export async function registerWebPushForDevice(label = 'ZAD FX Device'): Promise<{
  ok: boolean;
  error?: string;
  endpoint?: string;
}> {
  if (!isWebPushSupported()) {
    return {
      ok: false,
      error: 'هذا المتصفح لا يدعم إشعارات الخلفية (على الآيفون يجب إضافة الموقع للشاشة الرئيسية أولاً)'
    };
  }

  const permission = await Notification.requestPermission();
  if (permission !== 'granted') {
    return { ok: false, error: 'لم يتم منح إذن الإشعارات في المتصفح' };
  }

  const status = await fetchPushRelayStatus();
  if (!status.ok || !status.enabled || !status.relayReady || !status.publicKey) {
    return {
      ok: false,
      error: 'خدمة إشعارات الخلفية (Vercel Relay) غير مفعلة أو غير جاهزة بعد من لوحة المشرف'
    };
  }

  const reg = await navigator.serviceWorker.register('/sw.js', { scope: '/' });
  await navigator.serviceWorker.ready;

  // Auto-heal VAPID key mismatch (avoids HTTP 403 when keys are rotated on Vercel)
  let sub = await reg.pushManager.getSubscription();
  if (sub && sub.options && sub.options.applicationServerKey) {
    const existingKey = uint8ArrayToBase64Url(sub.options.applicationServerKey);
    if (existingKey !== status.publicKey) {
      await sub.unsubscribe().catch(() => {});
      sub = null;
    }
  }

  if (!sub) {
    const appServerKey = urlBase64ToUint8Array(status.publicKey);
    sub = await reg.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: appServerKey.buffer as ArrayBuffer
    });
  }

  const subJson = sub.toJSON();
  const saveRes = await fetch('/api/push-relay/subscribe', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      subscription: subJson,
      vapidPublicKey: status.publicKey,
      label
    })
  });
  const saveData = await saveRes.json();
  if (!saveRes.ok || !saveData.ok) {
    return { ok: false, error: saveData.error || 'تعذر حفظ اشتراك الإشعارات في الخادم' };
  }

  return { ok: true, endpoint: subJson.endpoint };
}

export async function unregisterWebPushForDevice(): Promise<boolean> {
  const sub = await getCurrentBrowserPushSubscription();
  if (!sub) return true;
  const endpoint = sub.endpoint;
  await sub.unsubscribe().catch(() => {});
  await fetch('/api/push-relay/unsubscribe', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ endpoint })
  }).catch(() => {});
  return true;
}
