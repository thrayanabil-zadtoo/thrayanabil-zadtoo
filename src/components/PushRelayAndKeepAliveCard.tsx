import React, { useEffect, useState } from 'react';
import { Bell, CheckCircle2, RefreshCw, Send, ShieldCheck, AlertTriangle, Copy, Check } from 'lucide-react';
import { registerWebPushForDevice, isWebPushSupported } from '../utils/pushRelay';

interface PushRelayAdminProps {
  getAdminHeaders: () => Record<string, string>;
}

interface AdminRelayState {
  enabled: boolean;
  relayUrl: string;
  hasRelaySecret: boolean;
  lastDispatchedAt: string;
  lastError: string;
}

export const PushRelayAndKeepAliveCard: React.FC<PushRelayAdminProps> = ({ getAdminHeaders }) => {
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [subscribingDevice, setSubscribingDevice] = useState(false);
  const [copiedCron, setCopiedCron] = useState(false);

  const [config, setConfig] = useState<AdminRelayState>({
    enabled: false,
    relayUrl: '',
    hasRelaySecret: false,
    lastDispatchedAt: '',
    lastError: ''
  });
  const [relaySecretInput, setRelaySecretInput] = useState('');
  const [clearSecret, setClearSecret] = useState(false);
  const [relayHealth, setRelayHealth] = useState<{ ok: boolean; publicKey: string; message?: string }>({
    ok: false,
    publicKey: ''
  });
  const [subscribersCount, setSubscribersCount] = useState(0);
  const [keepAlive, setKeepAlive] = useState<{ lastPingAt: string | null; lastSource: string | null }>({
    lastPingAt: null,
    lastSource: null
  });
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const loadConfig = async () => {
    setLoading(true);
    try {
      const res = await fetch('/api/admin/push-relay/config', {
        headers: getAdminHeaders()
      });
      const data = await res.json();
      if (data?.ok) {
        setConfig({
          enabled: Boolean(data.config?.enabled),
          relayUrl: data.config?.relayUrl || '',
          hasRelaySecret: Boolean(data.config?.hasRelaySecret),
          lastDispatchedAt: data.config?.lastDispatchedAt || '',
          lastError: data.config?.lastError || ''
        });
        setRelayHealth(data.relayHealth || { ok: false, publicKey: '' });
        setSubscribersCount(Number(data.subscribersCount || 0));
        setKeepAlive(data.keepAlive || { lastPingAt: null, lastSource: null });
      }
    } catch (_e) {
      // Ignore transient error
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadConfig();
  }, []);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setFeedback(null);
    try {
      const res = await fetch('/api/admin/push-relay/config', {
        method: 'POST',
        headers: getAdminHeaders(),
        body: JSON.stringify({
          enabled: config.enabled,
          relayUrl: config.relayUrl.trim(),
          relaySecret: clearSecret ? '__CLEAR__' : relaySecretInput.trim() || undefined
        })
      });
      const data = await res.json();
      if (!res.ok || !data?.ok) {
        setFeedback({ type: 'err', text: data?.error || 'تعذر حفظ إعدادات حلقة الوصل' });
        return;
      }
      setConfig({
        enabled: Boolean(data.config?.enabled),
        relayUrl: data.config?.relayUrl || '',
        hasRelaySecret: Boolean(data.config?.hasRelaySecret),
        lastDispatchedAt: data.config?.lastDispatchedAt || '',
        lastError: data.config?.lastError || ''
      });
      setRelayHealth(data.relayHealth || { ok: false, publicKey: '' });
      setSubscribersCount(Number(data.subscribersCount || 0));
      setRelaySecretInput('');
      setClearSecret(false);
      setFeedback({
        type: data.relayHealth?.ok ? 'ok' : 'err',
        text: data.relayHealth?.ok
          ? 'تم حفظ الإعدادات والتحقق من جاهزية Vercel Relay بنجاح!'
          : `تم الحفظ، لكن فحص Vercel Relay أظهر: ${data.relayHealth?.message || 'تحقق من متغيرات VAPID على Vercel'}`
      });
    } catch (err: any) {
      setFeedback({ type: 'err', text: err?.message || 'خطأ في الاتصال بالسيرفر' });
    } finally {
      setSaving(false);
    }
  };

  const handleSubscribeAdminDevice = async () => {
    setSubscribingDevice(true);
    setFeedback(null);
    try {
      const res = await registerWebPushForDevice('Admin Device');
      if (res.ok) {
        setFeedback({ type: 'ok', text: 'تم تسجيل هذا الجهاز لاستقبال إشعارات الخلفية بنجاح!' });
        await loadConfig();
      } else {
        setFeedback({ type: 'err', text: res.error || 'تعذر تفعيل الإشعارات على هذا الجهاز' });
      }
    } finally {
      setSubscribingDevice(false);
    }
  };

  const handleSendTestPush = async () => {
    setTesting(true);
    setFeedback(null);
    try {
      const res = await fetch('/api/admin/push-relay/test', {
        method: 'POST',
        headers: getAdminHeaders()
      });
      const data = await res.json();
      if (res.ok && data?.ok) {
        setFeedback({ type: 'ok', text: `تم إرسال إشعار اختبار بنجاح إلى ${data.sent || 1} جهاز!` });
      } else {
        setFeedback({ type: 'err', text: data?.error || 'فشل إرسال إشعار الاختبار' });
      }
    } finally {
      setTesting(false);
    }
  };

  const handleCopySharedCronUrl = () => {
    const sharedCron = 'https://ais-pre-vplsbzvt35dzg6l6qdryd4-317188159968.europe-west2.run.app/api/cron-tick';
    navigator.clipboard.writeText(sharedCron).catch(() => {});
    setCopiedCron(true);
    setTimeout(() => setCopiedCron(false), 2000);
  };

  return (
    <div className="p-4 bg-[#0B0F17] border border-sky-500/30 rounded-xl space-y-4 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Bell className="w-4 h-4 text-sky-400" />
          <span className="font-bold text-slate-100">
            إيقاظ السيرفر عبر GitHub Actions + إشعارات الهاتف (Vercel Web Push Relay)
          </span>
        </div>
        <button
          type="button"
          onClick={loadConfig}
          disabled={loading}
          className="px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 flex items-center gap-1 cursor-pointer"
        >
          <RefreshCw className={`w-3 h-3 ${loading ? 'animate-spin' : ''}`} />
          <span>تحديث</span>
        </button>
      </div>

      {/* GitHub Keep-Alive Status */}
      <div className="p-3 rounded-lg bg-slate-900/90 border border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="space-y-1">
          <div className="font-semibold text-emerald-400 flex items-center gap-1.5">
            <CheckCircle2 className="w-3.5 h-3.5" />
            <span>ملف الإيقاظ التلقائي (.github/workflows/keep-alive.yml) جاهز في المشروع</span>
          </div>
          <p className="text-slate-400 leading-relaxed">
            عند رفع المشروع على GitHub، سيقوم GitHub Actions تلقائياً كل 5 دقائق (الإثنين–الجمعة) بإيقاظ السيرفر عبر <code className="text-sky-300">/api/cron-tick</code> لمنع توقف الإشارات دون فتح بيئة العمل.
            {keepAlive.lastPingAt ? (
              <span className="block text-emerald-300 mt-1">
                آخر نبض إيقاظ مستلم: {new Date(keepAlive.lastPingAt).toLocaleString('ar-EG', { timeZone: 'Africa/Cairo' })}
              </span>
            ) : (
              <span className="block text-amber-300 mt-1">
                لم يستقبل هذا السيرفر نبضاً خارجياً بعد — تأكد من رفع المستودع على GitHub وتفعيل Actions.
              </span>
            )}
          </p>
        </div>
        <button
          type="button"
          onClick={handleCopySharedCronUrl}
          className="px-3 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-sky-300 border border-slate-700 flex items-center gap-1.5 shrink-0 cursor-pointer"
        >
          {copiedCron ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
          <span>{copiedCron ? 'تم نسخ رابط Shared' : 'نسخ رابط الإيقاظ العام'}</span>
        </button>
      </div>

      {/* Vercel Push Relay Configuration Form */}
      <form onSubmit={handleSave} className="space-y-3 pt-1">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <label className="flex items-center gap-2 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={config.enabled}
              onChange={(e) => setConfig((prev) => ({ ...prev, enabled: e.target.checked }))}
              className="w-4 h-4 accent-sky-500 rounded"
            />
            <span className="font-semibold text-slate-200">
              تفعيل إرسال إشعارات الخلفية (Web Push) عند كل إشارة ونتيجة عبر Vercel
            </span>
          </label>

          <div className="flex items-center gap-2 text-[11px]">
            <span
              className={`px-2 py-0.5 rounded-full font-semibold ${
                relayHealth.ok
                  ? 'bg-emerald-500/15 text-emerald-300 border border-emerald-500/30'
                  : 'bg-amber-500/15 text-amber-300 border border-amber-500/30'
              }`}
            >
              {relayHealth.ok ? 'Vercel Relay متصل وجاهز' : 'Vercel Relay غير مربوط بعد'}
            </span>
            <span className="px-2 py-0.5 rounded-full bg-slate-800 text-slate-300 border border-slate-700">
              الأجهزة المشتركة: {subscribersCount}
            </span>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div className="space-y-1">
            <label className="block text-slate-400">رابط خدمة Vercel (Endpoint URL)</label>
            <input
              type="url"
              dir="ltr"
              placeholder="https://zad-push-relay.vercel.app/api/notify"
              value={config.relayUrl}
              onChange={(e) => setConfig((prev) => ({ ...prev, relayUrl: e.target.value }))}
              className="w-full px-3 py-2 rounded-lg bg-slate-900 border border-slate-700 text-slate-100 placeholder-slate-500 focus:outline-none focus:border-sky-500"
            />
          </div>

          <div className="space-y-1">
            <label className="block text-slate-400">
              رمز الحماية RELAY_SECRET (اختياري — {config.hasRelaySecret ? 'محفوظ حالياً' : 'غير مضبوط'})
            </label>
            <div className="flex gap-2">
              <input
                type="password"
                dir="ltr"
                placeholder={config.hasRelaySecret ? '•••••••• (اتركه فارغاً للإبقاء عليه)' : 'أدخل RELAY_SECRET إن وُجد في Vercel'}
                value={relaySecretInput}
                onChange={(e) => {
                  setRelaySecretInput(e.target.value);
                  setClearSecret(false);
                }}
                className="w-full px-3 py-2 rounded-lg bg-slate-900 border border-slate-700 text-slate-100 placeholder-slate-500 focus:outline-none focus:border-sky-500"
              />
              {config.hasRelaySecret && (
                <button
                  type="button"
                  onClick={() => {
                    setRelaySecretInput('');
                    setClearSecret(true);
                  }}
                  className={`px-2.5 py-2 rounded-lg border shrink-0 cursor-pointer ${
                    clearSecret
                      ? 'bg-rose-500/20 border-rose-500/40 text-rose-300'
                      : 'bg-slate-800 border-slate-700 text-slate-300 hover:bg-slate-700'
                  }`}
                >
                  مسح
                </button>
              )}
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="submit"
            disabled={saving}
            className="px-4 py-2 rounded-lg bg-sky-600 hover:bg-sky-500 text-white font-bold flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
          >
            <ShieldCheck className="w-3.5 h-3.5" />
            <span>{saving ? 'جاري الحفظ والفحص...' : 'حفظ وفحص الاتصال'}</span>
          </button>

          {isWebPushSupported() && (
            <button
              type="button"
              onClick={handleSubscribeAdminDevice}
              disabled={subscribingDevice || !relayHealth.ok || !config.enabled}
              className="px-3.5 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-emerald-300 border border-slate-700 font-semibold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              <Bell className="w-3.5 h-3.5" />
              <span>{subscribingDevice ? 'جاري التفعيل...' : 'تفعيل الإشعارات على هذا الجهاز'}</span>
            </button>
          )}

          <button
            type="button"
            onClick={handleSendTestPush}
            disabled={testing || !relayHealth.ok || !config.enabled || subscribersCount === 0}
            className="px-3.5 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white font-semibold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
          >
            <Send className="w-3.5 h-3.5" />
            <span>{testing ? 'جاري الإرسال...' : 'إرسال إشعار اختبار'}</span>
          </button>
        </div>

        {config.lastError && (
          <div className="p-2.5 rounded-lg bg-rose-950/40 border border-rose-500/30 text-rose-300 flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <span>آخر خطأ Push Relay: {config.lastError}</span>
          </div>
        )}

        {feedback && (
          <div
            className={`p-2.5 rounded-lg border ${
              feedback.type === 'ok'
                ? 'bg-emerald-950/40 border-emerald-500/30 text-emerald-300'
                : 'bg-rose-950/40 border-rose-500/30 text-rose-300'
            }`}
          >
            {feedback.text}
          </div>
        )}
      </form>
    </div>
  );
};
