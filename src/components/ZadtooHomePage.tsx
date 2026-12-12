import React, { useState, useEffect, useMemo } from 'react';
import {
  TrendingUp,
  TrendingDown,
  Cpu,
  Send,
  Users,
  Play,
  ArrowLeft,
  CheckCircle2,
  Clock,
  Sparkles,
  BarChart2,
  Bell,
  Smartphone,
  Newspaper,
  Flame
} from 'lucide-react';
import { ForexNewsItem, INITIAL_WEEKLY_FOREX_NEWS, filterActiveForexNews } from '../types/forexNews';
import { loadCloudForexNews } from '../firebase';
import {
  DEFAULT_TELEGRAM_SUPPORT_URL,
  extractTelegramHandle,
  normalizeTelegramSupportUrl
} from '../types/platformConfig';

interface ZadtooHomePageProps {
  onStartNow: () => void;
  onExploreSignals: () => void;
  onExploreAutoTrade: () => void;
  onExploreNews?: () => void;
  telegramChannelLink?: string;
  telegramSupportLink?: string;
}

export const ZadtooHomePage: React.FC<ZadtooHomePageProps> = ({
  onStartNow,
  onExploreSignals,
  onExploreAutoTrade,
  onExploreNews,
  telegramChannelLink = 'https://t.me/ZadNBFX',
  telegramSupportLink = DEFAULT_TELEGRAM_SUPPORT_URL
}) => {
  const resolvedSupportUrl = normalizeTelegramSupportUrl(telegramSupportLink);
  const resolvedSupportHandle = extractTelegramHandle(resolvedSupportUrl);
  const [showVideoModal, setShowVideoModal] = useState(false);
  const [newsList, setNewsList] = useState<ForexNewsItem[]>(() => filterActiveForexNews(INITIAL_WEEKLY_FOREX_NEWS, 0));
  const [nowMs, setNowMs] = useState<number>(Date.now());

  // Real-time ticking clock for countdown
  useEffect(() => {
    const timer = setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => clearInterval(timer);
  }, []);

  // Fetch live upcoming news from server API with persistent Firestore fallback
  useEffect(() => {
    let isMounted = true;

    const loadLatestNews = async () => {
      let loadedActive: ForexNewsItem[] | null = null;
      try {
        const res = await fetch('/api/forex-news');
        const contentType = res.headers.get('content-type') || '';
        if (res.ok && contentType.includes('application/json')) {
          const data = await res.json();
          if (data.ok && Array.isArray(data.news)) {
            loadedActive = filterActiveForexNews(data.news, 0);
          }
        }
      } catch (_err) {
        // Fallback to cloud Firestore below
      }

      if (!loadedActive || loadedActive.length === 0) {
        try {
          const cloudNews = await loadCloudForexNews<ForexNewsItem[]>();
          if (Array.isArray(cloudNews) && cloudNews.length > 0) {
            loadedActive = filterActiveForexNews(cloudNews, 0);
          }
        } catch (_cloudErr) {}
      }

      if (isMounted && loadedActive && loadedActive.length > 0) {
        setNewsList(loadedActive);
      }
    };

    loadLatestNews();
    const syncTimer = setInterval(loadLatestNews, 60000);
    return () => {
      isMounted = false;
      clearInterval(syncTimer);
    };
  }, []);

  // Compute strictly upcoming active news item (never show expired / finished events)
  const activeNewsItem = useMemo(() => {
    if (!newsList || newsList.length === 0) return null;

    const upcoming = newsList
      .filter(n => n && n.impact === 'high' && typeof n.targetEpochMs === 'number' && n.targetEpochMs > nowMs)
      .sort((a, b) => a.targetEpochMs - b.targetEpochMs);

    if (upcoming.length === 0) return null;

    // Prioritize today's upcoming event (UTC date matches eventDate)
    const todayStr = new Date(nowMs).toISOString().split('T')[0];
    const upcomingToday = upcoming.find(n => n.eventDate === todayStr);
    if (upcomingToday) return upcomingToday;

    return upcoming[0];
  }, [newsList, nowMs]);

  // Compute live countdown for upcoming news (returns null if expired so ticker disappears cleanly)
  const countdownInfo = useMemo(() => {
    if (!activeNewsItem) return null;
    const diff = activeNewsItem.targetEpochMs - nowMs;
    if (diff <= 0) return null;

    const totalSeconds = Math.floor(diff / 1000);
    const hours = Math.floor(totalSeconds / 3600);
    const minutes = Math.floor((totalSeconds % 3600) / 60);
    const seconds = totalSeconds % 60;

    const formattedTime =
      hours > 0
        ? `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`
        : `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;

    return {
      isExpired: false,
      badgeText: 'قادم',
      badgeColor: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40 animate-pulse',
      timerText: formattedTime
    };
  }, [activeNewsItem, nowMs]);

  return (
    <div className="min-h-screen bg-[#F8FAFC] text-slate-800">
      {/* Hero Section */}
      <section className="relative overflow-hidden pt-10 pb-16 lg:pt-16 lg:pb-24">
        {/* Subtle decorative background gradient */}
        <div className="absolute top-0 inset-x-0 h-96 bg-gradient-to-b from-emerald-50/60 via-sky-50/30 to-transparent pointer-events-none" />

        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 relative z-10">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-10 lg:gap-8 items-center">
            {/* Left/Right Text Content (RTL: appears on right in Arabic) */}
            <div className="lg:col-span-5 text-center lg:text-right space-y-6">
              <div className="inline-flex items-center gap-2 px-3.5 py-1.5 rounded-full bg-emerald-100/70 border border-emerald-300 text-emerald-800 text-xs font-bold shadow-2xs">
                <span className="w-2 h-2 rounded-full bg-emerald-500 animate-ping" />
                <span>المنصة الرائدة في إشارات الخيارات الثنائية فريم الدقيقة</span>
              </div>

              <h1 className="text-4xl sm:text-5xl lg:text-5xl font-black text-slate-900 leading-[1.25] tracking-tight">
                <span className="text-slate-900 block">ZAD FX</span>
                <span className="text-slate-900 block mt-1">
                  تداول بذكاء .. <span className="text-emerald-600">لنتائج أفضل</span>
                </span>
              </h1>

              <p className="text-base sm:text-lg text-slate-600 leading-relaxed max-w-xl mx-auto lg:mx-0">
                منصة متكاملة لتداول الخيارات الثنائية مع إشارات دقيقة فريم الدقيقة وتداول آلي احترافي.
              </p>

              {/* Action Buttons */}
              <div className="flex flex-wrap items-center justify-center lg:justify-start gap-3.5 pt-2">
                <button
                  type="button"
                  onClick={onStartNow}
                  className="px-7 py-3 text-base font-extrabold text-white bg-emerald-600 hover:bg-emerald-500 active:bg-emerald-700 rounded-xl transition-all cursor-pointer shadow-md hover:shadow-lg hover:scale-103 active:scale-97"
                >
                  ابدأ الآن
                </button>

                {onExploreNews && (
                  <button
                    type="button"
                    onClick={onExploreNews}
                    className="px-5 py-3 text-sm font-bold text-rose-700 hover:text-rose-800 bg-rose-50/90 hover:bg-rose-100 border border-rose-300 rounded-xl transition-all cursor-pointer flex items-center gap-2 shadow-2xs group"
                  >
                    <span className="w-2 h-2 rounded-full bg-rose-500 animate-ping group-hover:scale-125" />
                    <Flame className="w-4 h-4 text-rose-600" />
                    <span>الأخبار العاجلة 🔴</span>
                  </button>
                )}

                <button
                  type="button"
                  onClick={() => setShowVideoModal(true)}
                  className="px-5 py-3 text-sm font-bold text-sky-700 hover:text-sky-800 bg-sky-50/80 hover:bg-sky-100 border border-sky-300 rounded-xl transition-all cursor-pointer flex items-center gap-2"
                >
                  <Play className="w-4 h-4 fill-sky-600 text-sky-600" />
                  <span>شاهد الفيديو</span>
                </button>
              </div>

              {/* Sleek Breaking News Recommendation Ticker Strip */}
              {activeNewsItem && countdownInfo && (
                <div
                  onClick={onExploreNews}
                  role="button"
                  tabIndex={0}
                  className="w-full mt-2 p-3 sm:px-4 sm:py-3 bg-gradient-to-r from-slate-950 via-slate-900 to-[#0F172A] border border-rose-500/40 hover:border-rose-400 rounded-2xl shadow-md transition-all cursor-pointer group hover:scale-[1.01] active:scale-[0.99] select-none text-right overflow-hidden"
                  title="انقر لعرض تفاصيل الخبر والتوصية والمفكرة الاقتصادية الكاملة"
                >
                  <div className="flex flex-col gap-2 text-xs w-full">
                    {/* Top Row: Breaking badge + Recommendation Pair & Action + Event Title */}
                    <div className="flex flex-wrap items-center justify-between gap-2 w-full">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="flex items-center gap-1.5 px-2 py-0.5 rounded-md bg-rose-500/20 text-rose-300 border border-rose-500/40 text-[11px] font-black shrink-0">
                          <span className="w-1.5 h-1.5 rounded-full bg-rose-500 animate-ping" />
                          <span>توصية الخبر الحي ⚡</span>
                        </span>

                        {activeNewsItem.recommendation ? (
                          <div className="flex items-center gap-1.5 font-bold">
                            <span className="text-white font-black font-mono-num text-xs sm:text-sm">
                              {activeNewsItem.recommendation.pair}
                            </span>
                            {activeNewsItem.expectedImpact === 'neutral' ? (
                              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-amber-500/20 border border-amber-500/40 text-amber-300 text-[11px] font-black shadow-xs">
                                <span>مراقبة الصدور ⚖️</span>
                              </span>
                            ) : activeNewsItem.recommendation.action === 'BUY' ? (
                              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-emerald-500/20 border border-emerald-500/40 text-emerald-300 text-[11px] font-black shadow-xs">
                                <TrendingUp className="w-3.5 h-3.5 text-emerald-400" />
                                <span>صعود (BUY) 🟢</span>
                              </span>
                            ) : (
                              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-rose-500/20 border border-rose-500/40 text-rose-300 text-[11px] font-black shadow-xs">
                                <TrendingDown className="w-3.5 h-3.5 text-rose-400" />
                                <span>هبوط (SELL) 🔴</span>
                              </span>
                            )}
                          </div>
                        ) : null}
                      </div>

                      <ArrowLeft className="w-3.5 h-3.5 text-slate-400 group-hover:text-rose-400 group-hover:-translate-x-0.5 transition-transform shrink-0" />
                    </div>

                    {/* Event brief title (visible clearly on mobile & desktop) */}
                    <div className="text-[11px] text-slate-300 font-semibold truncate w-full">
                      {activeNewsItem.title}
                    </div>

                    {/* Bottom Row: Day + Cairo & GMT Time + Status Badge + Live Countdown (wraps cleanly on mobile) */}
                    <div className="flex flex-wrap items-center justify-between gap-2 pt-1.5 border-t border-slate-800/80 font-mono-num w-full">
                      <span className="inline-flex items-center gap-1.5 text-[11px] text-amber-300 bg-amber-500/10 border border-amber-500/30 px-2 py-0.5 rounded-md font-bold max-w-full">
                        <Clock className="w-3 h-3 text-amber-400 shrink-0" />
                        <span className="truncate">{activeNewsItem.eventDayArabic} · {activeNewsItem.timeCairo} مصر · {activeNewsItem.timeGmt} GMT</span>
                      </span>

                      <div className="flex items-center gap-1.5 shrink-0 mr-auto">
                        <span className={`px-2 py-0.5 rounded-md text-[10px] font-extrabold border ${countdownInfo.badgeColor}`}>
                          {countdownInfo.badgeText}
                        </span>

                        <div className="flex items-center gap-1 px-2.5 py-0.5 rounded-md bg-slate-800/90 border border-slate-700 text-white font-black text-xs whitespace-nowrap">
                          {!countdownInfo.isExpired && <span className="text-slate-400 text-[10px]">متبقي:</span>}
                          <span className={countdownInfo.isExpired ? 'text-slate-400 text-[11px]' : 'text-emerald-400 font-bold'}>
                            {countdownInfo.timerText}
                          </span>
                        </div>
                      </div>
                    </div>
                  </div>
                </div>
              )}

              <div className="flex items-center justify-center lg:justify-start gap-4 text-xs text-slate-500 pt-2 font-medium">
                <span className="flex items-center gap-1 text-emerald-700">
                  <CheckCircle2 className="w-4 h-4 text-emerald-500" />
                  <span>دقة تصل إلى 80%+</span>
                </span>
                <span>•</span>
                <span className="flex items-center gap-1 text-sky-700">
                  <CheckCircle2 className="w-4 h-4 text-sky-500" />
                  <span>بدون مضاعفات (Zero Gale)</span>
                </span>
                <span>•</span>
                <span className="flex items-center gap-1 text-slate-700">
                  <CheckCircle2 className="w-4 h-4 text-emerald-500" />
                  <span>روبوت عائم مستقل</span>
                </span>
              </div>
            </div>

            {/* Visual: Laptop & Phone Mockup (Exactly matching the design screenshot) */}
            <div className="lg:col-span-7 flex justify-center items-center relative">
              <div className="w-full max-w-2xl relative select-none">
                {/* Modern Laptop Mockup Canvas */}
                <div className="bg-slate-900 rounded-2xl p-2.5 sm:p-3.5 shadow-2xl border-4 border-slate-700 relative">
                  {/* Laptop Screen Header */}
                  <div className="bg-[#0B0F17] rounded-xl p-3 sm:p-4 text-white relative overflow-hidden">
                    {/* Platform Topbar */}
                    <div className="flex items-center justify-between border-b border-slate-800 pb-2.5 mb-3 text-xs">
                      <div className="flex items-center gap-2">
                        <span className="font-extrabold text-white text-sm font-mono-num">EUR/USD</span>
                        <span className="text-[10px] bg-emerald-500/20 text-emerald-400 px-2 py-0.5 rounded border border-emerald-500/30">
                          +87% عائل
                        </span>
                      </div>
                      <div className="flex items-center gap-3">
                        <div className="bg-slate-800 px-2.5 py-1 rounded-md text-[11px] font-mono-num text-amber-300 font-bold flex items-center gap-1">
                          <Clock className="w-3 h-3 text-amber-400" />
                          <span>00:01:00</span>
                        </div>
                        <span className="w-2 h-2 rounded-full bg-emerald-400 animate-ping" />
                      </div>
                    </div>

                    {/* Candlestick Interactive Mockup Chart */}
                    <div className="h-40 sm:h-52 w-full flex items-end justify-between gap-1 px-1 py-2 relative">
                      {/* Grid Lines */}
                      <div className="absolute inset-0 flex flex-col justify-between pointer-events-none opacity-10">
                        <div className="border-b border-slate-400 w-full" />
                        <div className="border-b border-slate-400 w-full" />
                        <div className="border-b border-slate-400 w-full" />
                      </div>

                      {/* Mock Candlesticks */}
                      {[
                        { h: '45%', bull: true },
                        { h: '60%', bull: true },
                        { h: '40%', bull: false },
                        { h: '55%', bull: true },
                        { h: '35%', bull: false },
                        { h: '70%', bull: true },
                        { h: '65%', bull: true },
                        { h: '50%', bull: false },
                        { h: '80%', bull: true },
                        { h: '75%', bull: true },
                        { h: '88%', bull: true },
                        { h: '70%', bull: false },
                        { h: '92%', bull: true }
                      ].map((candle, idx) => (
                        <div key={idx} className="flex-1 flex flex-col items-center justify-end h-full relative group">
                          {/* Wick */}
                          <div
                            className={`w-[1px] absolute ${candle.bull ? 'bg-emerald-400' : 'bg-rose-400'}`}
                            style={{ height: '100%', top: '5%' }}
                          />
                          {/* Candle Body */}
                          <div
                            className={`w-full max-w-[14px] rounded-xs z-10 transition-all ${
                              candle.bull
                                ? 'bg-emerald-500 shadow-[0_0_8px_rgba(16,185,129,0.3)]'
                                : 'bg-rose-500 shadow-[0_0_8px_rgba(239,68,68,0.3)]'
                            }`}
                            style={{ height: candle.h }}
                          />
                        </div>
                      ))}
                    </div>

                    {/* Trade Action Overlay (matching screenshot: Green UP button & Red DOWN button) */}
                    <div className="mt-3 pt-2.5 border-t border-slate-800 grid grid-cols-2 gap-2.5">
                      <div className="bg-emerald-600 hover:bg-emerald-500 text-white font-extrabold text-xs sm:text-sm py-2 px-3 rounded-lg text-center cursor-pointer shadow-md flex items-center justify-center gap-1.5 transition-transform active:scale-95">
                        <span>↑</span>
                        <span>شراء CALL</span>
                      </div>
                      <div className="bg-rose-600 hover:bg-rose-500 text-white font-extrabold text-xs sm:text-sm py-2 px-3 rounded-lg text-center cursor-pointer shadow-md flex items-center justify-center gap-1.5 transition-transform active:scale-95">
                        <span>↓</span>
                        <span>بيع PUT</span>
                      </div>
                    </div>
                  </div>

                  {/* Laptop Base Stand */}
                  <div className="h-3 bg-slate-700 rounded-b-xl mt-1 flex justify-center items-center">
                    <div className="w-16 h-1 bg-slate-500 rounded-full" />
                  </div>
                </div>

                {/* Overlaid Smartphone Mockup (on the right, showing Telegram Signals like screenshot) */}
                <div className="absolute -bottom-6 -left-2 sm:-left-6 w-44 sm:w-56 bg-slate-900 border-4 border-slate-700 rounded-3xl p-2.5 shadow-2xl transform rotate-2 hover:rotate-0 transition-transform duration-300">
                  <div className="bg-[#09111E] rounded-2xl p-2.5 text-white space-y-2 border border-slate-800">
                    {/* Phone Top Notch */}
                    <div className="w-16 h-1.5 bg-slate-800 rounded-full mx-auto mb-1" />

                    <div className="flex items-center justify-between text-[11px] border-b border-slate-800 pb-1.5">
                      <div className="flex items-center gap-1 text-sky-400 font-bold">
                        <Send className="w-3 h-3 text-sky-400" />
                        <span>إشارات تليجرام</span>
                      </div>
                      <span className="text-[9px] bg-emerald-500/20 text-emerald-300 px-1.5 py-0.5 rounded">
                        مباشر ⚡
                      </span>
                    </div>

                    {/* Signal Item Inside Phone */}
                    <div className="p-2 bg-slate-800/80 rounded-xl border border-emerald-500/30 text-[10.5px] space-y-1">
                      <div className="flex items-center justify-between font-bold">
                        <span className="text-white font-mono-num">EUR/USD</span>
                        <span className="text-emerald-400">شراء ↑</span>
                      </div>
                      <div className="flex items-center justify-between text-[9px] text-slate-400">
                        <span>الوقت: 14:32</span>
                        <span className="text-amber-300">1 دقيقة M1</span>
                      </div>
                    </div>

                    <div className="p-2 bg-slate-800/80 rounded-xl border border-rose-500/30 text-[10.5px] space-y-1">
                      <div className="flex items-center justify-between font-bold">
                        <span className="text-white font-mono-num">GBP/JPY</span>
                        <span className="text-rose-400">بيع ↓</span>
                      </div>
                      <div className="flex items-center justify-between text-[9px] text-slate-400">
                        <span>الوقت: 14:31</span>
                        <span className="text-amber-300">1 دقيقة M1</span>
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* 4 Highlights Feature Cards (Directly matching Screen 1 bottom cards) */}
      <section className="py-12 bg-white border-y border-slate-200">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 sm:gap-6">
            {/* Card 1: إشارات فورية فريم الدقيقة */}
            <div
              onClick={onExploreSignals}
              className="p-6 rounded-2xl bg-slate-50 hover:bg-emerald-50/50 border border-slate-200 hover:border-emerald-300 transition-all cursor-pointer group shadow-2xs hover:shadow-md"
            >
              <div className="w-12 h-12 rounded-xl bg-emerald-100 text-emerald-600 flex items-center justify-center mb-4 group-hover:scale-110 transition-transform">
                <TrendingUp className="w-6 h-6 text-emerald-600" />
              </div>
              <h3 className="text-base font-extrabold text-slate-900 mb-1">
                إشارات فورية
              </h3>
              <p className="text-xs text-slate-500 font-medium">
                فريم الدقيقة (M1) مع نقاط دخول مؤكدة بالثانية
              </p>
            </div>

            {/* Card 2: التداول الآلي بأحدث التقنيات */}
            <div
              onClick={onExploreAutoTrade}
              className="p-6 rounded-2xl bg-slate-50 hover:bg-sky-50/50 border border-slate-200 hover:border-sky-300 transition-all cursor-pointer group shadow-2xs hover:shadow-md"
            >
              <div className="w-12 h-12 rounded-xl bg-sky-100 text-sky-600 flex items-center justify-center mb-4 group-hover:scale-110 transition-transform">
                <Cpu className="w-6 h-6 text-sky-600" />
              </div>
              <h3 className="text-base font-extrabold text-slate-900 mb-1">
                التداول الآلي
              </h3>
              <p className="text-xs text-slate-500 font-medium">
                بأحدث التقنيات السحابية وتنفيذ فوري على المنصة
              </p>
            </div>

            {/* Card 3: قناة تليجرام للتنبيهات المباشرة */}
            <a
              href={telegramChannelLink}
              target="_blank"
              rel="noopener noreferrer"
              className="p-6 rounded-2xl bg-slate-50 hover:bg-blue-50/50 border border-slate-200 hover:border-blue-300 transition-all cursor-pointer group shadow-2xs hover:shadow-md block"
            >
              <div className="w-12 h-12 rounded-xl bg-blue-100 text-blue-600 flex items-center justify-center mb-4 group-hover:scale-110 transition-transform">
                <Send className="w-6 h-6 text-blue-600" />
              </div>
              <h3 className="text-base font-extrabold text-slate-900 mb-1">
                قناة تليجرام
              </h3>
              <p className="text-xs text-slate-500 font-medium">
                للتنبيهات المباشرة والإشعارات الفورية لحظة بلحظة
              </p>
            </a>

            {/* Card 4: عضويات مرنة تناسب الجميع */}
            <div
              onClick={onStartNow}
              className="p-6 rounded-2xl bg-slate-50 hover:bg-amber-50/50 border border-slate-200 hover:border-amber-300 transition-all cursor-pointer group shadow-2xs hover:shadow-md"
            >
              <div className="w-12 h-12 rounded-xl bg-amber-100 text-amber-600 flex items-center justify-center mb-4 group-hover:scale-110 transition-transform">
                <Users className="w-6 h-6 text-amber-600" />
              </div>
              <h3 className="text-base font-extrabold text-slate-900 mb-1">
                عضويات مرنة
              </h3>
              <p className="text-xs text-slate-500 font-medium">
                باقات مخصصة تناسب جميع المستويات وحسابات التداول
              </p>
            </div>
          </div>

          {/* Section Banner: قسم الأخبار العاجلة والمفكرة الاقتصادية الأسبوعية */}
          {onExploreNews && (
            <div className="mt-8 p-6 sm:p-8 rounded-3xl bg-gradient-to-r from-slate-900 via-slate-900 to-rose-950/70 border border-slate-800 text-white shadow-xl relative overflow-hidden">
              <div className="absolute top-0 right-0 w-96 h-96 bg-rose-500/10 rounded-full blur-3xl pointer-events-none" />
              <div className="relative z-10 flex flex-col lg:flex-row items-center justify-between gap-6">
                <div className="space-y-2 text-center lg:text-right">
                  <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-rose-500/20 border border-rose-500/40 text-rose-300 text-xs font-bold">
                    <span className="w-2 h-2 rounded-full bg-rose-400 animate-ping" />
                    <Flame className="w-3.5 h-3.5 text-rose-400" />
                    <span>تحديث أسبوعي مستمر · مفكرة الفوركس الاقتصادية</span>
                  </div>
                  <h3 className="text-xl sm:text-2xl font-black text-white">
                    الأخبار العاجلة وتوقعات حركة الدولار والعملات 🔴
                  </h3>
                  <p className="text-xs sm:text-sm text-slate-300 max-w-2xl leading-relaxed">
                    تابع أقوى الأخبار الاقتصادية عالية التأثير (الفائدة الأمريكية FOMC، التضخم CPI، الوظائف NFP) مع توقيت مكة ومصر وجرينتش وتوقعات الصعود والهبوط ونشرها كتوصيات تداول مباشرة.
                  </p>
                </div>

                <div className="flex flex-wrap items-center justify-center gap-3 shrink-0">
                  <button
                    type="button"
                    onClick={onExploreNews}
                    className="px-6 py-3 text-sm font-extrabold text-white bg-rose-600 hover:bg-rose-500 active:bg-rose-700 rounded-xl transition-all shadow-lg hover:shadow-rose-500/20 cursor-pointer flex items-center gap-2"
                  >
                    <Newspaper className="w-4 h-4" />
                    <span>تصفح الأخبار والمفكرة الآن ←</span>
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* Official Telegram Interactive Bot Showcase Section */}
          <div className="mt-12 bg-linear-to-br from-indigo-950 via-slate-900 to-indigo-900 rounded-3xl p-6 sm:p-10 text-white shadow-2xl border-2 border-indigo-500/30 relative overflow-hidden">
            <div className="absolute top-0 right-0 w-80 h-80 bg-indigo-500/10 rounded-full blur-3xl pointer-events-none" />
            <div className="absolute bottom-0 left-0 w-80 h-80 bg-emerald-500/10 rounded-full blur-3xl pointer-events-none" />

            <div className="relative z-10 flex flex-col lg:flex-row items-center justify-between gap-8">
              <div className="space-y-4 max-w-2xl text-center lg:text-right">
                <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-indigo-500/20 border border-indigo-400/30 text-indigo-300 text-xs font-black">
                  <Send className="w-3.5 h-3.5 text-indigo-400" />
                  <span>قناة التليجرام العامة الرسمية 📢</span>
                  <span className="bg-emerald-500 text-slate-950 text-[10px] px-2 py-0.5 rounded-full font-black animate-pulse">
                    متاح يومياً
                  </span>
                </div>

                <h3 className="text-2xl sm:text-3xl font-black text-white leading-tight">
                  انضم إلى قناة التليجرام العامة <span className="text-indigo-400">@ZadNBFX</span> وتابع البث والتقارير
                </h3>

                <p className="text-slate-300 text-sm sm:text-base leading-relaxed">
                  تابع الجلسة الصباحية المجانية يومياً من 10:30 صباحاً حتى 01:00 ظهراً بتوقيت مصر مع التقرير الختامي، وتعرّف على مواعيد الجلسة المسائية الحصرية للقناة الخاصة VIP وروبوت كيوتكس.
                </p>

                <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 pt-2 text-xs">
                  <div className="bg-slate-800/70 border border-slate-700/60 rounded-xl p-3 text-center space-y-1">
                    <div className="text-indigo-400 font-black">☀️ الجلسة الصباحية</div>
                    <div className="text-slate-400 text-[11px]">10:30 ص - 01:00 ظهراً للقناة العامة</div>
                  </div>
                  <div className="bg-slate-800/70 border border-slate-700/60 rounded-xl p-3 text-center space-y-1">
                    <div className="text-emerald-400 font-black">👑 جلسة VIP المسائية</div>
                    <div className="text-slate-400 text-[11px]">04:30 م - 07:00 م (الهدف +60%)</div>
                  </div>
                  <div className="bg-slate-800/70 border border-slate-700/60 rounded-xl p-3 text-center space-y-1 col-span-2 sm:col-span-1">
                    <div className="text-amber-400 font-black">💎 اشتراكات مرنة</div>
                    <div className="text-slate-400 text-[11px]">تفعيل فوري لقناة VIP والروبوت</div>
                  </div>
                </div>
              </div>

              <div className="flex flex-col sm:flex-row lg:flex-col gap-3 shrink-0 w-full sm:w-auto">
                <a
                  href={telegramChannelLink}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="px-8 py-4 text-center text-base font-black text-white bg-linear-to-r from-indigo-600 to-indigo-500 hover:from-indigo-500 hover:to-indigo-400 active:scale-98 rounded-2xl shadow-xl shadow-indigo-600/30 transition-all flex items-center justify-center gap-3 cursor-pointer group"
                >
                  <Send className="w-5 h-5 text-white group-hover:translate-x-1 transition-transform" />
                  <span>انضم للقناة العامة على تليجرام</span>
                </a>

                <a
                  href={resolvedSupportUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="px-6 py-3 text-center text-xs font-bold text-slate-300 hover:text-white bg-slate-800/80 hover:bg-slate-800 border border-slate-700 rounded-xl transition-all flex items-center justify-center gap-2 cursor-pointer"
                >
                  <span>💬 تواصل مباشر مع الدعم الفني ({resolvedSupportHandle}) للإشراف والتفعيل</span>
                </a>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* Video Modal Walkthrough */}
      {showVideoModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/80 backdrop-blur-sm animate-in fade-in duration-200">
          <div className="bg-white rounded-2xl p-6 max-w-lg w-full space-y-4 shadow-2xl border border-slate-200">
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <h3 className="text-lg font-bold text-slate-900 flex items-center gap-2">
                <Play className="w-5 h-5 text-emerald-600 fill-emerald-600" />
                <span>شرح منصة وتداول ZAD FX</span>
              </h3>
              <button
                type="button"
                onClick={() => setShowVideoModal(false)}
                className="text-slate-400 hover:text-slate-700 text-sm font-bold cursor-pointer"
              >
                ✕
              </button>
            </div>

            <div className="aspect-video bg-slate-950 rounded-xl flex flex-col items-center justify-center text-center p-4 text-white space-y-3">
              <div className="w-14 h-14 rounded-full bg-emerald-600/30 border-2 border-emerald-400 flex items-center justify-center animate-pulse">
                <Play className="w-6 h-6 fill-white text-white ml-0.5" />
              </div>
              <div className="text-sm font-bold">شاهد كيفية استقبال الإشارة وفتح الصفقة بالثانية</div>
              <p className="text-xs text-slate-400 max-w-xs">
                يقوم النظام بتحليل الشموع بدقة متناهية وإرسال الإشارة عبر تليجرام والروبوت العائم مباشرة.
              </p>
            </div>

            <div className="flex justify-end pt-2">
              <button
                type="button"
                onClick={() => {
                  setShowVideoModal(false);
                  onStartNow();
                }}
                className="px-5 py-2 text-sm font-bold text-white bg-emerald-600 hover:bg-emerald-500 rounded-xl cursor-pointer"
              >
                ابدأ التداول الآن
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
