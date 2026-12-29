import React, { useState, useEffect, useMemo, useRef } from 'react';
import {
  Activity,
  BarChart2,
  Bell,
  Check,
  CheckCircle2,
  Clock,
  Code,
  Copy,
  Crown,
  DollarSign,
  Download,
  ExternalLink,
  Eye,
  Globe,
  Key,
  Lock,
  Play,
  Plus,
  Power,
  Radio,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Trash2,
  TrendingUp,
  UserPlus,
  X,
  Zap
} from 'lucide-react';
import type { VipSubscriber, SignalItem, LivePairSnapshot } from '../App';
import { buildFloatingQuotexRobotScript } from '../utils/robotScriptTemplate';
import {
  fetchRobotFeedFromFirestore,
  saveSubscriberToFirestore,
  saveCloudSubscribers,
  syncSubscribersToRobotLicenses,
  saveCloudRobotSettings,
  canWriteFirestoreAsAdmin,
  FIRESTORE_REST_BASE
} from '../firebase';

export type RobotStrategyEngineMode = 'PUBLIC_CLASSIC' | 'VIP_WITH_MPB';

export interface QuotexRobotSettings {
  isPublishedToVisitors: boolean;
  robotTitle: string;
  version: string;
  defaultMode: 'AUTO' | 'MANUAL';
  strategyEngineMode?: RobotStrategyEngineMode;
  noMartingaleStrict: boolean;
  soundAlertsEnabled: boolean;
  autoSelectPair: boolean;
  autoSetExpiryM1: boolean;
  defaultStakeUsd: number;
}

interface QuotexRobotAdminPageProps {
  adminToken?: string;
  ensureExpressAdminToken?: (forceRefresh?: boolean) => Promise<string>;
  onSyncCloudToServer?: (tokOverride?: string) => Promise<boolean>;
  robotSettings: QuotexRobotSettings;
  setRobotSettings: React.Dispatch<React.SetStateAction<QuotexRobotSettings>>;
  subscribers?: VipSubscriber[];
  setSubscribers: React.Dispatch<React.SetStateAction<VipSubscriber[]>>;
  signals?: SignalItem[];
  liveMarket?: LivePairSnapshot[];
  onTriggerSignalNow: (preferredPair?: string) => void;
  onNavigateView: (view: 'visitor' | 'admin' | 'stats' | 'robot') => void;
  isAdmin?: boolean;
  isFirebaseAdmin?: boolean;
  onDeleteSubscriber?: (subId: string) => Promise<void> | void;
  onGoogleAdminLogin?: () => Promise<{ ok: boolean; error?: string; email?: string } | void> | void;
  isGoogleLoggingIn?: boolean;
  onOpenLoginModal?: () => void;
}

export default function QuotexRobotAdminPage({
  adminToken,
  ensureExpressAdminToken,
  onSyncCloudToServer,
  robotSettings,
  setRobotSettings,
  subscribers = [],
  setSubscribers,
  signals = [],
  liveMarket = [],
  onTriggerSignalNow,
  onNavigateView,
  isAdmin = true,
  isFirebaseAdmin = false,
  onDeleteSubscriber,
  onGoogleAdminLogin,
  isGoogleLoggingIn = false,
  onOpenLoginModal
}: QuotexRobotAdminPageProps) {
  const safeSubscribers = subscribers || [];
  const safeSignals = signals || [];
  const safeLiveMarket = liveMarket || [];
  const [isSavingSettings, setIsSavingSettings] = useState(false);
  const [settingsSavedBadge, setSettingsSavedBadge] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  // Check if official global market is currently open
  const isGlobalMarketOpen = useMemo(() => {
    const now = new Date();
    const day = now.getUTCDay();
    const hour = now.getUTCHours();
    if (day === 6) return false;
    if (day === 5 && hour >= 21) return false;
    if (day === 0 && hour < 21) return false;
    return true;
  }, []);

  // Floating Widget Live Simulator State
  const [widgetMinimized, setWidgetMinimized] = useState(false);
  const [widgetClosed, setWidgetClosed] = useState<boolean>(false);

  const handleSetWidgetClosed = (closed: boolean) => {
    setWidgetClosed(closed);
    try {
      localStorage.setItem('zad_sim_widget_closed', String(closed));
    } catch {}
  };
  const [showWidgetInfo, setShowWidgetInfo] = useState(false);
  const [widgetMode, setWidgetMode] = useState<'AUTO' | 'MANUAL'>(robotSettings.defaultMode || 'MANUAL');
  const [widgetStakeUsd, setWidgetStakeUsd] = useState<number>(robotSettings.defaultStakeUsd || 5);
  const [widgetSoundOn, setWidgetSoundOn] = useState<boolean>(robotSettings.soundAlertsEnabled ?? true);
  const [selectedTestApiKey, setSelectedTestApiKey] = useState<string>('');
  const [apiFeedResponse, setApiFeedResponse] = useState<any>(null);
  const [isTestingApi, setIsTestingApi] = useState<boolean>(false);

  // Floating Widget Draggable Position State
  const [widgetPosition, setWidgetPosition] = useState<{ x: number; y: number } | null>(null);
  const dragStartPos = useRef<{ mouseX: number; mouseY: number; initX: number; initY: number }>({ mouseX: 0, mouseY: 0, initX: 0, initY: 0 });

  const handleDragStart = (e: React.MouseEvent) => {
    if ((e.target as HTMLElement).tagName === 'BUTTON' || (e.target as HTMLElement).tagName === 'A') return;
    dragStartPos.current = {
      mouseX: e.clientX,
      mouseY: e.clientY,
      initX: widgetPosition?.x || 0,
      initY: widgetPosition?.y || 0
    };
    const handleMouseMove = (moveEvent: MouseEvent) => {
      const dx = moveEvent.clientX - dragStartPos.current.mouseX;
      const dy = moveEvent.clientY - dragStartPos.current.mouseY;
      setWidgetPosition({
        x: dragStartPos.current.initX + dx,
        y: dragStartPos.current.initY + dy
      });
    };
    const handleMouseUp = () => {
      window.removeEventListener('mousemove', handleMouseMove);
      window.removeEventListener('mouseup', handleMouseUp);
    };
    window.addEventListener('mousemove', handleMouseMove);
    window.addEventListener('mouseup', handleMouseUp);
  };

  const handleTouchStart = (e: React.TouchEvent) => {
    if ((e.target as HTMLElement).tagName === 'BUTTON' || (e.target as HTMLElement).tagName === 'A') return;
    const touch = e.touches[0];
    dragStartPos.current = {
      mouseX: touch.clientX,
      mouseY: touch.clientY,
      initX: widgetPosition?.x || 0,
      initY: widgetPosition?.y || 0
    };
    const handleTouchMove = (moveEvent: TouchEvent) => {
      const t = moveEvent.touches[0];
      const dx = t.clientX - dragStartPos.current.mouseX;
      const dy = t.clientY - dragStartPos.current.mouseY;
      setWidgetPosition({
        x: dragStartPos.current.initX + dx,
        y: dragStartPos.current.initY + dy
      });
    };
    const handleTouchEnd = () => {
      window.removeEventListener('touchmove', handleTouchMove);
      window.removeEventListener('touchend', handleTouchEnd);
    };
    window.addEventListener('touchmove', handleTouchMove);
    window.addEventListener('touchend', handleTouchEnd);
  };

  // Floating screen mode (fixed viewport float vs inside simulation canvas) - persistent in localStorage
  const [isScreenFloating, setIsScreenFloating] = useState<boolean>(() => {
    try {
      const saved = localStorage.getItem('zad_sim_screen_floating');
      return saved !== null ? saved === 'true' : true; // Default to TRUE (persistently floating)
    } catch {
      return true;
    }
  });

  const toggleScreenFloating = (val?: boolean) => {
    setIsScreenFloating(prev => {
      const next = val !== undefined ? val : !prev;
      try {
        localStorage.setItem('zad_sim_screen_floating', String(next));
      } catch {}
      return next;
    });
  };

  // Calm 1-second candle countdown tick for the preview card
  const [candleSecondsLeft, setCandleSecondsLeft] = useState<number>(() => 60 - new Date().getSeconds());
  useEffect(() => {
    const timer = setInterval(() => {
      setCandleSecondsLeft(60 - new Date().getSeconds());
    }, 1000);
    return () => clearInterval(timer);
  }, []);

  // Simulated Quotex Platform State
  const [simQuotexPair, setSimQuotexPair] = useState<string>('EUR/USD');
  const [simQuotexExpiry, setSimQuotexExpiry] = useState<string>('M1 (01:00)');
  const [simAlertBanner, setSimAlertBanner] = useState<string | null>(null);
  const [simAutoTradeStatus, setSimAutoTradeStatus] = useState<
    'IDLE' | 'ALERT_RECEIVED' | 'PAIR_SELECTED' | 'TRADE_OPENED'
  >('IDLE');
  const [simCountdownSec, setSimCountdownSec] = useState<number>(0);
  const [simTestFeedback, setSimTestFeedback] = useState<string | null>(null);

  // New Member Robot Key Generator Form
  const [newKeyMemberName, setNewKeyMemberName] = useState('');
  const [newKeyQuotexId, setNewKeyQuotexId] = useState('');
  const [newKeyExpiryDate, setNewKeyExpiryDate] = useState(() =>
    new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10)
  );
  const [newKeyStake, setNewKeyStake] = useState<number>(5);
  const [newKeyMode, setNewKeyMode] = useState<'AUTO' | 'MANUAL'>('AUTO');
  const [isCreatingKey, setIsCreatingKey] = useState(false);
  const [searchMemberQuery, setSearchMemberQuery] = useState('');
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [isSyncingCloudManual, setIsSyncingCloudManual] = useState(false);
  const [googleLinkFeedback, setGoogleLinkFeedback] = useState<{
    type: 'success' | 'error';
    message: string;
    showStandaloneLink?: boolean;
  } | null>(null);

  useEffect(() => {
    if (isFirebaseAdmin) {
      setGoogleLinkFeedback(prev =>
        prev?.type === 'error'
          ? { type: 'success', message: '✅ تم ربط السحابة بحساب Google ومزامنة جميع المفاتيح بنجاح!' }
          : prev
      );
    }
  }, [isFirebaseAdmin]);

  const handleClickGoogleLink = async () => {
    if (!onGoogleAdminLogin) return;
    setGoogleLinkFeedback(null);
    const res = await onGoogleAdminLogin();
    const isInIframe = typeof window !== 'undefined' && window.self !== window.top;
    if (res && typeof res === 'object') {
      if (res.ok) {
        setGoogleLinkFeedback({
          type: 'success',
          message: '✅ تم ربط حساب Google بنجاح وتمت مزامنة جميع المفاتيح والأعضاء في السحابة الدائمة!'
        });
        fetchLiveRobotApiFeed(selectedTestApiKey, false);
      } else {
        setGoogleLinkFeedback({
          type: 'error',
          message: res.error || 'تعذر ربط حساب Google — أعد المحاولة أو افتح الصفحة خارج إطار المعاينة.',
          showStandaloneLink: isInIframe
        });
      }
    } else if (!isFirebaseAdmin) {
      setGoogleLinkFeedback({
        type: 'error',
        message: isInIframe
          ? 'لم تكتمل جلسة Google داخل إطار المعاينة — افتح الصفحة في نافذة متصفح مستقلة لإتمام الربط.'
          : 'لم يكتمل الربط بحساب Google — يرجى إعادة المحاولة واختيار حساب المشرف.',
        showStandaloneLink: isInIframe
      });
    }
  };

  // Momentum Pause Breakout Strategy & Radar State
  const [isTriggeringMomentumPause, setIsTriggeringMomentumPause] = useState(false);
  const [momentumTriggerFeedback, setMomentumTriggerFeedback] = useState<string | null>(null);
  const [momentumRadar, setMomentumRadar] = useState<any[]>([]);
  const [isLoadingMomentumRadar, setIsLoadingMomentumRadar] = useState(false);

  const getAuthHeaders = (includeJson = true): Record<string, string> => ({
    ...(includeJson ? { 'Content-Type': 'application/json' } : {}),
    ...(adminToken ? { Authorization: `Bearer ${adminToken}` } : {})
  });

  const fetchMomentumRadar = async () => {
    if (!adminToken) return;
    setIsLoadingMomentumRadar(true);
    try {
      const res = await fetch('/api/admin/momentum-pause/status', {
        headers: getAuthHeaders(false)
      });
      const data = await res.json();
      if (res.ok && data.ok && Array.isArray(data.radar)) {
        setMomentumRadar(data.radar);
      }
    } catch (_e) {
      // Ignore
    } finally {
      setIsLoadingMomentumRadar(false);
    }
  };

  useEffect(() => {
    fetchMomentumRadar();
    const interval = setInterval(fetchMomentumRadar, 15000);
    return () => clearInterval(interval);
  }, [adminToken]);

  const handleTriggerMomentumPauseNow = async (preferredPair?: string, direction?: 'CALL' | 'PUT') => {
    setIsTriggeringMomentumPause(true);
    setMomentumTriggerFeedback(null);
    try {
      const res = await fetch('/api/admin/momentum-pause/trigger-now', {
        method: 'POST',
        headers: getAuthHeaders(),
        body: JSON.stringify({ preferredPair, direction })
      });
      const data = await res.json();
      if (res.ok && data.ok) {
        setMomentumTriggerFeedback(`✅ تم إرسال إشارة Momentum Pause بنجاح إلى قناة VIP وروبوت كيوتكس! (${data.signal?.asset} - ${data.signal?.direction})`);
      } else {
        setMomentumTriggerFeedback(`❌ فشل: ${data.error || 'تعذر الإرسال'}`);
      }
    } catch (err: any) {
      setMomentumTriggerFeedback(`❌ خطأ اتصال: ${err?.message || 'خطأ غير معروف'}`);
    } finally {
      setIsTriggeringMomentumPause(false);
      setTimeout(() => setMomentumTriggerFeedback(null), 8000);
    }
  };

  // Play crisp Web Audio beep alert when signal arrives
  const playRobotAlertSound = (type: 'signal' | 'open') => {
    if (!widgetSoundOn) return;
    try {
      const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
      if (!AudioCtx) return;
      const ctx = new AudioCtx();
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = type === 'open' ? 'triangle' : 'sine';
      osc.frequency.setValueAtTime(type === 'open' ? 880 : 660, ctx.currentTime);
      gain.gain.setValueAtTime(0.12, ctx.currentTime);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start();
      osc.stop(ctx.currentTime + (type === 'open' ? 0.28 : 0.18));
    } catch (_e) {
      // Ignore audio errors
    }
  };

  // Strictly 0-Martingale stats calculated from today's signals
  const robotZeroGaleStats = useMemo(() => {
    const directWins = safeSignals.filter(s => s.status === 'WIN').length;
    const directLosses = safeSignals.filter(s => s.status === 'LOSS' || s.status === 'WIN_GALE1').length;
    const pendingCount = safeSignals.filter(s => s.status === 'PENDING').length;
    const totalFinished = directWins + directLosses;
    const winRate = totalFinished > 0 ? Math.round((directWins / totalFinished) * 100) : 100;
    return {
      wins: directWins,
      losses: directLosses,
      pending: pendingCount,
      total: totalFinished,
      winRate
    };
  }, [safeSignals]);

  const latestSignal = safeSignals[0] || null;

  // Manual strictly user-click counters for Wins / Losses / Win Rate (Strictly manual, no program auto-increment, resets to 0 on robot close)
  const [manualWins, setManualWins] = useState<number>(0);
  const [manualLosses, setManualLosses] = useState<number>(0);

  const manualTotal = manualWins + manualLosses;
  const manualRate = manualTotal > 0 ? Math.round((manualWins / manualTotal) * 100) : 100;

  // Holy Quran audio player state (Sheikh Maher Al-Muaiqly)
  const [showQuranBar, setShowQuranBar] = useState<boolean>(false);
  const [isQuranPlaying, setIsQuranPlaying] = useState<boolean>(false);
  const quranAudioRef = useRef<HTMLAudioElement | null>(null);

  const handleToggleQuran = () => {
    if (!quranAudioRef.current) {
      const audio = new Audio('https://backup.qurango.net/radio/maher');
      audio.preload = 'none';
      audio.onplay = () => setIsQuranPlaying(true);
      audio.onpause = () => setIsQuranPlaying(false);
      audio.onerror = () => {
        audio.src = 'https://qurango.net/radio/maher';
        audio.play().catch(() => {});
      };
      quranAudioRef.current = audio;
    }

    if (!showQuranBar) {
      setShowQuranBar(true);
      quranAudioRef.current.play().then(() => setIsQuranPlaying(true)).catch(() => {});
    } else {
      if (isQuranPlaying) {
        quranAudioRef.current.pause();
      } else {
        quranAudioRef.current.play().catch(() => {});
      }
    }
  };

  const handleToggleQuranPlayPause = () => {
    if (!quranAudioRef.current) return;
    if (isQuranPlaying) {
      quranAudioRef.current.pause();
    } else {
      quranAudioRef.current.play().catch(() => {});
    }
  };

  const handleCloseQuranBar = () => {
    if (quranAudioRef.current) {
      quranAudioRef.current.pause();
      quranAudioRef.current.currentTime = 0;
    }
    setIsQuranPlaying(false);
    setShowQuranBar(false);
  };

  const handleCloseRobot = () => {
    setManualWins(0);
    setManualLosses(0);
    handleCloseQuranBar();
    handleSetWidgetClosed(true);
  };

  // Live Telegram connection test state
  const [isTestingTelegram, setIsTestingTelegram] = useState(false);
  const [telegramTestResult, setTelegramTestResult] = useState<{
    ok: boolean;
    message: string;
    messageId?: number;
  } | null>(null);

  const handleTestTelegramConnection = async () => {
    setIsTestingTelegram(true);
    setTelegramTestResult(null);
    try {
      const res = await fetch('/api/telegram/test-connection', {
        method: 'POST',
        headers: getAuthHeaders(false)
      });
      const data = await res.json();
      if (res.ok && data.ok) {
        setTelegramTestResult({
          ok: true,
          message: data.message || 'تم إرسال رسالة الفحص بنجاح إلى القناة!',
          messageId: data.messageId
        });
      } else {
        setTelegramTestResult({
          ok: false,
          message: data.error || 'فشل الاتصال بتليجرام'
        });
      }
    } catch (e: any) {
      setTelegramTestResult({
        ok: false,
        message: e.message || 'خطأ في الاتصال بالخادم'
      });
    } finally {
      setIsTestingTelegram(false);
    }
  };

  const lastAlertedSignalIdRef = useRef<string | null>(null);
  const [serverConnectionMode, setServerConnectionMode] = useState<'checking' | 'express_live' | 'static_only'>('checking');

  // Fetch Live API Feed for the selected registered member API Key (Express API + Cloud Firestore verification)
  const fetchLiveRobotApiFeed = async (keyToTest?: string, silent = false) => {
    const activeKey = (keyToTest ?? selectedTestApiKey).trim();
    if (!silent) setIsTestingApi(true);
    let expressData: any = null;
    try {
      const res = await fetch(`/api/quotex-robot/feed?apiKey=${encodeURIComponent(activeKey)}`, {
        credentials: 'include',
        headers: adminToken ? { Authorization: `Bearer ${adminToken}` } : {}
      });
      const ct = res.headers.get('content-type') || '';
      if (ct.includes('application/json')) {
        const data = await res.json();
        setServerConnectionMode('express_live');
        if (data?.authorized === true) {
          setApiFeedResponse(data);
          if (!silent) setIsTestingApi(false);
          return;
        }
        expressData = data;
      } else {
        setServerConnectionMode('static_only');
      }
    } catch (_e) {
      setServerConnectionMode('static_only');
    }

    const fsFeed = await fetchRobotFeedFromFirestore(activeKey);
    if (fsFeed?.authorized === true) {
      setApiFeedResponse(fsFeed);
      if (onSyncCloudToServer && canWriteFirestoreAsAdmin()) {
        onSyncCloudToServer().catch(() => false);
      }
    } else {
      setApiFeedResponse(expressData || fsFeed);
    }
    if (!silent) setIsTestingApi(false);
  };

  useEffect(() => {
    fetchLiveRobotApiFeed(selectedTestApiKey, false);
    const pollTimer = setInterval(() => {
      fetchLiveRobotApiFeed(selectedTestApiKey, true);
    }, 3000);
    return () => clearInterval(pollTimer);
  }, [selectedTestApiKey, safeSignals.length, adminToken, isAdmin]);

  useEffect(() => {
    const activeSig = latestSignal?.status === 'PENDING' ? latestSignal : apiFeedResponse?.activeSignal;
    if (activeSig?.asset && activeSig.status === 'PENDING') {
      setSimQuotexPair(activeSig.asset);
      if (activeSig.id && lastAlertedSignalIdRef.current !== activeSig.id) {
        lastAlertedSignalIdRef.current = activeSig.id;
        playRobotAlertSound('signal');
      }
    }
  }, [latestSignal?.id, latestSignal?.asset, latestSignal?.status, apiFeedResponse?.activeSignal?.id]);

  // Simulate receiving signal -> Alert -> Auto selecting Pair & Expiry -> Auto opening trade at entry time
  const handleSimulateFullCycle = () => {
    const targetPair = latestSignal?.asset || safeLiveMarket[0]?.pair || 'EUR/USD';
    const targetDir = latestSignal?.direction || 'CALL';
    const targetMin = latestSignal?.entryTime || ':35';

    playRobotAlertSound('signal');
    setSimAutoTradeStatus('ALERT_RECEIVED');
    setSimAlertBanner(
      `🔔 إشارة جديدة وصلت عبر API: ${targetPair} (${
        targetDir === 'CALL' ? 'صعود 🟢' : 'هبوط 🔴'
      }) للدقيقة ${targetMin}`
    );
    setSimCountdownSec(3);

    setTimeout(() => {
      setSimQuotexPair(targetPair);
      setSimQuotexExpiry('M1 (01:00 دقيقة)');
      setSimAutoTradeStatus('PAIR_SELECTED');
      setSimAlertBanner(
        `🎯 تم تلقائياً اختيار الزوج (${targetPair}) وضبط الصلاحية (M1 - 1 دقيقة) بدون مضاعفات`
      );
      setSimCountdownSec(2);
    }, 1200);

    setTimeout(() => {
      if (widgetMode === 'AUTO') {
        playRobotAlertSound('open');
        setSimAutoTradeStatus('TRADE_OPENED');
        setSimAlertBanner(
          `🚀 تم فتح صفقة ${
            targetDir === 'CALL' ? 'صعود CALL 🟢' : 'هبوط PUT 🔴'
          } تلقائياً على ${targetPair} بقيمة $${widgetStakeUsd} — الصفقة جارية الآن طوال فترة فتحها!`
        );
        setSimCountdownSec(60);
        let s = 60;
        const tick = setInterval(() => {
          s -= 6;
          if (s <= 0) {
            clearInterval(tick);
            setSimAutoTradeStatus('IDLE');
            setSimAlertBanner(null);
            setSimCountdownSec(0);
          } else {
            setSimCountdownSec(s);
          }
        }, 1000);
      } else {
        setSimAlertBanner(
          `✋ الوضع اليدوي مفعل: الزوج (${targetPair}) والصلاحية جاهزان — اضغط زر الصعود أو الهبوط للتنفيذ`
        );
        setSimCountdownSec(0);
        setTimeout(() => {
          setSimAutoTradeStatus('IDLE');
          setSimAlertBanner(null);
        }, 6000);
      }
    }, 2800);
  };

  const generateMemberApiKeyStr = () => {
    const seg = () => Math.random().toString(36).toUpperCase().replace(/[^A-Z0-9]/g, 'X').slice(2, 6).padEnd(4, 'X');
    const num = Math.floor(1000 + Math.random() * 9000);
    return `QX-ZAD-${seg()}-${seg()}-${num}`;
  };

  const handleSaveRobotSettings = async (nextSettings?: Partial<QuotexRobotSettings>) => {
    const updated: QuotexRobotSettings = {
      ...robotSettings,
      ...nextSettings,
      noMartingaleStrict: true
    };
    setRobotSettings(updated);
    setIsSavingSettings(true);
    let savedOk = false;
    try {
      let activeTok = adminToken || (ensureExpressAdminToken ? await ensureExpressAdminToken() : '');
      const attemptSave = (tok: string) =>
        fetch('/api/robot-settings', {
          method: 'POST',
          credentials: 'include',
          headers: {
            'Content-Type': 'application/json',
            ...(tok ? { Authorization: `Bearer ${tok}` } : {})
          },
          body: JSON.stringify(updated)
        });
      let res = await attemptSave(activeTok);
      if (res.status === 401 && ensureExpressAdminToken) {
        const refreshed = await ensureExpressAdminToken(true);
        if (refreshed) {
          activeTok = refreshed;
          res = await attemptSave(refreshed);
        }
      }
      const ct = res.headers.get('content-type') || '';
      if (res.ok && ct.includes('application/json')) {
        const data = await res.json();
        if (data.ok && data.robotSettings) {
          setRobotSettings(data.robotSettings);
          savedOk = true;
        }
      }
    } catch (_e) {}

    if (canWriteFirestoreAsAdmin()) {
      const cloudOk = await saveCloudRobotSettings(updated).catch(() => false);
      if (cloudOk) savedOk = true;
    }

    if (savedOk) {
      setSettingsSavedBadge(true);
      setTimeout(() => setSettingsSavedBadge(false), 2500);
    }
    setIsSavingSettings(false);
  };

  const [memberUpdateToast, setMemberUpdateToast] = useState<{
    type: 'success' | 'error';
    message: string;
  } | null>(null);

  const handleCreateMemberKey = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isAdmin) return;
    if (!newKeyMemberName.trim()) {
      setMemberUpdateToast({ type: 'error', message: '⚠️ يرجى إدخال اسم العضو أولاً.' });
      return;
    }
    setIsCreatingKey(true);
    setMemberUpdateToast(null);
    let createdSub: VipSubscriber | null = null;
    let savedToServer = false;
    let savedToCloud = false;
    let serverErrorMsg = '';
    try {
      let activeTok = adminToken || (ensureExpressAdminToken ? await ensureExpressAdminToken() : '');
      const attemptCreate = (tok: string) =>
        fetch('/api/quotex-robot/create-key', {
          method: 'POST',
          credentials: 'include',
          headers: {
            'Content-Type': 'application/json',
            ...(tok ? { Authorization: `Bearer ${tok}` } : {})
          },
          body: JSON.stringify({
            name: newKeyMemberName.trim(),
            brokerAccountId: newKeyQuotexId.trim(),
            expiryDate: newKeyExpiryDate,
            tradeStake: newKeyStake,
            defaultMode: newKeyMode
          })
        });
      let res = await attemptCreate(activeTok);
      if (res.status === 401 && ensureExpressAdminToken) {
        const refreshed = await ensureExpressAdminToken(true);
        if (refreshed) {
          activeTok = refreshed;
          res = await attemptCreate(refreshed);
        }
      }
      const ct = res.headers.get('content-type') || '';
      if (ct.includes('application/json')) {
        const data = await res.json().catch(() => ({}));
        if (res.ok && data.ok && data.subscriber) {
          createdSub = data.subscriber;
          savedToServer = true;
        } else if (data?.error) {
          serverErrorMsg = data.error;
        }
      } else if (!res.ok) {
        serverErrorMsg = `خطأ من الخادم (${res.status})`;
      }
    } catch (_e) {}

    if (!createdSub && canWriteFirestoreAsAdmin()) {
      const newKey = generateMemberApiKeyStr();
      createdSub = {
        id: `sub-${Date.now()}`,
        name: newKeyMemberName.trim(),
        email: '',
        phone: '',
        broker: newKeyQuotexId.trim() ? 'Quotex (كوتيكس)' : 'بدون منصة محددة',
        brokerAccountId: newKeyQuotexId.trim(),
        subscriptionType: 'paid_plan',
        planDuration: '1_month',
        status: 'ACTIVE',
        expiryDate: newKeyExpiryDate,
        robotExpiryDate: newKeyExpiryDate,
        robotEnabled: true,
        robotApiKey: newKey,
        robotDefaultMode: newKeyMode,
        robotTradeStake: newKeyStake,
        createdAt: new Date().toISOString()
      };
    }

    if (createdSub && canWriteFirestoreAsAdmin()) {
      savedToCloud = await saveSubscriberToFirestore(createdSub).catch(() => false);
    }

    if (createdSub && (savedToServer || savedToCloud)) {
      setSubscribers(prev => [createdSub!, ...prev.filter(s => s.id !== createdSub!.id)]);
      const activeKey = createdSub.robotApiKey || '';
      if (activeKey) setSelectedTestApiKey(activeKey);
      if (savedToCloud && !savedToServer && onSyncCloudToServer) {
        (ensureExpressAdminToken ? ensureExpressAdminToken(true) : Promise.resolve(adminToken || ''))
          .then(tok => (tok ? onSyncCloudToServer(tok) : false))
          .catch(() => false);
      }
      setNewKeyMemberName('');
      setNewKeyQuotexId('');
      const whereSaved =
        savedToServer && savedToCloud
          ? 'في قاعدة بيانات السيرفر والسحابة الدائمة (Firestore) بنجاح'
          : savedToServer
          ? 'في قاعدة السيرفر الحالية (سجّل الدخول بحساب Google لحفظ نسخة سحابية دائمة)'
          : 'في السحابة الدائمة (Firestore) — افتح السيرفر الحي للمزامنة التلقائية';
      setMemberUpdateToast({
        type: 'success',
        message: `✅ تم إنشاء مفتاح العضو (${createdSub.name}) وحفظه ${whereSaved}: ${activeKey}`
      });
      setTimeout(() => setMemberUpdateToast(null), 6000);
    } else {
      setMemberUpdateToast({
        type: 'error',
        message:
          serverErrorMsg
            ? `❌ ${serverErrorMsg}`
            : '❌ تعذر حفظ المفتاح في قاعدة البيانات — تأكد من تسجيل الدخول بحساب المشرف'
      });
    }
    setIsCreatingKey(false);
  };

  const handleUpdateSubscriberRobot = async (
    subId: string,
    payload: {
      status?: 'ACTIVE' | 'PENDING' | 'BANNED';
      robotEnabled?: boolean;
      robotExpiryDate?: string;
      robotDefaultMode?: 'AUTO' | 'MANUAL';
      robotTradeStake?: number;
      regenerateRobotApiKey?: boolean;
    }
  ) => {
    if (!isAdmin) return;
    let updatedSub: VipSubscriber | null = null;
    let savedToServer = false;
    let savedToCloud = false;
    let serverErrorMsg = '';
    try {
      let activeTok = adminToken || (ensureExpressAdminToken ? await ensureExpressAdminToken() : '');
      const attemptPatch = (tok: string) =>
        fetch(`/api/subscribers/${subId}`, {
          method: 'PATCH',
          credentials: 'include',
          headers: {
            'Content-Type': 'application/json',
            ...(tok ? { Authorization: `Bearer ${tok}` } : {})
          },
          body: JSON.stringify(payload)
        });
      let res = await attemptPatch(activeTok);
      if (res.status === 401 && ensureExpressAdminToken) {
        const refreshed = await ensureExpressAdminToken(true);
        if (refreshed) {
          activeTok = refreshed;
          res = await attemptPatch(refreshed);
        }
      }
      const ct = res.headers.get('content-type') || '';
      if (ct.includes('application/json')) {
        const data = await res.json().catch(() => ({}));
        if (res.ok && data.ok && data.subscriber) {
          updatedSub = data.subscriber;
          savedToServer = true;
        } else if (data?.error) {
          serverErrorMsg = data.error;
        }
      }
    } catch (_e) {}

    if (!updatedSub && canWriteFirestoreAsAdmin()) {
      const existing = safeSubscribers.find(s => s.id === subId);
      if (existing) {
        updatedSub = {
          ...existing,
          ...(payload.status !== undefined ? { status: payload.status } : {}),
          ...(payload.robotEnabled !== undefined ? { robotEnabled: payload.robotEnabled } : {}),
          ...(payload.robotExpiryDate !== undefined
            ? { robotExpiryDate: payload.robotExpiryDate, expiryDate: payload.robotExpiryDate }
            : {}),
          ...(payload.robotDefaultMode !== undefined ? { robotDefaultMode: payload.robotDefaultMode } : {}),
          ...(payload.robotTradeStake !== undefined ? { robotTradeStake: payload.robotTradeStake } : {}),
          ...(payload.regenerateRobotApiKey ? { robotApiKey: generateMemberApiKeyStr() } : {})
        };
      }
    }

    if (updatedSub && canWriteFirestoreAsAdmin()) {
      savedToCloud = await saveSubscriberToFirestore(updatedSub).catch(() => false);
    }

    if (updatedSub && (savedToServer || savedToCloud)) {
      setSubscribers(prev => prev.map(s => (s.id === subId ? updatedSub! : s)));
      setMemberUpdateToast({
        type: 'success',
        message: `✅ تم حفظ تحديثات (${updatedSub.name}) وتاريخ الصلاحية (${updatedSub.robotExpiryDate || updatedSub.expiryDate || '-'}) في قاعدة البيانات بنجاح.`
      });
      setTimeout(() => setMemberUpdateToast(null), 4000);
    } else {
      setMemberUpdateToast({
        type: 'error',
        message:
          serverErrorMsg
            ? `❌ ${serverErrorMsg}`
            : '❌ تعذر حفظ التحديثات — تأكد من تسجيل الدخول بحساب المشرف'
      });
    }
  };

  const handleApproveSubscriber = async (subId: string) => {
    if (!isAdmin) return;
    const target = subscribers.find(s => s.id === subId);
    const expDate =
      target?.robotExpiryDate ||
      target?.expiryDate ||
      new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
    await handleUpdateSubscriberRobot(subId, {
      status: 'ACTIVE',
      robotEnabled: true,
      robotExpiryDate: expDate,
      ...(!target?.robotApiKey ? { regenerateRobotApiKey: true } : {})
    });
  };

  const handleCopy = (text: string, id: string) => {
    navigator.clipboard.writeText(text);
    setCopiedId(id);
    setTimeout(() => setCopiedId(null), 2000);
  };

  const PUBLISHED_CLOUD_ORIGIN = 'https://ais-pre-vplsbzvt35dzg6l6qdryd4-317188159968.europe-west2.run.app';
  const WORKSPACE_DEV_ORIGIN = 'https://ais-dev-vplsbzvt35dzg6l6qdryd4-317188159968.europe-west2.run.app';
  const STATIC_SITE_ORIGIN = 'https://fx.zadtoo.com';

  // Preserve active .run.app / local Express backend origin; map static Firebase domains to https://fx.zadtoo.com
  const toPublicOrigin = (url: string) => {
    const cleaned = String(url || '').trim().replace(/\/+$/, '');
    if (!cleaned) return PUBLISHED_CLOUD_ORIGIN;
    if (/(?:zadtoo\.com|\.web\.app|\.firebaseapp\.com)(?:$|[:/])/i.test(cleaned)) {
      return STATIC_SITE_ORIGIN;
    }
    return cleaned;
  };
  const appOrigin = typeof window !== 'undefined' ? window.location.origin : STATIC_SITE_ORIGIN;
  const publicRobotOrigin = toPublicOrigin(appOrigin);

  // Admin-Only Floating Quotex Robot v5.5 Tampermonkey Script Generator State (empty of member keys by default)
  const [scriptServerOrigin, setScriptServerOrigin] = useState<string>(STATIC_SITE_ORIGIN);
  const [scriptApiKey, setScriptApiKey] = useState<string>('');
  const [generatedScript, setGeneratedScript] = useState<string>('');
  const [scriptMeta, setScriptMeta] = useState<{
    version?: string;
    serverOrigin?: string;
    embeddedApiKey?: string;
  } | null>(null);
  const [isLoadingScript, setIsLoadingScript] = useState<boolean>(false);
  const [scriptError, setScriptError] = useState<string | null>(null);
  const [showScriptPreview, setShowScriptPreview] = useState<boolean>(false);
  const [isQuickCreatingAdminKey, setIsQuickCreatingAdminKey] = useState<boolean>(false);

  const activeMemberKeys = useMemo(
    () => safeSubscribers.filter(s => s.status === 'ACTIVE' && s.robotEnabled !== false && s.robotApiKey),
    [safeSubscribers]
  );

  useEffect(() => {
    if (scriptApiKey && !activeMemberKeys.some(s => s.robotApiKey === scriptApiKey)) {
      setScriptApiKey('');
    }
    if (activeMemberKeys.length > 0) {
      if (!selectedTestApiKey || !activeMemberKeys.some(s => s.robotApiKey === selectedTestApiKey)) {
        setSelectedTestApiKey(activeMemberKeys[0].robotApiKey || '');
      }
    }
  }, [activeMemberKeys, scriptApiKey, selectedTestApiKey]);

  const fetchAdminFloatingScript = async (overrideKey?: string, overrideOrigin?: string) => {
    if (!isAdmin) return;
    setIsLoadingScript(true);
    setScriptError(null);
    const targetKey = (overrideKey !== undefined ? overrideKey : scriptApiKey).trim();
    const targetOrigin = toPublicOrigin(overrideOrigin ?? scriptServerOrigin ?? publicRobotOrigin);

    try {
      const params = new URLSearchParams();
      if (targetKey) params.set('apiKey', targetKey);
      if (targetOrigin) params.set('serverOrigin', targetOrigin);

      const res = await fetch(`/api/quotex-robot/admin-script?${params.toString()}`, {
        credentials: 'include',
        headers: getAuthHeaders(false)
      });
      const ct = res.headers.get('content-type') || '';
      if (res.ok && ct.includes('application/json')) {
        const data = await res.json();
        if (data?.ok && data.script) {
          setGeneratedScript(data.script);
          setScriptMeta({
            version: data.version,
            serverOrigin: data.serverOrigin,
            embeddedApiKey: data.embeddedApiKey
          });
          setIsLoadingScript(false);
          return;
        }
      }
    } catch (_err) {
      // Fall back to direct client-side v5.0 template builder (works on fx.zadtoo.com!)
    }

    const fallbackOrigins = [
      targetOrigin,
      typeof window !== 'undefined' ? window.location.origin : '',
      PUBLISHED_CLOUD_ORIGIN,
      WORKSPACE_DEV_ORIGIN,
      STATIC_SITE_ORIGIN
    ].filter((u, idx, arr) => Boolean(u) && arr.indexOf(u) === idx);

    const clientScript = buildFloatingQuotexRobotScript({
      serverOrigin: targetOrigin,
      fallbackOrigins,
      apiKey: targetKey,
      defaultStake: robotSettings.defaultStakeUsd || 5,
      defaultMode: robotSettings.defaultMode || 'MANUAL',
      soundDefault: robotSettings.soundAlertsEnabled !== false,
      autoPairDefault: robotSettings.autoSelectPair !== false,
      autoM1Default: robotSettings.autoSetExpiryM1 !== false,
      strategyDefault: 'VIP_WITH_MPB'
    });
    setGeneratedScript(clientScript);
    setScriptMeta({
      version: 'v7.0 (M1/M5 + قفل دخول :00 دقيق + حماية عائد ≥80%)',
      serverOrigin: targetOrigin,
      embeddedApiKey: targetKey || 'غير مضمّن'
    });
    if (!overrideKey && targetKey) setScriptApiKey(targetKey);
    setIsLoadingScript(false);
  };

  useEffect(() => {
    if (isAdmin) {
      fetchAdminFloatingScript(scriptApiKey, scriptServerOrigin);
    }
  }, [isAdmin, adminToken, activeMemberKeys.length, scriptApiKey]);

  const handleCreateAndEmbedAdminKey = async () => {
    if (!isAdmin) return;
    setIsQuickCreatingAdminKey(true);
    setScriptError(null);
    const expFuture = '2099-12-25';
    let createdSub: VipSubscriber | null = null;
    let savedToServer = false;
    let savedToCloud = false;
    try {
      let activeTok = adminToken || (ensureExpressAdminToken ? await ensureExpressAdminToken() : '');
      const attemptQuickCreate = (tok: string) =>
        fetch('/api/quotex-robot/create-key', {
          method: 'POST',
          credentials: 'include',
          headers: {
            'Content-Type': 'application/json',
            ...(tok ? { Authorization: `Bearer ${tok}` } : {})
          },
          body: JSON.stringify({
            name: 'المشرف — الروبوت العائم',
            brokerAccountId: `QX-ADMIN-${Math.floor(1000 + Math.random() * 9000)}`,
            expiryDate: expFuture,
            tradeStake: robotSettings.defaultStakeUsd || 5,
            defaultMode: robotSettings.defaultMode || 'AUTO'
          })
        });
      let res = await attemptQuickCreate(activeTok);
      if (res.status === 401 && ensureExpressAdminToken) {
        const refreshed = await ensureExpressAdminToken(true);
        if (refreshed) {
          activeTok = refreshed;
          res = await attemptQuickCreate(refreshed);
        }
      }
      const ct = res.headers.get('content-type') || '';
      if (res.ok && ct.includes('application/json')) {
        const data = await res.json();
        if (data?.ok && data.subscriber) {
          createdSub = data.subscriber;
          savedToServer = true;
        }
      }
    } catch (_err) {}

    if (!createdSub && canWriteFirestoreAsAdmin()) {
      createdSub = {
        id: `sub-${Date.now()}`,
        name: 'المشرف — الروبوت العائم',
        email: '',
        phone: '',
        broker: 'Quotex (كوتيكس)',
        brokerAccountId: `QX-ADMIN-${Math.floor(1000 + Math.random() * 9000)}`,
        subscriptionType: 'paid_plan',
        planDuration: '1_year',
        status: 'ACTIVE',
        expiryDate: expFuture,
        robotExpiryDate: expFuture,
        robotEnabled: true,
        robotApiKey: generateMemberApiKeyStr(),
        robotDefaultMode: robotSettings.defaultMode || 'AUTO',
        robotTradeStake: robotSettings.defaultStakeUsd || 5,
        createdAt: new Date().toISOString()
      };
    }

    if (createdSub && canWriteFirestoreAsAdmin()) {
      savedToCloud = await saveSubscriberToFirestore(createdSub).catch(() => false);
    }

    if (createdSub && (savedToServer || savedToCloud)) {
      const newKey = createdSub.robotApiKey || '';
      setSubscribers(prev => [createdSub!, ...prev.filter(s => s.id !== createdSub!.id)]);
      if (newKey) {
        setSelectedTestApiKey(newKey);
        fetchLiveRobotApiFeed(newKey, false);
        setMemberUpdateToast({
          type: 'success',
          message: `✅ تم إنشاء مفتاح المشرف وحفظه في قاعدة البيانات: ${newKey} — أدخله داخل الروبوت العائم عبر زر (🔑 ID).`
        });
        setTimeout(() => setMemberUpdateToast(null), 6000);
      }
    } else {
      setScriptError('تعذر إنشاء مفتاح المشرف — سجل الدخول بحساب Google أولاً');
    }
    setIsQuickCreatingAdminKey(false);
  };

  const filteredSubscribers = useMemo(() => {
    const list = safeSubscribers;
    const q = searchMemberQuery.trim().toLowerCase();
    if (!q) return list;
    return list.filter(
      s =>
        s.name.toLowerCase().includes(q) ||
        (s.email || '').toLowerCase().includes(q) ||
        (s.brokerAccountId || '').toLowerCase().includes(q) ||
        (s.robotApiKey || '').toLowerCase().includes(q)
    );
  }, [safeSubscribers, searchMemberQuery]);

  return (
    <div className="space-y-7">
      {/* Top Admin / Trader Header & Status Banner */}
      <div className="p-5 bg-gradient-to-r from-slate-900 via-[#0F172A] to-slate-900 border-2 border-emerald-500/40 rounded-2xl shadow-xl space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 border-b border-slate-800 pb-4">
          <div className="space-y-1.5">
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-extrabold bg-emerald-500/20 text-emerald-300 border border-emerald-400/40">
                <ShieldCheck className="w-3.5 h-3.5" />
                <span>🟢 سيرفر الروبوت متصل ومتزامن بالسيرفر</span>
              </span>
              <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-bold bg-sky-500/15 text-sky-300 border border-sky-500/30">
                <Radio className="w-3.5 h-3.5" />
                <span>مربوط بـ API تليجرام ومنصات التداول</span>
              </span>
            </div>
            <h1 className="text-2xl sm:text-3xl font-extrabold text-white tracking-tight">
              🤖 التداول الآلي — روبوت منصة كيوتكس وبروكرز العائم (Universal Cloud Robot)
            </h1>
            <p className="text-xs sm:text-sm text-slate-300 leading-relaxed max-w-3xl">
              روبوت تداول سحابي عائم ومستقل يعمل مباشرة داخل صفحات المنصات (Quotex, PocketOption, etc.) عبر Tampermonkey. يستقبل الصفقات بالثانية عبر <strong className="text-amber-300">API الموقع</strong>، وينبه صوتياً ومرئياً، ويختار الزوج والصلاحية M1 ويفتح الصفقة في موعدها بدقة.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5 shrink-0">
            {isAdmin ? (
              <>
                <button
                  type="button"
                  onClick={() =>
                    handleSaveRobotSettings({
                      isPublishedToVisitors: !robotSettings.isPublishedToVisitors
                    })
                  }
                  disabled={isSavingSettings}
                  className={`px-4 py-2.5 rounded-xl text-xs font-extrabold border transition-all cursor-pointer flex items-center gap-2 ${
                    robotSettings.isPublishedToVisitors
                      ? 'bg-emerald-500 text-slate-950 border-emerald-400'
                      : 'bg-amber-500/15 text-amber-300 border-amber-400/50 hover:bg-amber-500/25'
                  }`}
                >
                  <Lock className="w-4 h-4" />
                  <span>
                    {robotSettings.isPublishedToVisitors
                      ? 'الحالة: منشور للزوار'
                      : 'الحالة: وضع التطوير (متاح للمشرف والأعضاء)'}
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => onNavigateView('admin')}
                  className="px-3.5 py-2.5 rounded-xl text-xs font-bold bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 cursor-pointer"
                >
                  العودة للوحة المشرف
                </button>
              </>
            ) : (
              <div className="flex items-center gap-2">
                {onOpenLoginModal && (
                  <button
                    type="button"
                    onClick={onOpenLoginModal}
                    className="px-3.5 py-2.5 rounded-xl text-xs font-bold bg-sky-500 hover:bg-sky-400 text-slate-950 cursor-pointer flex items-center gap-1.5 shadow"
                  >
                    <Lock className="w-3.5 h-3.5" />
                    <span>تسجيل دخول المشرف</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => onNavigateView('visitor')}
                  className="px-3.5 py-2.5 rounded-xl text-xs font-bold bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 cursor-pointer"
                >
                  الرئيسية
                </button>
              </div>
            )}
          </div>
        </div>

        {/* Summary Capabilities Bar */}
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5 text-xs">
          <div className="p-3 bg-[#0B0F17] border border-slate-800 rounded-xl">
            <div className="text-[11px] text-slate-400">ساعات عمل الروبوت</div>
            <div className="font-extrabold text-sky-300 mt-0.5 font-mono-num">09:00 ص - 09:00 م</div>
          </div>
          <div className="p-3 bg-[#0B0F17] border border-slate-800 rounded-xl">
            <div className="text-[11px] text-slate-400">فترة مسح السوق</div>
            <div className="font-extrabold text-amber-300 mt-0.5">إحماء 10 د عند البدء</div>
          </div>
          <div className="p-3 bg-[#0B0F17] border border-slate-800 rounded-xl">
            <div className="text-[11px] text-slate-400">وضع التشغيل</div>
            <div className="font-extrabold text-emerald-400 mt-0.5">تداول آلي أو يدوي</div>
          </div>
          <div className="p-3 bg-[#0B0F17] border border-slate-800 rounded-xl">
            <div className="text-[11px] text-slate-400">الربح / الخسارة (اليوم)</div>
            <div className="font-extrabold text-white mt-0.5 font-mono-num">
              <span className="text-emerald-400">{robotZeroGaleStats.wins}W</span> /{' '}
              <span className="text-rose-400">{robotZeroGaleStats.losses}L</span> (
              {robotZeroGaleStats.winRate}%)
            </div>
          </div>
          <div className="p-3 bg-[#0B0F17] border border-slate-800 rounded-xl">
            <div className="text-[11px] text-slate-400">اختيار الزوج والصلاحية</div>
            <div className="font-extrabold text-sky-300 mt-0.5">تلقائي (M1 + الزوج)</div>
          </div>
          <div className="p-3 bg-[#0B0F17] border border-slate-800 rounded-xl">
            <div className="text-[11px] text-slate-400">ربط API الموقع</div>
            <div className="font-extrabold text-emerald-400 mt-0.5">نشط ومباشر</div>
          </div>
        </div>
      </div>

      {/* =====================================================================
          TELEGRAM & REAL-TIME CONNECTION DIAGNOSTIC PANEL
          ===================================================================== */}
      <div className="p-5 bg-gradient-to-r from-sky-950/40 via-slate-900 to-indigo-950/40 border-2 border-sky-500/50 rounded-2xl shadow-xl space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-800 pb-3">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-sky-500/20 border border-sky-500/40 flex items-center justify-center text-sky-300 text-lg">
              ✈️
            </div>
            <div>
              <h2 className="text-sm sm:text-base font-extrabold text-white flex items-center gap-2">
                <span>فحص اتصال بوت تليجرام والروبوت المباشر</span>
                <span className="px-2 py-0.5 text-[10px] rounded-full bg-emerald-500/20 text-emerald-300 border border-emerald-500/40 font-bold">
                  🟢 متصل
                </span>
              </h2>
              <p className="text-[11px] text-slate-400">
                تأكيد اتصال السيرفر بقناة تليجرام الرسمية (@ZadNBFX) واختبار إرسال الإشارات اللحظية.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={handleTestTelegramConnection}
              disabled={isTestingTelegram}
              className="px-4 py-2.5 text-xs font-extrabold bg-sky-500 hover:bg-sky-400 text-slate-950 rounded-xl transition-all cursor-pointer flex items-center gap-2 shadow-lg disabled:opacity-50"
            >
              <Activity className={`w-3.5 h-3.5 ${isTestingTelegram ? 'animate-spin' : ''}`} />
              <span>{isTestingTelegram ? '⏳ جاري الاتصال بتليجرام...' : '✈️ فحص اتصال بوت تليجرام وإرسال رسالة الآن'}</span>
            </button>

            <button
              type="button"
              onClick={() => onTriggerSignalNow()}
              className="px-4 py-2.5 text-xs font-extrabold bg-amber-500 hover:bg-amber-400 text-slate-950 rounded-xl transition-all cursor-pointer flex items-center gap-2 shadow-lg"
            >
              <Sparkles className="w-3.5 h-3.5" />
              <span>⚡ اقتناص إشارة فورية وإرسالها</span>
            </button>

            <a
              href="/api/robot-status"
              target="_blank"
              rel="noreferrer"
              className="px-3 py-2.5 text-xs font-bold bg-slate-800 hover:bg-slate-700 text-sky-300 rounded-xl transition-all flex items-center gap-1.5 border border-slate-700"
            >
              <span>صفحة الفحص المستقلة ↗</span>
            </a>
          </div>
        </div>

        {telegramTestResult && (
          <div
            className={`p-3.5 rounded-xl border text-xs flex items-center justify-between gap-3 ${
              telegramTestResult.ok
                ? 'bg-emerald-950/80 border-emerald-500/50 text-emerald-200'
                : 'bg-rose-950/80 border-rose-500/50 text-rose-200'
            }`}
          >
            <div className="flex items-center gap-2">
              <span className="text-base">{telegramTestResult.ok ? '✅' : '❌'}</span>
              <span className="font-bold">{telegramTestResult.message}</span>
              {telegramTestResult.messageId && (
                <span className="px-2 py-0.5 rounded bg-black/40 text-[10px] font-mono-num text-emerald-300">
                  معرف الرسالة: #{telegramTestResult.messageId}
                </span>
              )}
            </div>
            <button
              type="button"
              onClick={() => setTelegramTestResult(null)}
              className="text-slate-400 hover:text-white text-xs cursor-pointer"
            >
              إغلاق
            </button>
          </div>
        )}
      </div>

      {/* =====================================================================
          MOMENTUM PAUSE BREAKOUT + 4-INDICATOR CONFLUENCE STRATEGY & MT4 PANEL
          ===================================================================== */}
      <div className="p-5 sm:p-6 bg-gradient-to-br from-[#0c1a2e] via-slate-900 to-[#1e1338] border-2 border-amber-500/50 rounded-2xl shadow-2xl space-y-5">
        {/* Header */}
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 border-b border-slate-800 pb-4">
          <div className="space-y-1.5">
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-black bg-amber-500/20 text-amber-300 border border-amber-400/50">
                <Crown className="w-3.5 h-3.5 text-amber-400" />
                <span>المحرك المعتمد لقناة VIP والروبوت الآلي 👑</span>
              </span>
              <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-bold bg-emerald-500/20 text-emerald-300 border border-emerald-500/40">
                <Zap className="w-3 h-3" />
                <span>تنفيذ فوري 5 ثوانٍ ⚡</span>
              </span>
              <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-bold bg-sky-500/20 text-sky-300 border border-sky-500/40">
                <span>شرط أساسي إلزامي: Momentum Pause + توفر مؤشرين إضافيين (المجموع 3) ✅</span>
              </span>
            </div>
            <h2 className="text-xl sm:text-2xl font-black text-white tracking-tight flex items-center gap-2">
              <span>🚀 استراتيجية Momentum Pause Breakout (M1) — شرط أساسي إلزامي + مؤشرين للتأكيد</span>
            </h2>
            <p className="text-xs sm:text-sm text-slate-300 leading-relaxed max-w-4xl">
              <strong>قاعدة الدخول الصارمة:</strong> مؤشر <strong>Momentum Pause Breakout</strong> هو <span className="text-amber-300 underline font-bold">الشرط الأساسي الإلزامي الأول</span> (لا يتم إطلاق أي صفقة بدونه نهائياً). ويشترط معه توافق <span className="text-emerald-400 font-bold">مؤشرين إضافيين على الأقل</span> من بين 3 مؤشرات داعمة (ATR + RSI + Supertrend) ليكون المجموع النهائي 3 أو 4 مؤشرات متوافقة بالكامل، مع التنفيذ الفوري السريع قبل 5 ثوانٍ فقط من افتتاح الشمعة.
            </p>
          </div>

          {/* Action Buttons */}
          <div className="flex flex-wrap items-center gap-2.5 shrink-0">
            <button
              type="button"
              onClick={() => handleTriggerMomentumPauseNow()}
              disabled={isTriggeringMomentumPause}
              className="px-4 py-2.5 text-xs font-black bg-gradient-to-r from-amber-500 to-amber-400 hover:from-amber-400 hover:to-amber-300 text-slate-950 rounded-xl transition-all cursor-pointer flex items-center gap-2 shadow-lg shadow-amber-500/20 active:scale-95 disabled:opacity-50"
            >
              <Zap className={`w-4 h-4 ${isTriggeringMomentumPause ? 'animate-spin' : ''}`} />
              <span>{isTriggeringMomentumPause ? '⏳ جاري الإرسال...' : '⚡ إرسال إشارة VIP وروبوت تجريبية الآن (5 ثوانٍ)'}</span>
            </button>

            <span className="px-3.5 py-2.5 text-xs font-bold bg-slate-800 text-emerald-300 border border-emerald-500/30 rounded-xl flex items-center gap-1.5">
              <ShieldCheck className="w-3.5 h-3.5 text-emerald-400" />
              <span>خوارزمية MPB محمية بالكامل على الخادم</span>
            </span>
          </div>
        </div>

        {/* Feedback message */}
        {momentumTriggerFeedback && (
          <div className="p-3 rounded-xl bg-slate-950/90 border border-amber-500/50 text-xs font-bold flex items-center gap-2 text-amber-200 animate-fade-in">
            <span>{momentumTriggerFeedback}</span>
          </div>
        )}

        {/* Channel Separation Banner */}
        <div className="p-3.5 bg-gradient-to-r from-slate-950/90 via-[#0B132B] to-slate-950/90 border border-amber-500/30 rounded-xl flex flex-col md:flex-row md:items-center justify-between gap-3 text-xs">
          <div className="flex items-center gap-2.5">
            <span className="text-xl">🛡️</span>
            <div>
              <span className="font-black text-amber-300">عزل تام للمسارات وتخصيص البث:</span>
              <p className="text-slate-300 text-[11px] mt-0.5">
                • <strong>الجلسة الصباحية (القناة العامة فقط):</strong> من الساعة 10:30 صباحاً حتى 01:00 ظهراً بتوقيت مصر دون تقيد بعدد ربح أو نسبة، وفي النهاية يُرسل التقرير وتتوقف جميع الإشارات والتحليلات.<br />
                • <strong>الجلسة المسائية (القناة الخاصة VIP والروبوت):</strong> من الساعة 04:30 عصراً حتى 07:00 مساءً باستراتيجية MPB، وتكتفي بنسبة 60%+ مع إرسال التقرير وعدم إعادة البث.
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <span className="px-2.5 py-1 rounded-lg bg-emerald-500/20 text-emerald-300 border border-emerald-500/40 text-[10.5px] font-bold">
              VIP + الروبوت: نشط 🟢
            </span>
            <span className="px-2.5 py-1 rounded-lg bg-sky-500/20 text-sky-300 border border-sky-500/40 text-[10.5px] font-bold">
              العامة: الكلاسيكي المستقل 🌐
            </span>
          </div>
        </div>

        {/* The 4 Indicators Architecture Cards */}
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
          {/* Indicator 1 */}
          <div className="p-4 bg-slate-950/70 border-2 border-amber-500/40 rounded-xl space-y-2">
            <div className="flex items-center justify-between">
              <span className="px-2 py-0.5 rounded bg-amber-500/20 text-amber-300 font-black text-[10px]">
                المؤشر 01 (الأساسي)
              </span>
              <span className="text-amber-400 font-mono-num font-bold">M1</span>
            </div>
            <h3 className="font-extrabold text-white text-sm">Momentum Pause Breakout</h3>
            <p className="text-slate-300 text-[11px] leading-relaxed">
              1. شمعتان قويتان متتاليتان بنفس الاتجاه (Body ≥ 0.55 × ATR).<br />
              2. شمعة توقف ضعيفة (Pause Body ≤ 0.30 × ATR).<br />
              3. شمعة اختراق وتأكيد تتجاوز قمة/قاع شمعة التوقف.
            </p>
          </div>

          {/* Indicator 2 */}
          <div className="p-4 bg-slate-950/70 border-2 border-sky-500/40 rounded-xl space-y-2">
            <div className="flex items-center justify-between">
              <span className="px-2 py-0.5 rounded bg-sky-500/20 text-sky-300 font-black text-[10px]">
                المؤشر 02
              </span>
              <span className="text-sky-400 font-mono-num font-bold">Period 14</span>
            </div>
            <h3 className="font-extrabold text-white text-sm">ATR (Average True Range)</h3>
            <p className="text-slate-300 text-[11px] leading-relaxed">
              يقيس متوسط المدى الحقيقي والتوسع الحركي. يضمن وجود سيولة كافية وفولتيلتي نشطة لتفادي الأسواق الميتة والمذبذبة أثناء الاختراق.
            </p>
          </div>

          {/* Indicator 3 */}
          <div className="p-4 bg-slate-950/70 border-2 border-indigo-500/40 rounded-xl space-y-2">
            <div className="flex items-center justify-between">
              <span className="px-2 py-0.5 rounded bg-indigo-500/20 text-indigo-300 font-black text-[10px]">
                المؤشر 03
              </span>
              <span className="text-indigo-400 font-mono-num font-bold">RSI (14)</span>
            </div>
            <h3 className="font-extrabold text-white text-sm">مؤشر القوة النسبية (RSI)</h3>
            <p className="text-slate-300 text-[11px] leading-relaxed">
              تأكيد توافق زخم الدخول: ميل صعودي فوق 48 لصفقات CALL وميل هبوطي تحت 52 لصفقات PUT، مع استبعاد أي إشارات في ذروة التشبع المعاكس.
            </p>
          </div>

          {/* Indicator 4 */}
          <div className="p-4 bg-slate-950/70 border-2 border-emerald-500/40 rounded-xl space-y-2">
            <div className="flex items-center justify-between">
              <span className="px-2 py-0.5 rounded bg-emerald-500/20 text-emerald-300 font-black text-[10px]">
                المؤشر 04
              </span>
              <span className="text-emerald-400 font-mono-num font-bold">(10, 3.0)</span>
            </div>
            <h3 className="font-extrabold text-white text-sm">مؤشر Supertrend</h3>
            <p className="text-slate-300 text-[11px] leading-relaxed">
              تأكيد الاتجاه العام: السعر فوق خط السوبرتريند الأخضر للصعود (BULLISH) أو تحت الخط الأحمر للهبوط (BEARISH) أو لحظة الانقلاب الفوري.
            </p>
          </div>
        </div>

        {/* Visual Strategy Diagrams & User Screenshots */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-2">
          {/* Screenshot 1 Reference */}
          <div className="p-4 bg-slate-950/80 border border-slate-800 rounded-xl space-y-2.5">
            <div className="flex items-center justify-between">
              <span className="text-xs font-black text-amber-300 flex items-center gap-1.5">
                <span>📸 النموذج الصاعد الأول (مرفق المستخدم 1.PNG)</span>
              </span>
              <span className="px-2 py-0.5 rounded bg-emerald-500/20 text-emerald-300 text-[10px] font-bold">
                صعود مؤكد (CALL)
              </span>
            </div>
            <div className="flex items-center gap-4 bg-[#050811] p-3 rounded-lg border border-slate-800/80">
              <img
                src="/assets/aistudio/1_83b74f8f.PNG"
                alt="Momentum Pause Breakout Setup 1"
                className="w-16 h-28 object-contain rounded border border-slate-700 bg-black/60 shadow"
              />
              <div className="space-y-1 text-[11px] text-slate-300">
                <div className="font-bold text-white">تحليل الشموع الظاهرة بالصورة:</div>
                <p>
                  1. شمعتان صفراوان قويتان بحجم زخم صاعد متتالي.<br />
                  2. شمعة توقف حمراء صغيرة (Pause Doji) تُظهر استراحة المؤشرات.<br />
                  3. شمعة اختراق صفراء تخترق قمة شمعة التوقف.<br />
                  <span className="text-emerald-400 font-bold">⚡ الدخول: صفقة صعود (CALL) فورية مدتها دقيقة M1.</span>
                </p>
              </div>
            </div>
          </div>

          {/* Screenshot 2 Reference */}
          <div className="p-4 bg-slate-950/80 border border-slate-800 rounded-xl space-y-2.5">
            <div className="flex items-center justify-between">
              <span className="text-xs font-black text-amber-300 flex items-center gap-1.5">
                <span>📸 النموذج الصاعد الثاني (مرفق المستخدم 5.PNG)</span>
              </span>
              <span className="px-2 py-0.5 rounded bg-emerald-500/20 text-emerald-300 text-[10px] font-bold">
                صعود واستمرار (CALL)
              </span>
            </div>
            <div className="flex items-center gap-4 bg-[#050811] p-3 rounded-lg border border-slate-800/80">
              <img
                src="/assets/aistudio/5_fcf46b43.PNG"
                alt="Momentum Pause Breakout Setup 2"
                className="w-16 h-28 object-contain rounded border border-slate-700 bg-black/60 shadow"
              />
              <div className="space-y-1 text-[11px] text-slate-300">
                <div className="font-bold text-white">تحليل الشموع الظاهرة بالصورة:</div>
                <p>
                  1. شمعتان صاعدتان ممتدتان فوق خط التريند الأزرق.<br />
                  2. شمعة ارتداد وتوقف خضراء صغيرة وضعيفة.<br />
                  3. شمعة تأكيد صاعدة تخترق نطاق الشمعة الصغيرة.<br />
                  <span className="text-emerald-400 font-bold">⚡ الدخول: إشارة شراء فورية (CALL) بدقة متناهية.</span>
                </p>
              </div>
            </div>
          </div>
        </div>

        {/* Live 4-Indicator Confluence Radar */}
        <div className="space-y-3 pt-2">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <BarChart2 className="w-4 h-4 text-amber-400" />
              <h3 className="text-xs sm:text-sm font-extrabold text-white">
                رادار التوافق الرباعي اللحظي لأزواج العملات (Live 4-Indicator Radar)
              </h3>
            </div>
            <button
              type="button"
              onClick={fetchMomentumRadar}
              disabled={isLoadingMomentumRadar}
              className="px-2.5 py-1 bg-slate-800 hover:bg-slate-700 text-slate-200 rounded-lg text-xs flex items-center gap-1 cursor-pointer"
            >
              <RefreshCw className={`w-3 h-3 ${isLoadingMomentumRadar ? 'animate-spin' : ''}`} />
              <span>تحديث الرادار</span>
            </button>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-right text-xs border border-slate-800 rounded-xl overflow-hidden bg-slate-950/70">
              <thead>
                <tr className="bg-slate-900/90 text-slate-300 border-b border-slate-800 text-[11px]">
                  <th className="py-2.5 px-3">الزوج</th>
                  <th className="py-2.5 px-3">السعر اللحظي</th>
                  <th className="py-2.5 px-3">Momentum Pause</th>
                  <th className="py-2.5 px-3">ATR (14)</th>
                  <th className="py-2.5 px-3">RSI (14)</th>
                  <th className="py-2.5 px-3">Supertrend</th>
                  <th className="py-2.5 px-3">التوافق الفني</th>
                  <th className="py-2.5 px-3 text-center">إجراء فوري</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/60 font-mono-num">
                {momentumRadar.length === 0 ? (
                  <tr>
                    <td colSpan={8} className="py-6 text-center text-slate-400 font-sans">
                      جاري فحص مؤشرات السوق العالمي واستخلاص التوافق الرباعي...
                    </td>
                  </tr>
                ) : (
                  momentumRadar.map((row, idx) => {
                    const isCall = row.confluence?.candidateDirection === 'CALL';
                    const isPut = row.confluence?.candidateDirection === 'PUT';
                    const count = row.supportingCount || 0;
                    const isTriggered = row.isTriggered || count >= 3;

                    return (
                      <tr key={idx} className="hover:bg-slate-900/50 transition-colors">
                        <td className="py-2.5 px-3 font-extrabold text-white font-sans flex items-center gap-1.5">
                          <span>{row.pair}</span>
                          <span className="text-[9px] px-1.5 py-0.2 rounded bg-sky-500/20 text-sky-300 font-mono">🌐</span>
                        </td>
                        <td className="py-2.5 px-3 text-slate-200">{row.price}</td>
                        <td className="py-2.5 px-3 font-sans">
                          {row.momentumPause?.isDetected ? (
                            <span className={`px-2 py-0.5 rounded text-[10px] font-bold ${
                              row.momentumPause.direction === 'CALL' ? 'bg-emerald-500/20 text-emerald-300' : 'bg-rose-500/20 text-rose-300'
                            }`}>
                              {row.momentumPause.direction === 'CALL' ? '🟢 اختراق صاعد' : '🔴 كسر هابط'}
                            </span>
                          ) : (
                            <span className="text-slate-500 text-[10px]">في تشكل</span>
                          )}
                        </td>
                        <td className="py-2.5 px-3 font-sans">
                          <span className="px-1.5 py-0.5 rounded bg-sky-500/15 text-sky-300 text-[10px]">
                            {row.confluence?.atrMatched ? '✅ سيولة نشطة' : 'معتدل'}
                          </span>
                        </td>
                        <td className="py-2.5 px-3 text-slate-200">
                          {typeof row.rsi === 'number' ? row.rsi.toFixed(1) : '-'}
                        </td>
                        <td className="py-2.5 px-3 font-sans">
                          <span className={`px-2 py-0.5 rounded text-[10px] font-bold ${
                            row.superTrend?.trend === 'BULLISH' ? 'bg-emerald-500/20 text-emerald-300' : 'bg-rose-500/20 text-rose-300'
                          }`}>
                            {row.superTrend?.trend === 'BULLISH' ? '🟢 صاعد' : '🔴 هابط'}
                          </span>
                        </td>
                        <td className="py-2.5 px-3 font-sans">
                          <span className={`px-2 py-0.5 rounded text-[10.5px] font-bold ${
                            isTriggered
                              ? 'bg-amber-500/20 text-amber-300 border border-amber-400/40 font-black'
                              : 'bg-slate-800 text-slate-400'
                          }`}>
                            {count} من 4 مؤشرات {isTriggered ? '✅ جاهز' : ''}
                          </span>
                        </td>
                        <td className="py-2.5 px-3 text-center font-sans">
                          <button
                            type="button"
                            onClick={() => handleTriggerMomentumPauseNow(row.pair, row.confluence?.candidateDirection || undefined)}
                            disabled={isTriggeringMomentumPause}
                            className="px-2.5 py-1 bg-amber-500 hover:bg-amber-400 text-slate-950 font-black text-[10.5px] rounded-lg transition-all cursor-pointer shadow disabled:opacity-50"
                          >
                            ⚡ إطلاق VIP
                          </button>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>
      </div>

      {/* =====================================================================
          SECTION 1: LIVE INTERACTIVE FLOATING ROBOT OVER QUOTEX CHART PREVIEW
          ===================================================================== */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Left/Center 8 Columns: Simulated Quotex Trading Screen with the Compact Draggable/Floating Robot */}
        <div className="lg:col-span-8 p-5 bg-slate-900/90 border border-slate-800 rounded-2xl space-y-4 flex flex-col justify-between">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 pb-3">
            <div>
              <span className="text-[11px] font-bold text-emerald-400">
                01. معاينة حية للروبوت الصغير والعائم داخل صفحة كيوتكس (Quotex)
              </span>
              <h2 className="text-base sm:text-lg font-extrabold text-white mt-0.5">
                محاكاة شاشة التداول في كيوتكس + الروبوت العائم المصغّر
              </h2>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => toggleScreenFloating()}
                className={`px-3 py-2 text-xs font-extrabold rounded-xl transition-all cursor-pointer flex items-center gap-1.5 border shadow-md ${
                  isScreenFloating
                    ? 'bg-emerald-500 text-slate-950 border-emerald-400'
                    : 'bg-slate-800 hover:bg-slate-700 text-emerald-300 border-emerald-500/40'
                }`}
                title="تبديل وضع الروبوت: عائم فوق كامل الشاشة أو داخل نافذة الشارت"
              >
                <span>{isScreenFloating ? '🟢 الروبوت عائم فوق كامل الشاشة' : '🔄 جعل الروبوت عائماً فوق الشاشة'}</span>
              </button>
              <button
                type="button"
                onClick={handleSimulateFullCycle}
                className="px-3.5 py-2 text-xs font-extrabold text-slate-950 bg-emerald-400 hover:bg-emerald-300 rounded-xl transition-all cursor-pointer flex items-center gap-1.5 shadow-md"
              >
                <Play className="w-3.5 h-3.5" />
                <span>تجربة وصول إشارة وفتح صفقة تلقائياً الآن</span>
              </button>
              <button
                type="button"
                onClick={() => onTriggerSignalNow()}
                className="px-3 py-2 text-xs font-bold text-amber-300 bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/40 rounded-xl transition-all cursor-pointer flex items-center gap-1.5"
              >
                <Sparkles className="w-3.5 h-3.5" />
                <span>بث إشارة حقيقية من الرادار</span>
              </button>
            </div>
          </div>

          {/* Simulated Quotex Trading Interface Canvas */}
          <div className="relative min-h-[470px] w-full bg-[#090D16] border-2 border-slate-800 rounded-2xl overflow-hidden p-4 flex flex-col justify-between shadow-2xl">
            {/* Simulated Quotex Top Bar */}
            <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-slate-800/80 z-10">
              <div className="flex items-center gap-2.5">
                <span className="px-2.5 py-1 rounded-lg bg-emerald-500/20 border border-emerald-500/40 text-emerald-300 text-xs font-extrabold tracking-wide">
                  QUOTEX WEB TERMINAL
                </span>
                {/* Auto-selected Pair Pill */}
                <div className="flex items-center gap-1.5 px-3 py-1 rounded-lg bg-slate-900 border border-sky-500/50 text-xs font-mono-num">
                  <Globe className="w-3.5 h-3.5 text-sky-400" />
                  <span className="text-white font-extrabold">{simQuotexPair}</span>
                  <span className="text-[10px] px-1.5 py-0.5 rounded bg-sky-500/20 text-sky-300 font-sans">
                    اختيار تلقائي
                  </span>
                </div>
                {/* Auto-selected Expiry Pill */}
                <div className="flex items-center gap-1.5 px-3 py-1 rounded-lg bg-slate-900 border border-amber-500/40 text-xs font-mono-num">
                  <Clock className="w-3.5 h-3.5 text-amber-400" />
                  <span className="text-amber-300 font-bold">{simQuotexExpiry}</span>
                </div>

                {/* Clickable pair tabs to test auto-discovery of pair switching in real time */}
                <div className="flex flex-wrap items-center gap-1 bg-slate-950/80 p-1 rounded-xl border border-slate-800">
                  <span className="text-[10px] text-slate-400 px-1 font-bold">أزواج الشارت:</span>
                  {['EUR/JPY', 'EUR/USD', 'GBP/USD', 'GBP/JPY', 'AUD/USD', 'USD/CAD', 'USD/CHF', 'EUR/GBP'].map(pair => (
                    <button
                      key={pair}
                      type="button"
                      onClick={() => {
                        setSimQuotexPair(pair);
                        setSimAlertBanner(`🔄 تم اكتشاف تغيير الزوج في الشارت: ${pair} (رادار الروبوت مزامن وجاهز)`);
                        setTimeout(() => setSimAlertBanner(null), 4000);
                      }}
                      className={`px-2 py-0.5 rounded-lg text-[10px] font-bold font-mono transition-all cursor-pointer ${
                        simQuotexPair === pair
                          ? 'bg-sky-500 text-slate-950 font-extrabold shadow'
                          : 'text-slate-400 hover:text-white bg-slate-900/60'
                      }`}
                    >
                      {pair}
                    </button>
                  ))}
                </div>
              </div>

              <div className="flex items-center gap-2 text-xs">
                <span className="px-2.5 py-1 rounded-lg bg-slate-900 border border-slate-800 text-slate-300 font-mono-num">
                  قيمة الصفقة: <strong className="text-emerald-400">${widgetStakeUsd}</strong>
                </span>
              </div>
            </div>

            {/* Live Alert Notification Toast when a signal arrives */}
            {simAlertBanner && (
              <div className="my-2 p-3 rounded-xl bg-emerald-950/90 border border-emerald-400/70 text-xs text-emerald-100 flex items-center justify-between gap-2 shadow-lg z-10">
                <div className="flex items-center gap-2">
                  <Bell className="w-4 h-4 text-amber-300 animate-bounce shrink-0" />
                  <span className="font-bold">{simAlertBanner}</span>
                </div>
                <button
                  type="button"
                  onClick={() => setSimAlertBanner(null)}
                  className="text-slate-400 hover:text-white cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            )}

            {/* Full-Width Background Quotex Chart Terminal Canvas with Floating Robot Overlay */}
            <div className="flex-1 w-full space-y-3 p-3.5 bg-[#060911]/90 border border-slate-800/80 rounded-2xl relative my-2 overflow-hidden">
              <div className="flex items-center justify-between text-xs text-slate-400">
                <div className="flex items-center gap-2">
                  <span className="w-2 h-2 rounded-full bg-emerald-400" />
                  <span className="font-bold text-white">شارت منصة كيوتكس المباشر ({simQuotexPair})</span>
                  <span className="text-[10px] text-emerald-400 font-mono bg-emerald-950/70 border border-emerald-500/40 px-2 py-0.5 rounded-full hidden sm:inline-block">
                    نافذة الروبوت عائمة فوق الشارت ⚡
                  </span>
                </div>
                <span className="text-emerald-400 font-mono-num font-extrabold text-sm">
                  {latestSignal?.livePrice || liveMarket[0]?.formattedPrice || '1.08460'}
                </span>
              </div>

              {/* Realistic Candlestick Chart Canvas */}
              <div className="h-44 sm:h-52 flex items-end gap-1.5 sm:gap-2 px-2.5 pt-5 pb-2.5 bg-[#04070D] rounded-xl border border-slate-800/50 relative overflow-hidden">
                <div className="absolute inset-0 flex flex-col justify-between p-3 pointer-events-none opacity-20 border-b border-slate-700">
                  <div className="border-b border-dashed border-slate-500 w-full" />
                  <div className="border-b border-dashed border-slate-500 w-full" />
                  <div className="border-b border-dashed border-slate-500 w-full" />
                </div>
                {[42, 55, 48, 63, 59, 71, 66, 52, 68, 78, 74, 86, 80, 91, 85, 96, 89, 104].map((h, i) => {
                  const isUp = i % 3 !== 0;
                  return (
                    <div key={i} className="flex-1 flex flex-col items-center gap-0.5 z-0">
                      <div className={`w-0.5 h-3 ${isUp ? 'bg-emerald-500/60' : 'bg-rose-500/60'}`} />
                      <div
                        style={{ height: `${Math.round(h * 1.15)}px` }}
                        className={`w-full rounded-sm ${isUp ? 'bg-emerald-500/80 shadow-[0_0_8px_rgba(16,185,129,0.3)]' : 'bg-rose-500/80 shadow-[0_0_8px_rgba(239,68,68,0.3)]'}`}
                      />
                      <div className={`w-0.5 h-2 ${isUp ? 'bg-emerald-500/60' : 'bg-rose-500/60'}`} />
                    </div>
                  );
                })}
              </div>

              {/* Bottom Quick Deal Action Buttons inside Quotex */}
              <div className="grid grid-cols-2 gap-3 pt-1">
                <button
                  type="button"
                  onClick={() => {
                    playRobotAlertSound('open');
                    setSimAutoTradeStatus('TRADE_OPENED');
                    setSimAlertBanner(
                      `🟢 تم فتح صفقة صعود (CALL) على الزوج ${simQuotexPair} بقيمة $${widgetStakeUsd}`
                    );
                  }}
                  className={`py-2.5 px-4 rounded-xl font-extrabold text-xs sm:text-sm flex items-center justify-center gap-2 cursor-pointer transition-all ${
                    simAutoTradeStatus === 'TRADE_OPENED' &&
                    (latestSignal?.direction || 'CALL') === 'CALL'
                      ? 'bg-emerald-400 text-slate-950 ring-4 ring-emerald-400/40'
                      : 'bg-emerald-600 hover:bg-emerald-500 text-white shadow-lg shadow-emerald-950'
                  }`}
                >
                  <span>🟢 صعود (CALL UP)</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    playRobotAlertSound('open');
                    setSimAutoTradeStatus('TRADE_OPENED');
                    setSimAlertBanner(
                      `🔴 تم فتح صفقة هبوط (PUT) على الزوج ${simQuotexPair} بقيمة $${widgetStakeUsd}`
                    );
                  }}
                  className={`py-2.5 px-4 rounded-xl font-extrabold text-xs sm:text-sm flex items-center justify-center gap-2 cursor-pointer transition-all ${
                    simAutoTradeStatus === 'TRADE_OPENED' && latestSignal?.direction === 'PUT'
                      ? 'bg-rose-400 text-slate-950 ring-4 ring-rose-400/40'
                      : 'bg-rose-600 hover:bg-rose-500 text-white shadow-lg shadow-rose-950'
                  }`}
                >
                  <span>🔴 هبوط (PUT DOWN)</span>
                </button>
              </div>
            </div>

            {/* =========================================================
                THE FLOATING COMPACT QUOTEX ROBOT WIDGET (الروبوت الصغير العائم الحقيقي)
                Floats directly over the broker chart canvas with dragging & toggle
                ========================================================= */}
            {widgetClosed ? (
              <div className={`${isScreenFloating ? 'fixed bottom-8 left-8 z-[99999]' : 'md:absolute md:bottom-14 md:left-6 z-30'} my-2 md:my-0 flex justify-center`}>
                <button
                  type="button"
                  onClick={() => handleSetWidgetClosed(false)}
                  className="px-5 py-2.5 bg-[#0B0F17]/95 border-2 border-emerald-400 hover:border-emerald-300 text-emerald-300 font-extrabold rounded-full shadow-[0_12px_35px_rgba(16,185,129,0.35)] text-xs flex items-center gap-2.5 cursor-pointer transition-all hover:scale-105 active:scale-95"
                >
                  <span className="w-2.5 h-2.5 rounded-full bg-emerald-400 inline-block shadow-[0_0_8px_#10b981]" />
                  <span>🤖 إظهار نافذة روبوت ZAD FX العائمة</span>
                </button>
              </div>
            ) : (
              <div
                style={widgetPosition ? { transform: `translate(${widgetPosition.x}px, ${widgetPosition.y}px)` } : undefined}
                className={`${
                  isScreenFloating
                    ? 'fixed bottom-8 left-8 z-[99999] shadow-[0_20px_50px_rgba(0,0,0,0.95),0_0_30px_rgba(16,185,129,0.35)]'
                    : 'absolute top-4 left-2 sm:top-8 sm:left-4 z-30 shadow-[0_15px_40px_rgba(0,0,0,0.85),0_0_25px_rgba(16,185,129,0.3)]'
                } w-full max-w-[250px] bg-[#0B0F17]/95 backdrop-blur-md border border-emerald-400/90 rounded-xl overflow-hidden select-none transition-shadow`}
              >
                {/* Compact Floating Header - Draggable */}
                <div
                  onMouseDown={handleDragStart}
                  onTouchStart={handleTouchStart}
                  className="px-2.5 py-1.5 bg-gradient-to-r from-emerald-950/90 via-slate-900 to-slate-900 border-b border-slate-800 flex items-center justify-between cursor-move"
                  title="اضغط واسحب لتحريك النافذة العائمة"
                >
                      <div className="flex items-center gap-1.5">
                        <span className="inline-flex rounded-full h-2 w-2 bg-emerald-500" />
                        <span className="text-[11px] font-extrabold text-white">
                          روبوت ZAD FX
                        </span>
                      </div>
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => toggleScreenFloating()}
                          className={`px-1 py-0.5 text-[9px] font-bold rounded border transition-colors cursor-pointer ${
                            isScreenFloating
                              ? 'bg-emerald-500 text-slate-950 border-emerald-400'
                              : 'bg-slate-800 hover:bg-slate-700 text-emerald-300 border-slate-700'
                          }`}
                          title={isScreenFloating ? 'إرجاع الروبوت لداخل نافذة الشارت' : 'تثبيت الروبوت كنافذة عائمة حرة فوق الشاشة'}
                        >
                          {isScreenFloating ? '📍 شارت' : '📌 عائم'}
                        </button>
                        <button
                          type="button"
                          onClick={() => setShowWidgetInfo(!showWidgetInfo)}
                          className={`px-1 py-0.5 text-[9px] font-bold rounded border transition-colors cursor-pointer ${
                            showWidgetInfo
                              ? 'bg-sky-500 text-slate-950 border-sky-400'
                              : 'bg-slate-800 hover:bg-slate-700 text-sky-300 border-slate-700'
                          }`}
                          title="معلومات وتطوير"
                        >
                          ℹ️ info
                        </button>
                        <button
                          type="button"
                          onClick={handleToggleQuran}
                          className={`px-1 py-0.5 text-[9px] font-bold rounded border transition-colors cursor-pointer flex items-center gap-0.5 ${
                            showQuranBar
                              ? 'bg-emerald-500 text-slate-950 border-emerald-400'
                              : 'bg-emerald-950/80 hover:bg-emerald-900 text-emerald-300 border-emerald-700/60'
                          }`}
                          title="استماع للقرآن الكريم — الشيخ ماهر المعيقلي"
                        >
                          <span>🎧</span>
                          <span>قرآن</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => setWidgetMinimized(!widgetMinimized)}
                          className="px-1 py-0.5 text-[9px] font-bold bg-slate-800 hover:bg-slate-700 text-slate-300 rounded cursor-pointer"
                          title="تصغير / تكبير الروبوت العائم"
                        >
                          {widgetMinimized ? '+' : '−'}
                        </button>
                        <button
                          type="button"
                          onClick={handleCloseRobot}
                          className="text-slate-400 hover:text-rose-400 p-0.5 cursor-pointer text-xs font-bold leading-none transition-colors ml-0.5"
                          title="إغلاق"
                        >
                          ✕
                        </button>
                      </div>
                    </div>

                  {/* Info Modal / Drawer inside Widget */}
                  {showWidgetInfo && !widgetMinimized && (
                    <div className="m-2 p-2 bg-gradient-to-br from-[#0F172A] to-slate-900 border border-sky-500/50 rounded-lg space-y-1.5 text-[10px] shadow-lg animate-in fade-in duration-200">
                      <div className="flex items-center justify-between border-b border-slate-800 pb-1">
                        <strong className="text-sky-300 flex items-center gap-1">
                          <span>ℹ️ معلومات الروبوت العائم</span>
                        </strong>
                        <button
                          type="button"
                          onClick={() => setShowWidgetInfo(false)}
                          className="text-slate-400 hover:text-white cursor-pointer text-xs"
                        >
                          ✕
                        </button>
                      </div>
                      <div className="space-y-1 leading-relaxed text-slate-300">
                        <div className="flex items-center justify-between">
                          <span className="text-slate-400">🌐 الموقع:</span>
                          <a
                            href="https://fx.zadtoo.com"
                            target="_blank"
                            rel="noopener noreferrer"
                            className="font-bold text-emerald-400 hover:underline font-mono-num"
                          >
                            fx.zadtoo.com
                          </a>
                        </div>
                        <div className="flex items-center justify-between">
                          <span className="text-slate-400">📢 القناة:</span>
                          <a
                            href="https://t.me/ZadNBFX"
                            target="_blank"
                            rel="noopener noreferrer"
                            className="font-bold text-sky-400 hover:underline flex items-center gap-1"
                          >
                            <span>@ZadNBFX</span>
                          </a>
                        </div>
                        <div className="pt-1 border-t border-slate-800/80 flex items-center justify-between text-[9.5px]">
                          <span className="text-slate-400">👨‍💻 برمجة:</span>
                          <strong className="text-amber-300 font-bold">Nabil Barakat</strong>
                        </div>
                      </div>
                    </div>
                  )}

                  {!widgetMinimized ? (
                    <div className="p-2.5 space-y-2 text-[10.5px]">
                      {/* Member Subscription & Key Status Row */}
                      <div className="p-2 bg-slate-900/90 border border-slate-800 rounded-lg space-y-1">
                        <div className="flex items-center justify-between text-[10px]">
                          <span className="text-slate-400">العضو المشترك:</span>
                          <strong className="text-amber-300 truncate max-w-[130px]">
                            {apiFeedResponse?.member?.name || 'حساب المشرف التجريبي'}
                          </strong>
                        </div>
                        <div className="flex items-center justify-between text-[10px]">
                          <span className="text-slate-400">صلاحية المفتاح:</span>
                          <span className="font-mono-num font-bold text-emerald-400">
                            {apiFeedResponse?.authorized === false
                              ? '❌ منتهي / متوقف'
                              : `نشط (${apiFeedResponse?.member?.daysLeft ?? 30} يوم)`}
                          </span>
                        </div>
                      </div>

                      {/* مشغل القرآن الكريم المصغر (الشيخ ماهر المعيقلي) أسفل اسم العضو */}
                      {showQuranBar && (
                        <div className="p-1.5 bg-gradient-to-r from-emerald-950 via-[#032e22] to-slate-900 border border-emerald-500/50 rounded-lg flex items-center justify-between gap-1.5 shadow-lg animate-in fade-in duration-200">
                          <div className="flex items-center gap-1.5 min-w-0">
                            <span className="inline-flex rounded-full h-1.5 w-1.5 bg-emerald-400 flex-shrink-0" />
                            <div className="truncate">
                              <div className="text-[9.5px] font-extrabold text-emerald-200 truncate flex items-center gap-1">
                                <span>📖</span>
                                <span>الشيخ ماهر المعيقلي</span>
                              </div>
                            </div>
                          </div>
                          <div className="flex items-center gap-1 flex-shrink-0">
                            <button
                              type="button"
                              onClick={handleToggleQuranPlayPause}
                              className="px-1.5 py-0.5 text-[9px] font-bold bg-emerald-600 hover:bg-emerald-500 text-white rounded cursor-pointer transition-colors shadow"
                            >
                              {isQuranPlaying ? '⏸️' : '▶️'}
                            </button>
                            <button
                              type="button"
                              onClick={handleCloseQuranBar}
                              className="text-slate-400 hover:text-white p-0.5 cursor-pointer text-xs font-bold leading-none"
                              title="إغلاق مشغل القرآن"
                            >
                              ✕
                            </button>
                          </div>
                        </div>
                      )}

                      {/* Auto vs Manual Mode Switcher */}
                      <div className="grid grid-cols-2 gap-1 p-0.5 bg-slate-900 border border-slate-800 rounded-lg">
                        <button
                          type="button"
                          onClick={() => setWidgetMode('AUTO')}
                          className={`py-1 px-1.5 rounded-md text-[10px] font-extrabold transition-all cursor-pointer flex items-center justify-center gap-1 ${
                            widgetMode === 'AUTO'
                              ? 'bg-emerald-400 text-slate-950 shadow'
                              : 'text-slate-400 hover:text-white'
                          }`}
                        >
                          <span>🤖 تداول آلي</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => setWidgetMode('MANUAL')}
                          className={`py-1 px-1.5 rounded-md text-[10px] font-extrabold transition-all cursor-pointer flex items-center justify-center gap-1 ${
                            widgetMode === 'MANUAL'
                              ? 'bg-amber-400 text-slate-950 shadow'
                              : 'text-slate-400 hover:text-white'
                          }`}
                        >
                          <span>🖐️ تداول يدوي</span>
                        </button>
                      </div>

                      {/* Locked Latest Strategy Indicator (VIP_WITH_MPB — no strategy switching) */}
                      <div className="flex items-center justify-between px-2 py-1 bg-[#09121f] border border-emerald-500/40 rounded-lg text-[9.5px]">
                        <span className="text-slate-300 font-bold flex items-center gap-1">
                          <span>🎯</span>
                          <span>استراتيجية MPB الموحدة:</span>
                        </span>
                        <span className="text-[8.5px] px-1.5 py-0.5 rounded font-mono font-bold bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">
                          VIP_WITH_MPB (مثبتة ⚡)
                        </span>
                      </div>

                      {/* مزامنة سحابية حصرية مع الإشارات المعتمدة */}
                      <div className="flex items-center justify-between px-2 py-1 bg-[#09121f] border border-sky-900/50 rounded-lg text-[9.5px]">
                        <span className="flex items-center gap-1 text-slate-200">
                          <span className="text-sky-400">⚡</span>
                          <span className="font-bold text-sky-300">مزامنة سحابية معتمدة</span>
                        </span>
                        <span className="text-[8.5px] font-bold px-1 py-0.2 rounded border text-emerald-300 bg-emerald-500/15 border-emerald-500/30">
                          مفعلة ✓
                        </span>
                      </div>

                      {/* Active Signal & Auto Pair/Expiry Box */}
                      <div className="p-2 bg-[#070A10] border border-emerald-500/30 rounded-lg space-y-1">
                        <div className="flex items-center justify-between text-[10px]">
                          <span className="text-sky-300 font-bold flex items-center gap-1">
                            <Radio className="w-2.5 h-2.5 text-emerald-400" />
                            <span>حالة الإشارة:</span>
                          </span>
                          <span className="font-mono-num text-[9.5px] px-1 py-0.5 rounded bg-slate-800 text-amber-300">
                            {latestSignal ? `الدقيقة ${latestSignal.entryTime}` : isGlobalMarketOpen ? 'بانتظار إشارة' : 'مغلق السوق'}
                          </span>
                        </div>

                        {simAutoTradeStatus === 'TRADE_OPENED' ? (
                          <div className="p-2 bg-gradient-to-br from-emerald-950 via-[#022c22] to-slate-900 border border-emerald-500 rounded-lg space-y-1 text-center shadow-[0_0_15px_rgba(16,185,129,0.35)]">
                            <div className="flex items-center justify-between">
                              <span className="text-emerald-300 font-extrabold text-[10px] flex items-center gap-1">
                                <span>⚡</span>
                                <span>الصفقة جارية بالمنصة</span>
                              </span>
                              <span className="text-[9px] font-bold px-1.5 py-0.5 rounded bg-emerald-500/20 text-emerald-300 border border-emerald-500/40">
                                M1 (60ث)
                              </span>
                            </div>
                            <div className="flex items-center justify-between bg-black/40 px-2 py-0.5 rounded text-[9.5px]">
                              <span className="text-slate-400">🎯 الزوج: <b className="text-sky-400 font-mono">{simQuotexPair}</b></span>
                              <span className="text-slate-300">الصلاحية: <b>60 ثانية</b></span>
                            </div>
                            <div className="p-1 bg-[#022c22] border border-emerald-500/50 rounded">
                              <div className="text-[9px] text-emerald-200">⏳ متبقي على الانتهاء:</div>
                              <div className="text-sm font-black font-mono-num text-amber-300">
                                {simCountdownSec > 0 ? `${simCountdownSec} ثانية` : 'الصفقة مفتوحة (جارية)'}
                              </div>
                            </div>
                            <div className="text-[8.5px] text-slate-400">
                              📊 مفتوحة بحسابك — بانتظار إغلاق الشمعة
                            </div>
                          </div>
                        ) : latestSignal && latestSignal.status === 'PENDING' ? (
                          <div className="space-y-1 pt-0.5">
                            <div className="flex items-center justify-between">
                              <div>
                                <div className="text-xs font-extrabold text-white font-mono-num flex items-center gap-1">
                                  <span>{latestSignal.asset}</span>
                                  <span className="text-[8.5px] text-emerald-300 bg-emerald-950 px-1 py-0.2 rounded border border-emerald-800">
                                    مؤكدة 🎯
                                  </span>
                                </div>
                                <div className="text-[9px] text-slate-400">
                                  الدخول: :00 (افتتاح الشمعة) | 60 ثانية
                                </div>
                              </div>
                              <span
                                className={`px-2 py-0.5 rounded text-[10px] font-extrabold ${
                                  latestSignal.direction === 'CALL'
                                    ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40'
                                    : 'bg-rose-500/20 text-rose-300 border border-rose-500/40'
                                }`}
                              >
                                {latestSignal.direction === 'CALL' ? 'صعود 🟢' : 'هبوط 🔴'}
                              </span>
                            </div>

                            <div className="text-[9.5px] font-bold text-emerald-400 bg-emerald-950/40 border border-emerald-500/30 rounded py-0.5 text-center">
                              🎯 جاهز للتنفيذ ({widgetMode === 'AUTO' ? 'آلياً' : 'يدوياً'}) عند ثانية :00
                            </div>
                          </div>
                        ) : !isGlobalMarketOpen ? (
                          <div className="p-2 bg-slate-950 rounded-lg border border-rose-500/40 text-[10px] text-rose-300 text-center space-y-0.5">
                            <div className="flex items-center justify-center gap-1.5 font-black text-xs text-rose-300">
                              <span>⏸️</span>
                              <span>السوق مغلق (عطلة أسبوعية)</span>
                            </div>
                            <p className="text-[9px] text-slate-400">السوق العالمي في عطلة أسبوعية</p>
                          </div>
                        ) : apiFeedResponse?.isLockedOutsideHours ? (
                          (() => {
                            const lockReason = String(apiFeedResponse.lockReason || 'الروبوت في استراحة مجدولة بين الجلسات');
                            const isTargetDone = lockReason.includes('المستهدف') || lockReason.includes('الهدف') || lockReason.includes('60%+');
                            return (
                              <div className={`p-2 rounded-lg border text-[10px] text-center space-y-1 ${isTargetDone ? 'bg-emerald-950/35 border-emerald-500/50 text-emerald-200' : 'bg-[#09121d] border-amber-500/40 text-slate-200'}`}>
                                <div className={`flex items-center justify-center gap-1.5 font-bold text-xs ${isTargetDone ? 'text-emerald-300' : 'text-amber-300'}`}>
                                  <span>{isTargetDone ? '✅' : '⏸️'}</span>
                                  <span>{isTargetDone ? 'اكتملت الجلسة بتحقيق الهدف' : 'استراحة بين الجلسات'}</span>
                                </div>
                                <p className="text-[9px] text-slate-300 leading-relaxed">{lockReason}</p>
                              </div>
                            );
                          })()
                        ) : (
                          <div className="p-2 bg-[#09121d] rounded-lg border border-amber-500/40 text-[10px] text-slate-300 space-y-1 text-center">
                            <div className="flex items-center justify-center gap-1.5 text-amber-300 font-bold text-xs">
                              <span>⏸️</span>
                              <span>وضع الانتظار (WAIT)</span>
                            </div>
                            <p className="text-[9px] text-slate-400">جاري مسح السوق — لن يتم التكرار</p>
                            <div className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-[#061b2d] border border-sky-500/40 text-[9.5px] font-mono-num text-sky-300 tabular-nums">
                              <span>⏳ اكتمال الشمعة:</span>
                              <b className="text-sky-400 font-bold">{candleSecondsLeft} ثانية</b>
                            </div>
                          </div>
                        )}
                      </div>

                      {/* Three Result-Framed Colored Boxes (ربح - خسارة - النسبة) with Direct Click Increment (Without Hint/Explanation) */}
                      <div className="grid grid-cols-3 gap-1.5 text-center pt-0.5 select-none">
                        {/* 1. Wins Box (Green Border) */}
                        <div
                          onClick={() => setManualWins(prev => prev + 1)}
                          className="p-1.5 bg-emerald-950/30 hover:bg-emerald-950/50 border border-emerald-500/80 rounded-lg flex flex-col items-center justify-center cursor-pointer shadow-[0_0_10px_rgba(16,185,129,0.15)] transition-all active:scale-95"
                        >
                          <span className="text-[9.5px] font-bold text-emerald-300">✅ ربح</span>
                          <span className="text-sm font-black text-white font-mono-num mt-0.5">
                            {manualWins}
                          </span>
                        </div>

                        {/* 2. Losses Box (Red Border) */}
                        <div
                          onClick={() => setManualLosses(prev => prev + 1)}
                          className="p-1.5 bg-rose-950/30 hover:bg-rose-950/50 border border-rose-500/80 rounded-lg flex flex-col items-center justify-center cursor-pointer shadow-[0_0_10px_rgba(239,68,68,0.15)] transition-all active:scale-95"
                        >
                          <span className="text-[9.5px] font-bold text-rose-300">❌ خسارة</span>
                          <span className="text-sm font-black text-white font-mono-num mt-0.5">
                            {manualLosses}
                          </span>
                        </div>

                        {/* 3. Win Rate Box (Amber Border) */}
                        <div className="p-1.5 bg-amber-950/30 border border-amber-500/80 rounded-lg flex flex-col items-center justify-center shadow-[0_0_10px_rgba(245,158,11,0.15)]">
                          <span className="text-[9.5px] font-bold text-amber-300">🎯 النسبة</span>
                          <span className="text-sm font-black text-amber-300 font-mono-num mt-0.5">
                            {manualRate}%
                          </span>
                        </div>
                      </div>

                      {/* قسم تجربة واختبار أزرار المنصة والأزواج الستة في الواجهة */}
                      <div className="p-2 bg-[#090d16] border border-slate-800 rounded-lg space-y-1.5 text-[9.5px]">
                        <div className="flex items-center justify-between">
                          <span className="font-bold text-sky-400 flex items-center gap-1">
                            <span>🛠️</span>
                            <span>اختبار أزرار المنصة:</span>
                          </span>
                          <span className="text-[8.5px] font-bold text-amber-300 bg-amber-950/60 px-1 py-0.5 rounded border border-amber-800/60">
                            📌 تثبيت يدوي متاح
                          </span>
                        </div>
                        <div className="p-1.5 bg-slate-950/80 border border-slate-800 rounded space-y-1">
                          <div className="flex items-center justify-between text-[8.5px] text-sky-300 font-bold">
                            <span>📋 الأزواج الستة (قائمة الاختبار):</span>
                            <span className="font-mono text-slate-500">6/6</span>
                          </div>
                          <div className="grid grid-cols-3 gap-1">
                            {['EUR/USD', 'GBP/USD', 'EUR/JPY', 'GBP/JPY', 'AUD/USD', 'USD/CAD'].map((pair) => (
                              <button
                                key={`preview-test-${pair}`}
                                type="button"
                                onClick={() => {
                                  setSimQuotexPair(pair);
                                  setSimTestFeedback(`✅ تم اختبار تبديل الشارت إلى (${pair}) بنجاح!`);
                                  setTimeout(() => setSimTestFeedback(null), 4000);
                                }}
                                className={`py-1 px-1 rounded text-[9px] font-mono font-extrabold border cursor-pointer transition-all ${
                                  simQuotexPair === pair
                                    ? 'bg-sky-500 text-slate-950 border-sky-400'
                                    : 'bg-slate-800 hover:bg-slate-700 text-slate-200 border-slate-700'
                                }`}
                              >
                                {pair}
                              </button>
                            ))}
                          </div>
                        </div>
                        <div className="grid grid-cols-2 gap-1">
                          <button
                            type="button"
                            onClick={() => {
                              setSimTestFeedback('✅ تم اختبار زر الشراء (CALL 🟢): الزر مكتشف وجاهز للتنفيذ بالثانية!');
                              setTimeout(() => setSimTestFeedback(null), 5000);
                            }}
                            className="py-1 px-1 bg-emerald-950/80 hover:bg-emerald-900 border border-emerald-500/80 text-emerald-300 rounded font-extrabold text-[9.5px] cursor-pointer flex items-center justify-center gap-1 transition-all active:scale-95 shadow"
                          >
                            <span>🟢 شراء (CALL)</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setSimTestFeedback('✅ تم اختبار زر البيع (PUT 🔴): الزر مكتشف وجاهز للتنفيذ بالثانية!');
                              setTimeout(() => setSimTestFeedback(null), 5000);
                            }}
                            className="py-1 px-1 bg-rose-950/80 hover:bg-rose-900 border border-rose-500/80 text-rose-300 rounded font-extrabold text-[9.5px] cursor-pointer flex items-center justify-center gap-1 transition-all active:scale-95 shadow"
                          >
                            <span>🔴 بيع (PUT)</span>
                          </button>
                        </div>
                        {simTestFeedback && (
                          <div className="p-1 bg-emerald-950/40 border border-emerald-500/40 rounded text-emerald-300 font-bold text-center text-[9px] animate-in fade-in duration-200">
                            {simTestFeedback}
                          </div>
                        )}
                      </div>

                      {/* Stake & Sound Quick Controls */}
                      <div className="flex items-center justify-between gap-1.5 pt-1 border-t border-slate-800 text-[10px]">
                        <div className="flex items-center gap-1">
                          <span className="text-slate-400">المبلغ:</span>
                          {[1, 5, 10, 20].map(amt => (
                            <button
                              key={amt}
                              type="button"
                              onClick={() => setWidgetStakeUsd(amt)}
                              className={`px-1 py-0.5 rounded font-mono-num font-bold cursor-pointer text-[9.5px] ${
                                widgetStakeUsd === amt
                                  ? 'bg-emerald-400 text-slate-950'
                                  : 'bg-slate-800 text-slate-300'
                              }`}
                            >
                              ${amt}
                            </button>
                          ))}
                        </div>
                        <button
                          type="button"
                          onClick={() => setWidgetSoundOn(!widgetSoundOn)}
                          className={`px-1.5 py-0.5 rounded font-bold cursor-pointer text-[9.5px] ${
                            widgetSoundOn
                              ? 'bg-sky-500/20 text-sky-300'
                              : 'bg-slate-800 text-slate-500'
                          }`}
                        >
                          {widgetSoundOn ? '🔔 تنبيه' : '🔕 صامت'}
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div className="px-2.5 py-1.5 flex items-center justify-between text-[10px] text-slate-300">
                      <span>
                        الوضع: <strong>{widgetMode === 'AUTO' ? 'آلي 🤖' : 'يدوي 🖐️'}</strong>
                      </span>
                      <span className="font-mono-num text-emerald-400">
                        ✅ {manualWins} | ❌ {manualLosses} ({manualRate}%)
                      </span>
                    </div>
                  )}
                </div>
              )}

            {/* Bottom Status Bar of Simulated Terminal */}
            <div className="pt-2.5 border-t border-slate-800/80 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-400">
              <span>
                حالة التنفيذ التلقائي:{' '}
                <strong className="text-emerald-400">
                  {simAutoTradeStatus === 'TRADE_OPENED'
                    ? '✅ تم فتح الصفقة في موعدها تلقائياً'
                    : simAutoTradeStatus === 'PAIR_SELECTED'
                    ? '🎯 تم اختيار الزوج والصلاحية وبانتظار ثانية الصفر'
                    : simAutoTradeStatus === 'ALERT_RECEIVED'
                    ? '🔔 وصلت إشارة جديدة من الـ API'
                    : '📡 متصل بـ API الموقع ويراقب الإشارات'}
                </strong>
              </span>
              <span className="font-mono-num text-amber-300">
                المفتاح المختبر حالياً: {selectedTestApiKey}
              </span>
            </div>
          </div>
        </div>

        {/* Right 4 Columns: Robot Global Settings & Live API Connection Inspector */}
        <div className="lg:col-span-4 space-y-5">
          {/* Global Robot Configuration Card */}
          <div className="p-5 bg-slate-900/90 border border-slate-800 rounded-2xl space-y-4">
            <div className="flex items-center justify-between border-b border-slate-800 pb-3">
              <div>
                <span className="text-[11px] font-bold text-amber-400">
                  02. خصائص وإعدادات الروبوت
                </span>
                <h3 className="text-base font-extrabold text-white">ضبط خصائص روبوت كيوتكس</h3>
              </div>
              {settingsSavedBadge && (
                <span className="px-2.5 py-1 text-[11px] font-bold bg-emerald-500/20 text-emerald-300 rounded-lg">
                  ✓ تم الحفظ
                </span>
              )}
            </div>

            <div className="space-y-3 text-xs">
              <div>
                <label className="block text-slate-300 font-bold mb-1">
                  عنوان الروبوت العائم:
                </label>
                <input
                  type="text"
                  value={robotSettings.robotTitle}
                  onChange={e =>
                    setRobotSettings(prev => ({ ...prev, robotTitle: e.target.value }))
                  }
                  className="w-full px-3 py-2 bg-[#0B0F17] border border-slate-800 rounded-xl text-white focus:outline-none focus:border-emerald-400"
                />
              </div>

              {/* Locked Strategy Card (Latest Unified VIP_WITH_MPB Strategy — Strategy Switching Disabled) */}
              <div className="p-3 bg-gradient-to-r from-emerald-950/40 via-slate-900 to-slate-900 border border-emerald-500/40 rounded-xl space-y-2">
                <div className="flex items-center justify-between">
                  <div className="text-emerald-300 font-extrabold text-xs flex items-center gap-1.5">
                    <Zap className="w-3.5 h-3.5 text-amber-400" />
                    <span>الاستراتيجية المعتمدة للروبوت (مثبتة على آخر تحديث):</span>
                  </div>
                  <span className="text-[10px] font-bold px-2 py-0.5 rounded bg-emerald-500/20 text-emerald-300 border border-emerald-500/40 font-mono">
                    VIP_WITH_MPB | تنفيذ فوري 5 ثوانٍ ⚡
                  </span>
                </div>

                <div className="bg-emerald-950/30 border border-emerald-500/40 text-emerald-200 p-2.5 rounded-lg space-y-1.5">
                  <div className="font-extrabold flex items-center gap-1.5 text-emerald-300">
                    <span>💎 استراتيجية MPB الموحدة نشطة ومثبتة تلقائياً للجميع</span>
                  </div>
                  <div className="text-[10.5px] text-slate-300 space-y-1">
                    <div>• <b>مواعيد القنوات المعتمدة:</b> القناة العامة صباحاً (<b>10:30 ص - 01:00 م</b> دون تقيد بنسبة ربح) والقناة الخاصة VIP مساءً (<b>04:30 م - 07:00 م</b> بالاكتفاء بـ <b>60%+</b> + تقرير ختامي).</div>
                    <div>• <b>تثبيت آخر تحديث:</b> تم إيقاف تبديل الاستراتيجيات لضمان عمل الروبوت العائم والقنوات على آخر تحديث موحد لاستراتيجية MPB فقط.</div>
                    <div>• <b>شروط تلقي الإشارات:</b> توافر <b>3 مؤشرات فنية متوافقة</b> على الأقل من أصل 4 مؤشرات مع تأكيد الدقة.</div>
                    <div>• <b>سرعة التنفيذ:</b> انطلاق الإشارة وتنفيذها على المنصة <b>قبل 5 ثوانٍ من افتتاح الشمعة</b> بدقة فائقة بدون مضاعفات.</div>
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label className="block text-slate-300 font-bold mb-1">
                    الوضع الافتراضي:
                  </label>
                  <select
                    value={robotSettings.defaultMode}
                    onChange={e =>
                      setRobotSettings(prev => ({
                        ...prev,
                        defaultMode: e.target.value === 'MANUAL' ? 'MANUAL' : 'AUTO'
                      }))
                    }
                    className="w-full px-3 py-2 bg-[#0B0F17] border border-slate-800 rounded-xl text-white font-bold"
                  >
                    <option value="AUTO">🤖 تداول آلي (Auto)</option>
                    <option value="MANUAL">🖐️ تداول يدوي (Manual)</option>
                  </select>
                </div>

                <div>
                  <label className="block text-slate-300 font-bold mb-1">
                    قيمة الصفقة الافتراضية ($):
                  </label>
                  <input
                    type="number"
                    min={1}
                    value={robotSettings.defaultStakeUsd}
                    onChange={e =>
                      setRobotSettings(prev => ({
                        ...prev,
                        defaultStakeUsd: Math.max(1, Number(e.target.value) || 5)
                      }))
                    }
                    className="w-full px-3 py-2 bg-[#0B0F17] border border-slate-800 rounded-xl text-white font-mono-num font-bold"
                  />
                </div>
              </div>

              {/* Checkboxes for Core Robot Features */}
              <div className="space-y-2 pt-1">
                <label className="p-2.5 bg-[#0B0F17] border border-slate-800 rounded-xl flex items-center justify-between cursor-pointer">
                  <span className="text-slate-200 font-semibold">
                    🔔 إصدار إشارة تنبيه صوتية ومرئية فور وصول الإشارة
                  </span>
                  <input
                    type="checkbox"
                    checked={robotSettings.soundAlertsEnabled}
                    onChange={e =>
                      setRobotSettings(prev => ({
                        ...prev,
                        soundAlertsEnabled: e.target.checked
                      }))
                    }
                    className="w-4 h-4 accent-emerald-400"
                  />
                </label>

                <label className="p-2.5 bg-[#0B0F17] border border-slate-800 rounded-xl flex items-center justify-between cursor-pointer">
                  <span className="text-slate-200 font-semibold">
                    🎯 اختيار زوج العملات تلقائياً على منصة كيوتكس
                  </span>
                  <input
                    type="checkbox"
                    checked={robotSettings.autoSelectPair}
                    onChange={e =>
                      setRobotSettings(prev => ({
                        ...prev,
                        autoSelectPair: e.target.checked
                      }))
                    }
                    className="w-4 h-4 accent-emerald-400"
                  />
                </label>

                <label className="p-2.5 bg-[#0B0F17] border border-slate-800 rounded-xl flex items-center justify-between cursor-pointer">
                  <span className="text-slate-200 font-semibold">
                    ⏱️ ضبط مدة الصلاحية (M1 دقيقة واحدة) وفتح الصفقة في موعدها
                  </span>
                  <input
                    type="checkbox"
                    checked={robotSettings.autoSetExpiryM1}
                    onChange={e =>
                      setRobotSettings(prev => ({
                        ...prev,
                        autoSetExpiryM1: e.target.checked
                      }))
                    }
                    className="w-4 h-4 accent-emerald-400"
                  />
                </label>
              </div>

              <button
                type="button"
                onClick={() => handleSaveRobotSettings()}
                disabled={isSavingSettings}
                className="w-full py-2.5 px-4 bg-emerald-400 hover:bg-emerald-300 text-slate-950 font-extrabold rounded-xl transition-colors cursor-pointer"
              >
                {isSavingSettings ? 'جاري حفظ إعدادات الروبوت...' : 'حفظ إعدادات روبوت كيوتكس'}
              </button>
            </div>
          </div>

          {/* Live API Endpoint & Script Box */}
          <div className="p-5 bg-slate-900/90 border border-slate-800 rounded-2xl space-y-3.5 text-xs">
            <div className="flex items-center justify-between border-b border-slate-800 pb-2.5">
              <div>
                <span className="text-[11px] font-bold text-sky-400">
                  03. ربط API الموقع المباشر
                </span>
                <h3 className="text-sm font-extrabold text-white">
                  نقطة اتصال الروبوت (Signal + Result + Subscription API)
                </h3>
              </div>
              <button
                type="button"
                onClick={() => fetchLiveRobotApiFeed(selectedTestApiKey)}
                className="p-1.5 bg-slate-800 hover:bg-slate-700 text-slate-200 rounded-lg cursor-pointer"
                title="تحديث استجابة الـ API"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${isTestingApi ? 'animate-spin' : ''}`} />
              </button>
            </div>

            <div className="space-y-2">
              {/* Security Confirmation Notice */}
              <div className="p-3 bg-emerald-500/10 border border-emerald-500/30 rounded-xl space-y-1 text-[11px] text-emerald-200">
                <div className="font-bold flex items-center gap-1.5 text-emerald-400">
                  <span>🔒 حماية وأمان مشدد (بياناتك وتوكنات البوت سرية ومحمية 100%):</span>
                </div>
                <p className="text-[10.5px] text-slate-300 leading-relaxed">
                  تم قفل قاعدة البيانات السحابية برمز أمان <code className="text-amber-300 font-mono-num">403 PERMISSION_DENIED</code>، ولا يمكن لأي شخص أو زائر خارجي الوصول إلى إعدادات السيرفر أو توكنات بوتات التليجرام أو أرقام هواتف المشتركين.
                </p>
              </div>

              {/* Live Cloud + Server Key Verification Panel */}
              <div className="space-y-1.5 bg-[#0B0F17] p-2.5 rounded-xl border border-slate-800">
                <div className="text-[10.5px] text-sky-400 font-bold flex items-center justify-between gap-2">
                  <span>فحص المفتاح المختار ({selectedTestApiKey || 'بدون مفتاح'}):</span>
                  <span className="text-[9.5px] bg-emerald-500/15 px-2 py-0.5 rounded text-emerald-300 border border-emerald-500/30">
                    تحقق سحابي مباشر (fx.zadtoo.com + Cloud)
                  </span>
                </div>
                {safeSubscribers.length === 0 && (
                  <div className="p-2 rounded-lg bg-amber-500/15 border border-amber-500/40 text-[10px] text-amber-200 leading-relaxed">
                    ⚠️ <strong>تنبيه الترخيص:</strong> يعمل الروبوت العائم حصرياً لمشترك مسجل وحالته <code className="font-mono-num text-emerald-300">ACTIVE</code> وصلاحيته سارية من قسم <strong>"إدارة مفاتيح الأعضاء"</strong> أدناه.
                  </div>
                )}
                <div className="flex flex-wrap items-center gap-1.5">
                  <input
                    type="text"
                    readOnly
                    dir="ltr"
                    value={selectedTestApiKey || 'اختر مفتاح عضو من الجدول'}
                    className="flex-1 min-w-[160px] px-2.5 py-1.5 bg-slate-900 border border-slate-800 rounded-lg text-[10.5px] font-mono-num text-amber-300"
                  />
                  <button
                    type="button"
                    onClick={() => fetchLiveRobotApiFeed(selectedTestApiKey)}
                    className="px-3 py-1.5 bg-sky-500 hover:bg-sky-400 text-slate-950 rounded-lg text-[10.5px] font-extrabold cursor-pointer shrink-0"
                  >
                    فحص المفتاح الآن ⚡
                  </button>
                  {selectedTestApiKey && (
                    <>
                      <a
                        href={`/?robotCheck=${encodeURIComponent(selectedTestApiKey)}`}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="px-2.5 py-1.5 bg-emerald-500/20 hover:bg-emerald-500/30 text-emerald-300 border border-emerald-500/40 rounded-lg text-[10.5px] font-extrabold shrink-0"
                        title="فتح رابط الفحص المباشر في المتصفح"
                      >
                        🔗 فحص بالمتصفح
                      </a>
                      <button
                        type="button"
                        onClick={() => handleCopy(selectedTestApiKey, 'api-url')}
                        className="px-2.5 py-1.5 bg-slate-800 hover:bg-slate-700 text-white rounded-lg text-[10.5px] font-bold cursor-pointer shrink-0"
                      >
                        {copiedId === 'api-url' ? '✓ تم' : 'نسخ'}
                      </button>
                    </>
                  )}
                </div>
                {selectedTestApiKey && (
                  <div className="flex flex-wrap items-center gap-1.5 pt-1 border-t border-slate-800/80 text-[10px]">
                    <span className="text-slate-400">رابط الفحص بالمتصفح:</span>
                    <input
                      type="text"
                      readOnly
                      dir="ltr"
                      value={`${appOrigin}/?robotCheck=${selectedTestApiKey}`}
                      className="flex-1 min-w-[180px] px-2 py-1 bg-slate-950 border border-slate-800 rounded text-[10px] font-mono-num text-emerald-300"
                    />
                    <button
                      type="button"
                      onClick={() => handleCopy(`${appOrigin}/?robotCheck=${selectedTestApiKey}`, 'check-url-copy')}
                      className="px-2 py-1 bg-slate-800 hover:bg-slate-700 text-slate-200 rounded font-bold cursor-pointer"
                    >
                      {copiedId === 'check-url-copy' ? '✓ تم نسخ الرابط' : 'نسخ رابط الفحص'}
                    </button>
                    {serverConnectionMode === 'express_live' && (
                      <a
                        href={`/api/robot-status?apiKey=${encodeURIComponent(selectedTestApiKey)}`}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="px-2 py-1 bg-sky-500/15 hover:bg-sky-500/25 text-sky-300 border border-sky-500/35 rounded font-bold"
                      >
                        فحص الخادم Direct ↗
                      </a>
                    )}
                  </div>
                )}
              </div>
            </div>

            <div className="space-y-1">
              <div className="text-[11px] text-slate-400">
                معاينة حية للبيانات التي يأخذها الروبوت من المنظومة الآن:
              </div>
              <pre
                dir="ltr"
                className="p-2.5 bg-[#070A10] border border-slate-800 rounded-xl text-[10px] font-mono-num text-emerald-300 max-h-40 overflow-y-auto leading-relaxed"
              >
                {JSON.stringify(
                  apiFeedResponse || { status: 'جاري الاتصال بـ API الموقع...' },
                  null,
                  2
                )}
              </pre>
            </div>

            {serverConnectionMode === 'static_only' ? (
              <div className="p-3 bg-emerald-500/10 border border-emerald-500/35 rounded-xl space-y-1.5 text-[11px] text-emerald-200">
                <div className="font-bold flex items-center gap-1.5 text-emerald-300">
                  <span>🟢 متصل مباشرة بقاعدة البيانات السحابية (fx.zadtoo.com + Firestore):</span>
                </div>
                <p className="text-[10.5px] text-slate-300 leading-relaxed">
                  يتم التحقق من مفاتيح الأعضاء وبث الإشارات مباشرة عبر قاعدة البيانات السحابية (v7.0) بدون الحاجة لبقاء أي نافذة أخرى مفتوحة.
                </p>
              </div>
            ) : (
              <div className="p-3 bg-emerald-500/10 border border-emerald-500/30 rounded-xl space-y-1.5 text-[11px] text-emerald-200">
                <div className="font-bold flex items-center gap-1.5 text-emerald-300">
                  <span>🟢 سيرفر الإشارات والروبوت نشط ومتصل مباشرة بقاعدة البيانات (الإصدار v7.0):</span>
                </div>
                <ul className="list-disc list-inside space-y-1 text-slate-300">
                  <li><strong className="text-white">اتصال تلقائي مزدوج:</strong> يتصل الروبوت بالسيرفر المباشر أو السحابة الدائمة تلقائياً دون تعارض أو تعليق.</li>
                  <li><strong className="text-amber-300">سكربت فارغ + زر إدخال المفتاح (🔑 ID):</strong> يثبت العضو السكربت فارغاً في Tampermonkey ثم يضع مفتاحه داخل الروبوت العائم ليتحقق فوراً من القاعدة.</li>
                  <li><strong className="text-emerald-300">الرادار الضوئي + تنفيذ آلي/يدوي على المنصة:</strong> يفتح الصفقات فقط داخل منصات التداول بعد فحص الصلاحية.</li>
                </ul>
              </div>
            )}

            {/* ADMIN-ONLY FLOATING QUOTEX ROBOT SCRIPT GENERATOR */}
            {isAdmin ? (
              <div className="p-4 bg-gradient-to-br from-emerald-950/50 via-slate-950 to-slate-900 border-2 border-emerald-500/50 rounded-xl space-y-3 shadow-lg">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span className="w-7 h-7 rounded-lg bg-emerald-500/20 border border-emerald-400/50 flex items-center justify-center text-emerald-300 font-bold text-sm">
                      <Code className="w-4 h-4" />
                    </span>
                    <div>
                      <h4 className="text-xs font-extrabold text-emerald-300 flex flex-wrap items-center gap-1.5">
                        <span>نسخ وتثبيت كود الروبوت العائم للمشرف (v7.0 — M1/M5 + دخول دقيق :00)</span>
                        <span className="px-2 py-0.5 rounded-full bg-emerald-500/20 text-emerald-200 border border-emerald-500/40 text-[9px] font-bold">
                          متاح للمشرف فقط 🔒
                        </span>
                      </h4>
                      <p className="text-[10.5px] text-slate-400 mt-0.5">
                        توليد فوري لأحدث نسخة من الروبوت العائم — يعمل على أي موقع أو منصة (Tampermonkey أو Console)، ولا يفتح الصفقات إلا عند وجود أزرار المنصة.
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => fetchAdminFloatingScript()}
                    disabled={isLoadingScript}
                    className="px-2.5 py-1.5 bg-slate-800 hover:bg-slate-700 text-slate-200 rounded-lg text-[10.5px] font-bold cursor-pointer flex items-center gap-1"
                  >
                    <RefreshCw className={`w-3 h-3 ${isLoadingScript ? 'animate-spin' : ''}`} />
                    <span>تحديث الكود</span>
                  </button>
                </div>

                {activeMemberKeys.length === 0 && (
                  <div className="p-2.5 rounded-lg bg-amber-500/15 border border-amber-500/40 text-[10.5px] text-amber-200 space-y-2">
                    <div>
                      ⚠️ <strong>تنبيه مهم:</strong> لا يوجد أي مفتاح عضو فعال حالياً في النظام. يتم تثبيت السكربت فارغاً بدون مفتاح، وسيحتاج العضو إلى إدخال مفتاح فعّال داخل نافذة الروبوت (🔑 ID) لاستقبال الإشارات.
                    </div>
                    <button
                      type="button"
                      onClick={handleCreateAndEmbedAdminKey}
                      disabled={isQuickCreatingAdminKey}
                      className="px-3 py-1.5 bg-amber-400 hover:bg-amber-300 text-slate-950 font-extrabold rounded-lg text-[11px] cursor-pointer flex items-center gap-1.5"
                    >
                      <Key className="w-3.5 h-3.5" />
                      <span>{isQuickCreatingAdminKey ? 'جاري إنشاء المفتاح...' : '🔑 إنشاء مفتاح مشرف فعال الآن'}</span>
                    </button>
                  </div>
                )}

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  <div>
                    <label className="block text-[10px] font-bold text-slate-300 mb-1">
                      مفتاح العضو المضمّن داخل الكود (الافتراضي فارغ ليُدخله العضو):
                    </label>
                    <select
                      value={scriptApiKey}
                      onChange={e => {
                        const val = e.target.value;
                        setScriptApiKey(val);
                        fetchAdminFloatingScript(val, scriptServerOrigin);
                      }}
                      className="w-full px-2.5 py-1.5 bg-[#070A10] border border-slate-700 rounded-lg text-[11px] font-mono-num text-amber-300 focus:outline-none focus:border-emerald-500"
                    >
                      <option value="">-- بدون مفتاح افتراضي (يُدخل من الروبوت) --</option>
                      {activeMemberKeys.map(sub => (
                        <option key={sub.id} value={sub.robotApiKey || ''}>
                          {sub.name} — {sub.robotApiKey}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label className="block text-[10px] font-bold text-slate-300 mb-1">
                      الموقع الرسمي المتصل بالسحابة (Site Origin):
                    </label>
                    <input
                      type="text"
                      dir="ltr"
                      value={scriptServerOrigin}
                      onChange={e => setScriptServerOrigin(e.target.value)}
                      onBlur={() => fetchAdminFloatingScript(scriptApiKey, scriptServerOrigin)}
                      placeholder="https://fx.zadtoo.com"
                      className="w-full px-2.5 py-1.5 bg-[#070A10] border border-slate-700 rounded-lg text-[10.5px] font-mono-num text-sky-300 focus:outline-none focus:border-emerald-500"
                    />
                    <div className="flex flex-wrap items-center gap-1.5 mt-1.5">
                      <button
                        type="button"
                        onClick={() => {
                          setScriptServerOrigin(PUBLISHED_CLOUD_ORIGIN);
                          fetchAdminFloatingScript(scriptApiKey, PUBLISHED_CLOUD_ORIGIN);
                        }}
                        className={`px-2 py-0.5 rounded text-[9.5px] font-bold cursor-pointer border ${
                          scriptServerOrigin === PUBLISHED_CLOUD_ORIGIN
                            ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/50'
                            : 'bg-slate-800 text-slate-300 border-slate-700 hover:bg-slate-700'
                        }`}
                      >
                        🚀 السيرفر المنشور (النهائي)
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          const devOrigin =
                            publicRobotOrigin !== PUBLISHED_CLOUD_ORIGIN && publicRobotOrigin !== STATIC_SITE_ORIGIN
                              ? publicRobotOrigin
                              : WORKSPACE_DEV_ORIGIN;
                          setScriptServerOrigin(devOrigin);
                          fetchAdminFloatingScript(scriptApiKey, devOrigin);
                        }}
                        className={`px-2 py-0.5 rounded text-[9.5px] font-bold cursor-pointer border ${
                          scriptServerOrigin !== PUBLISHED_CLOUD_ORIGIN && scriptServerOrigin !== STATIC_SITE_ORIGIN
                            ? 'bg-sky-500/20 text-sky-300 border-sky-500/50'
                            : 'bg-slate-800 text-slate-300 border-slate-700 hover:bg-slate-700'
                        }`}
                      >
                        🛠️ رابط بيئة العمل الحالية
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setScriptServerOrigin(STATIC_SITE_ORIGIN);
                          fetchAdminFloatingScript(scriptApiKey, STATIC_SITE_ORIGIN);
                        }}
                        className={`px-2 py-0.5 rounded text-[9.5px] font-bold cursor-pointer border ${
                          scriptServerOrigin === STATIC_SITE_ORIGIN
                            ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/50'
                            : 'bg-slate-800 text-slate-300 border-slate-700 hover:bg-slate-700'
                        }`}
                      >
                        🌐 الدومين الرسمي fx.zadtoo.com
                      </button>
                    </div>
                  </div>
                </div>

                <div className="p-2.5 rounded-lg bg-sky-950/40 border border-sky-500/35 text-[10px] text-sky-200 leading-relaxed">
                  💡 <strong>ربط تلقائي ومبسط (v7.0):</strong> يتصل الروبوت تلقائياً بقاعدة البيانات السحابية المباشرة وبخادم الإشارات دون الحاجة لفتح تبويب إضافي في المتصفح.
                </div>

                <div className="p-2.5 rounded-lg bg-emerald-500/10 border border-emerald-500/40 text-[10.5px] text-emerald-200 leading-relaxed">
                  ✅ <strong>مرونة التشغيل:</strong> تم إلغاء حصر الكود على نطاقات المنصة فقط — يمكنك تشغيله في <strong>أي موقع</strong> عبر إضافة <strong>Tampermonkey</strong> أو لصقه مباشرة في <strong>DevTools Console (F12)</strong> دون تعارض، ولن ينفذ فتح الصفقات إلا داخل منصة التداول عند اكتشاف أزرار الشراء والبيع.
                </div>

                {scriptError && (
                  <div className="p-2 rounded-lg bg-rose-950/80 border border-rose-500/50 text-rose-200 text-[11px] font-bold">
                    ❌ {scriptError}
                  </div>
                )}

                <div className="flex flex-wrap items-center gap-2 pt-1">
                  <button
                    type="button"
                    disabled={!generatedScript || isLoadingScript}
                    onClick={() => {
                      if (!generatedScript) return;
                      const blob = new Blob([generatedScript], { type: 'text/javascript;charset=utf-8' });
                      const url = URL.createObjectURL(blob);
                      const a = document.createElement('a');
                      a.href = url;
                      a.download = 'zad-fx-floating-robot.user.js';
                      document.body.appendChild(a);
                      a.click();
                      document.body.removeChild(a);
                      URL.revokeObjectURL(url);
                    }}
                    className="flex-1 min-w-[180px] py-2 px-3 bg-emerald-400 hover:bg-emerald-300 disabled:opacity-50 text-slate-950 font-extrabold rounded-lg text-xs cursor-pointer flex items-center justify-center gap-1.5 shadow"
                  >
                    <Download className="w-4 h-4" />
                    <span>⬇️ تحميل ملف Tampermonkey (.user.js)</span>
                  </button>

                  <button
                    type="button"
                    disabled={!generatedScript || isLoadingScript}
                    onClick={() => handleCopy(generatedScript, 'admin-robot-script')}
                    className="px-3 py-2 bg-sky-500 hover:bg-sky-400 disabled:opacity-50 text-slate-950 font-extrabold rounded-lg text-xs transition-all cursor-pointer flex items-center justify-center gap-1.5 shadow"
                  >
                    {copiedId === 'admin-robot-script' ? <Check className="w-4 h-4" /> : <Copy className="w-4 h-4" />}
                    <span>
                      {copiedId === 'admin-robot-script'
                        ? '✅ تم نسخ الكود بنجاح!'
                        : '📋 نسخ كود الروبوت v7.0'}
                    </span>
                  </button>

                  <button
                    type="button"
                    onClick={() => setShowScriptPreview(prev => !prev)}
                    className="px-3 py-2 bg-slate-800 hover:bg-slate-700 text-slate-200 font-bold rounded-lg text-xs cursor-pointer flex items-center gap-1.5"
                  >
                    <Eye className="w-3.5 h-3.5" />
                    <span>{showScriptPreview ? 'إخفاء الكود' : 'معاينة الكود'}</span>
                  </button>
                </div>

                {scriptMeta && (
                  <div className="flex flex-wrap items-center gap-3 text-[10px] text-slate-400">
                    <span>الإصدار: <strong className="text-emerald-300">{scriptMeta.version}</strong></span>
                    <span>السيرفر: <code dir="ltr" className="text-sky-300 font-mono-num">{scriptMeta.serverOrigin}</code></span>
                    <span>المفتاح المضمّن: <code dir="ltr" className="text-amber-300 font-mono-num">{scriptMeta.embeddedApiKey || 'غير مضمّن'}</code></span>
                  </div>
                )}

                {showScriptPreview && generatedScript && (
                  <pre
                    dir="ltr"
                    className="p-3 bg-[#05080E] border border-slate-800 rounded-xl text-[10px] font-mono-num text-emerald-200 max-h-60 overflow-auto leading-relaxed select-all"
                  >
                    {generatedScript}
                  </pre>
                )}

                <div className="p-2.5 bg-slate-900/80 border border-slate-800 rounded-lg text-[10px] text-slate-300 space-y-1">
                  <div className="font-bold text-sky-300">📌 طرق التشغيل المرنة (Tampermonkey أو Console في أي موقع):</div>
                  <ol className="list-decimal list-inside space-y-0.5 text-slate-400">
                    <li>حمّل ملف <strong>(.user.js)</strong> أو انسخ الكود فارغاً دون مفتاح افتراضي وأضفه إلى <strong>Tampermonkey</strong> (يعمل على جميع المواقع <code>*://*/*</code>)، ثم يُدخل العضو مفتاحه من زر <strong>🔑 ID</strong> داخل نافذة الروبوت.</li>
                    <li>أو انسخ الكود مباشرة والصقه في أي موقع أو في <strong>DevTools Console</strong> — سيتصل بالسيرفر ويعرض الإشارات فوراً دون قيود نطاقات.</li>
                    <li>لن يضغط الروبوت على أي صفقة إلا عند فتح منصة التداول واكتشاف أزرار الشراء والبيع (CALL / PUT).</li>
                  </ol>
                </div>
              </div>
            ) : (
              <div className="p-4 bg-slate-950/90 border border-slate-800 rounded-xl flex items-center justify-between gap-3">
                <div className="space-y-0.5">
                  <div className="text-xs font-extrabold text-amber-300 flex items-center gap-1.5">
                    <Lock className="w-4 h-4" />
                    <span>كود الروبوت العائم متاح للمشرف المصادق عليه فقط</span>
                  </div>
                  <p className="text-[10.5px] text-slate-400">
                    سجل دخولك كمشرف لعرض ونسخ كود Tampermonkey المحدث والمربوط بسيرفرك.
                  </p>
                </div>
                {onOpenLoginModal && (
                  <button
                    type="button"
                    onClick={onOpenLoginModal}
                    className="px-3 py-1.5 bg-amber-400 hover:bg-amber-300 text-slate-950 font-extrabold rounded-lg text-xs cursor-pointer shrink-0"
                  >
                    تسجيل دخول المشرف
                  </button>
                )}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* =====================================================================
          SECTION 2: MEMBER API KEYS & VALIDITY DURATION MANAGER (ADMIN ONLY)
          (كل عضو له مفتاح خاص به ومدة صلاحية - للمشرف فقط)
          ===================================================================== */}
      {isAdmin && (
      <div className="p-5 sm:p-6 bg-slate-900/90 border border-slate-800 rounded-2xl space-y-5">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 border-b border-slate-800 pb-4">
          <div>
            <span className="text-xs font-bold text-amber-400">
              04. إدارة مفاتيح الأعضاء وصلاحية اشتراك الروبوت (API Keys & Validity)
            </span>
            <h2 className="text-lg sm:text-xl font-extrabold text-white mt-0.5">
              كل عضو له مفتاح API خاص به ومدة صلاحية محددة
            </h2>
            <p className="text-xs text-slate-400 mt-0.5">
              يتحقق الروبوت تلقائياً من مفتاح العضو وتاريخ انتهاء صلاحيته قبل استقبال الإشارة أو فتح الصفقات على كيوتكس.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {onSyncCloudToServer && isFirebaseAdmin && (
              <button
                type="button"
                disabled={isSyncingCloudManual}
                onClick={async () => {
                  setIsSyncingCloudManual(true);
                  if (safeSubscribers.length > 0 && canWriteFirestoreAsAdmin()) {
                    await saveCloudSubscribers(safeSubscribers).catch(() => false);
                    await syncSubscribersToRobotLicenses(safeSubscribers).catch(() => {});
                  }
                  const ok = await onSyncCloudToServer().catch(() => false);
                  setMemberUpdateToast({
                    type: ok || canWriteFirestoreAsAdmin() ? 'success' : 'error',
                    message:
                      ok || canWriteFirestoreAsAdmin()
                        ? '✅ تمت مزامنة جميع الأعضاء والمفاتيح في السحابة الدائمة وتفعيلها على كيوتكس بنجاح.'
                        : '⚠️ تعذرت المزامنة — تأكد من تسجيل الدخول بحساب Google.'
                  });
                  setTimeout(() => setMemberUpdateToast(null), 4000);
                  setIsSyncingCloudManual(false);
                }}
                className="px-3 py-2 text-xs font-bold bg-sky-500/20 hover:bg-sky-500/30 text-sky-300 border border-sky-500/40 rounded-xl cursor-pointer flex items-center gap-1.5"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${isSyncingCloudManual ? 'animate-spin' : ''}`} />
                <span>مزامنة السحابة ↔ السيرفر</span>
              </button>
            )}
            <input
              type="text"
              value={searchMemberQuery}
              onChange={e => setSearchMemberQuery(e.target.value)}
              placeholder="بحث باسم العضو أو المفتاح أو ID..."
              className="px-3.5 py-2 text-xs bg-[#0B0F17] border border-slate-800 rounded-xl text-white focus:outline-none focus:border-emerald-400 w-64"
            />
          </div>
        </div>

        {/* Dual Storage Status Strip (Express Live DB + Permanent Cloud Firestore) */}
        <div className={`space-y-2.5 px-3.5 py-2.5 rounded-xl border text-[11px] ${!isFirebaseAdmin ? 'bg-rose-950/35 border-rose-500/50' : 'bg-[#0B0F17] border-slate-800'}`}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-3">
              <span className={`font-bold ${serverConnectionMode === 'express_live' ? 'text-emerald-300' : 'text-sky-300'}`}>
                {serverConnectionMode === 'express_live'
                  ? '🟢 السيرفر الحي: متصل'
                  : '🟢 الاتصال السحابي: متصل مباشر (fx.zadtoo.com)'}
              </span>
              <span className="text-slate-600">|</span>
              <span className={`font-bold ${isFirebaseAdmin ? 'text-emerald-300' : 'text-rose-200'}`}>
                {isFirebaseAdmin
                  ? '🟢 السحابة الدائمة (Firestore): محفوظ تلقائياً ويعمل على كيوتكس فوراً'
                  : '🔴 تنبيه مهم: السحابة غير مرتبطة بحساب Google — لن يتعرف الروبوت على أي مفتاح جديد على كيوتكس قبل ربط Google!'}
              </span>
            </div>
            {!isFirebaseAdmin && onGoogleAdminLogin && (
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={isGoogleLoggingIn}
                  onClick={handleClickGoogleLink}
                  className="px-3.5 py-1.5 bg-amber-400 hover:bg-amber-300 disabled:opacity-60 text-slate-950 font-extrabold rounded-lg text-[11px] cursor-pointer shadow-md"
                >
                  {isGoogleLoggingIn
                    ? '⏳ جاري الربط بحساب Google...'
                    : '🔐 اضغط هنا لربط Google وحفظ المفاتيح في السحابة فوراً'}
                </button>
                {typeof window !== 'undefined' && window.self !== window.top && (
                  <a
                    href={`${appOrigin}/?openRobot=1`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="px-3 py-1.5 bg-sky-500/20 hover:bg-sky-500/30 text-sky-300 border border-sky-500/40 font-bold rounded-lg text-[11px]"
                  >
                    🌐 فتح في متصفح Chrome خارج الإطار ↗
                  </a>
                )}
              </div>
            )}
          </div>

          {googleLinkFeedback && (
            <div
              className={`p-2.5 rounded-lg border flex flex-wrap items-center justify-between gap-2 text-[11px] font-bold ${
                googleLinkFeedback.type === 'success'
                  ? 'bg-emerald-950/60 border-emerald-500/50 text-emerald-300'
                  : 'bg-rose-950/70 border-rose-500/50 text-rose-200'
              }`}
            >
              <span>{googleLinkFeedback.type === 'error' ? `❌ ${googleLinkFeedback.message}` : googleLinkFeedback.message}</span>
              {googleLinkFeedback.showStandaloneLink && (
                <a
                  href={`${appOrigin}/?openRobot=1`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="px-3 py-1 bg-sky-400 hover:bg-sky-300 text-slate-950 rounded-md font-extrabold text-[10.5px] shrink-0"
                >
                  🌐 افتح الرابط في Chrome لإتمام الربط ↗
                </a>
              )}
            </div>
          )}
        </div>

        {/* Quick Form to Issue a New Member Robot API Key & Expiry Date */}
        <form
          onSubmit={handleCreateMemberKey}
          className="p-4 bg-[#0B0F17] border border-emerald-500/30 rounded-xl grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-3 items-end"
        >
          <div className="lg:col-span-2">
            <label className="block text-[11px] font-bold text-emerald-300 mb-1">
              اسم العضو (لإصدار مفتاح روبوت خاص به):
            </label>
            <input
              type="text"
              required
              value={newKeyMemberName}
              onChange={e => setNewKeyMemberName(e.target.value)}
              placeholder="مثال: أحمد محمد"
              className="w-full px-3 py-2 text-xs bg-slate-900 border border-slate-800 rounded-lg text-white"
            />
          </div>

          <div>
            <label className="block text-[11px] font-bold text-slate-300 mb-1">
              رقم حساب كيوتكس (ID):
            </label>
            <input
              type="text"
              value={newKeyQuotexId}
              onChange={e => setNewKeyQuotexId(e.target.value)}
              dir="ltr"
              placeholder="مثال: 98451230"
              className="w-full px-3 py-2 text-xs bg-slate-900 border border-slate-800 rounded-lg text-white font-mono-num"
            />
          </div>

          <div>
            <label className="block text-[11px] font-bold text-amber-300 mb-1">
              تاريخ انتهاء الصلاحية:
            </label>
            <input
              type="date"
              value={newKeyExpiryDate}
              onChange={e => setNewKeyExpiryDate(e.target.value)}
              className="w-full px-3 py-2 text-xs bg-slate-900 border border-amber-500/40 rounded-lg text-white font-mono-num"
            />
          </div>

          <div>
            <label className="block text-[11px] font-bold text-slate-300 mb-1">
              الوضع وقيمة الصفقة ($):
            </label>
            <div className="flex items-center gap-1.5">
              <select
                value={newKeyMode}
                onChange={e => setNewKeyMode(e.target.value === 'MANUAL' ? 'MANUAL' : 'AUTO')}
                className="flex-1 px-2 py-2 text-xs bg-slate-900 border border-slate-800 rounded-lg text-white font-bold"
              >
                <option value="AUTO">آلي</option>
                <option value="MANUAL">يدوي</option>
              </select>
              <input
                type="number"
                min={1}
                value={newKeyStake}
                onChange={e => setNewKeyStake(Math.max(1, Number(e.target.value) || 5))}
                className="w-16 px-2 py-2 text-xs bg-slate-900 border border-slate-800 rounded-lg text-white font-mono-num"
              />
            </div>
          </div>

          <div>
            <button
              type="submit"
              disabled={isCreatingKey}
              className="w-full py-2 px-3 bg-emerald-400 hover:bg-emerald-300 text-slate-950 font-extrabold text-xs rounded-lg transition-colors cursor-pointer flex items-center justify-center gap-1.5"
            >
              <Key className="w-3.5 h-3.5" />
              <span>{isCreatingKey ? 'جاري التوليد...' : 'توليد مفتاح خاص للعضو'}</span>
            </button>
          </div>
        </form>

        {memberUpdateToast && (
          <div
            className={`p-3 rounded-xl border text-xs font-bold flex flex-wrap items-center justify-between gap-2 ${
              memberUpdateToast.type === 'success'
                ? 'bg-emerald-950/60 border-emerald-500/40 text-emerald-300'
                : 'bg-rose-950/60 border-rose-500/40 text-rose-300'
            }`}
          >
            <span>{memberUpdateToast.message}</span>
            {!isFirebaseAdmin && onGoogleAdminLogin && (
              <button
                type="button"
                disabled={isGoogleLoggingIn}
                onClick={handleClickGoogleLink}
                className="px-3 py-1.5 bg-amber-400 hover:bg-amber-300 disabled:opacity-60 text-slate-950 font-extrabold rounded-lg text-[11px] cursor-pointer shrink-0"
              >
                {isGoogleLoggingIn ? '⏳ جاري الربط...' : '🔐 ربط Google الآن لتفعيل المفتاح على كيوتكس'}
              </button>
            )}
          </div>
        )}

        {/* Table of Members with their Unique API Keys, Validity Duration, and Controls */}
        <div className="overflow-x-auto">
          <table className="w-full text-right border-collapse text-xs">
            <thead>
              <tr className="border-b border-slate-800 text-slate-400 bg-[#0B0F17]">
                <th className="py-3 px-3 font-bold">العضو / حساب كيوتكس</th>
                <th className="py-3 px-3 font-bold">المفتاح الخاص بالعضو (API Key)</th>
                <th className="py-3 px-3 font-bold">مدة الصلاحية وتاريخ الانتهاء</th>
                <th className="py-3 px-3 font-bold">وضع الروبوت</th>
                <th className="py-3 px-3 font-bold">الحالة</th>
                <th className="py-3 px-3 font-bold">إجراءات المشرف</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/70">
              {filteredSubscribers.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-8 text-center text-slate-400">
                    لا يوجد أعضاء مطابقون. يمكنك إضافة عضو وتوليد مفتاح خاص به من النموذج أعلاه.
                  </td>
                </tr>
              ) : (
                filteredSubscribers.map(sub => {
                  const keyStr = (sub.robotApiKey || '').trim();
                  const expStr = sub.robotExpiryDate || sub.expiryDate || '';
                  const isRobotOn = sub.robotEnabled !== false && sub.status !== 'BANNED';

                  let daysRemaining: number | null = null;
                  if (expStr && /^\d{4}-\d{2}-\d{2}$/.test(expStr)) {
                    const diff = new Date(`${expStr}T23:59:59Z`).getTime() - Date.now();
                    daysRemaining = Math.ceil(diff / (1000 * 60 * 60 * 24));
                  }

                  return (
                    <tr key={sub.id} className="hover:bg-slate-900/60 transition-colors">
                      <td className="py-3 px-3">
                        <div className="font-bold text-white">{sub.name}</div>
                        <div className="text-[11px] text-slate-400 font-mono-num">
                          ID: {sub.brokerAccountId || 'غير محدد'}
                        </div>
                      </td>

                      <td className="py-3 px-3">
                        {keyStr ? (
                          <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-[#0B0F17] border border-amber-500/40 font-mono-num text-amber-300 font-bold">
                            <span>{keyStr}</span>
                            <button
                              type="button"
                              onClick={() => handleCopy(keyStr, `key-${sub.id}`)}
                              className="text-slate-400 hover:text-white cursor-pointer"
                              title="نسخ مفتاح العضو"
                            >
                              {copiedId === `key-${sub.id}` ? (
                                <Check className="w-3.5 h-3.5 text-emerald-400" />
                              ) : (
                                <Copy className="w-3.5 h-3.5" />
                              )}
                            </button>
                          </div>
                        ) : (
                          <span className="inline-flex items-center px-2.5 py-1 rounded-lg bg-slate-800/80 border border-slate-700 text-slate-400 text-[11px]">
                            لم يتم توليد مفتاح بعد
                          </span>
                        )}
                      </td>

                      <td className="py-3 px-3">
                        <div className="flex flex-wrap items-center gap-2">
                          <input
                            type="date"
                            value={expStr}
                            onChange={e =>
                              handleUpdateSubscriberRobot(sub.id, {
                                robotExpiryDate: e.target.value
                              })
                            }
                            className="px-2 py-1 bg-[#0B0F17] border border-slate-700 rounded text-[11px] font-mono-num text-white"
                          />
                          {daysRemaining !== null && (
                            <span
                              className={`px-2 py-0.5 rounded text-[10px] font-bold font-mono-num ${
                                daysRemaining <= 0
                                  ? 'bg-rose-500/20 text-rose-300'
                                  : daysRemaining <= 5
                                  ? 'bg-amber-500/20 text-amber-300'
                                  : 'bg-emerald-500/20 text-emerald-300'
                              }`}
                            >
                              {daysRemaining <= 0
                                ? 'منتهي الصلاحية'
                                : `متبقي ${daysRemaining} يوم`}
                            </span>
                          )}
                        </div>
                      </td>

                      <td className="py-3 px-3">
                        <select
                          value={sub.robotDefaultMode || 'AUTO'}
                          onChange={e =>
                            handleUpdateSubscriberRobot(sub.id, {
                              robotDefaultMode:
                                e.target.value === 'MANUAL' ? 'MANUAL' : 'AUTO'
                            })
                          }
                          className="px-2.5 py-1 bg-[#0B0F17] border border-slate-700 rounded-lg text-white font-bold text-[11px]"
                        >
                          <option value="AUTO">🤖 آلي (Auto)</option>
                          <option value="MANUAL">🖐️ يدوي (Manual)</option>
                        </select>
                      </td>

                      <td className="py-3 px-3">
                        <div className="flex flex-col gap-1 items-start">
                          <button
                            type="button"
                            onClick={() =>
                              handleUpdateSubscriberRobot(sub.id, {
                                robotEnabled: !isRobotOn
                              })
                            }
                            className={`px-2.5 py-1 rounded-lg text-[11px] font-extrabold cursor-pointer ${
                              isRobotOn
                                ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40'
                                : 'bg-rose-500/20 text-rose-300 border border-rose-500/40'
                            }`}
                          >
                            {isRobotOn ? '🟢 مفعل' : '🔴 متوقف'}
                          </button>

                          {sub.status === 'PENDING' ? (
                            <span className="text-[10px] text-amber-300 font-bold">
                              ⏳ بانتظار مصادقة الخطة
                            </span>
                          ) : (
                            <span className="text-[10px] text-emerald-400 font-bold">
                              ✓ مصادق عليه
                            </span>
                          )}
                        </div>
                      </td>

                      <td className="py-3 px-3">
                        <div className="flex flex-wrap items-center gap-1.5">
                          {sub.status === 'PENDING' && (
                            <button
                              type="button"
                              onClick={() => handleApproveSubscriber(sub.id)}
                              className="px-2.5 py-1 bg-emerald-400 hover:bg-emerald-300 text-slate-950 rounded-lg text-[11px] font-extrabold cursor-pointer whitespace-nowrap shadow-sm"
                              title="المصادقة على خطة العضو وتفعيل الروبوت له فوراً"
                            >
                              ✅ مصادقة وتفعيل
                            </button>
                          )}

                          {keyStr && (
                            <>
                              <button
                                type="button"
                                onClick={() => setSelectedTestApiKey(keyStr)}
                                className={`px-2.5 py-1 rounded-lg text-[11px] font-bold cursor-pointer ${
                                  selectedTestApiKey === keyStr
                                    ? 'bg-amber-400 text-slate-950'
                                    : 'bg-slate-800 hover:bg-slate-700 text-slate-200'
                                }`}
                              >
                                {selectedTestApiKey === keyStr ? 'يتم اختباره ✓' : 'اختبار بالروبوت'}
                              </button>
                              <a
                                href={`/?robotCheck=${encodeURIComponent(keyStr)}`}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="px-2.5 py-1 bg-sky-500/20 hover:bg-sky-500/30 text-sky-300 border border-sky-500/40 rounded-lg text-[11px] font-bold whitespace-nowrap"
                                title="فتح صفحة فحص اتصال هذا العضو في المتصفح"
                              >
                                🔗 فحص بالمتصفح
                              </a>
                            </>
                          )}

                          <button
                            type="button"
                            onClick={() =>
                              handleUpdateSubscriberRobot(sub.id, {
                                regenerateRobotApiKey: true
                              })
                            }
                            className="px-2 py-1 bg-slate-800 hover:bg-slate-700 text-slate-300 rounded-lg text-[11px] cursor-pointer"
                            title={keyStr ? 'تجديد مفتاح العضو' : 'توليد مفتاح روبوت للعضو'}
                          >
                            {keyStr ? 'تغيير المفتاح' : '🔑 توليد مفتاح'}
                          </button>

                          {onDeleteSubscriber && (
                            confirmDeleteId === sub.id ? (
                              <div className="inline-flex items-center gap-1">
                                <button
                                  type="button"
                                  onClick={async () => {
                                    await onDeleteSubscriber(sub.id);
                                    setConfirmDeleteId(null);
                                    setMemberUpdateToast({
                                      type: 'success',
                                      message: `🗑️ تم حذف العضو (${sub.name}) من قاعدة البيانات بنجاح.`
                                    });
                                    setTimeout(() => setMemberUpdateToast(null), 3500);
                                  }}
                                  className="px-2 py-1 bg-rose-600 hover:bg-rose-500 text-white font-bold rounded-lg text-[10.5px] cursor-pointer"
                                >
                                  تأكيد الحذف؟
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setConfirmDeleteId(null)}
                                  className="px-1.5 py-1 bg-slate-800 text-slate-300 rounded-lg text-[10.5px] cursor-pointer"
                                >
                                  إلغاء
                                </button>
                              </div>
                            ) : (
                              <button
                                type="button"
                                onClick={() => setConfirmDeleteId(sub.id)}
                                className="p-1.5 bg-rose-500/15 hover:bg-rose-500/30 text-rose-300 border border-rose-500/30 rounded-lg cursor-pointer"
                                title="حذف العضو نهائياً"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            )
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>
      )}
    </div>
  );
}
