import React, { useState, useEffect, useCallback } from 'react';
import { RefreshCw, CheckCircle2, XCircle, Globe, Server, Copy, Check, ArrowRight, Key } from 'lucide-react';
import { fetchRobotFeedFromFirestore } from '../firebase';

interface RobotBrowserCheckViewProps {
  initialKey: string;
  onExitCheck: () => void;
}

interface EndpointCheckState {
  status: 'idle' | 'checking' | 'connected' | 'rejected' | 'unavailable';
  message: string;
  payload?: any;
}

function cleanRobotKey(raw: string): string {
  return String(raw || '')
    .replace(/[\s\u200B-\u200F\u202A-\u202E\uFEFF]+/g, '')
    .trim()
    .toUpperCase();
}

export const RobotBrowserCheckView: React.FC<RobotBrowserCheckViewProps> = ({
  initialKey,
  onExitCheck
}) => {
  const [inputKey, setInputKey] = useState<string>(() => cleanRobotKey(initialKey));
  const [activeCheckedKey, setActiveCheckedKey] = useState<string>(() => cleanRobotKey(initialKey));
  const [isChecking, setIsChecking] = useState<boolean>(false);
  const [lastCheckedAt, setLastCheckedAt] = useState<string>('');
  const [copied, setCopied] = useState<boolean>(false);

  const [cloudState, setCloudState] = useState<EndpointCheckState>({
    status: 'idle',
    message: 'بانتظار بدء الفحص...'
  });
  const [serverState, setServerState] = useState<EndpointCheckState>({
    status: 'idle',
    message: 'بانتظار بدء الفحص...'
  });

  const runCheck = useCallback(async (keyToVerify: string) => {
    const cleaned = cleanRobotKey(keyToVerify);
    setActiveCheckedKey(cleaned);

    if (!cleaned) {
      const emptyMsg = 'يرجى إدخال مفتاح العضو (API Key) للتحقق من الاتصال.';
      setCloudState({ status: 'rejected', message: emptyMsg });
      setServerState({ status: 'rejected', message: emptyMsg });
      return;
    }

    setIsChecking(true);
    setCloudState({ status: 'checking', message: 'جاري فحص السحابة الدائمة (Firestore)...' });
    setServerState({ status: 'checking', message: 'جاري فحص الخادم المباشر...' });

    const cloudPromise = fetchRobotFeedFromFirestore(cleaned)
      .then((res): EndpointCheckState => {
        if (res && res.authorized === true) {
          return {
            status: 'connected',
            message: `متصل ومفعّل في السحابة (${res.member?.name || 'عضو ZAD FX'})`,
            payload: res
          };
        }
        return {
          status: 'rejected',
          message: res?.error || 'المفتاح غير مسجل أو غير مزامن في السحابة الدائمة بعد.',
          payload: res
        };
      })
      .catch((): EndpointCheckState => ({
        status: 'unavailable',
        message: 'تعذر الوصول إلى خدمة السحابة حالياً.'
      }));

    const serverPromise = (async (): Promise<EndpointCheckState> => {
      const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
      const timer = ctrl ? setTimeout(() => ctrl.abort(), 4500) : null;
      try {
        const res = await fetch(`/api/quotex-robot/feed?apiKey=${encodeURIComponent(cleaned)}`, {
          cache: 'no-store',
          signal: ctrl ? ctrl.signal : undefined
        });
        if (timer) clearTimeout(timer);
        const ct = res.headers.get('content-type') || '';
        if (!ct.includes('application/json')) {
          return {
            status: 'unavailable',
            message: 'الرابط الحالي استضافة ثابتة (fx.zadtoo.com) — يعتمد الفحص هنا على السحابة مباشرة.'
          };
        }
        const data = await res.json().catch(() => null);
        if (data && data.authorized === true) {
          return {
            status: 'connected',
            message: `متصل ومفعّل على الخادم (${data.member?.name || 'عضو ZAD FX'})`,
            payload: data
          };
        }
        return {
          status: 'rejected',
          message: data?.error || 'غير مسجل أو غير مصرح له على هذا الخادم.',
          payload: data
        };
      } catch (_err) {
        if (timer) clearTimeout(timer);
        return {
          status: 'unavailable',
          message: 'تعذر الاتصال بنقطة الخادم المباشر على هذا النطاق.'
        };
      }
    })();

    const [cloudRes, serverRes] = await Promise.all([cloudPromise, serverPromise]);
    setCloudState(cloudRes);
    setServerState(serverRes);
    setLastCheckedAt(
      new Date().toLocaleTimeString('ar-EG', {
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit'
      })
    );
    setIsChecking(false);

    if (typeof window !== 'undefined') {
      try {
        const url = new URL(window.location.href);
        url.searchParams.set('robotCheck', cleaned);
        window.history.replaceState({}, '', url.toString());
      } catch (_e) {}
    }
  }, []);

  useEffect(() => {
    runCheck(initialKey);
  }, [initialKey, runCheck]);

  const isOverallConnected = cloudState.status === 'connected' || serverState.status === 'connected';
  const authorizedPayload =
    (cloudState.status === 'connected' ? cloudState.payload : null) ||
    (serverState.status === 'connected' ? serverState.payload : null);
  const memberInfo = authorizedPayload?.member;
  const activeSignal = authorizedPayload?.activeSignal;

  const shareUrl =
    typeof window !== 'undefined'
      ? `${window.location.origin}/?robotCheck=${encodeURIComponent(activeCheckedKey || inputKey)}`
      : `https://fx.zadtoo.com/?robotCheck=${encodeURIComponent(activeCheckedKey || inputKey)}`;

  const isStaticHost =
    typeof window !== 'undefined' &&
    /(?:zadtoo\.com|\.web\.app|\.firebaseapp\.com)(?:$|[:/])/i.test(window.location.hostname);

  const handleCopyUrl = () => {
    navigator.clipboard.writeText(shareUrl);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  return (
    <div dir="rtl" className="min-h-screen bg-[#0B0F17] text-slate-100 p-4 sm:p-8 flex items-center justify-center">
      <div className="w-full max-w-2xl bg-[#111827] border-2 rounded-2xl shadow-2xl overflow-hidden transition-colors border-slate-700">
        {/* Top Banner */}
        <div
          className={`p-5 sm:p-6 border-b flex flex-wrap items-center justify-between gap-3 ${
            isChecking
              ? 'bg-sky-950/50 border-sky-500/40'
              : isOverallConnected
              ? 'bg-emerald-950/60 border-emerald-500/50'
              : 'bg-rose-950/60 border-rose-500/50'
          }`}
        >
          <div className="flex items-center gap-3">
            {isChecking ? (
              <RefreshCw className="w-8 h-8 text-sky-400 animate-spin shrink-0" />
            ) : isOverallConnected ? (
              <CheckCircle2 className="w-8 h-8 text-emerald-400 shrink-0" />
            ) : (
              <XCircle className="w-8 h-8 text-rose-400 shrink-0" />
            )}
            <div>
              <h1 className="text-lg sm:text-xl font-black text-white">
                {isChecking
                  ? '🟡 جاري فحص الاتصال بالخادم والسحابة...'
                  : isOverallConnected
                  ? '🟢 يوجد اتصال — تم التحقق والربط بنجاح'
                  : '🔴 غير متصل — تعذر التحقق من صلاحية المفتاح'}
              </h1>
              <p className="text-xs text-slate-300 mt-0.5">
                {isChecking
                  ? 'يتم الآن فحص المفتاح في السحابة الدائمة وخادم الإشارات...'
                  : isOverallConnected
                  ? 'الاشتراك مفعّل وصالح لاستقبال الإشارات وتشغيل الروبوت العائم v5.5 فوراً.'
                  : 'المفتاح غير مسجل أو غير مفعّل أو لم يُرفع للسحابة بعد عبر حساب Google.'}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onExitCheck}
            className="px-3.5 py-2 bg-slate-800 hover:bg-slate-700 text-slate-200 rounded-xl text-xs font-bold cursor-pointer flex items-center gap-1.5 border border-slate-700"
          >
            <ArrowRight className="w-3.5 h-3.5" />
            <span>العودة للموقع</span>
          </button>
        </div>

        {/* Body */}
        <div className="p-5 sm:p-6 space-y-5">
          {/* Key Input + Check Button */}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              runCheck(inputKey);
            }}
            className="space-y-2"
          >
            <label className="block text-xs font-bold text-slate-300 flex items-center gap-1.5">
              <Key className="w-3.5 h-3.5 text-amber-400" />
              <span>مفتاح العضو (API Key) المطلوب فحص اتصاله:</span>
            </label>
            <div className="flex flex-wrap items-center gap-2">
              <input
                type="text"
                dir="ltr"
                value={inputKey}
                onChange={(e) => setInputKey(e.target.value)}
                placeholder="QX-ZAD-XXXX-XXXX-XXXX"
                className="flex-1 min-w-[200px] px-3.5 py-2.5 bg-[#070A10] border border-slate-700 focus:border-emerald-400 rounded-xl text-sm font-mono-num text-amber-300 font-bold outline-none"
              />
              <button
                type="submit"
                disabled={isChecking}
                className="px-4 py-2.5 bg-emerald-400 hover:bg-emerald-300 disabled:opacity-60 text-slate-950 font-extrabold rounded-xl text-xs cursor-pointer flex items-center gap-1.5 shadow"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${isChecking ? 'animate-spin' : ''}`} />
                <span>فحص الاتصال الآن ⚡</span>
              </button>
            </div>
          </form>

          {/* Dual Source Status Cards (Cloud + Live Express Server) */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div
              className={`p-3.5 rounded-xl border space-y-1.5 ${
                cloudState.status === 'connected'
                  ? 'bg-emerald-950/35 border-emerald-500/45'
                  : cloudState.status === 'rejected'
                  ? 'bg-rose-950/35 border-rose-500/45'
                  : 'bg-slate-900/80 border-slate-800'
              }`}
            >
              <div className="flex items-center justify-between text-xs font-bold">
                <span className="flex items-center gap-1.5 text-sky-300">
                  <Globe className="w-4 h-4" />
                  <span>السحابة الدائمة (fx.zadtoo.com)</span>
                </span>
                <span>
                  {cloudState.status === 'connected'
                    ? '🟢 متصل'
                    : cloudState.status === 'checking'
                    ? '🟡 جاري...'
                    : '🔴 غير متصل'}
                </span>
              </div>
              <p className="text-[11px] text-slate-300 leading-relaxed">{cloudState.message}</p>
            </div>

            <div
              className={`p-3.5 rounded-xl border space-y-1.5 ${
                serverState.status === 'connected'
                  ? 'bg-emerald-950/35 border-emerald-500/45'
                  : serverState.status === 'rejected'
                  ? 'bg-rose-950/35 border-rose-500/45'
                  : 'bg-slate-900/80 border-slate-800'
              }`}
            >
              <div className="flex items-center justify-between text-xs font-bold">
                <span className="flex items-center gap-1.5 text-emerald-300">
                  <Server className="w-4 h-4" />
                  <span>الخادم المباشر (Live API)</span>
                </span>
                <span>
                  {serverState.status === 'connected'
                    ? '🟢 متصل'
                    : serverState.status === 'checking'
                    ? '🟡 جاري...'
                    : serverState.status === 'unavailable'
                    ? '⚪ ثابت'
                    : '🔴 غير متصل'}
                </span>
              </div>
              <p className="text-[11px] text-slate-300 leading-relaxed">{serverState.message}</p>
            </div>
          </div>

          {/* Member Details if Authorized */}
          {isOverallConnected && memberInfo && (
            <div className="p-4 bg-[#070A10] border border-emerald-500/40 rounded-xl space-y-2.5 text-xs">
              <div className="flex justify-between items-center border-b border-slate-800 pb-2">
                <span className="text-slate-400">اسم العضو:</span>
                <strong className="text-sky-300 text-sm">{memberInfo.name}</strong>
              </div>
              <div className="flex justify-between items-center border-b border-slate-800 pb-2">
                <span className="text-slate-400">حالة الاشتراك:</span>
                <span className="px-2.5 py-0.5 rounded bg-emerald-500/20 text-emerald-300 font-bold">
                  {memberInfo.status} ✓
                </span>
              </div>
              <div className="flex justify-between items-center border-b border-slate-800 pb-2">
                <span className="text-slate-400">تاريخ الانتهاء:</span>
                <span className="font-mono-num text-emerald-300 font-bold">
                  {memberInfo.expiryDate} ({memberInfo.daysLeft} يوم متبقي)
                </span>
              </div>
              <div className="flex justify-between items-center border-b border-slate-800 pb-2">
                <span className="text-slate-400">وضع التداول الافتراضي:</span>
                <span className="font-bold text-amber-300">
                  {memberInfo.defaultMode === 'AUTO' ? '🤖 آلي (AUTO)' : '🖐️ يدوي (MANUAL)'}
                </span>
              </div>
              <div className="flex justify-between items-center">
                <span className="text-slate-400">الإشارة الحالية:</span>
                {activeSignal ? (
                  <span className="font-mono-num font-bold text-white">
                    {activeSignal.asset} ({activeSignal.direction}) • {activeSignal.entryTime} [{activeSignal.status}]
                  </span>
                ) : (
                  <span className="text-slate-400">جاري المسح / بانتظار الإشارة القادمة</span>
                )}
              </div>
            </div>
          )}

          {/* Shareable Link Box + Live Server Status Link */}
          <div className="p-3.5 bg-slate-900/90 border border-slate-800 rounded-xl space-y-2">
            <div className="flex items-center justify-between text-[11px] text-slate-400">
              <span>🔗 رابط الفحص المباشر في المتصفح:</span>
              {lastCheckedAt && <span className="font-mono-num">آخر فحص: {lastCheckedAt}</span>}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <input
                type="text"
                readOnly
                dir="ltr"
                value={shareUrl}
                className="flex-1 min-w-[200px] px-2.5 py-1.5 bg-[#070A10] border border-slate-800 rounded-lg text-[11px] font-mono-num text-sky-300"
              />
              <button
                type="button"
                onClick={handleCopyUrl}
                className="px-3 py-1.5 bg-slate-800 hover:bg-slate-700 text-white rounded-lg text-[11px] font-bold cursor-pointer flex items-center gap-1"
              >
                {copied ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                <span>{copied ? 'تم النسخ' : 'نسخ الرابط'}</span>
              </button>
              {!isStaticHost && activeCheckedKey && (
                <a
                  href={`/api/robot-status?apiKey=${encodeURIComponent(activeCheckedKey)}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="px-3 py-1.5 bg-sky-500/20 hover:bg-sky-500/30 text-sky-300 border border-sky-500/40 rounded-lg text-[11px] font-bold"
                >
                  فحص صفحة السيرفر Direct ↗
                </a>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};

export default RobotBrowserCheckView;

