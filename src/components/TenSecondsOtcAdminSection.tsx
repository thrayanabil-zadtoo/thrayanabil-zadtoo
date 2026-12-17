import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Check,
  Code2,
  Copy,
  Download,
  KeyRound,
  Lock,
  Pause,
  Play,
  Plus,
  Power,
  RefreshCw,
  RotateCcw,
  Send,
  Shield,
  ShieldAlert,
  ShieldCheck,
  Sliders,
  Smartphone,
  Trash2,
  TrendingUp,
  Unlock,
  Zap
} from 'lucide-react';
import {
  buildTenSecondsOtcRobotScript,
  type EntryTimingMode,
  type TenSecondsConfigOptions
} from '../utils/tenSecondsRobotTemplate';
import {
  TEN_SECONDS_BOT_VERSION,
  TEN_SECONDS_DEFAULT_MIN_VERSION,
  addDaysIsoDate,
  cleanTenSecondsLicenseKey,
  generateTenSecondsLicenseKey,
  mergeTenSecondsLicenseStores,
  normalizeSemverString,
  type TenSecondsLicenseItem,
  type TenSecondsLicenseStorePayload,
  type TenSecondsTrialRequest
} from '../types/tenSecondsLicense';
import {
  deleteTenSecondsLicenseDocFromFirestore,
  isFirebaseAdminSignedIn,
  loadCloudTenSecondsAdminConfig,
  loadCloudTenSecondsLicenses,
  loadCloudVisitorRegistrations,
  markCloudVisitorRegistrationStatus,
  saveCloudTenSecondsAdminConfig,
  saveCloudTenSecondsLicenses,
  subscribeFirebaseAdminAuth
} from '../firebase';

const CONFIG_STORAGE_KEY = 'zad_10s_otc_admin_cfg_v2';

const VALID_TIMEFRAMES_SEC = [5, 10, 15, 30, 60, 120, 180, 300] as const;
const VALID_ENTRY_TIMINGS: readonly EntryTimingMode[] = ['INSTANT', 'ON_30S_MARK', 'ON_MINUTE_00', 'ON_10S_MARK'];

function formatTimeframeShort(sec: number): string {
  if (sec < 60) return `${sec}ث`;
  return `${Math.round(sec / 60)}د`;
}

function formatTimeframeFull(sec: number): string {
  if (sec === 5) return '5 ثوانٍ';
  if (sec === 10) return '10 ثوانٍ';
  if (sec === 15) return '15 ثانية';
  if (sec === 30) return '30 ثانية';
  if (sec === 60) return 'دقيقة واحدة (1د)';
  if (sec === 120) return 'دقيقتان (2د)';
  if (sec === 180) return '3 دقائق (3د)';
  if (sec === 300) return '5 دقائق (5د)';
  return `${sec}ث`;
}

function formatTimeframeClock(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `00:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

function getDaysRemaining(expiryDate: string): number {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(expiryDate || '')) return 0;
  const diffMs = new Date(`${expiryDate}T23:59:59Z`).getTime() - Date.now();
  return Math.max(0, Math.ceil(diffMs / 86400_000));
}

function isExpiredIso(expiryDate: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(expiryDate || '')) return true;
  const todayIso = new Date().toISOString().slice(0, 10);
  return expiryDate < todayIso;
}

interface TenSecondsAdminConfig {
  botName: string;
  tradeMode: 'AUTO' | 'MANUAL';
  entryTiming: EntryTimingMode;
  timeframeSec: number;
  strategyStyle: 'BALANCED' | 'MOMENTUM' | 'REVERSAL';
  sensitivity: 'FAST' | 'NORMAL' | 'STRICT';
  baseStakeUsd: number;
  compensationEnabled: boolean;
  compensationMultiplier: number;
  maxCompensationSteps: number;
  soundEnabled: boolean;
  autoSet10sExpiry: boolean;
  instantCooldownMs: number;
  profitLockMode: 'BALANCED' | 'FAST' | 'TRAILING' | 'OFF';
  rapidOtcMode: boolean;
}

const DEFAULT_CONFIG: TenSecondsAdminConfig = {
  botName: '10 seconds',
  tradeMode: 'AUTO',
  entryTiming: 'INSTANT',
  timeframeSec: 10,
  strategyStyle: 'BALANCED',
  sensitivity: 'NORMAL',
  baseStakeUsd: 1,
  compensationEnabled: true,
  compensationMultiplier: 2,
  maxCompensationSteps: 1,
  soundEnabled: true,
  autoSet10sExpiry: true,
  instantCooldownMs: 1500,
  profitLockMode: 'BALANCED',
  rapidOtcMode: true
};

function loadSavedConfig(): TenSecondsAdminConfig {
  try {
    const raw = localStorage.getItem(CONFIG_STORAGE_KEY);
    if (!raw) return DEFAULT_CONFIG;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return DEFAULT_CONFIG;
    const rawTf = Math.round(Number(parsed.timeframeSec) || 10);
    const timeframeSec = (VALID_TIMEFRAMES_SEC as readonly number[]).includes(rawTf) ? rawTf : 10;
    const profitLockMode =
      parsed.profitLockMode === 'FAST' || parsed.profitLockMode === 'TRAILING' || parsed.profitLockMode === 'OFF'
        ? parsed.profitLockMode
        : 'BALANCED';
    return {
      botName: String(parsed.botName || '10 seconds').trim() || '10 seconds',
      tradeMode: parsed.tradeMode === 'MANUAL' ? 'MANUAL' : 'AUTO',
      entryTiming: (VALID_ENTRY_TIMINGS as readonly string[]).includes(String(parsed.entryTiming))
        ? (parsed.entryTiming as EntryTimingMode)
        : 'INSTANT',
      timeframeSec,
      strategyStyle:
        parsed.strategyStyle === 'MOMENTUM' || parsed.strategyStyle === 'REVERSAL'
          ? parsed.strategyStyle
          : 'BALANCED',
      sensitivity:
        parsed.sensitivity === 'FAST' || parsed.sensitivity === 'STRICT'
          ? parsed.sensitivity
          : 'NORMAL',
      baseStakeUsd: Math.max(1, Number(parsed.baseStakeUsd) || 1),
      compensationEnabled: parsed.compensationEnabled !== false,
      compensationMultiplier: Math.min(3.5, Math.max(1, Number(parsed.compensationMultiplier) || 2)),
      maxCompensationSteps: Math.min(6, Math.max(1, Number(parsed.maxCompensationSteps) || 1)),
      soundEnabled: parsed.soundEnabled !== false,
      autoSet10sExpiry: parsed.autoSet10sExpiry !== false,
      instantCooldownMs: Math.max(800, Math.min(10000, Number(parsed.instantCooldownMs) || 1500)),
      profitLockMode,
      rapidOtcMode: parsed.rapidOtcMode !== false
    };
  } catch {
    return DEFAULT_CONFIG;
  }
}

interface TenSecondsOtcAdminSectionProps {
  variant?: 'light' | 'dark';
  isAdmin?: boolean;
  adminToken?: string;
}

export const TenSecondsOtcAdminSection: React.FC<TenSecondsOtcAdminSectionProps> = ({
  variant = 'light',
  isAdmin = false,
  adminToken = ''
}) => {
  const isDark = variant === 'dark';
  const [config, setConfig] = useState<TenSecondsAdminConfig>(() => loadSavedConfig());
  const [savedNotice, setSavedNotice] = useState(false);
  const [copiedScript, setCopiedScript] = useState(false);
  const [showCodePreview, setShowCodePreview] = useState(false);

  // Cloud + Server License & Kill-Switch State
  const [firebaseSignedIn, setFirebaseSignedIn] = useState<boolean>(() => isFirebaseAdminSignedIn());
  const [licenseStore, setLicenseStore] = useState<TenSecondsLicenseStorePayload>({
    globalEnabled: true,
    minBotVersion: TEN_SECONDS_DEFAULT_MIN_VERSION,
    updatedAt: '',
    licenses: [],
    deletedKeys: []
  });
  const [minVerDraft, setMinVerDraft] = useState<string>(TEN_SECONDS_DEFAULT_MIN_VERSION);
  const [loadingLicenses, setLoadingLicenses] = useState(false);
  const [savingLicenses, setSavingLicenses] = useState(false);
  const [licenseStatusMsg, setLicenseStatusMsg] = useState('');
  const [licenseErrorMsg, setLicenseErrorMsg] = useState('');

  // Create License Form
  const [newLabel, setNewLabel] = useState('');
  const [newDurationDays, setNewDurationDays] = useState<'7' | '30' | '90' | '365' | 'lifetime'>('30');
  const [newDeviceLock, setNewDeviceLock] = useState(true);
  const [copiedKeyId, setCopiedKeyId] = useState('');
  const [confirmDeleteId, setConfirmDeleteId] = useState('');
  const [selectedDownloadKey, setSelectedDownloadKey] = useState('');
  const [obfuscateOnExport, setObfuscateOnExport] = useState(true);
  const [exportingScript, setExportingScript] = useState(false);
  const [protectedScriptPreview, setProtectedScriptPreview] = useState('');
  const [onlineUsersCount, setOnlineUsersCount] = useState(0);
  const [armedUsersCount, setArmedUsersCount] = useState(0);
  const [trialRequests, setTrialRequests] = useState<TenSecondsTrialRequest[]>([]);
  const [adminNotifyChatId, setAdminNotifyChatId] = useState('');
  const [notifyBotUsername, setNotifyBotUsername] = useState('@Zadfx_bot');
  const [adminLinkUrl, setAdminLinkUrl] = useState('https://t.me/Zadfx_bot');
  const [savingNotifyChat, setSavingNotifyChat] = useState(false);
  const [resendingTrialId, setResendingTrialId] = useState('');
  const [notifyChatFeedback, setNotifyChatFeedback] = useState('');
  const [notifyChatIsError, setNotifyChatIsError] = useState(false);

  useEffect(() => {
    const unsub = subscribeFirebaseAdminAuth((user) => {
      setFirebaseSignedIn(Boolean(user));
    });
    return () => unsub();
  }, []);

  const buildAuthHeaders = useCallback((): Record<string, string> => {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (adminToken) {
      headers.Authorization = `Bearer ${adminToken}`;
    }
    return headers;
  }, [adminToken]);

  const syncToBothBackends = useCallback(
    async (nextStore: TenSecondsLicenseStorePayload, deletedKeys: string[] = []): Promise<boolean> => {
      setSavingLicenses(true);
      setLicenseErrorMsg('');
      let serverOk = false;
      let cloudOk = false;

      try {
        const res = await fetch('/api/ten-seconds-robot/licenses', {
          method: 'POST',
          cache: 'no-store',
          credentials: 'include',
          headers: buildAuthHeaders(),
          body: JSON.stringify({ store: nextStore, deletedKeys })
        });
        if (res.ok) {
          const data = await res.json().catch(() => null);
          if (data?.ok && data?.store) {
            setLicenseStore(data.store);
            setMinVerDraft(normalizeSemverString(data.store.minBotVersion, TEN_SECONDS_DEFAULT_MIN_VERSION));
            serverOk = true;
          }
        }
      } catch {
        // fallback to Firestore if server unreachable
      }

      if (isFirebaseAdminSignedIn()) {
        try {
          cloudOk = await saveCloudTenSecondsLicenses(nextStore);
          if (deletedKeys.length > 0) {
            for (const dk of deletedKeys) {
              await deleteTenSecondsLicenseDocFromFirestore(dk);
            }
          }
        } catch {
          cloudOk = false;
        }
      }

      setSavingLicenses(false);
      if (serverOk || cloudOk) {
        setLicenseStatusMsg(
          serverOk && cloudOk
            ? '✓ تم التحديث والمزامنة في الخادم والسحابة بنجاح'
            : serverOk
            ? '✓ تم الحفظ في الخادم'
            : '✓ تم الحفظ في السحابة (Firestore)'
        );
        setTimeout(() => setLicenseStatusMsg(''), 3500);
        return true;
      }

      setLicenseErrorMsg('تعذر حفظ الصلاحيات — تأكد من تسجيل الدخول بصلاحية المشرف');
      return false;
    },
    [buildAuthHeaders]
  );

  const loadAllLicenses = useCallback(async () => {
    if (!isAdmin) return;
    setLoadingLicenses(true);
    setLicenseErrorMsg('');

    let serverStore: TenSecondsLicenseStorePayload | null = null;
    let cloudStore: TenSecondsLicenseStorePayload | null = null;
    let serverAdminChatId = '';
    let serverBotUsername = '@Zadfx_bot';
    let serverTrials: TenSecondsTrialRequest[] = [];

    try {
      const res = await fetch('/api/ten-seconds-robot/licenses', {
        method: 'GET',
        cache: 'no-store',
        credentials: 'include',
        headers: buildAuthHeaders()
      });
      if (res.ok) {
        const data = await res.json().catch(() => null);
        if (data?.ok && data?.store) {
          serverStore = data.store;
          if (typeof data.onlineUsersCount === 'number') {
            setOnlineUsersCount(Math.max(0, Math.round(data.onlineUsersCount)));
          }
          if (typeof data.armedUsersCount === 'number') {
            setArmedUsersCount(Math.max(0, Math.round(data.armedUsersCount)));
          }
          if (Array.isArray(data.trialRequests)) {
            serverTrials = data.trialRequests;
          }
          if (typeof data.adminNotificationChatId === 'string') {
            serverAdminChatId = data.adminNotificationChatId.trim();
          }
          if (typeof data.botUsername === 'string' && data.botUsername) {
            serverBotUsername = data.botUsername;
            setNotifyBotUsername(data.botUsername);
          }
          if (typeof data.adminLinkUrl === 'string' && data.adminLinkUrl) {
            setAdminLinkUrl(data.adminLinkUrl);
          }
        }
      }
    } catch {
      // ignore
    }

    let cloudAdminChatId = '';
    let cloudTrials: TenSecondsTrialRequest[] = [];
    let cloudVisitorTrials: TenSecondsTrialRequest[] = [];
    if (isFirebaseAdminSignedIn()) {
      try {
        const [licCloud, adminCfgCloud, pendingRegs] = await Promise.all([
          loadCloudTenSecondsLicenses().catch(() => null),
          loadCloudTenSecondsAdminConfig().catch(() => ({ adminNotificationChatId: '', trialRequests: [] })),
          loadCloudVisitorRegistrations('PENDING').catch(() => [])
        ]);
        cloudStore = licCloud;
        cloudAdminChatId = String(adminCfgCloud?.adminNotificationChatId || '').trim();
        cloudTrials = Array.isArray(adminCfgCloud?.trialRequests) ? adminCfgCloud.trialRequests : [];
        cloudVisitorTrials = pendingRegs
          .filter((r) => r && r.requestType === 'ten_seconds_trial')
          .map((r) => ({
            id: r.id,
            name: r.name,
            country: r.country || 'غير محدد',
            brokerType: r.broker || 'غير محدد',
            telegramUsername: r.telegramUsername.startsWith('@')
              ? r.telegramUsername
              : `@${r.telegramUsername}`,
            telegramDelivered: false,
            createdAt: r.createdAtIso
          }));
      } catch {
        // ignore
      }
    }

    const isNumericChat = (v: string) => /^-?\d{5,20}$/.test(v.trim());
    const effectiveChatId = isNumericChat(serverAdminChatId)
      ? serverAdminChatId
      : isNumericChat(cloudAdminChatId)
      ? cloudAdminChatId
      : '';

    if (effectiveChatId) {
      setAdminNotifyChatId(effectiveChatId);
      if (!isNumericChat(serverAdminChatId) && isNumericChat(cloudAdminChatId)) {
        fetch('/api/ten-seconds-robot/admin-notify-chat', {
          method: 'POST',
          credentials: 'include',
          headers: buildAuthHeaders(),
          body: JSON.stringify({ chatId: cloudAdminChatId, silentRestore: true })
        }).catch(() => {});
      }
    }

    const mergedTrialMap = new Map<string, TenSecondsTrialRequest>();
    for (const r of [...cloudVisitorTrials, ...cloudTrials, ...serverTrials]) {
      if (!r || typeof r !== 'object' || !r.id) continue;
      const prev = mergedTrialMap.get(r.id);
      mergedTrialMap.set(r.id, {
        ...(prev || {}),
        ...r,
        telegramDelivered: Boolean(prev?.telegramDelivered || r.telegramDelivered)
      });
    }
    let mergedTrials = Array.from(mergedTrialMap.values())
      .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
      .slice(0, 80);

    if (cloudVisitorTrials.length > 0) {
      let syncedToExpress = false;
      try {
        const syncTrialRes = await fetch('/api/ten-seconds-robot/sync-cloud-trials', {
          method: 'POST',
          credentials: 'include',
          headers: buildAuthHeaders(),
          body: JSON.stringify({ trials: cloudVisitorTrials })
        });
        const syncCt = syncTrialRes.headers.get('content-type') || '';
        if (syncTrialRes.ok && syncCt.includes('application/json')) {
          const syncData = await syncTrialRes.json().catch(() => null);
          if (syncData?.ok && Array.isArray(syncData.trialRequests)) {
            syncedToExpress = true;
            for (const st of syncData.trialRequests) {
              if (st && st.id) mergedTrialMap.set(st.id, st);
            }
            mergedTrials = Array.from(mergedTrialMap.values())
              .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
              .slice(0, 80);
          }
        }
      } catch {}

      const savedAdminCfg = await saveCloudTenSecondsAdminConfig({
        adminNotificationChatId: effectiveChatId,
        botUsername: serverBotUsername,
        trialRequests: mergedTrials
      }).catch(() => false);

      if (savedAdminCfg || syncedToExpress) {
        await Promise.all(
          cloudVisitorTrials.map((tr) => markCloudVisitorRegistrationStatus(tr.id, 'SYNCED').catch(() => false))
        );
      }
    } else if (
      isFirebaseAdminSignedIn() &&
      ((isNumericChat(serverAdminChatId) && serverAdminChatId !== cloudAdminChatId) ||
        mergedTrials.length > cloudTrials.length)
    ) {
      saveCloudTenSecondsAdminConfig({
        adminNotificationChatId: effectiveChatId,
        botUsername: serverBotUsername,
        trialRequests: mergedTrials
      }).catch(() => false);
    }

    setTrialRequests(mergedTrials);

    let chosen: TenSecondsLicenseStorePayload | null = null;
    if (serverStore && cloudStore) {
      chosen = mergeTenSecondsLicenseStores(serverStore, cloudStore);
    } else {
      chosen = serverStore || cloudStore;
    }

    if (chosen) {
      setLicenseStore(chosen);
      setMinVerDraft(normalizeSemverString(chosen.minBotVersion, TEN_SECONDS_DEFAULT_MIN_VERSION));
      // Heal whichever store was behind or missing keys without overwriting newer edits
      const serverCount = serverStore?.licenses?.length || 0;
      const cloudCount = cloudStore?.licenses?.length || 0;
      const mergedCount = chosen.licenses.length;
      if (isFirebaseAdminSignedIn() && (!cloudStore || cloudCount !== mergedCount || chosen.updatedAt > (cloudStore.updatedAt || ''))) {
        saveCloudTenSecondsLicenses(chosen).catch(() => {});
      }
      if (!serverStore || serverCount !== mergedCount || chosen.updatedAt > (serverStore.updatedAt || '')) {
        fetch('/api/ten-seconds-robot/licenses', {
          method: 'POST',
          cache: 'no-store',
          credentials: 'include',
          headers: buildAuthHeaders(),
          body: JSON.stringify({ store: chosen })
        }).catch(() => {});
      }
    }

    setLoadingLicenses(false);
  }, [isAdmin, buildAuthHeaders]);

  useEffect(() => {
    loadAllLicenses();
  }, [loadAllLicenses, firebaseSignedIn]);

  useEffect(() => {
    if (!isAdmin) return;
    const timer = window.setInterval(async () => {
      try {
        const res = await fetch('/api/ten-seconds-robot/licenses', {
          method: 'GET',
          cache: 'no-store',
          credentials: 'include',
          headers: buildAuthHeaders()
        });
        if (!res.ok) return;
        const data = await res.json().catch(() => null);
        if (data?.ok) {
          if (typeof data.onlineUsersCount === 'number') {
            setOnlineUsersCount(Math.max(0, Math.round(data.onlineUsersCount)));
          }
          if (typeof data.armedUsersCount === 'number') {
            setArmedUsersCount(Math.max(0, Math.round(data.armedUsersCount)));
          }
        }
      } catch {
        // ignore transient poll errors
      }
    }, 25000);
    return () => window.clearInterval(timer);
  }, [isAdmin, buildAuthHeaders]);

  const handleSaveAdminNotifyChat = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = adminNotifyChatId.trim();
    if (!trimmed) {
      setNotifyChatIsError(true);
      setNotifyChatFeedback('أدخل رقم الـ Chat ID بالأرقام أو استخدم زر الربط التلقائي أدناه');
      return;
    }
    setSavingNotifyChat(true);
    setNotifyChatFeedback('');
    setNotifyChatIsError(false);
    try {
      const resp = await fetch('/api/ten-seconds-robot/admin-notify-chat', {
        method: 'POST',
        credentials: 'include',
        headers: buildAuthHeaders(),
        body: JSON.stringify({ chatId: trimmed })
      });
      const data = await resp.json().catch(() => null);
      if (data?.adminLinkUrl) {
        setAdminLinkUrl(data.adminLinkUrl);
      }
      if (resp.ok && data?.ok) {
        const savedId = String(data.adminNotificationChatId || trimmed).trim();
        const nextTrials = Array.isArray(data.trialRequests) ? data.trialRequests : trialRequests;
        setAdminNotifyChatId(savedId);
        if (Array.isArray(data.trialRequests)) {
          setTrialRequests(data.trialRequests);
        }
        if (isFirebaseAdminSignedIn()) {
          await saveCloudTenSecondsAdminConfig({
            adminNotificationChatId: savedId,
            botUsername: notifyBotUsername,
            trialRequests: nextTrials
          }).catch(() => false);
        }
        setNotifyChatIsError(false);
        setNotifyChatFeedback(
          data.testSent
            ? `✓ تم الربط والحفظ الدائم بنجاح (${savedId}) وأُرسلت رسالة تأكيد على تليجرام!`
            : `✓ تم الحفظ الدائم (${savedId})`
        );
      } else {
        setNotifyChatIsError(true);
        setNotifyChatFeedback(data?.error || 'تعذر الربط — استخدم زر فتح البوت للربط التلقائي');
      }
    } catch {
      setNotifyChatIsError(true);
      setNotifyChatFeedback('تعذر الاتصال بالخادم');
    } finally {
      setSavingNotifyChat(false);
    }
  };

  const handleAutoDetectAdminTelegram = async () => {
    setSavingNotifyChat(true);
    setNotifyChatFeedback('');
    setNotifyChatIsError(false);
    try {
      const resp = await fetch('/api/ten-seconds-robot/admin-notify-chat', {
        method: 'POST',
        credentials: 'include',
        headers: buildAuthHeaders(),
        body: JSON.stringify({ autoDetect: true })
      });
      const data = await resp.json().catch(() => null);
      if (data?.adminLinkUrl) {
        setAdminLinkUrl(data.adminLinkUrl);
      }
      if (resp.ok && data?.ok) {
        const savedId = String(data.adminNotificationChatId || '').trim();
        const nextTrials = Array.isArray(data.trialRequests) ? data.trialRequests : trialRequests;
        setAdminNotifyChatId(savedId);
        if (Array.isArray(data.trialRequests)) {
          setTrialRequests(data.trialRequests);
        }
        if (isFirebaseAdminSignedIn() && savedId) {
          await saveCloudTenSecondsAdminConfig({
            adminNotificationChatId: savedId,
            botUsername: notifyBotUsername,
            trialRequests: nextTrials
          }).catch(() => false);
        }
        setNotifyChatIsError(false);
        setNotifyChatFeedback(`✓ تم ربط حسابك وحفظه دائماً بنجاح! (رقم المحادثة: ${savedId})`);
      } else {
        setNotifyChatIsError(true);
        setNotifyChatFeedback(data?.error || 'اضغط زر فتح البوت واضغط Start في تليجرام أولاً ثم أعد الفحص.');
      }
    } catch {
      setNotifyChatIsError(true);
      setNotifyChatFeedback('تعذر الاتصال بالخادم');
    } finally {
      setSavingNotifyChat(false);
    }
  };

  const handleResendTrialToTelegram = async (trialId: string) => {
    setResendingTrialId(trialId);
    setNotifyChatFeedback('');
    setNotifyChatIsError(false);
    try {
      const resp = await fetch('/api/ten-seconds-robot/resend-trial', {
        method: 'POST',
        credentials: 'include',
        headers: buildAuthHeaders(),
        body: JSON.stringify({ id: trialId })
      });
      const data = await resp.json().catch(() => null);
      if (resp.ok && data?.ok) {
        if (Array.isArray(data.trialRequests)) {
          setTrialRequests(data.trialRequests);
          if (isFirebaseAdminSignedIn()) {
            saveCloudTenSecondsAdminConfig({
              adminNotificationChatId: adminNotifyChatId.trim(),
              botUsername: notifyBotUsername,
              trialRequests: data.trialRequests
            }).catch(() => false);
          }
        }
        setNotifyChatIsError(false);
        setNotifyChatFeedback('✓ تم إرسال الطلب إلى تليجرام المشرف بنجاح!');
      } else {
        setNotifyChatIsError(true);
        setNotifyChatFeedback(data?.error || 'تعذر الإرسال إلى تليجرام — تأكد من ربط حساب المشرف أولاً');
      }
    } catch {
      setNotifyChatIsError(true);
      setNotifyChatFeedback('تعذر الاتصال بالخادم');
    } finally {
      setResendingTrialId('');
    }
  };

  const handleToggleGlobalKillSwitch = async () => {
    const nextEnabled = !licenseStore.globalEnabled;
    const nextStore: TenSecondsLicenseStorePayload = {
      ...licenseStore,
      globalEnabled: nextEnabled,
      updatedAt: new Date().toISOString()
    };
    setLicenseStore(nextStore);
    await syncToBothBackends(nextStore);
  };

  const handleCreateLicense = async (e: React.FormEvent) => {
    e.preventDefault();
    const label = newLabel.trim() || `نسخة #${licenseStore.licenses.length + 1}`;
    const days = newDurationDays === 'lifetime' ? 3650 : Number(newDurationDays) || 30;
    const nowIso = new Date().toISOString();
    let newKey = generateTenSecondsLicenseKey();
    while (licenseStore.licenses.some((l) => l.key === newKey)) {
      newKey = generateTenSecondsLicenseKey();
    }

    const newItem: TenSecondsLicenseItem = {
      id: `lic10s_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      key: newKey,
      label: label.slice(0, 120),
      active: true,
      status: 'ACTIVE',
      expiryDate: addDaysIsoDate(days),
      deviceLockEnabled: newDeviceLock,
      boundDeviceId: '',
      boundDeviceSeenAt: '',
      notes: '',
      createdAt: nowIso,
      updatedAt: nowIso
    };

    const nextStore: TenSecondsLicenseStorePayload = {
      ...licenseStore,
      updatedAt: nowIso,
      licenses: [newItem, ...licenseStore.licenses]
    };
    setLicenseStore(nextStore);
    setNewLabel('');
    await syncToBothBackends(nextStore);
  };

  const handleToggleLicenseActive = async (item: TenSecondsLicenseItem) => {
    const nowIso = new Date().toISOString();
    const nextActive = !(item.active && item.status === 'ACTIVE');
    const nextStore: TenSecondsLicenseStorePayload = {
      ...licenseStore,
      updatedAt: nowIso,
      licenses: licenseStore.licenses.map((l) =>
        l.id === item.id
          ? {
              ...l,
              active: nextActive,
              status: nextActive ? 'ACTIVE' : 'BANNED',
              updatedAt: nowIso
            }
          : l
      )
    };
    setLicenseStore(nextStore);
    await syncToBothBackends(nextStore);
  };

  const handleExtendLicense30d = async (item: TenSecondsLicenseItem) => {
    const nowIso = new Date().toISOString();
    const baseMs = Math.max(Date.now(), new Date(`${item.expiryDate}T00:00:00Z`).getTime() || Date.now());
    const extendedDate = new Date(baseMs + 30 * 86400_000).toISOString().slice(0, 10);
    const nextStore: TenSecondsLicenseStorePayload = {
      ...licenseStore,
      updatedAt: nowIso,
      licenses: licenseStore.licenses.map((l) =>
        l.id === item.id
          ? {
              ...l,
              active: true,
              status: 'ACTIVE',
              expiryDate: extendedDate,
              updatedAt: nowIso
            }
          : l
      )
    };
    setLicenseStore(nextStore);
    await syncToBothBackends(nextStore);
  };

  const handleToggleDeviceLock = async (item: TenSecondsLicenseItem) => {
    const nowIso = new Date().toISOString();
    const nextStore: TenSecondsLicenseStorePayload = {
      ...licenseStore,
      updatedAt: nowIso,
      licenses: licenseStore.licenses.map((l) =>
        l.id === item.id
          ? {
              ...l,
              deviceLockEnabled: !l.deviceLockEnabled,
              updatedAt: nowIso
            }
          : l
      )
    };
    setLicenseStore(nextStore);
    await syncToBothBackends(nextStore);
  };

  const handleUnbindDevice = async (item: TenSecondsLicenseItem) => {
    const nowIso = new Date().toISOString();
    const nextStore: TenSecondsLicenseStorePayload = {
      ...licenseStore,
      updatedAt: nowIso,
      licenses: licenseStore.licenses.map((l) =>
        l.id === item.id
          ? {
              ...l,
              boundDeviceId: '',
              boundDeviceSeenAt: '',
              updatedAt: nowIso
            }
          : l
      )
    };
    setLicenseStore(nextStore);
    await syncToBothBackends(nextStore);
  };

  const handleDeleteLicense = async (item: TenSecondsLicenseItem) => {
    if (confirmDeleteId !== item.id) {
      setConfirmDeleteId(item.id);
      setTimeout(() => setConfirmDeleteId((cur) => (cur === item.id ? '' : cur)), 4000);
      return;
    }
    setConfirmDeleteId('');
    if (selectedDownloadKey === item.key) {
      setSelectedDownloadKey('');
    }
    const nowIso = new Date().toISOString();
    const cleanDelKey = cleanTenSecondsLicenseKey(item.key);
    const nextStore: TenSecondsLicenseStorePayload = {
      ...licenseStore,
      updatedAt: nowIso,
      licenses: licenseStore.licenses.filter((l) => l.id !== item.id),
      deletedKeys: [
        ...(Array.isArray(licenseStore.deletedKeys) ? licenseStore.deletedKeys : []).filter(
          (d) => cleanTenSecondsLicenseKey(d.key) !== cleanDelKey
        ),
        { key: cleanDelKey, deletedAt: nowIso }
      ].slice(-200)
    };
    setLicenseStore(nextStore);
    await syncToBothBackends(nextStore, [cleanDelKey]);
  };

  const handleSaveMinBotVersion = async (targetVer?: string) => {
    const cleanVer = normalizeSemverString(targetVer || minVerDraft, TEN_SECONDS_BOT_VERSION);
    const nowIso = new Date().toISOString();
    const nextStore: TenSecondsLicenseStorePayload = {
      ...licenseStore,
      minBotVersion: cleanVer,
      updatedAt: nowIso
    };
    setMinVerDraft(cleanVer);
    setLicenseStore(nextStore);
    await syncToBothBackends(nextStore);
  };

  const handleCopyKey = async (item: TenSecondsLicenseItem) => {
    try {
      await navigator.clipboard.writeText(item.key);
      setCopiedKeyId(item.id);
      setTimeout(() => setCopiedKeyId(''), 2500);
    } catch {
      // ignore clipboard errors
    }
  };

  const generatedScript = useMemo(() => {
    const origin = typeof window !== 'undefined' ? window.location.origin : '';
    const opts: TenSecondsConfigOptions = {
      botName: config.botName,
      tradeMode: config.tradeMode,
      entryTiming: config.entryTiming,
      timeframeSec: config.timeframeSec,
      strategyStyle: config.strategyStyle,
      sensitivity: config.sensitivity,
      baseStakeUsd: config.baseStakeUsd,
      compensationEnabled: config.compensationEnabled,
      compensationMultiplier: config.compensationMultiplier,
      maxCompensationSteps: config.maxCompensationSteps,
      soundEnabled: config.soundEnabled,
      autoSet10sExpiry: config.autoSet10sExpiry,
      instantCooldownMs: config.instantCooldownMs,
      profitLockMode: config.profitLockMode,
      rapidOtcMode: config.rapidOtcMode,
      licenseKey: cleanTenSecondsLicenseKey(selectedDownloadKey),
      serverOrigin: origin,
      fallbackOrigins: origin ? [origin] : []
    };
    return buildTenSecondsOtcRobotScript(opts);
  }, [config, selectedDownloadKey]);

  const compensationLadder = useMemo(() => {
    if (!config.compensationEnabled) return [config.baseStakeUsd];
    const steps: number[] = [];
    for (let i = 0; i <= config.maxCompensationSteps; i++) {
      steps.push(Math.round(config.baseStakeUsd * Math.pow(config.compensationMultiplier, i) * 100) / 100);
    }
    return steps;
  }, [config.baseStakeUsd, config.compensationEnabled, config.compensationMultiplier, config.maxCompensationSteps]);

  const handleSaveConfig = () => {
    try {
      localStorage.setItem(CONFIG_STORAGE_KEY, JSON.stringify(config));
    } catch {
      // ignore storage errors
    }
    setSavedNotice(true);
    setTimeout(() => setSavedNotice(false), 3000);
  };

  const handleResetDefaults = () => {
    setConfig(DEFAULT_CONFIG);
    try {
      localStorage.setItem(CONFIG_STORAGE_KEY, JSON.stringify(DEFAULT_CONFIG));
    } catch {
      // ignore storage errors
    }
    setSavedNotice(true);
    setTimeout(() => setSavedNotice(false), 3000);
  };

  const resolveExportScript = async (forceObfuscate: boolean): Promise<string> => {
    if (!forceObfuscate) {
      return generatedScript;
    }
    const origin = typeof window !== 'undefined' ? window.location.origin : '';
    const opts: TenSecondsConfigOptions = {
      botName: config.botName,
      tradeMode: config.tradeMode,
      entryTiming: config.entryTiming,
      timeframeSec: config.timeframeSec,
      strategyStyle: config.strategyStyle,
      sensitivity: config.sensitivity,
      baseStakeUsd: config.baseStakeUsd,
      compensationEnabled: config.compensationEnabled,
      compensationMultiplier: config.compensationMultiplier,
      maxCompensationSteps: config.maxCompensationSteps,
      soundEnabled: config.soundEnabled,
      autoSet10sExpiry: config.autoSet10sExpiry,
      instantCooldownMs: config.instantCooldownMs,
      profitLockMode: config.profitLockMode,
      rapidOtcMode: config.rapidOtcMode,
      licenseKey: cleanTenSecondsLicenseKey(selectedDownloadKey),
      serverOrigin: origin,
      fallbackOrigins: origin ? [origin] : []
    };
    try {
      const res = await fetch('/api/ten-seconds-robot/build-protected-script', {
        method: 'POST',
        credentials: 'include',
        headers: buildAuthHeaders(),
        body: JSON.stringify({ config: opts, obfuscate: true })
      });
      if (res.ok) {
        const data = await res.json().catch(() => null);
        if (data?.ok && typeof data?.script === 'string' && data.script.length > 500) {
          return data.script;
        }
      }
    } catch {
      // Fall back to locally built entangled script if backend unreachable
    }
    return generatedScript;
  };

  const handleDownloadScript = async () => {
    handleSaveConfig();
    setExportingScript(true);
    try {
      const finalScript = await resolveExportScript(obfuscateOnExport);
      const blob = new Blob([finalScript], { type: 'text/javascript;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = '10-seconds-otc-bot.user.js';
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    } finally {
      setExportingScript(false);
    }
  };

  const handleCopyScript = async () => {
    handleSaveConfig();
    setExportingScript(true);
    try {
      const finalScript = await resolveExportScript(obfuscateOnExport);
      try {
        await navigator.clipboard.writeText(finalScript);
        setCopiedScript(true);
        setTimeout(() => setCopiedScript(false), 3000);
      } catch {
        setProtectedScriptPreview(finalScript);
        setShowCodePreview(true);
      }
    } finally {
      setExportingScript(false);
    }
  };

  const handleTogglePreview = async () => {
    if (showCodePreview) {
      setShowCodePreview(false);
      return;
    }
    setExportingScript(true);
    try {
      const finalScript = await resolveExportScript(obfuscateOnExport);
      setProtectedScriptPreview(finalScript);
      setShowCodePreview(true);
    } finally {
      setExportingScript(false);
    }
  };

  const surfaceCls = isDark
    ? 'bg-slate-900/90 border border-slate-800 text-slate-100'
    : 'bg-white border border-slate-200 text-slate-900';
  const subSurfaceCls = isDark
    ? 'bg-[#0B0F17] border border-slate-800 text-slate-200'
    : 'bg-slate-50 border border-slate-200/80 text-slate-800';
  const labelCls = isDark ? 'text-slate-300' : 'text-slate-700';
  const mutedCls = isDark ? 'text-slate-400' : 'text-slate-500';
  const inputCls = isDark
    ? 'bg-slate-950 border border-slate-700 text-white focus:border-amber-400'
    : 'bg-white border border-slate-300 text-slate-900 focus:border-amber-600';

  if (!isAdmin) return null;

  const activeKeysCount = licenseStore.licenses.filter(
    (l) => l.active && l.status === 'ACTIVE' && !isExpiredIso(l.expiryDate)
  ).length;

  return (
    <div className="space-y-6" dir="rtl">
      {/* Header Bar */}
      <div className={`rounded-xl p-5 ${surfaceCls}`}>
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div className="space-y-1.5">
            <div className={`text-xs font-medium ${mutedCls}`}>
              حصري للمشرف فقط · محمي بنظام صلاحيات سحابي وتراخيص ومفتاح إيقاف عن بُعد
            </div>
            <h2 className="text-xl sm:text-2xl font-bold tracking-tight flex items-center gap-2.5 flex-wrap">
              <Zap className="w-5 h-5 text-amber-500 shrink-0" />
              <span>10 ثواني — روبوت ابوسليم ({config.botName})</span>
              <span
                className="px-2 py-0.5 rounded-md text-xs font-mono font-bold bg-amber-500/15 border border-amber-500/40 text-amber-500"
                dir="ltr"
              >
                v{TEN_SECONDS_BOT_VERSION}
              </span>
            </h2>
            <p className={`text-xs sm:text-sm max-w-3xl leading-relaxed ${mutedCls}`}>
              يقرأ السعر وحركة الشارت مباشرة من الزوج المفتوح على منصة كيوتكس لحظة بلحظة (سواء OTC أو السوق العالمي)، ويعمل عبر نظام تفعيل مركزي يمنع التشغيل أو التوزيع أو إعادة البيع بدون مفتاح ساري صادر من لوحة المشرف.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5 shrink-0">
            <button
              type="button"
              onClick={handleSaveConfig}
              className={`px-4 py-2 rounded-lg text-xs font-bold transition-colors cursor-pointer whitespace-nowrap ${
                savedNotice
                  ? 'bg-emerald-600 text-white'
                  : isDark
                  ? 'bg-slate-800 hover:bg-slate-700 text-slate-100 border border-slate-700'
                  : 'bg-slate-100 hover:bg-slate-200 text-slate-800 border border-slate-300'
              }`}
            >
              {savedNotice ? 'تم الحفظ بنجاح ✓' : 'حفظ الإعدادات'}
            </button>
            <button
              type="button"
              disabled={exportingScript}
              onClick={handleDownloadScript}
              className="flex items-center gap-2 px-4 py-2 rounded-lg text-xs font-bold bg-amber-500 hover:bg-amber-400 disabled:opacity-60 text-slate-950 transition-colors cursor-pointer whitespace-nowrap"
            >
              <Download className="w-4 h-4" />
              <span>{exportingScript ? 'جاري التشفير والتجهيز...' : `تنزيل روبوت ابوسليم v${TEN_SECONDS_BOT_VERSION}`}</span>
            </button>
          </div>
        </div>

        {/* Summary Strip */}
        <div className={`mt-4 pt-4 border-t ${isDark ? 'border-slate-800' : 'border-slate-200'} grid grid-cols-2 md:grid-cols-5 gap-4 text-xs`}>
          <div>
            <div className={mutedCls}>اسم الروبوت والإصدار</div>
            <div className="font-bold font-mono tabular-nums mt-0.5" dir="ltr">
              {config.botName} · v{TEN_SECONDS_BOT_VERSION}
            </div>
          </div>
          <div>
            <div className={mutedCls}>المتصلين الآن بالروبوت</div>
            <div className="font-bold font-mono tabular-nums mt-0.5 text-emerald-500 flex items-center gap-1.5">
              <span>🟢 {onlineUsersCount} متصل</span>
              {armedUsersCount > 0 && (
                <span className="text-[11px] text-amber-500">({armedUsersCount} نشط)</span>
              )}
            </div>
          </div>
          <div>
            <div className={mutedCls}>حالة التشغيل العامة عن بُعد</div>
            <div className={`font-bold mt-0.5 ${licenseStore.globalEnabled ? 'text-emerald-500' : 'text-rose-500'}`}>
              {licenseStore.globalEnabled ? `🟢 مفعّل (${activeKeysCount} مفتاح ساري)` : '🔴 موقوف على جميع النسخ'}
            </div>
          </div>
          <div>
            <div className={mutedCls}>فريم الصفقة المختار</div>
            <div className="font-bold font-mono tabular-nums mt-0.5">{formatTimeframeFull(config.timeframeSec)} (OTC + العالمي)</div>
          </div>
          <div>
            <div className={mutedCls}>تسلسل التعويض</div>
            <div className="font-bold font-mono tabular-nums mt-0.5" dir="ltr">
              {compensationLadder.map((v) => `$${v}`).join(' → ')}
            </div>
          </div>
        </div>
      </div>

      {/* REMOTE LICENSE GATE & GLOBAL KILL-SWITCH MANAGER */}
      <div className={`rounded-xl p-5 space-y-5 ${surfaceCls}`}>
        <div className={`flex flex-col md:flex-row md:items-center justify-between gap-4 pb-4 border-b ${isDark ? 'border-slate-800' : 'border-slate-200'}`}>
          <div className="space-y-1">
            <div className="flex items-center gap-2 font-bold text-sm sm:text-base">
              <ShieldCheck className="w-5 h-5 text-emerald-500 shrink-0" />
              <span>إدارة صلاحيات التشغيل والتحكم عن بُعد (منع النسخ وإعادة البيع)</span>
            </div>
            <p className={`text-xs leading-relaxed ${mutedCls}`}>
              لا يعمل ملف الروبوت عند أي شخص إلا بمفتاح تفعيل صالح يتصل بالخادم والسحابة باستمرار. يمكنك إيقاف الروبوت بالكامل بضغطة واحدة، أو إصدار مفاتيح بمدة محددة ومربوطة بجهاز واحد فقط.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={loadAllLicenses}
              disabled={loadingLicenses}
              className={`px-3 py-2 rounded-lg text-xs font-bold transition-colors cursor-pointer flex items-center gap-1.5 ${
                isDark
                  ? 'bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700'
                  : 'bg-slate-100 hover:bg-slate-200 text-slate-800 border border-slate-300'
              }`}
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loadingLicenses ? 'animate-spin' : ''}`} />
              <span>تحديث</span>
            </button>

            <button
              type="button"
              disabled={savingLicenses}
              onClick={handleToggleGlobalKillSwitch}
              className={`px-4 py-2 rounded-lg text-xs font-bold transition-colors cursor-pointer flex items-center gap-2 whitespace-nowrap ${
                licenseStore.globalEnabled
                  ? 'bg-rose-600 hover:bg-rose-500 text-white'
                  : 'bg-emerald-600 hover:bg-emerald-500 text-white'
              }`}
            >
              <Power className="w-4 h-4" />
              <span>
                {licenseStore.globalEnabled
                  ? 'إيقاف جميع النسخ الآن (Kill-Switch)'
                  : 'إعادة تشغيل جميع النسخ الآن'}
              </span>
            </button>
          </div>
        </div>

        {/* Global Kill-Switch Status Banner + Feedback */}
        <div
          className={`p-3.5 rounded-lg border flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs ${
            licenseStore.globalEnabled
              ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-500'
              : 'border-rose-500/50 bg-rose-500/15 text-rose-500'
          }`}
        >
          <div className="flex items-center gap-2 font-bold">
            {licenseStore.globalEnabled ? (
              <ShieldCheck className="w-4 h-4 shrink-0" />
            ) : (
              <ShieldAlert className="w-4 h-4 shrink-0" />
            )}
            <span>
              {licenseStore.globalEnabled
                ? 'البوابة السحابية مفتوحة: النسخ التي تملك مفتاحاً مفعّلاً وسارياً تعمل بشكل طبيعي.'
                : 'تم تفعيل الإيقاف الشامل: جميع نسخ روبوت 10 ثواني موقوفة الآن ولا يمكنها فتح أي صفقة حتى تعيد التفعيل.'}
            </span>
          </div>
          {(licenseStatusMsg || licenseErrorMsg) && (
            <span className={`font-bold ${licenseErrorMsg ? 'text-rose-400' : 'text-emerald-400'}`}>
              {licenseErrorMsg || licenseStatusMsg}
            </span>
          )}
        </div>

        {/* Minimum Allowed Version Gate (Blocks Outdated Copies with Blue Lock Screen) */}
        <div className={`p-3.5 rounded-lg flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs ${subSurfaceCls}`}>
          <div className="space-y-0.5">
            <div className="font-bold flex items-center gap-1.5">
              <Shield className="w-4 h-4 text-sky-500 shrink-0" />
              <span>بوابة الإصدار الأحدث (منع تشغيل النسخ القديمة)</span>
            </div>
            <p className={`text-[11px] ${mutedCls}`}>
              أي نسخة أقدم من هذا الإصدار ستُقفل فوراً بشاشة زرقاء تطلب مراجعة المشرف.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <span className={`text-[11px] font-bold ${mutedCls}`}>الحد الأدنى:</span>
            <input
              type="text"
              value={minVerDraft}
              onChange={(e) => setMinVerDraft(e.target.value)}
              dir="ltr"
              placeholder={TEN_SECONDS_BOT_VERSION}
              className={`w-24 px-2.5 py-1.5 rounded-lg font-mono text-xs font-bold text-center outline-none ${inputCls}`}
            />
            <button
              type="button"
              disabled={savingLicenses}
              onClick={() => handleSaveMinBotVersion()}
              className="px-3 py-1.5 rounded-lg bg-sky-600 hover:bg-sky-500 disabled:opacity-60 text-white font-bold cursor-pointer whitespace-nowrap"
            >
              تطبيق الإصدار
            </button>
            <button
              type="button"
              disabled={savingLicenses}
              onClick={() => handleSaveMinBotVersion(TEN_SECONDS_BOT_VERSION)}
              className={`px-2.5 py-1.5 rounded-lg border font-bold cursor-pointer whitespace-nowrap ${
                isDark
                  ? 'border-amber-500/40 bg-amber-500/10 text-amber-400 hover:bg-amber-500/20'
                  : 'border-amber-300 bg-amber-50 text-amber-700 hover:bg-amber-100'
              }`}
            >
              فرض v{TEN_SECONDS_BOT_VERSION}
            </button>
          </div>
        </div>

        {/* Create New License Key Form */}
        <form onSubmit={handleCreateLicense} className={`p-4 rounded-lg space-y-3 ${subSurfaceCls}`}>
          <div className="font-bold text-xs flex items-center gap-1.5">
            <KeyRound className="w-4 h-4 text-amber-500" />
            <span>إصدار مفتاح تشغيل جديد</span>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-12 gap-3 items-end text-xs">
            <div className="sm:col-span-5 space-y-1">
              <label className={`block font-bold ${labelCls}`}>اسم المشترك أو النسخة</label>
              <input
                type="text"
                value={newLabel}
                onChange={(e) => setNewLabel(e.target.value)}
                placeholder="مثال: نسختي الشخصية أو اسم العميل"
                className={`w-full px-3 py-2 rounded-lg text-xs outline-none ${inputCls}`}
              />
            </div>

            <div className="sm:col-span-3 space-y-1">
              <label className={`block font-bold ${labelCls}`}>مدة الصلاحية</label>
              <select
                value={newDurationDays}
                onChange={(e) => setNewDurationDays(e.target.value as typeof newDurationDays)}
                className={`w-full px-3 py-2 rounded-lg text-xs font-bold outline-none ${inputCls}`}
              >
                <option value="7">7 أيام (تجريبي)</option>
                <option value="30">30 يوم (شهري)</option>
                <option value="90">90 يوم (3 أشهر)</option>
                <option value="365">365 يوم (سنوي)</option>
                <option value="lifetime">مفتوح (10 سنوات)</option>
              </select>
            </div>

            <div className="sm:col-span-2 flex items-center py-2">
              <label className="flex items-center gap-1.5 cursor-pointer font-bold">
                <input
                  type="checkbox"
                  checked={newDeviceLock}
                  onChange={(e) => setNewDeviceLock(e.target.checked)}
                  className="accent-amber-500 rounded"
                />
                <span className={labelCls}>قفل بجهاز واحد</span>
              </label>
            </div>

            <div className="sm:col-span-2">
              <button
                type="submit"
                disabled={savingLicenses}
                className="w-full py-2 px-3 rounded-lg bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold text-xs cursor-pointer flex items-center justify-center gap-1.5"
              >
                <Plus className="w-4 h-4" />
                <span>إنشاء مفتاح</span>
              </button>
            </div>
          </div>
        </form>

        {/* Licenses Table / List */}
        <div className="space-y-2">
          <div className="flex items-center justify-between text-xs">
            <span className={`font-bold ${labelCls}`}>
              قائمة المفاتيح الصادرة ({licenseStore.licenses.length})
            </span>
            <span className={mutedCls}>
              يتم حفظ النسخ في الخادم {firebaseSignedIn ? '+ سحابة Firebase' : '(اربط جوجل للمزامنة السحابية الاحتياطية)'}
            </span>
          </div>

          {licenseStore.licenses.length === 0 ? (
            <div className={`p-5 rounded-lg text-center text-xs ${subSurfaceCls} ${mutedCls}`}>
              لا توجد مفاتيح تفعيل مُصدرة بعد — أنشئ مفتاحك الأول من النموذج أعلاه لتفعيل نسختك وحمايتها.
            </div>
          ) : (
            <div className="space-y-2">
              {licenseStore.licenses.map((item) => {
                const expired = isExpiredIso(item.expiryDate);
                const daysLeft = getDaysRemaining(item.expiryDate);
                const isActive = item.active && item.status === 'ACTIVE' && !expired;

                return (
                  <div
                    key={item.id}
                    className={`p-3.5 rounded-lg border flex flex-col lg:flex-row lg:items-center justify-between gap-3 text-xs ${
                      isDark ? 'bg-slate-950/70 border-slate-800' : 'bg-slate-50 border-slate-200'
                    }`}
                  >
                    <div className="space-y-1.5 min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-bold text-sm">{item.label}</span>
                        <span
                          className={`px-2 py-0.5 rounded font-bold text-[11px] ${
                            isActive
                              ? 'bg-emerald-500/15 text-emerald-500 border border-emerald-500/40'
                              : expired
                              ? 'bg-amber-500/15 text-amber-500 border border-amber-500/40'
                              : 'bg-rose-500/15 text-rose-500 border border-rose-500/40'
                          }`}
                        >
                          {isActive ? 'نشط ✓' : expired ? 'منتهي الصلاحية' : 'موقوف ⛔'}
                        </span>
                        <span
                          className={`px-2 py-0.5 rounded text-[11px] font-bold flex items-center gap-1 ${
                            item.deviceLockEnabled
                              ? isDark
                                ? 'bg-sky-500/15 text-sky-400 border border-sky-500/30'
                                : 'bg-sky-100 text-sky-800 border border-sky-200'
                              : isDark
                              ? 'bg-slate-800 text-slate-400'
                              : 'bg-slate-200 text-slate-600'
                          }`}
                        >
                          <Smartphone className="w-3 h-3" />
                          {!item.deviceLockEnabled
                            ? 'متعدد الأجهزة'
                            : item.boundDeviceId
                            ? `مربوط بجهاز (${item.boundDeviceId.slice(0, 12)}…)`
                            : 'بانتظار أول جهاز'}
                        </span>
                      </div>

                      <div className="flex flex-wrap items-center gap-3">
                        <code
                          dir="ltr"
                          className={`px-2.5 py-1 rounded font-mono font-bold text-xs tracking-wider ${
                            isDark ? 'bg-slate-900 text-amber-400 border border-slate-700' : 'bg-white text-amber-700 border border-slate-300'
                          }`}
                        >
                          {item.key}
                        </code>
                        <button
                          type="button"
                          onClick={() => handleCopyKey(item)}
                          className={`px-2 py-1 rounded text-[11px] font-bold cursor-pointer flex items-center gap-1 ${
                            copiedKeyId === item.id
                              ? 'bg-emerald-600 text-white'
                              : isDark
                              ? 'bg-slate-800 hover:bg-slate-700 text-slate-200'
                              : 'bg-white hover:bg-slate-100 text-slate-700 border border-slate-300'
                          }`}
                        >
                          {copiedKeyId === item.id ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                          <span>{copiedKeyId === item.id ? 'تم النسخ' : 'نسخ المفتاح'}</span>
                        </button>
                        <span className={mutedCls} dir="ltr">
                          ينتهي: {item.expiryDate} ({daysLeft} يوم)
                        </span>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        onClick={() => handleToggleLicenseActive(item)}
                        className={`px-2.5 py-1.5 rounded-lg font-bold text-[11px] cursor-pointer flex items-center gap-1 ${
                          item.active && item.status === 'ACTIVE'
                            ? 'bg-rose-600/15 hover:bg-rose-600/25 text-rose-500 border border-rose-500/40'
                            : 'bg-emerald-600/15 hover:bg-emerald-600/25 text-emerald-500 border border-emerald-500/40'
                        }`}
                      >
                        {item.active && item.status === 'ACTIVE' ? (
                          <>
                            <Pause className="w-3 h-3" />
                            <span>إيقاف المفتاح</span>
                          </>
                        ) : (
                          <>
                            <Play className="w-3 h-3" />
                            <span>تفعيل المفتاح</span>
                          </>
                        )}
                      </button>

                      <button
                        type="button"
                        onClick={() => handleExtendLicense30d(item)}
                        className={`px-2.5 py-1.5 rounded-lg font-bold text-[11px] cursor-pointer ${
                          isDark
                            ? 'bg-slate-800 hover:bg-slate-700 text-sky-400 border border-slate-700'
                            : 'bg-white hover:bg-slate-100 text-sky-700 border border-slate-300'
                        }`}
                      >
                        +30 يوم
                      </button>

                      <button
                        type="button"
                        onClick={() => handleToggleDeviceLock(item)}
                        title={item.deviceLockEnabled ? 'تحويل لمتعدد الأجهزة' : 'تفعيل القفل بجهاز واحد'}
                        className={`px-2.5 py-1.5 rounded-lg font-bold text-[11px] cursor-pointer flex items-center gap-1 ${
                          isDark
                            ? 'bg-slate-800 hover:bg-slate-700 text-slate-300 border border-slate-700'
                            : 'bg-white hover:bg-slate-100 text-slate-700 border border-slate-300'
                        }`}
                      >
                        {item.deviceLockEnabled ? <Lock className="w-3 h-3" /> : <Unlock className="w-3 h-3" />}
                        <span>{item.deviceLockEnabled ? 'جهاز واحد' : 'حر'}</span>
                      </button>

                      {item.boundDeviceId && (
                        <button
                          type="button"
                          onClick={() => handleUnbindDevice(item)}
                          className="px-2.5 py-1.5 rounded-lg font-bold text-[11px] cursor-pointer bg-amber-500/15 hover:bg-amber-500/25 text-amber-500 border border-amber-500/40"
                        >
                          فك ربط الجهاز
                        </button>
                      )}

                      <button
                        type="button"
                        onClick={() => handleDeleteLicense(item)}
                        className={`px-2.5 py-1.5 rounded-lg font-bold text-[11px] cursor-pointer flex items-center gap-1 ${
                          confirmDeleteId === item.id
                            ? 'bg-rose-600 text-white'
                            : isDark
                            ? 'bg-slate-800 hover:bg-rose-900/50 text-rose-400 border border-slate-700'
                            : 'bg-white hover:bg-rose-50 text-rose-600 border border-slate-300'
                        }`}
                      >
                        <Trash2 className="w-3 h-3" />
                        <span>{confirmDeleteId === item.id ? 'تأكيد الحذف؟' : 'حذف'}</span>
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {/* VISITOR TRIAL REQUESTS & ADMIN TELEGRAM LINK CARD */}
      <div className={`rounded-xl p-5 space-y-4 ${surfaceCls}`}>
        <div className={`flex flex-col gap-4 pb-4 border-b ${isDark ? 'border-slate-800' : 'border-slate-200'}`}>
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div className="space-y-1">
              <div className="flex items-center gap-2 font-bold text-sm">
                <Send className="w-4 h-4 text-sky-500" />
                <span>طلبات الزوار لتجربة روبوت العشر ثواني ({trialRequests.length})</span>
              </div>
              <p className={`text-xs ${mutedCls}`}>
                تليجرام لا يسمح للبوت بمراسلة المعرّف (@username) مباشرة بالأحرف؛ يجب الربط بضغطة واحدة عبر البوت أو إدخال رقم المحادثة (Chat ID).
              </p>
            </div>
            <span
              className={`px-3 py-1 rounded-lg text-xs font-bold border self-start ${
                /^-?\d{5,20}$/.test(adminNotifyChatId.trim())
                  ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-500'
                  : 'bg-amber-500/15 border-amber-500/40 text-amber-500'
              }`}
            >
              {/^-?\d{5,20}$/.test(adminNotifyChatId.trim())
                ? `🟢 مربوط (Chat ID: ${adminNotifyChatId.trim()})`
                : '🟡 بانتظار الربط بالبوت'}
            </span>
          </div>

          <div className={`p-3.5 rounded-xl flex flex-col lg:flex-row lg:items-center justify-between gap-3 text-xs ${subSurfaceCls}`}>
            <div className="flex flex-wrap items-center gap-2">
              <a
                href={adminLinkUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="px-3.5 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white font-bold flex items-center gap-1.5 whitespace-nowrap"
              >
                <Send className="w-3.5 h-3.5" />
                <span>1️⃣ افتح {notifyBotUsername} واضغط ابدأ (Start)</span>
              </a>

              <button
                type="button"
                disabled={savingNotifyChat}
                onClick={handleAutoDetectAdminTelegram}
                className="px-3.5 py-2 rounded-lg bg-sky-600 hover:bg-sky-500 disabled:opacity-60 text-white font-bold cursor-pointer whitespace-nowrap"
              >
                {savingNotifyChat ? 'جاري الفحص...' : '2️⃣ تأكيد الربط التلقائي'}
              </button>
            </div>

            <form onSubmit={handleSaveAdminNotifyChat} className="flex flex-wrap items-center gap-2">
              <input
                type="text"
                value={adminNotifyChatId}
                onChange={(e) => setAdminNotifyChatId(e.target.value)}
                placeholder="أو ضع رقم Chat ID (مثل 589124011)"
                dir="ltr"
                className={`w-56 px-2.5 py-1.5 rounded-lg font-mono text-xs outline-none ${inputCls}`}
              />
              <button
                type="submit"
                disabled={savingNotifyChat}
                className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-white font-bold cursor-pointer whitespace-nowrap"
              >
                حفظ واختبار
              </button>
            </form>
          </div>
        </div>

        {notifyChatFeedback && (
          <div
            className={`p-3 rounded-lg text-xs font-bold border ${
              notifyChatIsError
                ? 'bg-rose-500/10 border-rose-500/40 text-rose-400'
                : 'bg-emerald-500/10 border-emerald-500/40 text-emerald-400'
            }`}
          >
            {notifyChatFeedback}
          </div>
        )}

        {trialRequests.length === 0 ? (
          <div className={`p-4 rounded-lg text-center text-xs ${subSurfaceCls} ${mutedCls}`}>
            لا توجد طلبات من الزوار بعد — أي طلب جديد من صفحة «روبوت العشر ثواني» سيظهر هنا ويصلك عبر التليجرام.
          </div>
        ) : (
          <div className="space-y-2 max-h-64 overflow-y-auto">
            {trialRequests.map((reqItem) => {
              const tgClean = reqItem.telegramUsername.replace(/^@+/, '');
              return (
                <div
                  key={reqItem.id}
                  className={`p-3 rounded-lg border flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs ${
                    isDark ? 'bg-slate-950/70 border-slate-800' : 'bg-slate-50 border-slate-200'
                  }`}
                >
                  <div className="space-y-0.5">
                    <div className="flex flex-wrap items-center gap-2 font-bold">
                      <span className="text-sm">{reqItem.name}</span>
                      <span className={mutedCls}>· {reqItem.country}</span>
                      <span className="px-2 py-0.5 rounded bg-amber-500/15 text-amber-500 border border-amber-500/30 text-[11px]">
                        {reqItem.brokerType}
                      </span>
                      <span className={reqItem.telegramDelivered ? 'text-emerald-500 text-[11px]' : 'text-amber-500 text-[11px]'}>
                        {reqItem.telegramDelivered ? '✓ وصل تليجرام' : 'محفوظ باللوحة'}
                      </span>
                    </div>
                    <div className={`text-[11px] font-mono ${mutedCls}`} dir="ltr">
                      {reqItem.telegramUsername} · {new Date(reqItem.createdAt).toLocaleString('ar-EG')}
                    </div>
                  </div>

                  <div className="flex items-center gap-2 shrink-0 flex-wrap">
                    {!reqItem.telegramDelivered && (
                      <button
                        type="button"
                        disabled={resendingTrialId === reqItem.id}
                        onClick={() => handleResendTrialToTelegram(reqItem.id)}
                        className="px-2.5 py-1.5 rounded-lg bg-emerald-600/20 hover:bg-emerald-600/30 disabled:opacity-60 text-emerald-400 border border-emerald-500/40 font-bold text-[11px] flex items-center gap-1 cursor-pointer"
                      >
                        <Send className="w-3 h-3" />
                        <span>{resendingTrialId === reqItem.id ? 'جاري الإرسال...' : 'إرسال للتليجرام'}</span>
                      </button>
                    )}
                    {tgClean && (
                      <a
                        href={`https://t.me/${tgClean}`}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="px-2.5 py-1.5 rounded-lg bg-sky-600/20 hover:bg-sky-600/30 text-sky-400 border border-sky-500/30 font-bold text-[11px] flex items-center gap-1"
                      >
                        <Send className="w-3 h-3" />
                        <span>مراسلة</span>
                      </a>
                    )}
                    <button
                      type="button"
                      onClick={() => {
                        setNewLabel(`${reqItem.name} (${reqItem.telegramUsername})`);
                        setNewDurationDays('30');
                      }}
                      className="px-2.5 py-1.5 rounded-lg bg-amber-500/20 hover:bg-amber-500/30 text-amber-400 border border-amber-500/30 font-bold text-[11px] cursor-pointer"
                    >
                      تجهيز مفتاح 30 يوم
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Main 2-Column Workspace */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Right Column: Strategy & Compensation Configuration */}
        <div className={`lg:col-span-7 rounded-xl p-5 space-y-5 ${surfaceCls}`}>
          <div className={`flex items-center justify-between pb-3 border-b ${isDark ? 'border-slate-800' : 'border-slate-200'}`}>
            <div className="flex items-center gap-2 font-bold text-sm">
              <Sliders className="w-4 h-4 text-amber-500" />
              <span>إعدادات استراتيجية 10 ثواني والتداول الآلي</span>
            </div>
            <button
              type="button"
              onClick={handleResetDefaults}
              className={`flex items-center gap-1.5 text-xs font-medium hover:underline cursor-pointer ${mutedCls}`}
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>استعادة الافتراضي</span>
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-xs">
            {/* Bot Name */}
            <div className="space-y-1.5">
              <label className={`block font-bold ${labelCls}`}>اسم الروبوت</label>
              <input
                type="text"
                value={config.botName}
                onChange={(e) => setConfig((prev) => ({ ...prev, botName: e.target.value }))}
                className={`w-full px-3 py-2 rounded-lg font-mono text-xs outline-none ${inputCls}`}
                dir="ltr"
              />
            </div>

            {/* Entry Timing */}
            <div className="space-y-1.5">
              <label className={`block font-bold ${labelCls}`}>توقيت الدخول في الصفقة</label>
              <div className={`grid grid-cols-2 gap-1 p-1 rounded-lg ${subSurfaceCls}`}>
                <button
                  type="button"
                  onClick={() => setConfig((prev) => ({ ...prev, entryTiming: 'INSTANT' }))}
                  className={`py-1.5 px-1.5 rounded-md font-bold transition-colors cursor-pointer text-[11px] ${
                    config.entryTiming === 'INSTANT'
                      ? 'bg-emerald-600 text-white'
                      : `${mutedCls} hover:text-current`
                  }`}
                >
                  دخول فوري ⚡
                </button>
                <button
                  type="button"
                  onClick={() => setConfig((prev) => ({ ...prev, entryTiming: 'ON_30S_MARK' }))}
                  className={`py-1.5 px-1.5 rounded-md font-bold transition-colors cursor-pointer text-[11px] ${
                    config.entryTiming === 'ON_30S_MARK'
                      ? 'bg-sky-600 text-white'
                      : `${mutedCls} hover:text-current`
                  }`}
                >
                  أول/نهاية 30ث (:00/:30)
                </button>
                <button
                  type="button"
                  onClick={() => setConfig((prev) => ({ ...prev, entryTiming: 'ON_MINUTE_00' }))}
                  className={`py-1.5 px-1.5 rounded-md font-bold transition-colors cursor-pointer text-[11px] ${
                    config.entryTiming === 'ON_MINUTE_00'
                      ? 'bg-amber-500 text-slate-950'
                      : `${mutedCls} hover:text-current`
                  }`}
                >
                  الدقيقة مع 00.00 🎯
                </button>
                <button
                  type="button"
                  onClick={() => setConfig((prev) => ({ ...prev, entryTiming: 'ON_10S_MARK' }))}
                  className={`py-1.5 px-1.5 rounded-md font-bold transition-colors cursor-pointer text-[11px] ${
                    config.entryTiming === 'ON_10S_MARK'
                      ? 'bg-indigo-600 text-white'
                      : `${mutedCls} hover:text-current`
                  }`}
                >
                  انطلاق {formatTimeframeShort(config.timeframeSec)} 🕒
                </button>
              </div>
            </div>

            {/* Multi-Timeframe Selector (5s to 5m) */}
            <div className="sm:col-span-2 space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <label className={`block font-bold ${labelCls}`}>فريم التداول (من 5 ثوانٍ إلى 5 دقائق)</label>
                <span className={`font-mono text-[11px] font-bold ${mutedCls}`} dir="ltr">
                  {formatTimeframeClock(config.timeframeSec)}
                </span>
              </div>
              <div className={`grid grid-cols-4 sm:grid-cols-8 gap-1.5 p-1.5 rounded-lg ${subSurfaceCls}`} dir="ltr">
                {VALID_TIMEFRAMES_SEC.map((tfSec) => (
                  <button
                    key={tfSec}
                    type="button"
                    onClick={() => setConfig((prev) => ({ ...prev, timeframeSec: tfSec }))}
                    className={`py-1.5 rounded-md font-mono font-bold transition-colors cursor-pointer ${
                      config.timeframeSec === tfSec
                        ? 'bg-amber-500 text-slate-950'
                        : isDark
                        ? 'bg-slate-900 hover:bg-slate-800 text-slate-300'
                        : 'bg-white hover:bg-slate-100 text-slate-700 border border-slate-200'
                    }`}
                  >
                    {formatTimeframeShort(tfSec)}
                  </button>
                ))}
              </div>
            </div>

            {/* Strategy Mode */}
            <div className="space-y-1.5">
              <label className={`block font-bold ${labelCls}`}>استراتيجية قراءة الشارت المفتوح</label>
              <select
                value={config.strategyStyle}
                onChange={(e) =>
                  setConfig((prev) => ({
                    ...prev,
                    strategyStyle: e.target.value as TenSecondsAdminConfig['strategyStyle']
                  }))
                }
                className={`w-full px-3 py-2 rounded-lg font-bold text-xs outline-none ${inputCls}`}
              >
                <option value="BALANCED">التوازن المزدوج (سكالب للـ 10ث · اتجاه+تصحيح وارتداد BB للدقيقة)</option>
                <option value="MOMENTUM">اندفاع / تصحيح مع الاتجاه العام (EMA8/21 + EMA5/13)</option>
                <option value="REVERSAL">ارتداد قمم وقيعان مؤكدة (تشبع RSI + حدود Bollinger + ذيول الرفض)</option>
              </select>
            </div>

            {/* Sensitivity */}
            <div className="space-y-1.5">
              <label className={`block font-bold ${labelCls}`}>حساسية الإشارة وسرعة الدخول</label>
              <div className={`grid grid-cols-3 gap-1 p-1 rounded-lg ${subSurfaceCls}`}>
                {[
                  { id: 'FAST', label: 'سريع' },
                  { id: 'NORMAL', label: 'متوازن' },
                  { id: 'STRICT', label: 'انتقائي' }
                ].map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() =>
                      setConfig((prev) => ({
                        ...prev,
                        sensitivity: opt.id as TenSecondsAdminConfig['sensitivity']
                      }))
                    }
                    className={`py-1.5 rounded-md font-bold transition-colors cursor-pointer ${
                      config.sensitivity === opt.id
                        ? 'bg-sky-600 text-white'
                        : `${mutedCls} hover:text-current`
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            {/* Rapid 5s / 10s OTC Sequential Mode */}
            <div className={`sm:col-span-2 p-3.5 rounded-lg border ${config.rapidOtcMode ? 'border-emerald-500/50 bg-emerald-500/10' : (isDark ? 'border-slate-800 bg-slate-950/60' : 'border-slate-200 bg-slate-50')} flex flex-col sm:flex-row sm:items-center justify-between gap-3`}>
              <div className="space-y-1">
                <div className="font-bold flex items-center gap-1.5">
                  <Zap className="w-4 h-4 text-amber-500 shrink-0" />
                  <span>نظام القنص السريع المتتابع OTC (فريم 5 ثوانٍ و 10 ثوانٍ — صفقة تلو صفقة)</span>
                </div>
                <p className={`text-[11px] leading-relaxed ${mutedCls}`}>
                  محرك متكيف ذكي يميّز تلقائياً بين أزواج الارتداد العرضية وأزواج الاتجاه الممتد (Bollinger Z-Score + RSI6 + EMA6/18 + فلتر تجنب التذبذب 50/50) مع دعم كامل لقفل الأمان والأرباح على فريمي 5ث و 10ث وإمكانية إلغائه متى شئت.
                </p>
              </div>
              <button
                type="button"
                onClick={() =>
                  setConfig((prev) => ({
                    ...prev,
                    rapidOtcMode: !prev.rapidOtcMode,
                    ...(!prev.rapidOtcMode && prev.timeframeSec > 10 ? { timeframeSec: 10 } : {}),
                    ...(!prev.rapidOtcMode ? { entryTiming: 'INSTANT' } : {})
                  }))
                }
                className={`px-3.5 py-2 rounded-lg font-bold text-xs transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                  config.rapidOtcMode
                    ? 'bg-emerald-600 text-white'
                    : isDark
                    ? 'bg-slate-800 text-slate-300'
                    : 'bg-slate-200 text-slate-700'
                }`}
              >
                {config.rapidOtcMode ? '⚡ القنص المتتابع مفعّل ✓' : 'معطّل (الوضع العادي)'}
              </button>
            </div>
          </div>

          {/* Compensation & Stake Management */}
          <div className={`pt-4 border-t ${isDark ? 'border-slate-800' : 'border-slate-200'} space-y-4 text-xs`}>
            <div className="flex items-center justify-between gap-3">
              <div>
                <div className="font-bold flex items-center gap-1.5">
                  <TrendingUp className="w-4 h-4 text-emerald-500" />
                  <span>التعويض المدروس عند الخسارة وإدارة المبلغ</span>
                </div>
                <p className={`mt-0.5 ${mutedCls}`}>
                  عند خسارة صفقة فريم {formatTimeframeFull(config.timeframeSec)}، يتوقف الروبوت للتهدئة ثم ينتظر توفر إشارة مؤكدة قوية قبل فتح الصفقة التعويضية بالمضاعف المحدد (بدون دخول فوري عشوائي)، ثم يعود للمبلغ الأساسي عند أول ربح.
                </p>
              </div>
              <button
                type="button"
                onClick={() =>
                  setConfig((prev) => ({
                    ...prev,
                    compensationEnabled: !prev.compensationEnabled
                  }))
                }
                className={`px-3 py-1.5 rounded-lg font-bold transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                  config.compensationEnabled
                    ? 'bg-emerald-600 text-white'
                    : isDark
                    ? 'bg-slate-800 text-slate-300'
                    : 'bg-slate-200 text-slate-700'
                }`}
              >
                {config.compensationEnabled ? 'التعويض مفعّل ✓' : 'التعويض معطّل'}
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
              <div className="space-y-1.5">
                <label className={`block font-bold ${labelCls}`}>المبلغ الأساسي ($)</label>
                <input
                  type="number"
                  min={1}
                  max={1000}
                  step={1}
                  value={config.baseStakeUsd}
                  onChange={(e) =>
                    setConfig((prev) => ({
                      ...prev,
                      baseStakeUsd: Math.max(1, Number(e.target.value) || 1)
                    }))
                  }
                  className={`w-full px-3 py-2 rounded-lg font-mono tabular-nums text-xs outline-none ${inputCls}`}
                  dir="ltr"
                />
                <div className="flex flex-wrap gap-1 pt-0.5" dir="ltr">
                  {[1, 2, 3, 4, 5, 10, 20, 50].map((amt) => (
                    <button
                      key={amt}
                      type="button"
                      onClick={() => setConfig((prev) => ({ ...prev, baseStakeUsd: amt }))}
                      className={`px-2 py-0.5 rounded font-mono text-[11px] font-bold cursor-pointer transition-colors ${
                        config.baseStakeUsd === amt
                          ? 'bg-emerald-600 text-white'
                          : isDark
                          ? 'bg-slate-800 hover:bg-slate-700 text-slate-300'
                          : 'bg-slate-200 hover:bg-slate-300 text-slate-700'
                      }`}
                    >
                      ${amt}
                    </button>
                  ))}
                </div>
              </div>

              <div className="space-y-1.5">
                <label className={`block font-bold ${labelCls}`}>معامل التعويض المدروس</label>
                <select
                  value={config.compensationMultiplier}
                  disabled={!config.compensationEnabled}
                  onChange={(e) =>
                    setConfig((prev) => ({
                      ...prev,
                      compensationMultiplier: Number(e.target.value) || 2
                    }))
                  }
                  className={`w-full px-3 py-2 rounded-lg font-mono tabular-nums text-xs outline-none disabled:opacity-50 ${inputCls}`}
                  dir="ltr"
                >
                  <option value={1}>×1.0 (نفس المبلغ بدون مضاعفة)</option>
                  <option value={1.5}>×1.5</option>
                  <option value={2}>×2.0 (مضاعفة قياسية)</option>
                  <option value={2.2}>×2.2 (تعويض + ربح)</option>
                  <option value={2.5}>×2.5</option>
                </select>
              </div>

              <div className="space-y-1.5">
                <label className={`block font-bold ${labelCls}`}>مراحل المضاعفة</label>
                <select
                  value={config.maxCompensationSteps}
                  disabled={!config.compensationEnabled}
                  onChange={(e) =>
                    setConfig((prev) => ({
                      ...prev,
                      maxCompensationSteps: Number(e.target.value) || 1
                    }))
                  }
                  className={`w-full px-3 py-2 rounded-lg font-mono tabular-nums text-xs outline-none disabled:opacity-50 ${inputCls}`}
                >
                  <option value={1}>مضاعفتان فقط: الأساسي + تعويض واحد (مثلاً $1 ← $2)</option>
                  <option value={2}>3 صفقات متتالية (مثلاً $1 ← $2 ← $4)</option>
                  <option value={3}>4 صفقات متتالية</option>
                  <option value={4}>5 صفقات متتالية</option>
                </select>
              </div>
            </div>

            {/* Profit Lock Mode */}
            <div className={`p-3.5 rounded-lg space-y-2.5 ${subSurfaceCls}`}>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label className={`block font-bold ${labelCls}`}>🔒 قفل الأمان والأرباح التلقائي (يعمل على 5ث و 10ث وجميع الفريمات)</label>
                <span className={`text-[11px] font-bold ${config.profitLockMode === 'OFF' ? 'text-sky-400' : 'text-emerald-400'}`}>
                  {config.profitLockMode === 'OFF'
                    ? '🔓 القفل ملغى (عمل مستمر بلا توقف)'
                    : '🔒 مفعّل لحماية الرصيد والأرباح (5ث / 10ث+)'}
                </span>
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5">
                {[
                  { id: 'BALANCED', title: 'متوازن (+5)', sub: 'قفل +5 صافي أو تراجع 2 من القمة' },
                  { id: 'FAST', title: 'سريع (+3)', sub: 'قفل +3 صافي أو تراجع 2 من القمة' },
                  { id: 'TRAILING', title: 'قفل القمة', sub: 'مفتوح ويقفل عند تراجع 2 من القمة' },
                  { id: 'OFF', title: '🔓 إلغاء القفل', sub: 'معطّل — عمل متواصل بلا توقف' }
                ].map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() =>
                      setConfig((prev) => ({
                        ...prev,
                        profitLockMode: opt.id as TenSecondsAdminConfig['profitLockMode']
                      }))
                    }
                    className={`p-2 rounded-lg text-right transition-colors cursor-pointer border ${
                      config.profitLockMode === opt.id
                        ? 'bg-emerald-600/15 border-emerald-500 text-emerald-500'
                        : isDark
                        ? 'bg-slate-900 border-slate-800 text-slate-300 hover:border-slate-700'
                        : 'bg-white border-slate-200 text-slate-700 hover:border-slate-300'
                    }`}
                  >
                    <div className="font-bold text-xs">{opt.title}</div>
                    <div className={`text-[10px] mt-0.5 leading-snug ${config.profitLockMode === opt.id ? 'opacity-90' : mutedCls}`}>
                      {opt.sub}
                    </div>
                  </button>
                ))}
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-6 pt-1">
              <label className="flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={config.autoSet10sExpiry}
                  onChange={(e) =>
                    setConfig((prev) => ({ ...prev, autoSet10sExpiry: e.target.checked }))
                  }
                  className="accent-amber-500 rounded"
                />
                <span className={labelCls}>ضبط مدة الصفقة تلقائياً على {formatTimeframeFull(config.timeframeSec)} في كيوتكس</span>
              </label>

              <label className="flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={config.soundEnabled}
                  onChange={(e) =>
                    setConfig((prev) => ({ ...prev, soundEnabled: e.target.checked }))
                  }
                  className="accent-amber-500 rounded"
                />
                <span className={labelCls}>تنبيه صوتي عند الدخول والنتيجة والقفل</span>
              </label>
            </div>
          </div>
        </div>

        {/* Left Column: Script Export & Execution Architecture */}
        <div className={`lg:col-span-5 rounded-xl p-5 space-y-4 ${surfaceCls}`}>
          <div className={`flex items-center justify-between pb-3 border-b ${isDark ? 'border-slate-800' : 'border-slate-200'}`}>
            <div className="flex items-center gap-2 font-bold text-sm">
              <Play className="w-4 h-4 text-emerald-500" />
              <span>تثبيت وتشغيل روبوت ابوسليم v{TEN_SECONDS_BOT_VERSION}</span>
            </div>
            <Shield className="w-4 h-4 text-amber-500" />
          </div>

          <div className={`p-3.5 rounded-lg text-xs space-y-2 ${subSurfaceCls}`}>
            <div className="font-bold">آلية عمل وحماية روبوت ابوسليم (v{TEN_SECONDS_BOT_VERSION}):</div>
            <ul className={`space-y-1.5 list-disc pr-4 ${mutedCls}`}>
              <li><strong>ترابط تشفيري + تشويش احترافي ضد التعديل:</strong> معادلات الإشارة والمؤشرات وزر التنفيذ مرتبطة رياضياً بمصفوفة تشغيل لا تُمنح إلا من الخادم بعد فحص المفتاح، مع تشويش هيكلي آمن وحماية ذاتية عند التصدير.</li>
              <li><strong>مربوط بصلاحية حية مع الموقع والسحابة:</strong> يتطلب إدخال مفتاح تفعيل ساري مع خيار الإيقاف الشامل أو القفل لجهاز واحد.</li>
              <li><strong>محرك قنص OTC المتكيف:</strong> مخصص لفريمات <strong>5ث و 10ث</strong> مع إعادة تفعيل قفل الأمان والأرباح التلقائي وإمكانية إلغائه أو فكه بضغطة واحدة.</li>
              <li><strong>رقم الإصدار بالواجهة:</strong> يظهر <span className="font-mono font-bold text-amber-500" dir="ltr">v{TEN_SECONDS_BOT_VERSION}</span> أعلى شاشة الدخول وأعلى اللوحة بجانب «روبوت ابوسليم».</li>
            </ul>
          </div>

          {/* Export Protection Mode + Embedded key choice */}
          <div className={`p-3 rounded-lg space-y-2.5 text-xs ${subSurfaceCls}`}>
            <div className="space-y-1.5">
              <label className={`block font-bold ${labelCls}`}>مستوى حماية الملف عند التنزيل:</label>
              <div className="grid grid-cols-2 gap-1.5">
                <button
                  type="button"
                  onClick={() => setObfuscateOnExport(true)}
                  className={`py-2 px-2 rounded-md font-bold text-[11px] cursor-pointer border transition-colors ${
                    obfuscateOnExport
                      ? 'bg-emerald-600/20 border-emerald-500 text-emerald-400'
                      : isDark
                      ? 'bg-slate-900 border-slate-700 text-slate-400'
                      : 'bg-white border-slate-300 text-slate-600'
                  }`}
                >
                  🛡️ تشويش + ترابط المفتاح (الأقوى)
                </button>
                <button
                  type="button"
                  onClick={() => setObfuscateOnExport(false)}
                  className={`py-2 px-2 rounded-md font-bold text-[11px] cursor-pointer border transition-colors ${
                    !obfuscateOnExport
                      ? 'bg-sky-600/20 border-sky-500 text-sky-400'
                      : isDark
                      ? 'bg-slate-900 border-slate-700 text-slate-400'
                      : 'bg-white border-slate-300 text-slate-600'
                  }`}
                >
                  📄 ترابط المفتاح بدون تشويش
                </button>
              </div>
            </div>

            <div className="space-y-1">
              <label className={`block font-bold ${labelCls}`}>خيار مفتاح التفعيل عند تنزيل الملف:</label>
              <select
                value={selectedDownloadKey}
                onChange={(e) => setSelectedDownloadKey(e.target.value)}
                className={`w-full px-3 py-2 rounded-lg text-xs font-bold outline-none ${inputCls}`}
              >
                <option value="">🔒 ملف مقفل بدون مفتاح مدمج (الافتراضي الآمن — يطلب المفتاح عند التشغيل)</option>
                {licenseStore.licenses.map((l) => (
                  <option key={l.id} value={l.key}>
                    🔑 تضمين مفتاح: {l.label} ({l.key})
                  </option>
                ))}
              </select>
              <p className={`text-[11px] ${mutedCls}`}>
                اترك الخيار الافتراضي عند توزيع الملف حتى لو تسرب، ولنسختك الشخصية يمكنك اختيار مفتاحك أو لصقه مرة واحدة داخل الروبوت.
              </p>
            </div>
          </div>

          <div className="flex flex-col gap-2.5">
            <button
              type="button"
              disabled={exportingScript}
              onClick={handleDownloadScript}
              className="w-full py-2.5 px-4 rounded-lg text-xs font-bold bg-amber-500 hover:bg-amber-400 disabled:opacity-60 text-slate-950 transition-colors cursor-pointer flex items-center justify-center gap-2"
            >
              <Download className="w-4 h-4" />
              <span>{exportingScript ? '⏳ جاري التشفير والتجهيز...' : 'تنزيل ملف السكربت (10-seconds-otc-bot.user.js)'}</span>
            </button>

            <div className="grid grid-cols-2 gap-2.5">
              <button
                type="button"
                disabled={exportingScript}
                onClick={handleCopyScript}
                className={`py-2 px-3 rounded-lg text-xs font-bold transition-colors cursor-pointer flex items-center justify-center gap-1.5 disabled:opacity-60 ${
                  copiedScript
                    ? 'bg-emerald-600 text-white'
                    : isDark
                    ? 'bg-slate-800 hover:bg-slate-700 text-slate-100 border border-slate-700'
                    : 'bg-slate-100 hover:bg-slate-200 text-slate-800 border border-slate-300'
                }`}
              >
                {copiedScript ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                <span>{copiedScript ? 'تم النسخ ✓' : 'نسخ الكود كاملاً'}</span>
              </button>

              <button
                type="button"
                disabled={exportingScript}
                onClick={handleTogglePreview}
                className={`py-2 px-3 rounded-lg text-xs font-bold transition-colors cursor-pointer flex items-center justify-center gap-1.5 disabled:opacity-60 ${
                  isDark
                    ? 'bg-slate-800 hover:bg-slate-700 text-slate-100 border border-slate-700'
                    : 'bg-slate-100 hover:bg-slate-200 text-slate-800 border border-slate-300'
                }`}
              >
                <Code2 className="w-3.5 h-3.5" />
                <span>{showCodePreview ? 'إخفاء الكود' : 'معاينة الكود'}</span>
              </button>
            </div>
          </div>

          <div className={`text-[11px] leading-relaxed ${mutedCls}`}>
            <strong className={labelCls}>خطوات التشغيل:</strong> أنشئ مفتاح صلاحية من الأعلى، ثم حمّل السكربت في <span className="font-mono" dir="ltr">Tampermonkey</span> وافتح كيوتكس، الصق المفتاح واضغط <strong className={labelCls}>🔑 تفعيل وفحص الصلاحية</strong> ثم <strong className={labelCls}>دخول</strong>.
          </div>
        </div>
      </div>

      {/* Expandable Script Preview */}
      {showCodePreview && (
        <div className={`rounded-xl p-4 space-y-2 ${surfaceCls}`}>
          <div className="flex items-center justify-between text-xs font-bold">
            <span className="font-mono" dir="ltr">10-seconds-otc-bot.user.js · v{TEN_SECONDS_BOT_VERSION} {obfuscateOnExport ? '(OBFUSCATED + ENTANGLED)' : '(ENTANGLED)'}</span>
            <span className={`font-mono tabular-nums ${mutedCls}`}>
              {(protectedScriptPreview || generatedScript).length.toLocaleString()} chars
            </span>
          </div>
          <pre
            dir="ltr"
            className="w-full max-h-80 overflow-auto p-3 rounded-lg bg-slate-950 text-emerald-300 text-[11px] font-mono leading-relaxed border border-slate-800"
          >
            {protectedScriptPreview || generatedScript}
          </pre>
        </div>
      )}
    </div>
  );
};

export default TenSecondsOtcAdminSection;
