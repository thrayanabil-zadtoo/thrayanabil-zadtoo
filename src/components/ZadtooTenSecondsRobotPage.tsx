import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  BarChart2,
  CheckCircle2,
  Clock,
  Crosshair,
  Layers,
  Minimize2,
  Maximize2,
  Pause,
  Play,
  RotateCcw,
  Send,
  ShieldCheck,
  TrendingUp,
  Zap
} from 'lucide-react';
import { TEN_SECONDS_BOT_VERSION } from '../types/tenSecondsLicense';
import {
  DEFAULT_TELEGRAM_SUPPORT_URL,
  extractTelegramHandle,
  normalizeTelegramSupportUrl
} from '../types/platformConfig';
import { submitPublicVisitorRegistration } from '../firebase';

interface ZadtooTenSecondsRobotPageProps {
  telegramSupportLink?: string;
}

interface SimTradeRecord {
  id: string;
  pair: string;
  timeframeLabel: string;
  direction: 'CALL' | 'PUT';
  stakeUsd: number;
  stepIndex: number;
  result: 'WIN' | 'LOSS';
  netDeltaUsd: number;
  timeStr: string;
}

const TIMEFRAMES: ReadonlyArray<{ sec: number; shortLabel: string; fullLabel: string; desc: string }> = [
  { sec: 5, shortLabel: '5ث', fullLabel: '5 ثوانٍ', desc: 'قنص خاطف فائق السرعة' },
  { sec: 10, shortLabel: '10ث', fullLabel: '10 ثوانٍ', desc: 'الفريم الذهبي الرئيسي للقناص' },
  { sec: 15, shortLabel: '15ث', fullLabel: '15 ثانية', desc: 'سكالبينج سريع ومتوازن' },
  { sec: 30, shortLabel: '30ث', fullLabel: '30 ثانية', desc: 'نصف دقيقة لتأكيد الاتجاه' },
  { sec: 60, shortLabel: '1د', fullLabel: 'دقيقة واحدة', desc: 'تداول كلاسيكي دقيق' },
  { sec: 120, shortLabel: '2د', fullLabel: 'دقيقتان', desc: 'فلترة عالية للتذبذب' },
  { sec: 180, shortLabel: '3د', fullLabel: '3 دقائق', desc: 'اقتناص ارتدادات واضحة' },
  { sec: 300, shortLabel: '5د', fullLabel: '5 دقائق', desc: 'استقرار طويل وتأكيد قوي' }
];

const BROKER_OPTIONS = [
  'Quotex (كيوتكس)',
  'Pocket Option (بوكيت أوبشن)',
  'IQ Option',
  'Olymp Trade',
  'Binomo',
  'بروكر آخر'
];

const DEMO_PAIRS = ['EUR/USD (OTC)', 'GBP/USD (OTC)', 'USD/JPY (OTC)', 'AUD/CAD (OTC)', 'EUR/GBP'];

export const ZadtooTenSecondsRobotPage: React.FC<ZadtooTenSecondsRobotPageProps> = ({
  telegramSupportLink = DEFAULT_TELEGRAM_SUPPORT_URL
}) => {
  const supportUrl = normalizeTelegramSupportUrl(telegramSupportLink || DEFAULT_TELEGRAM_SUPPORT_URL);
  const supportHandle = extractTelegramHandle(supportUrl, '@NBFX2021');
  const contactFormRef = useRef<HTMLDivElement | null>(null);

  // Interactive Simulator Controls
  const [timeframeSec, setTimeframeSec] = useState<number>(10);
  const [baseStake, setBaseStake] = useState<number>(5);
  const [compoundingEnabled, setCompoundingEnabled] = useState<boolean>(true);
  const [isAutoRunning, setIsAutoRunning] = useState<boolean>(false);
  const [hudFoldedPreview, setHudFoldedPreview] = useState<boolean>(false);
  const [compStep, setCompStep] = useState<number>(0);
  const [activeCountdown, setActiveCountdown] = useState<number | null>(null);
  const [pendingTradeMeta, setPendingTradeMeta] = useState<{
    pair: string;
    direction: 'CALL' | 'PUT';
    stake: number;
    step: number;
  } | null>(null);

  const [simTrades, setSimTrades] = useState<SimTradeRecord[]>([
    {
      id: 'init-1',
      pair: 'EUR/USD (OTC)',
      timeframeLabel: '10ث',
      direction: 'CALL',
      stakeUsd: 5,
      stepIndex: 0,
      result: 'WIN',
      netDeltaUsd: 4.5,
      timeStr: 'الآن'
    },
    {
      id: 'init-2',
      pair: 'GBP/USD (OTC)',
      timeframeLabel: '10ث',
      direction: 'PUT',
      stakeUsd: 10,
      stepIndex: 1,
      result: 'WIN',
      netDeltaUsd: 9.0,
      timeStr: 'منذ دقيقة'
    },
    {
      id: 'init-3',
      pair: 'GBP/USD (OTC)',
      timeframeLabel: '10ث',
      direction: 'PUT',
      stakeUsd: 5,
      stepIndex: 0,
      result: 'LOSS',
      netDeltaUsd: -5.0,
      timeStr: 'منذ دقيقة'
    }
  ]);

  // Lead Request Form State
  const [name, setName] = useState('');
  const [country, setCountry] = useState('');
  const [brokerType, setBrokerType] = useState(BROKER_OPTIONS[0]);
  const [telegramUsername, setTelegramUsername] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState('');
  const [submittedSuccess, setSubmittedSuccess] = useState(false);
  const [lastTrialSummary, setLastTrialSummary] = useState('');

  const currentStake = useMemo(() => {
    if (!compoundingEnabled) return baseStake;
    return Number((baseStake * Math.pow(2, compStep)).toFixed(2));
  }, [baseStake, compoundingEnabled, compStep]);

  const simSummary = useMemo(() => {
    let wins = 0;
    let losses = 0;
    let grossProfit = 0;
    let grossLoss = 0;
    for (const t of simTrades) {
      if (t.result === 'WIN') {
        wins++;
        grossProfit += t.netDeltaUsd;
      } else {
        losses++;
        grossLoss += Math.abs(t.netDeltaUsd);
      }
    }
    const netProfit = Number((grossProfit - grossLoss).toFixed(2));
    const total = wins + losses;
    const winRate = total > 0 ? Math.round((wins / total) * 100) : 0;
    return {
      wins,
      losses,
      total,
      winRate,
      grossProfit: Number(grossProfit.toFixed(2)),
      grossLoss: Number(grossLoss.toFixed(2)),
      netProfit
    };
  }, [simTrades]);

  const selectedTimeframeObj = useMemo(
    () => TIMEFRAMES.find((t) => t.sec === timeframeSec) || TIMEFRAMES[1],
    [timeframeSec]
  );

  // Resolve a simulated trade when countdown reaches 0
  const finalizeTrade = (meta: { pair: string; direction: 'CALL' | 'PUT'; stake: number; step: number }, tfShort: string) => {
    const isWin = Math.random() < (meta.step > 0 ? 0.84 : 0.76);
    const delta = isWin ? Number((meta.stake * 0.9).toFixed(2)) : -meta.stake;
    const now = new Date();
    const timeStr = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}:${String(now.getSeconds()).padStart(2, '0')}`;

    const record: SimTradeRecord = {
      id: `sim_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      pair: meta.pair,
      timeframeLabel: tfShort,
      direction: meta.direction,
      stakeUsd: meta.stake,
      stepIndex: meta.step,
      result: isWin ? 'WIN' : 'LOSS',
      netDeltaUsd: delta,
      timeStr
    };

    setSimTrades((prev) => [record, ...prev.slice(0, 14)]);
    if (isWin || !compoundingEnabled) {
      setCompStep(0);
    } else {
      setCompStep((prev) => (prev >= 2 ? 0 : prev + 1));
    }
  };

  const launchSimulatedSnipe = () => {
    if (pendingTradeMeta) return;
    const pair = DEMO_PAIRS[Math.floor(Math.random() * DEMO_PAIRS.length)];
    const direction: 'CALL' | 'PUT' = Math.random() > 0.48 ? 'CALL' : 'PUT';
    const stake = currentStake;
    const step = compoundingEnabled ? compStep : 0;
    const previewTicks = timeframeSec <= 10 ? timeframeSec : Math.min(8, Math.max(4, Math.round(timeframeSec / 15)));
    setPendingTradeMeta({ pair, direction, stake, step });
    setActiveCountdown(previewTicks);
  };

  useEffect(() => {
    if (activeCountdown === null || !pendingTradeMeta) return;
    if (activeCountdown <= 0) {
      const finished = pendingTradeMeta;
      setPendingTradeMeta(null);
      setActiveCountdown(null);
      finalizeTrade(finished, selectedTimeframeObj.shortLabel);
      return;
    }
    const timer = setTimeout(() => {
      setActiveCountdown((prev) => (prev !== null ? prev - 1 : null));
    }, 350);
    return () => clearTimeout(timer);
  }, [activeCountdown, pendingTradeMeta, selectedTimeframeObj.shortLabel]);

  useEffect(() => {
    if (!isAutoRunning) return;
    if (!pendingTradeMeta) {
      const t = setTimeout(() => {
        launchSimulatedSnipe();
      }, 650);
      return () => clearTimeout(t);
    }
  }, [isAutoRunning, pendingTradeMeta]);

  const handleResetSimulator = () => {
    setIsAutoRunning(false);
    setPendingTradeMeta(null);
    setActiveCountdown(null);
    setCompStep(0);
    setSimTrades([]);
  };

  const scrollToForm = () => {
    contactFormRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  const handleSubmitRequest = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError('');

    const cleanName = name.trim();
    const cleanCountry = country.trim();
    const cleanBroker = brokerType.trim();
    const cleanTg = telegramUsername.trim();

    if (cleanName.length < 2) {
      setFormError('يرجى إدخال الاسم الكامل');
      return;
    }
    if (cleanCountry.length < 2) {
      setFormError('يرجى كتابة الدولة');
      return;
    }
    if (!cleanBroker) {
      setFormError('يرجى اختيار نوع البروكر');
      return;
    }
    if (cleanTg.length < 3) {
      setFormError('يرجى إدخال معرف التليجرام الخاص بك (مثال: @username)');
      return;
    }

    setSubmitting(true);
    try {
      const normalizedTgHandle = cleanTg.startsWith('@')
        ? cleanTg
        : `@${cleanTg.replace(/^https?:\/\/t\.me\//i, '').replace(/^@+/, '')}`;
      const summaryText =
        `مرحباً، أطلب تجربة روبوت العشر ثواني مجاناً:\n` +
        `الاسم: ${cleanName}\n` +
        `الدولة: ${cleanCountry}\n` +
        `البروكر: ${cleanBroker}\n` +
        `التليجرام: ${normalizedTgHandle}`;

      let resp: Response | null = null;
      try {
        resp = await fetch('/api/ten-seconds-robot/request-trial', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            name: cleanName,
            country: cleanCountry,
            brokerType: cleanBroker,
            telegramUsername: cleanTg
          })
        });
      } catch (_netErr) {
        resp = null;
      }

      const ct = resp ? resp.headers.get('content-type') || '' : '';
      if (!resp || !ct.includes('application/json') || resp.status >= 500) {
        const cloudRes = await submitPublicVisitorRegistration({
          requestType: 'ten_seconds_trial',
          name: cleanName,
          country: cleanCountry,
          broker: cleanBroker,
          telegramUsername: normalizedTgHandle,
          subscriptionType: 'free_trial',
          planDuration: 'ten_seconds_trial',
          paymentMethod: 'نسخة مجانية روبوت 10 ثواني'
        });

        if (!cloudRes.ok) {
          setFormError(cloudRes.error || 'تعذر حفظ الطلب في السحابة، يرجى المحاولة مرة أخرى أو مراسلة المشرف.');
          return;
        }

        setLastTrialSummary(summaryText);
        setSubmittedSuccess(true);
        setName('');
        setCountry('');
        setTelegramUsername('');
        return;
      }

      const data = await resp.json().catch(() => null);
      if (!resp.ok || !data?.ok) {
        setFormError(data?.error || 'تعذر إرسال الطلب حالياً، يرجى المحاولة مرة أخرى');
        return;
      }
      setLastTrialSummary(summaryText);
      setSubmittedSuccess(true);
      setName('');
      setCountry('');
      setTelegramUsername('');
    } catch {
      setFormError('حدث خطأ في الاتصال بالخادم، حاول مجدداً');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#F8FAFC] text-slate-800 pb-16" dir="rtl">
      {/* Top Editorial Hero Section */}
      <section className="relative overflow-hidden bg-white border-b border-slate-200 pt-10 pb-12 lg:pt-14 lg:pb-16">
        <div className="absolute top-0 inset-x-0 h-80 bg-gradient-to-b from-amber-50/60 via-emerald-50/30 to-transparent pointer-events-none" />
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 relative z-10">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 lg:gap-10 items-center">
            <div className="lg:col-span-7 space-y-5 text-center lg:text-right">
              <div className="inline-flex items-center gap-2 text-xs font-extrabold text-amber-700 bg-amber-50 border border-amber-200 px-3 py-1 rounded-lg">
                <Zap className="w-3.5 h-3.5 text-amber-600" />
                <span>الإصدار v{TEN_SECONDS_BOT_VERSION} · فريمات 5 ثوانٍ حتى 5 دقائق</span>
              </div>

              <h1 className="text-3xl sm:text-4xl lg:text-5xl font-black text-slate-900 leading-[1.2] tracking-tight">
                روبوت العشر ثواني <span className="text-emerald-600">للقنص السريع</span>
              </h1>

              <p className="text-sm sm:text-base text-slate-600 leading-relaxed max-w-2xl mx-auto lg:mx-0">
                روبوت احترافي يقرأ حركة الشارت المباشر لحظة بلحظة (سواء OTC أو السوق العالمي)، يعمل على جميع الفريمات من{' '}
                <strong className="text-slate-900">5 ثوانٍ حتى 5 دقائق</strong> مع تحكم كامل في{' '}
                <strong className="text-slate-900">تفعيل أو إلغاء المضاعفات</strong>، رصد{' '}
                <strong className="text-slate-900">فرص القنص المتتابعة</strong>، واحتساب الربح والخسارة تلقائياً.
              </p>

              <div className="flex flex-wrap items-center justify-center lg:justify-start gap-3 pt-1">
                <button
                  type="button"
                  onClick={scrollToForm}
                  className="px-6 py-3 bg-emerald-600 hover:bg-emerald-500 active:bg-emerald-700 text-white font-extrabold text-sm rounded-xl shadow-md transition-all cursor-pointer flex items-center gap-2 whitespace-nowrap"
                >
                  <Send className="w-4 h-4" />
                  <span>اطلب الروبوت مجاناً الآن</span>
                </button>

                <a
                  href={supportUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="px-5 py-3 bg-slate-900 hover:bg-slate-800 text-amber-400 font-extrabold text-sm rounded-xl transition-all flex items-center gap-2 whitespace-nowrap shadow-sm"
                >
                  <span>تواصل مع المشرف عبر التيليجرام</span>
                  <span className="font-mono text-white" dir="ltr">
                    {supportHandle}
                  </span>
                </a>
              </div>
            </div>

            {/* Right Visual Card: Realistic Robot Preview (Expanded or Folded toggle) */}
            <div className="lg:col-span-5">
              <div className="bg-[#0B0F17] text-slate-100 rounded-2xl border border-slate-800 shadow-2xl overflow-hidden">
                <div className="flex items-center justify-between px-4 py-2.5 bg-slate-950/90 border-b border-slate-800 text-xs">
                  <div className="flex items-center gap-2">
                    <span className="w-2.5 h-2.5 rounded-full bg-emerald-400 animate-pulse" />
                    <span className="font-extrabold text-amber-400">معاينة واجهة روبوت ابوسليم</span>
                    <span className="font-mono text-[11px] text-slate-400" dir="ltr">
                      v{TEN_SECONDS_BOT_VERSION}
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => setHudFoldedPreview((v) => !v)}
                    className="px-2.5 py-1 rounded-md bg-slate-800 hover:bg-slate-700 text-slate-200 font-bold text-[11px] flex items-center gap-1 cursor-pointer"
                  >
                    {hudFoldedPreview ? (
                      <>
                        <Maximize2 className="w-3 h-3 text-emerald-400" />
                        <span>فتح الواجهة</span>
                      </>
                    ) : (
                      <>
                        <Minimize2 className="w-3 h-3 text-amber-400" />
                        <span>معاينة حالة الطي (−)</span>
                      </>
                    )}
                  </button>
                </div>

                {!hudFoldedPreview ? (
                  <div className="p-4 space-y-3 text-xs">
                    <div className="flex items-center justify-between bg-slate-900/90 border border-slate-800 rounded-xl p-2.5">
                      <div>
                        <div className="font-extrabold text-white">EUR/USD (OTC) · فريم {selectedTimeframeObj.shortLabel}</div>
                        <div className="text-[11px] text-emerald-400 font-mono tabular-nums mt-0.5">
                          حالة السوق: فرصة قنص متاحة ⚡
                        </div>
                      </div>
                      <span className="px-2.5 py-1 rounded-lg bg-emerald-500/15 border border-emerald-500/40 text-emerald-300 font-extrabold">
                        جاهز للدخول
                      </span>
                    </div>

                    <div className="grid grid-cols-3 gap-2 text-center">
                      <div className="bg-slate-900/80 border border-slate-800 rounded-lg p-2">
                        <div className="text-[10px] text-slate-400">الربح</div>
                        <div className="font-mono font-black text-emerald-400 tabular-nums">{simSummary.wins}W</div>
                      </div>
                      <div className="bg-slate-900/80 border border-slate-800 rounded-lg p-2">
                        <div className="text-[10px] text-slate-400">الخسارة</div>
                        <div className="font-mono font-black text-rose-400 tabular-nums">{simSummary.losses}L</div>
                      </div>
                      <div className="bg-slate-900/80 border border-slate-800 rounded-lg p-2">
                        <div className="text-[10px] text-slate-400">الصافي</div>
                        <div
                          className={`font-mono font-black tabular-nums ${
                            simSummary.netProfit >= 0 ? 'text-amber-400' : 'text-rose-400'
                          }`}
                          dir="ltr"
                        >
                          {simSummary.netProfit >= 0 ? `+$${simSummary.netProfit}` : `-$${Math.abs(simSummary.netProfit)}`}
                        </div>
                      </div>
                    </div>

                    <div className="pt-2 border-t border-slate-800 flex items-center justify-between text-[11px]">
                      <span className="text-slate-300 font-bold">للتواصل مع المشرف عبر التيليجرام</span>
                      <a
                        href={supportUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="font-mono font-extrabold text-amber-400 hover:underline"
                        dir="ltr"
                      >
                        {supportHandle}
                      </a>
                    </div>
                  </div>
                ) : (
                  <div className="p-4 flex flex-col items-center justify-center space-y-2.5 bg-slate-950/60">
                    <div className="w-full max-w-xs rounded-xl bg-slate-900 border border-amber-500/40 p-2.5 space-y-2 text-center shadow-lg">
                      <div className="flex items-center justify-between text-[11px] font-bold">
                        <span className="text-emerald-400">⚡ يعمل الآن ({selectedTimeframeObj.shortLabel})</span>
                        <span className="font-mono text-amber-300 tabular-nums" dir="ltr">
                          {simSummary.wins}W / {simSummary.losses}L
                        </span>
                      </div>
                      <div className="pt-1.5 border-t border-slate-800 text-[11px] font-extrabold text-slate-200 flex items-center justify-center gap-1.5">
                        <span>للتواصل مع المشرف عبر التيليجرام</span>
                        <a
                          href={supportUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="text-amber-400 font-mono hover:underline"
                          dir="ltr"
                        >
                          {supportHandle}
                        </a>
                      </div>
                    </div>
                    <p className="text-[11px] text-slate-400">
                      يظهر شريط التواصل مع المشرف تلقائياً في الأسفل حتى عند طي الروبوت على الشارت
                    </p>
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      </section>

      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 pt-10 space-y-10">
        {/* 4 Core Explanation Pillars */}
        <section className="space-y-4">
          <div className="space-y-1">
            <h2 className="text-2xl font-black text-slate-900">شرح آلية عمل روبوت العشر ثواني</h2>
            <p className="text-sm text-slate-600">
              كل ما تحتاجه لفهم طريقة عمل الروبوت والتحكم في الفريمات والمضاعفات واحتساب النتائج بدقة
            </p>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="bg-white rounded-2xl border border-slate-200 p-5 space-y-2.5 shadow-2xs">
              <div className="w-10 h-10 rounded-xl bg-amber-100 text-amber-700 flex items-center justify-center">
                <Clock className="w-5 h-5" />
              </div>
              <h3 className="text-base font-extrabold text-slate-900">فريمات من 5 ثوانٍ حتى 5 دقائق</h3>
              <p className="text-xs text-slate-600 leading-relaxed">
                يمكنك ضبط الروبوت على الفريم الذي يناسب أسلوبك:{' '}
                <strong className="text-slate-900">5ث، 10ث، 15ث، 30ث، 1د، 2د، 3د، وحتى 5 دقائق</strong>. يقرأ حركة الشموع والارتداد مباشرة لحظة بلحظة ويعمل بكفاءة على أزواج OTC والسوق العالمي.
              </p>
            </div>

            <div className="bg-white rounded-2xl border border-slate-200 p-5 space-y-2.5 shadow-2xs">
              <div className="w-10 h-10 rounded-xl bg-emerald-100 text-emerald-700 flex items-center justify-center">
                <Layers className="w-5 h-5" />
              </div>
              <h3 className="text-base font-extrabold text-slate-900">تفعيل المضاعفات أو إلغاؤها</h3>
              <p className="text-xs text-slate-600 leading-relaxed">
                بضغطة زر يمكنك <strong className="text-slate-900">إلغاء المضاعفات</strong> للعمل بمبلغ ثابت دائماً، أو <strong className="text-slate-900">تفعيل التعويض المدروس</strong> الذي ينتظر تأكيد إشارة جديدة قوية بعد الخسارة ثم يعود للمبلغ الأساسي عند أول ربح.
              </p>
            </div>

            <div className="bg-white rounded-2xl border border-slate-200 p-5 space-y-2.5 shadow-2xs">
              <div className="w-10 h-10 rounded-xl bg-sky-100 text-sky-700 flex items-center justify-center">
                <Crosshair className="w-5 h-5" />
              </div>
              <h3 className="text-base font-extrabold text-slate-900">فرص القنص السريعة</h3>
              <p className="text-xs text-slate-600 leading-relaxed">
                يعتمد محرك القنص على مؤشرات الزخم وتشبع القمم والقيعان وتجنب مناطق التذبذب العشوائي 50/50، لاقتناص الدخول في اللحظة المثالية خصوصاً في صفقات <strong className="text-slate-900">5 ثوانٍ و 10 ثوانٍ</strong> المتتابعة.
              </p>
            </div>

            <div className="bg-white rounded-2xl border border-slate-200 p-5 space-y-2.5 shadow-2xs">
              <div className="w-10 h-10 rounded-xl bg-indigo-100 text-indigo-700 flex items-center justify-center">
                <BarChart2 className="w-5 h-5" />
              </div>
              <h3 className="text-base font-extrabold text-slate-900">احتساب الخسارة والربح لحظياً</h3>
              <p className="text-xs text-slate-600 leading-relaxed">
                يراقب الروبوت نتيجة كل صفقة بمجرد انتهاء توقيتها، ويحسب <strong className="text-slate-900">إجمالي الأرباح والخسائر ونسبة النجاح الصافية</strong> تلقائياً داخل لوحته، مع خيار قفل الأرباح التلقائي لحماية مكاسبك.
              </p>
            </div>
          </div>
        </section>

        {/* Interactive Trial Experience Section */}
        <section className="bg-white rounded-3xl border border-slate-200 p-5 sm:p-8 shadow-sm space-y-6">
          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 border-b border-slate-100 pb-5">
            <div className="space-y-1">
              <div className="flex items-center gap-2 text-xs font-extrabold text-emerald-700">
                <TrendingUp className="w-4 h-4" />
                <span>تجربة تفاعلية مباشرة قبل التثبيت</span>
              </div>
              <h2 className="text-xl sm:text-2xl font-black text-slate-900">
                جرّب روبوت العشر ثواني الآن (اختر الفريم والمضاعفة وشاهد الحساب التلقائي)
              </h2>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={launchSimulatedSnipe}
                disabled={Boolean(pendingTradeMeta)}
                className="px-4 py-2.5 rounded-xl bg-amber-500 hover:bg-amber-400 disabled:opacity-60 text-slate-950 font-extrabold text-xs cursor-pointer flex items-center gap-1.5 whitespace-nowrap"
              >
                <Zap className="w-4 h-4" />
                <span>{pendingTradeMeta ? `جاري تنفيذ الصفقة (${activeCountdown ?? 0})...` : 'اقتناص صفقة تجريبية الآن'}</span>
              </button>

              <button
                type="button"
                onClick={() => setIsAutoRunning((v) => !v)}
                className={`px-4 py-2.5 rounded-xl font-extrabold text-xs cursor-pointer flex items-center gap-1.5 whitespace-nowrap ${
                  isAutoRunning
                    ? 'bg-rose-600 hover:bg-rose-500 text-white'
                    : 'bg-emerald-600 hover:bg-emerald-500 text-white'
                }`}
              >
                {isAutoRunning ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4" />}
                <span>{isAutoRunning ? 'إيقاف القنص التلقائي' : 'تشغيل القنص التلقائي'}</span>
              </button>

              <button
                type="button"
                onClick={handleResetSimulator}
                className="px-3.5 py-2.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 font-bold text-xs cursor-pointer flex items-center gap-1"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>تصفير</span>
              </button>
            </div>
          </div>

          {/* Interactive Settings Controls */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
            <div className="lg:col-span-5 space-y-4 bg-slate-50 border border-slate-200/80 rounded-2xl p-4">
              {/* Timeframes 5s to 5m */}
              <div className="space-y-2">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-extrabold text-slate-800">اختر فريم الصفقة (5ث – 5د):</span>
                  <span className="font-mono font-bold text-amber-700">{selectedTimeframeObj.fullLabel}</span>
                </div>
                <div className="grid grid-cols-4 gap-1.5" dir="ltr">
                  {TIMEFRAMES.map((tf) => (
                    <button
                      key={tf.sec}
                      type="button"
                      onClick={() => setTimeframeSec(tf.sec)}
                      className={`py-2 rounded-lg font-mono font-extrabold text-xs transition-colors cursor-pointer ${
                        timeframeSec === tf.sec
                          ? 'bg-slate-900 text-amber-400 shadow-xs'
                          : 'bg-white hover:bg-slate-100 text-slate-700 border border-slate-200'
                      }`}
                    >
                      {tf.shortLabel}
                    </button>
                  ))}
                </div>
                <div className="text-[11px] text-slate-500">{selectedTimeframeObj.desc}</div>
              </div>

              {/* Base Stake */}
              <div className="space-y-2 pt-2 border-t border-slate-200">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-extrabold text-slate-800">المبلغ الأساسي للصفقة:</span>
                  <span className="font-mono font-black text-slate-900 tabular-nums" dir="ltr">
                    ${baseStake}
                  </span>
                </div>
                <div className="grid grid-cols-5 gap-1.5" dir="ltr">
                  {[1, 2, 5, 10, 20].map((amt) => (
                    <button
                      key={amt}
                      type="button"
                      onClick={() => setBaseStake(amt)}
                      className={`py-1.5 rounded-lg font-mono font-bold text-xs cursor-pointer ${
                        baseStake === amt
                          ? 'bg-emerald-600 text-white'
                          : 'bg-white hover:bg-slate-100 text-slate-700 border border-slate-200'
                      }`}
                    >
                      ${amt}
                    </button>
                  ))}
                </div>
              </div>

              {/* Compounding Toggle */}
              <div className="pt-2 border-t border-slate-200 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <div className="text-xs">
                    <div className="font-extrabold text-slate-800">نظام المضاعفات عند الخسارة:</div>
                    <div className="text-[11px] text-slate-500">
                      {compoundingEnabled
                        ? `مفعّل: يعوّض تدريجياً ($${baseStake} → $${baseStake * 2} → $${baseStake * 4})`
                        : `ملغى: جميع الصفقات ثابتة بمبلغ $${baseStake} فقط`}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setCompoundingEnabled((v) => !v);
                      setCompStep(0);
                    }}
                    className={`px-3.5 py-2 rounded-lg text-xs font-extrabold cursor-pointer whitespace-nowrap ${
                      compoundingEnabled
                        ? 'bg-emerald-600 text-white'
                        : 'bg-slate-200 text-slate-700 hover:bg-slate-300'
                    }`}
                  >
                    {compoundingEnabled ? 'المضاعفات مفعّلة ✓' : 'بدون مضاعفات'}
                  </button>
                </div>

                <div className="p-2.5 rounded-xl bg-white border border-slate-200 flex items-center justify-between text-xs">
                  <span className="text-slate-600 font-bold">مبلغ الصفقة القادمة في التجربة:</span>
                  <span className="font-mono font-black text-sky-700 tabular-nums" dir="ltr">
                    ${currentStake} {compoundingEnabled && compStep > 0 ? `(تعويض #${compStep})` : '(أساسي)'}
                  </span>
                </div>
              </div>
            </div>

            {/* Right Simulator Stats + Live Trade Log */}
            <div className="lg:col-span-7 space-y-4">
              {/* P&L Calculation Strip */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                <div className="p-3.5 rounded-2xl bg-emerald-50 border border-emerald-200/80">
                  <div className="text-[11px] font-bold text-emerald-700">الأرباح المحتسبة</div>
                  <div className="text-lg font-black font-mono text-emerald-700 tabular-nums mt-0.5" dir="ltr">
                    +${simSummary.grossProfit.toFixed(2)}
                  </div>
                  <div className="text-[11px] text-emerald-600 font-bold mt-0.5">{simSummary.wins} ربح</div>
                </div>

                <div className="p-3.5 rounded-2xl bg-rose-50 border border-rose-200/80">
                  <div className="text-[11px] font-bold text-rose-700">الخسائر المحتسبة</div>
                  <div className="text-lg font-black font-mono text-rose-700 tabular-nums mt-0.5" dir="ltr">
                    -${simSummary.grossLoss.toFixed(2)}
                  </div>
                  <div className="text-[11px] text-rose-600 font-bold mt-0.5">{simSummary.losses} خسارة</div>
                </div>

                <div
                  className={`p-3.5 rounded-2xl border ${
                    simSummary.netProfit >= 0
                      ? 'bg-amber-50 border-amber-200/80 text-amber-800'
                      : 'bg-rose-50 border-rose-200 text-rose-800'
                  }`}
                >
                  <div className="text-[11px] font-bold">الصافي النهائي (ربح/خسارة)</div>
                  <div className="text-lg font-black font-mono tabular-nums mt-0.5" dir="ltr">
                    {simSummary.netProfit >= 0 ? `+$${simSummary.netProfit.toFixed(2)}` : `-$${Math.abs(simSummary.netProfit).toFixed(2)}`}
                  </div>
                  <div className="text-[11px] font-bold mt-0.5">نسبة الدقة {simSummary.winRate}%</div>
                </div>

                <div className="p-3.5 rounded-2xl bg-slate-900 text-white border border-slate-800">
                  <div className="text-[11px] font-bold text-slate-400">حالة القنص الحي</div>
                  <div className="text-sm font-black mt-1 text-amber-400">
                    {pendingTradeMeta
                      ? `عدّاد ${activeCountdown ?? 0}`
                      : isAutoRunning
                      ? 'قنص متتابع ⚡'
                      : 'جاهز للتجربة'}
                  </div>
                  <div className="text-[11px] text-slate-400 mt-0.5 font-mono truncate" dir="ltr">
                    {pendingTradeMeta ? pendingTradeMeta.pair : selectedTimeframeObj.shortLabel}
                  </div>
                </div>
              </div>

              {/* Trade Execution Log */}
              <div className="border border-slate-200 rounded-2xl overflow-hidden bg-white">
                <div className="px-4 py-2.5 bg-slate-50 border-b border-slate-200 flex items-center justify-between text-xs font-extrabold text-slate-700">
                  <span>سجل الصفقات واحتساب الربح والخسارة التلقائي</span>
                  <span className="font-mono text-[11px] text-slate-500">{simSummary.total} صفقات</span>
                </div>

                {simTrades.length === 0 ? (
                  <div className="p-8 text-center text-xs text-slate-500">
                    اضغط «اقتناص صفقة تجريبية الآن» أو «تشغيل القنص التلقائي» لمشاهدة احتساب الصفقات مباشرة.
                  </div>
                ) : (
                  <div className="divide-y divide-slate-100 max-h-64 overflow-y-auto text-xs">
                    {simTrades.map((trade) => (
                      <div key={trade.id} className="px-4 py-2.5 flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2.5">
                          <span className="font-mono font-extrabold text-slate-900" dir="ltr">
                            {trade.pair}
                          </span>
                          <span className="px-2 py-0.5 rounded bg-slate-100 text-slate-700 font-mono text-[11px] font-bold">
                            {trade.timeframeLabel}
                          </span>
                          {trade.direction === 'CALL' ? (
                            <span className="text-emerald-700 bg-emerald-50 px-2 py-0.5 rounded font-bold text-[11px] flex items-center gap-0.5">
                              <ArrowUp className="w-3 h-3" />
                              <span>صعود</span>
                            </span>
                          ) : (
                            <span className="text-rose-700 bg-rose-50 px-2 py-0.5 rounded font-bold text-[11px] flex items-center gap-0.5">
                              <ArrowDown className="w-3 h-3" />
                              <span>هبوط</span>
                            </span>
                          )}
                        </div>

                        <div className="flex items-center gap-3 font-mono tabular-nums">
                          <span className="text-slate-500" dir="ltr">
                            ${trade.stakeUsd}
                            {trade.stepIndex > 0 ? ` (مضاعفة ${trade.stepIndex})` : ''}
                          </span>
                          <span
                            className={`px-2.5 py-1 rounded-lg font-extrabold ${
                              trade.result === 'WIN' ? 'bg-emerald-50 text-emerald-700' : 'bg-rose-50 text-rose-700'
                            }`}
                            dir="ltr"
                          >
                            {trade.result === 'WIN' ? `+$${trade.netDeltaUsd.toFixed(2)} ✓` : `-$${Math.abs(trade.netDeltaUsd).toFixed(2)} ✕`}
                          </span>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </div>
        </section>

        {/* Free Trial Request Form + Direct Telegram Support */}
        <section
          ref={contactFormRef}
          className="bg-gradient-to-br from-slate-900 via-slate-900 to-slate-950 text-white rounded-3xl border border-slate-800 p-6 sm:p-10 shadow-xl"
        >
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-center">
            <div className="lg:col-span-5 space-y-4">
              <div className="inline-flex items-center gap-2 text-xs font-extrabold text-amber-400 bg-amber-500/15 border border-amber-500/30 px-3 py-1 rounded-lg">
                <ShieldCheck className="w-4 h-4" />
                <span>احصل على نسختك المجانية</span>
              </div>

              <h2 className="text-2xl sm:text-3xl font-black text-white leading-snug">
                تواصل مع المشرف لطلب <span className="text-emerald-400">روبوت العشر ثواني مجاناً</span>
              </h2>

              <p className="text-sm text-slate-300 leading-relaxed">
                أرسل بياناتك عبر النموذج ليصل طلبك فوراً على تليجرام المشرف، أو تواصل معه مباشرة لاستلام نسختك ومفتاح التفعيل المجاني.
              </p>

              <div className="p-4 rounded-2xl bg-slate-800/70 border border-slate-700 space-y-2">
                <div className="text-xs text-slate-400 font-bold">التواصل المباشر مع المشرف عبر التيليجرام:</div>
                <a
                  href={supportUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-extrabold text-xs transition-colors"
                >
                  <Send className="w-4 h-4" />
                  <span>مراسلة المشرف مباشرة</span>
                  <span className="font-mono" dir="ltr">
                    {supportHandle}
                  </span>
                </a>
              </div>
            </div>

            <div className="lg:col-span-7">
              {submittedSuccess ? (
                <div className="bg-emerald-950/60 border border-emerald-500/50 rounded-2xl p-6 sm:p-8 text-center space-y-4">
                  <div className="w-14 h-14 rounded-2xl bg-emerald-500/20 border border-emerald-400/40 text-emerald-300 flex items-center justify-center mx-auto">
                    <CheckCircle2 className="w-8 h-8" />
                  </div>
                  <h3 className="text-xl font-black text-white">لقد تم إرسال طلبك بنجاح!</h3>
                  <p className="text-sm text-emerald-200 leading-relaxed">
                    يمكنك التواصل عبر التليجرام مع المشرف الآن لتأكيد استلام نسختك المجانية من روبوت العشر ثواني.
                  </p>
                  <div className="flex flex-wrap items-center justify-center gap-3 pt-2">
                    <a
                      href={
                        lastTrialSummary
                          ? `${supportUrl}${supportUrl.includes('?') ? '&' : '?'}text=${encodeURIComponent(lastTrialSummary)}`
                          : supportUrl
                      }
                      target="_blank"
                      rel="noopener noreferrer"
                      className="px-6 py-3 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-black text-sm flex items-center gap-2 transition-colors"
                    >
                      <Send className="w-4 h-4" />
                      <span>التواصل عبر التليجرام مع المشرف ({supportHandle})</span>
                    </a>
                    <button
                      type="button"
                      onClick={() => setSubmittedSuccess(false)}
                      className="px-4 py-3 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 font-bold text-xs cursor-pointer"
                    >
                      إرسال طلب آخر
                    </button>
                  </div>
                </div>
              ) : (
                <form
                  onSubmit={handleSubmitRequest}
                  className="bg-slate-950/80 border border-slate-800 rounded-2xl p-5 sm:p-6 space-y-4"
                >
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-xs">
                    <div className="space-y-1.5">
                      <label className="block font-bold text-slate-200">الاسم الكامل</label>
                      <input
                        type="text"
                        required
                        value={name}
                        onChange={(e) => setName(e.target.value)}
                        placeholder="أدخل اسمك"
                        className="w-full px-3.5 py-2.5 rounded-xl bg-slate-900 border border-slate-700 text-white placeholder:text-slate-500 outline-none focus:border-emerald-400"
                      />
                    </div>

                    <div className="space-y-1.5">
                      <label className="block font-bold text-slate-200">الدولة</label>
                      <input
                        type="text"
                        required
                        value={country}
                        onChange={(e) => setCountry(e.target.value)}
                        placeholder="مثال: مصر / السعودية / فلسطين"
                        className="w-full px-3.5 py-2.5 rounded-xl bg-slate-900 border border-slate-700 text-white placeholder:text-slate-500 outline-none focus:border-emerald-400"
                      />
                    </div>

                    <div className="space-y-1.5">
                      <label className="block font-bold text-slate-200">نوع البروكر (منصة التداول)</label>
                      <select
                        value={brokerType}
                        onChange={(e) => setBrokerType(e.target.value)}
                        className="w-full px-3.5 py-2.5 rounded-xl bg-slate-900 border border-slate-700 text-white font-bold outline-none focus:border-emerald-400"
                      >
                        {BROKER_OPTIONS.map((b) => (
                          <option key={b} value={b}>
                            {b}
                          </option>
                        ))}
                      </select>
                    </div>

                    <div className="space-y-1.5">
                      <label className="block font-bold text-slate-200">التليجرام الخاص بك</label>
                      <input
                        type="text"
                        required
                        value={telegramUsername}
                        onChange={(e) => setTelegramUsername(e.target.value)}
                        placeholder="@username"
                        dir="ltr"
                        className="w-full px-3.5 py-2.5 rounded-xl bg-slate-900 border border-slate-700 text-white font-mono placeholder:text-slate-500 outline-none focus:border-emerald-400"
                      />
                    </div>
                  </div>

                  {formError && (
                    <div className="p-3 rounded-xl bg-rose-500/15 border border-rose-500/40 text-rose-300 text-xs font-bold">
                      {formError}
                    </div>
                  )}

                  <button
                    type="submit"
                    disabled={submitting}
                    className="w-full py-3.5 px-6 rounded-xl bg-emerald-500 hover:bg-emerald-400 disabled:opacity-60 text-slate-950 font-black text-sm cursor-pointer flex items-center justify-center gap-2 transition-all shadow-lg shadow-emerald-500/20"
                  >
                    <Send className="w-4 h-4" />
                    <span>{submitting ? 'جاري الإرسال إلى المشرف...' : 'إرسال طلب الحصول على الروبوت مجاناً'}</span>
                  </button>
                </form>
              )}
            </div>
          </div>
        </section>
      </div>
    </div>
  );
};

export default ZadtooTenSecondsRobotPage;
