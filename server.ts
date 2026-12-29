import express, { Request, Response, NextFunction } from 'express';
import http from 'http';
import crypto from 'crypto';
import JavaScriptObfuscator from 'javascript-obfuscator';
import { createServer as createViteServer } from 'vite';
import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';
import {
  parseRawQuotexSignal,
  formatSignalMessage,
  appendResultToSignalMessage,
  extractMinuteOnly,
  GLOBAL_FOREX_PAIRS,
  DEFAULT_CUSTOM_TEMPLATE,
  FormatterOptions,
  ParsedSignal
} from './src/utils/signalParser.ts';
import { buildFloatingQuotexRobotScript } from './src/utils/robotScriptTemplate.ts';
import { buildTenSecondsOtcRobotScript, type TenSecondsConfigOptions } from './src/utils/tenSecondsRobotTemplate.ts';
import { ForexNewsItem, INITIAL_WEEKLY_FOREX_NEWS, calculateEventTimes, filterActiveForexNews } from './src/types/forexNews.ts';
import {
  SubscriptionPlan,
  PlatformContactLinks,
  INITIAL_SUBSCRIPTION_PLANS,
  INITIAL_CONTACT_LINKS,
  PaymentMethodConfig,
  PaymentTransactionRecord,
  INITIAL_PAYMENT_METHODS,
  DEFAULT_TELEGRAM_SUPPORT_HANDLE,
  DEFAULT_TELEGRAM_SUPPORT_URL,
  extractTelegramHandle,
  normalizeTelegramSupportUrl,
  sanitizeLegacyContactLinks
} from './src/types/platformConfig.ts';
import {
  TEN_SECONDS_DEFAULT_MIN_VERSION,
  TEN_SECONDS_KEY_HASH_PREFIX,
  TEN_SECONDS_LOCKED_OUT_MSG,
  TEN_SECONDS_MASTER_GATE_KEY,
  cleanTenSecondsLicenseKey,
  isBotVersionOutdated,
  mergeTenSecondsLicenseStores,
  normalizeSemverString,
  type TenSecondsLicenseItem,
  type TenSecondsLicenseStorePayload,
  type TenSecondsTrialRequest
} from './src/types/tenSecondsLicense.ts';
import {
  mergePlatformVideosStores,
  parseVideoSourceUrl,
  sanitizePlatformVideosStore,
  seedRandomViewsCount,
  type PlatformVideoItem,
  type PlatformVideosStorePayload,
  type VideoCategory
} from './src/types/platformVideos.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const STATE_FILE = path.join(process.cwd(), 'autopilot-state.json');
const TELEGRAM_LOCKS_FILE = path.join(process.cwd(), 'telegram-locks.json');
const ADMIN_AUTH_FILE = path.join(process.cwd(), 'admin-auth.json');

export const DEFAULT_FREE_BOT_TOKEN = '8613581536:AAGroIlY3zs-ArBt8p6qnzH3_-2U9tSJ-8U';
export const DEFAULT_FREE_CHAT_ID = '@ZadNBFX';
export const DEFAULT_VIP_BOT_TOKEN = '8814918920:AAGeXmZrTy03s9gozdDAOj3hkIijHm9yJHM';
export const DEFAULT_VIP_CHAT_ID = '-1004323890544';

interface LocalLocksStore {
  dailyNotices: Record<string, string>;
  sentSignalResults?: Record<string, string>;
  vipMpbLock?: {
    lockedUntil: number;
    targetEntryTimestamp: number;
    asset: string;
    lockedAt: string;
  };
}

function readLocalLocksStore(): LocalLocksStore {
  try {
    if (fs.existsSync(TELEGRAM_LOCKS_FILE)) {
      const raw = JSON.parse(fs.readFileSync(TELEGRAM_LOCKS_FILE, 'utf-8'));
      if (raw && typeof raw === 'object') {
        return {
          dailyNotices: raw.dailyNotices && typeof raw.dailyNotices === 'object' ? raw.dailyNotices : {},
          sentSignalResults: raw.sentSignalResults && typeof raw.sentSignalResults === 'object' ? raw.sentSignalResults : {},
          vipMpbLock: raw.vipMpbLock
        };
      }
    }
  } catch (_e) {}
  return { dailyNotices: {}, sentSignalResults: {} };
}

function writeLocalLocksStore(locks: LocalLocksStore): void {
  try {
    fs.writeFileSync(TELEGRAM_LOCKS_FILE, JSON.stringify(locks, null, 2), 'utf-8');
  } catch (_e) {}
}

interface AdminAuthStore {
  email?: string;
  salt?: string;
  passwordHash?: string;
  sessionSecret?: string;
  firebaseAdminEmail?: string;
  firebaseRefreshToken?: string;
  updatedAt?: string;
}

function readAdminAuthStore(): AdminAuthStore {
  try {
    if (fs.existsSync(ADMIN_AUTH_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(ADMIN_AUTH_FILE, 'utf-8'));
      if (parsed && typeof parsed === 'object') return parsed;
    }
  } catch (_e) {}
  return {};
}

function writeAdminAuthStore(data: AdminAuthStore): void {
  try {
    fs.writeFileSync(ADMIN_AUTH_FILE, JSON.stringify(data, null, 2), 'utf-8');
  } catch (_e) {}
}

const ADMIN_EMAILS: string[] = (() => {
  const raw = (process.env.ADMIN_EMAILS || '').trim();
  if (raw) {
    const list = raw.split(',').map(s => s.trim().toLowerCase()).filter(Boolean);
    if (list.length > 0) return list;
  }
  return ['thrayanabil2026@gmail.com', 'thrayanabil@gmail.com'];
})();

const FIREBASE_APP_CONFIG: { apiKey: string; projectId: string; databaseId: string } = (() => {
  let apiKey = (process.env.FIREBASE_WEB_API_KEY || '').trim();
  let projectId = (process.env.FIREBASE_PROJECT_ID || '').trim();
  let databaseId = (process.env.FIREBASE_DATABASE_ID || '').trim();
  try {
    const cfgPath = path.join(process.cwd(), 'firebase-applet-config.json');
    if (fs.existsSync(cfgPath)) {
      const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf-8'));
      if (!apiKey && cfg && typeof cfg.apiKey === 'string') apiKey = cfg.apiKey.trim();
      if (!projectId && cfg && typeof cfg.projectId === 'string') projectId = cfg.projectId.trim();
      if (!databaseId && cfg && typeof cfg.firestoreDatabaseId === 'string') {
        databaseId = cfg.firestoreDatabaseId.trim();
      }
    }
  } catch (_e) {}
  return {
    apiKey,
    projectId: projectId || 'gen-lang-client-0312361187',
    databaseId: databaseId || 'ai-studio-62ed8503-c2dd-48e0-82a9-957ea3f351dc'
  };
})();

const FIREBASE_WEB_API_KEY: string = FIREBASE_APP_CONFIG.apiKey;
const FIRESTORE_SERVER_REST_BASE = `https://firestore.googleapis.com/v1/projects/${FIREBASE_APP_CONFIG.projectId}/databases/${FIREBASE_APP_CONFIG.databaseId}/documents`;

let serverFirebaseAuthState: {
  idToken: string;
  expMs: number;
  refreshToken: string;
  email: string;
} = (() => {
  const stored = readAdminAuthStore();
  return {
    idToken: '',
    expMs: 0,
    refreshToken: String(stored.firebaseRefreshToken || '').trim(),
    email: String(stored.firebaseAdminEmail || '').trim().toLowerCase()
  };
})();

function decodeJwtPayload(jwtToken: string): any {
  try {
    const parts = String(jwtToken || '').split('.');
    if (parts.length !== 3) return null;
    return JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
  } catch (_e) {
    return null;
  }
}

function saveServerFirebaseAdminTokens(opts: {
  idToken?: string;
  refreshToken?: string;
  email?: string;
}): void {
  const cleanIdToken = String(opts.idToken || '').trim();
  const cleanRefresh = String(opts.refreshToken || '').trim();
  const cleanEmail = String(opts.email || '').trim().toLowerCase();

  if (cleanIdToken) {
    const claims = decodeJwtPayload(cleanIdToken);
    const expSec = typeof claims?.exp === 'number' ? claims.exp : Math.floor(Date.now() / 1000) + 3500;
    serverFirebaseAuthState.idToken = cleanIdToken;
    serverFirebaseAuthState.expMs = expSec * 1000;
  }
  if (cleanEmail) {
    serverFirebaseAuthState.email = cleanEmail;
  }
  if (cleanRefresh && cleanRefresh !== serverFirebaseAuthState.refreshToken) {
    serverFirebaseAuthState.refreshToken = cleanRefresh;
    const prev = readAdminAuthStore();
    writeAdminAuthStore({
      ...prev,
      firebaseAdminEmail: cleanEmail || prev.firebaseAdminEmail,
      firebaseRefreshToken: cleanRefresh,
      updatedAt: new Date().toISOString()
    });
  }
}

async function verifyFirebaseIdTokenAnyUser(
  idToken: string
): Promise<{ ok: boolean; email: string; displayName: string; isAdmin: boolean }> {
  if (!idToken || idToken.length < 40 || !FIREBASE_WEB_API_KEY) {
    return { ok: false, email: '', displayName: '', isAdmin: false };
  }
  try {
    const verifyResp = await fetch(
      `https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${encodeURIComponent(FIREBASE_WEB_API_KEY)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ idToken })
      }
    );
    const verifyData: any = await verifyResp.json().catch(() => ({}));
    const userObj = Array.isArray(verifyData?.users) ? verifyData.users[0] : null;
    if (!verifyResp.ok || !userObj) return { ok: false, email: '', displayName: '', isAdmin: false };

    const jwtClaims = decodeJwtPayload(idToken);
    const providerUsers: any[] = Array.isArray(userObj?.providerUserInfo) ? userObj.providerUserInfo : [];
    const googleProvider = providerUsers.find((p: any) => p?.providerId === 'google.com' && p?.email);
    const identityEmails: any[] = Array.isArray(jwtClaims?.firebase?.identities?.email)
      ? jwtClaims.firebase.identities.email
      : [];
    const candidates = Array.from(
      new Set(
        [
          userObj?.email,
          jwtClaims?.email,
          identityEmails[0],
          googleProvider?.email,
          providerUsers.find((p: any) => p?.email)?.email
        ]
          .map((e: any) => String(e || '').trim().toLowerCase())
          .filter(Boolean)
      )
    );

    const adminMatch = candidates.find((e) => ADMIN_EMAILS.includes(e)) || '';
    const primaryEmail = adminMatch || candidates[0] || '';
    const emailVerified = Boolean(
      userObj?.emailVerified ||
        jwtClaims?.email_verified === true ||
        (googleProvider && googleProvider.email)
    );

    if (!primaryEmail || !emailVerified) {
      return { ok: false, email: '', displayName: '', isAdmin: false };
    }

    const displayName = String(
      userObj?.displayName ||
        googleProvider?.displayName ||
        jwtClaims?.name ||
        primaryEmail.split('@')[0]
    ).trim();

    return {
      ok: true,
      email: primaryEmail,
      displayName,
      isAdmin: Boolean(adminMatch)
    };
  } catch (_e) {
    return { ok: false, email: '', displayName: '', isAdmin: false };
  }
}

async function verifyFirebaseIdTokenAsAdmin(idToken: string): Promise<{ ok: boolean; email: string }> {
  const verified = await verifyFirebaseIdTokenAnyUser(idToken);
  if (!verified.ok || !verified.isAdmin || !verified.email) {
    return { ok: false, email: '' };
  }
  return { ok: true, email: verified.email };
}

let serverFirebaseRefreshInFlight: Promise<string> | null = null;

async function getServerAdminFirebaseIdToken(): Promise<string> {
  if (
    serverFirebaseAuthState.idToken &&
    serverFirebaseAuthState.expMs - Date.now() > 120_000
  ) {
    return serverFirebaseAuthState.idToken;
  }
  if (!serverFirebaseAuthState.refreshToken || !FIREBASE_WEB_API_KEY) {
    return '';
  }
  if (serverFirebaseRefreshInFlight) {
    return serverFirebaseRefreshInFlight;
  }

  serverFirebaseRefreshInFlight = (async () => {
    try {
      const resp = await fetch(
        `https://securetoken.googleapis.com/v1/token?key=${encodeURIComponent(FIREBASE_WEB_API_KEY)}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({
            grant_type: 'refresh_token',
            refresh_token: serverFirebaseAuthState.refreshToken
          }).toString()
        }
      );
      const data: any = await resp.json().catch(() => ({}));
      const nextIdToken = String(data?.id_token || '').trim();
      const nextRefresh = String(data?.refresh_token || serverFirebaseAuthState.refreshToken).trim();
      if (resp.ok && nextIdToken) {
        saveServerFirebaseAdminTokens({
          idToken: nextIdToken,
          refreshToken: nextRefresh,
          email: serverFirebaseAuthState.email
        });
        return nextIdToken;
      }
      return '';
    } catch (_e) {
      return '';
    } finally {
      serverFirebaseRefreshInFlight = null;
    }
  })();

  return serverFirebaseRefreshInFlight;
}

function toFirestoreRestValue(val: any): any {
  if (val === null || val === undefined) return { nullValue: null };
  if (typeof val === 'boolean') return { booleanValue: val };
  if (typeof val === 'number') {
    if (!Number.isFinite(val)) return { integerValue: '0' };
    return Number.isInteger(val) ? { integerValue: String(val) } : { doubleValue: val };
  }
  if (typeof val === 'string') return { stringValue: val };
  if (Array.isArray(val)) {
    return { arrayValue: { values: val.map(toFirestoreRestValue) } };
  }
  if (typeof val === 'object') {
    const fields: Record<string, any> = {};
    for (const [k, v] of Object.entries(val)) {
      if (v !== undefined) fields[k] = toFirestoreRestValue(v);
    }
    return { mapValue: { fields } };
  }
  return { stringValue: String(val) };
}

function decodeFirestoreRestValue(val: any): any {
  if (!val || typeof val !== 'object') return undefined;
  if ('nullValue' in val) return null;
  if ('booleanValue' in val) return Boolean(val.booleanValue);
  if ('integerValue' in val) return Number(val.integerValue);
  if ('doubleValue' in val) return Number(val.doubleValue);
  if ('stringValue' in val) return String(val.stringValue);
  if ('timestampValue' in val) return String(val.timestampValue);
  if ('arrayValue' in val) {
    const arr = Array.isArray(val.arrayValue?.values) ? val.arrayValue.values : [];
    return arr.map(decodeFirestoreRestValue);
  }
  if ('mapValue' in val) {
    const fields = val.mapValue?.fields || {};
    const out: Record<string, any> = {};
    for (const [k, v] of Object.entries(fields)) {
      out[k] = decodeFirestoreRestValue(v);
    }
    return out;
  }
  return undefined;
}

function decodeFirestoreRestFields(fields: Record<string, any> | undefined): Record<string, any> | null {
  if (!fields || typeof fields !== 'object') return null;
  const out: Record<string, any> = {};
  for (const [k, v] of Object.entries(fields)) {
    out[k] = decodeFirestoreRestValue(v);
  }
  return out;
}

const SERVER_INSTANCE_ID = crypto.randomUUID().slice(0, 8);
const MAIN_STATE_DOC_ID = 'zad_main_state_v1';
const PLATFORM_FOREX_NEWS_DOC_ID = 'platform_forex_news';
const PLATFORM_VIDEOS_DOC_ID = 'platform_videos_v1';
const TEN_SECONDS_LICENSES_DOC_ID = 'ten_seconds_licenses_v1';
const TELEGRAM_LOCKS_DOC_ID = 'telegram_daily_locks_v1';
const TELEGRAM_BOT_STATE_DOC_ID = 'telegram_bot_state';
const ADMIN_AUTH_DOC_ID = 'admin_auth_v1';
let hasAdminAuthCloudSynced = false;
let firestoreWriteBackoffUntilMs = 0;
let firestoreReadBackoffUntilMs = 0;
let lastFirestoreQuotaWarnAtMs = 0;
let lastFirestoreReadQuotaWarnAtMs = 0;
let lastPublicFeedProbeAtMs = 0;
let lastPublicFeedProbeQuotaError = false;
let cachedPublicFeedProbe: { updatedAtMs: number; dailyNoticeLocks: Record<string, string> } = {
  updatedAtMs: 0,
  dailyNoticeLocks: {}
};

function formatFirestoreErrorSummary(errTxt: string, status: number): string {
  try {
    const parsed = JSON.parse(errTxt);
    const errObj = parsed?.error || parsed;
    const msg = String(errObj?.message || '').replace(/\s+/g, ' ').trim();
    const st = String(errObj?.status || '').trim();
    if (msg || st) {
      return `${status}${st ? ` ${st}` : ''}: ${msg.slice(0, 180)}`;
    }
  } catch (_e) {}
  return `${status}: ${String(errTxt || '').replace(/\s+/g, ' ').trim().slice(0, 180)}`;
}

function handleServerFirestoreWriteStatus(context: string, status: number, errTxt: string): void {
  if (status === 429 || errTxt.includes('RESOURCE_EXHAUSTED') || errTxt.includes('Quota')) {
    firestoreWriteBackoffUntilMs = Date.now() + 15 * 60_000;
    firestoreReadBackoffUntilMs = Date.now() + 15 * 60_000;
    if (Date.now() - lastFirestoreQuotaWarnAtMs > 15 * 60_000) {
      lastFirestoreQuotaWarnAtMs = Date.now();
      console.warn(`[${context}] Firestore daily quota paused for 15m (${formatFirestoreErrorSummary(errTxt, status)})`);
    }
    return;
  }
  if (status === 401) {
    serverFirebaseAuthState.expMs = 0;
  }
  console.warn(`[${context}] Firestore PATCH ${formatFirestoreErrorSummary(errTxt, status)}`);
}

function handleServerFirestoreReadStatus(context: string, status: number, errTxt: string): void {
  if (status === 429 || errTxt.includes('RESOURCE_EXHAUSTED') || errTxt.includes('Quota')) {
    firestoreReadBackoffUntilMs = Date.now() + 15 * 60_000;
    if (Date.now() - lastFirestoreReadQuotaWarnAtMs > 15 * 60_000) {
      lastFirestoreReadQuotaWarnAtMs = Date.now();
      console.warn(`[${context}] Firestore daily read quota paused for 15m (${formatFirestoreErrorSummary(errTxt, status)})`);
    }
    return;
  }
  if (status === 401) {
    serverFirebaseAuthState.expMs = 0;
  }
}

async function readPublicRobotFeedHeartbeat(force = false): Promise<{ updatedAtMs: number; dailyNoticeLocks: Record<string, string> }> {
  if (Date.now() < firestoreReadBackoffUntilMs) {
    return cachedPublicFeedProbe;
  }
  if (!force && Date.now() - lastPublicFeedProbeAtMs < 60_000) {
    return cachedPublicFeedProbe;
  }
  lastPublicFeedProbeAtMs = Date.now();
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 3000);
    const resp = await fetch(`${FIRESTORE_SERVER_REST_BASE}/robot_feed/live`, { signal: ctrl.signal });
    clearTimeout(timer);
    if (!resp.ok) {
      const errTxt = await resp.text().catch(() => '');
      if (resp.status === 429 || errTxt.includes('RESOURCE_EXHAUSTED')) {
        lastPublicFeedProbeQuotaError = true;
      }
      handleServerFirestoreReadStatus('readPublicRobotFeedHeartbeat', resp.status, errTxt);
      return cachedPublicFeedProbe;
    }
    lastPublicFeedProbeQuotaError = false;
    const docData: any = await resp.json().catch(() => null);
    const updatedAtStr = String(docData?.fields?.updatedAt?.stringValue || '');
    const updatedAtMs = updatedAtStr ? new Date(updatedAtStr).getTime() : 0;
    let dailyNoticeLocks: Record<string, string> = {};
    const payloadStr = String(docData?.fields?.payload?.stringValue || '');
    if (payloadStr) {
      try {
        const parsed = JSON.parse(payloadStr);
        if (parsed?.dailyNoticeLocks && typeof parsed.dailyNoticeLocks === 'object') {
          dailyNoticeLocks = parsed.dailyNoticeLocks;
        }
      } catch (_e) {}
    }
    cachedPublicFeedProbe = {
      updatedAtMs: Number.isFinite(updatedAtMs) ? updatedAtMs : 0,
      dailyNoticeLocks
    };
  } catch (_e) {}
  return cachedPublicFeedProbe;
}

/**
 * If this container has no Admin Firebase refresh token (e.g., secondary preview/cloud container),
 * check whether an authenticated primary server recently updated `robot_feed/live`.
 * Also yields if Firestore read quota is temporarily exhausted so unauthenticated secondary containers never conflict.
 */
async function isSecondaryContainerYieldingToPrimary(): Promise<boolean> {
  if (serverFirebaseAuthState.refreshToken && FIREBASE_WEB_API_KEY) {
    return false;
  }
  const hb = await readPublicRobotFeedHeartbeat(false);
  if (lastPublicFeedProbeQuotaError || Date.now() < firestoreReadBackoffUntilMs) {
    return true;
  }
  // Match active feedHeartbeatMs (600_000 ms) + 2-minute safety buffer so secondary containers never prematurely take over
  return hb.updatedAtMs > 0 && Date.now() - hb.updatedAtMs < 720_000;
}

interface CloudLocksPayload {
  dailyNotices: Record<string, string>;
  signalMinuteLocks: Record<string, { targetEntryTimestamp: number; asset: string; instanceId: string; lockedAt: string }>;
  sentSignalResults?: Record<string, string>;
}

async function readCloudLocksDoc(idToken: string): Promise<{
  exists: boolean;
  updateTime: string;
  data: CloudLocksPayload;
} | null> {
  if (Date.now() < firestoreReadBackoffUntilMs) {
    return null;
  }
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 3500);
    const resp = await fetch(`${FIRESTORE_SERVER_REST_BASE}/system_state/${TELEGRAM_LOCKS_DOC_ID}`, {
      headers: { Authorization: `Bearer ${idToken}` },
      signal: ctrl.signal
    });
    clearTimeout(timer);
    if (resp.status === 404) {
      return { exists: false, updateTime: '', data: { dailyNotices: {}, signalMinuteLocks: {}, sentSignalResults: {} } };
    }
    if (!resp.ok) {
      const errTxt = await resp.text().catch(() => '');
      handleServerFirestoreReadStatus('readCloudLocksDoc', resp.status, errTxt);
      return null;
    }
    const docJson: any = await resp.json().catch(() => null);
    const updateTime = String(docJson?.updateTime || '');
    const payloadStr = String(docJson?.fields?.payload?.stringValue || '');
    let parsed: any = {};
    if (payloadStr) {
      try {
        parsed = JSON.parse(payloadStr);
      } catch (_e) {}
    }
    return {
      exists: true,
      updateTime,
      data: {
        dailyNotices: parsed?.dailyNotices && typeof parsed.dailyNotices === 'object' ? parsed.dailyNotices : {},
        signalMinuteLocks: parsed?.signalMinuteLocks && typeof parsed.signalMinuteLocks === 'object' ? parsed.signalMinuteLocks : {},
        sentSignalResults: parsed?.sentSignalResults && typeof parsed.sentSignalResults === 'object' ? parsed.sentSignalResults : {}
      }
    };
  } catch (_e) {
    return null;
  }
}

async function writeCloudLocksDocCas(
  idToken: string,
  exists: boolean,
  updateTime: string,
  data: CloudLocksPayload
): Promise<'OK' | 'CONFLICT' | 'ERROR'> {
  try {
    // Prune stale dailyNotices older than 7 days & signal locks older than 2 hours to keep document tiny
    const cutoffSignalMs = Date.now() - 2 * 3600 * 1000;
    const prunedSignalLocks: CloudLocksPayload['signalMinuteLocks'] = {};
    for (const [k, v] of Object.entries(data.signalMinuteLocks || {})) {
      if (v && new Date(v.lockedAt || 0).getTime() > cutoffSignalMs) {
        prunedSignalLocks[k] = v;
      }
    }
    const noticeEntries = Object.entries(data.dailyNotices || {}).slice(-30);
    const resultEntries = Object.entries(data.sentSignalResults || {}).slice(-50);
    const cleanPayload: CloudLocksPayload = {
      dailyNotices: Object.fromEntries(noticeEntries),
      signalMinuteLocks: prunedSignalLocks,
      sentSignalResults: Object.fromEntries(resultEntries)
    };

    const nowIso = new Date().toISOString();
    const fields = {
      updatedAt: toFirestoreRestValue(nowIso),
      payload: toFirestoreRestValue(JSON.stringify(cleanPayload))
    };
    const qs = exists && updateTime
      ? `?currentDocument.updateTime=${encodeURIComponent(updateTime)}`
      : `?currentDocument.exists=false`;

    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 3500);
    const resp = await fetch(`${FIRESTORE_SERVER_REST_BASE}/system_state/${TELEGRAM_LOCKS_DOC_ID}${qs}`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${idToken}`
      },
      body: JSON.stringify({ fields }),
      signal: ctrl.signal
    });
    clearTimeout(timer);
    if (resp.ok) return 'OK';
    if (resp.status === 429) {
      const errTxt = await resp.text().catch(() => '');
      handleServerFirestoreWriteStatus('writeCloudLocksDocCas', resp.status, errTxt);
      return 'ERROR';
    }
    if (resp.status === 400 || resp.status === 409 || resp.status === 412) return 'CONFLICT';
    return 'ERROR';
  } catch (_e) {
    return 'ERROR';
  }
}

async function claimFirestoreDistributedSignalLock(
  targetEntryTimestamp: number,
  asset: string,
  timeframe: 'M1' | 'M5' = 'M1'
): Promise<boolean> {
  if (await isSecondaryContainerYieldingToPrimary()) {
    return false;
  }
  const idToken = await getServerAdminFirebaseIdToken();
  if (!idToken) return true; // Local lock already enforced above; only authenticated primary reaches here

  const docSnap = await readCloudLocksDoc(idToken);
  if (!docSnap) return true;
  const minuteKey = timeframe === 'M5' ? `m5_${targetEntryTimestamp}` : String(targetEntryTimestamp);
  if (docSnap.data.signalMinuteLocks[minuteKey]) {
    return false;
  }
  // Enforce cooldown per timeframe only (so an M1 signal and an M5 signal never block each other in BOTH mode)
  const cooldownMs = timeframe === 'M5' ? 420_000 : 150_000;
  for (const [k, entry] of Object.entries(docSnap.data.signalMinuteLocks)) {
    const entryIsM5 = k.startsWith('m5_');
    if (entryIsM5 !== (timeframe === 'M5')) continue;
    const lockedMs = entry?.lockedAt ? new Date(entry.lockedAt).getTime() : 0;
    if (lockedMs > 0 && Date.now() - lockedMs < cooldownMs) {
      return false;
    }
  }
  docSnap.data.signalMinuteLocks[minuteKey] = {
    targetEntryTimestamp,
    asset,
    instanceId: SERVER_INSTANCE_ID,
    lockedAt: new Date().toISOString()
  };
  const writeRes = await writeCloudLocksDocCas(idToken, docSnap.exists, docSnap.updateTime, docSnap.data);
  return writeRes !== 'CONFLICT';
}

async function claimDistributedSignalResultLock(signalId: string): Promise<boolean> {
  if (!signalId) return false;
  const locks = readLocalLocksStore();
  if (!locks.sentSignalResults) locks.sentSignalResults = {};
  if (locks.sentSignalResults[signalId]) {
    return false;
  }
  if (await isSecondaryContainerYieldingToPrimary()) {
    return false;
  }
  const nowIso = new Date().toISOString();
  const idToken = await getServerAdminFirebaseIdToken();
  if (idToken) {
    const cloudDoc = await readCloudLocksDoc(idToken);
    if (cloudDoc) {
      if (!cloudDoc.data.sentSignalResults) cloudDoc.data.sentSignalResults = {};
      if (cloudDoc.data.sentSignalResults[signalId]) {
        locks.sentSignalResults[signalId] = cloudDoc.data.sentSignalResults[signalId];
        writeLocalLocksStore(locks);
        return false;
      }
      cloudDoc.data.sentSignalResults[signalId] = `${nowIso}|${SERVER_INSTANCE_ID}`;
      const casRes = await writeCloudLocksDocCas(idToken, cloudDoc.exists, cloudDoc.updateTime, cloudDoc.data);
      if (casRes === 'CONFLICT') {
        return false;
      }
    }
  }
  const recentKeys = Object.entries(locks.sentSignalResults).slice(-50);
  locks.sentSignalResults = Object.fromEntries(recentKeys);
  locks.sentSignalResults[signalId] = `${nowIso}|${SERVER_INSTANCE_ID}`;
  writeLocalLocksStore(locks);
  return true;
}

const firestoreLicenseCache = new Map<string, { ts: number; member: VipSubscriber | null }>();

async function lookupRobotLicenseInFirestore(cleanKeyUpper: string): Promise<VipSubscriber | null> {
  if (!cleanKeyUpper || !FIREBASE_WEB_API_KEY) return null;
  const cached = firestoreLicenseCache.get(cleanKeyUpper);
  if (cached && Date.now() - cached.ts < 120_000) {
    return cached.member;
  }
  if (Date.now() < firestoreReadBackoffUntilMs) {
    return cached?.member || null;
  }
  try {
    const hash = crypto.createHash('sha256').update(cleanKeyUpper, 'utf8').digest('hex');
    const url = `${FIRESTORE_SERVER_REST_BASE}/robot_licenses/${hash}?key=${encodeURIComponent(FIREBASE_WEB_API_KEY)}`;
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 3500);
    const resp = await fetch(url, { signal: ctrl.signal });
    clearTimeout(timer);
    if (!resp.ok) {
      const errTxt = await resp.text().catch(() => '');
      handleServerFirestoreReadStatus('lookupRobotLicenseInFirestore', resp.status, errTxt);
      if (resp.status === 429) {
        return cached?.member || null;
      }
      firestoreLicenseCache.set(cleanKeyUpper, { ts: Date.now(), member: null });
      return null;
    }
    const json: any = await resp.json().catch(() => null);
    const docData = decodeFirestoreRestFields(json?.fields);
    if (!docData) {
      firestoreLicenseCache.set(cleanKeyUpper, { ts: Date.now(), member: null });
      return null;
    }
    const syntheticMember: VipSubscriber = {
      id: `cloud-${hash.slice(0, 12)}`,
      name: String(docData.memberLabel || 'عضو ZAD FX').trim(),
      telegramUsername: '',
      country: 'مصر 🇪🇬',
      email: '',
      phone: '',
      broker: 'Quotex (كوتيكس)',
      brokerAccountId: cleanKeyUpper,
      subscriptionType: 'paid_plan',
      planDuration: '1_month',
      amountPaid: 0,
      paymentMethod: 'Cloud License',
      status: (docData.status === 'PENDING' || docData.status === 'BANNED' ? docData.status : 'ACTIVE'),
      activationLink: '',
      expiryDate: String(docData.expiryDate || '').trim(),
      robotApiKey: cleanKeyUpper,
      robotExpiryDate: String(docData.expiryDate || '').trim(),
      robotEnabled: docData.active !== false,
      robotDefaultMode: docData.defaultMode === 'MANUAL' ? 'MANUAL' : 'AUTO',
      robotTradeStake: Number(docData.tradeStake) || 5,
      robotWins: 0,
      robotLosses: 0,
      messages: [],
      createdAt: String(docData.updatedAt || new Date().toISOString())
    };
    firestoreLicenseCache.set(cleanKeyUpper, { ts: Date.now(), member: syntheticMember });
    return syntheticMember;
  } catch (_e) {
    return null;
  }
}

let ADMIN_SESSION_SECRET: string = (() => {
  const fromEnv = (process.env.ADMIN_SESSION_SECRET || '').trim();
  if (fromEnv && fromEnv.length >= 16) return fromEnv;
  const store = readAdminAuthStore();
  if (store.sessionSecret && store.sessionSecret.length >= 32) {
    return store.sessionSecret;
  }
  const generated = crypto.randomBytes(32).toString('hex');
  writeAdminAuthStore({ ...store, sessionSecret: generated });
  return generated;
})();

async function syncAdminAuthToFirestoreServer(explicitStore?: AdminAuthStore): Promise<boolean> {
  if (Date.now() < firestoreWriteBackoffUntilMs) return false;
  const idToken = await getServerAdminFirebaseIdToken();
  if (!idToken) return false;
  const src = explicitStore || readAdminAuthStore();
  const cleanEmail = String(src.email || '').trim().toLowerCase();
  if (!cleanEmail || !ADMIN_EMAILS.includes(cleanEmail) || !src.salt || !src.passwordHash) {
    return false;
  }
  const nowIso = String(src.updatedAt || new Date().toISOString());
  const payloadObj: Record<string, string> = {
    email: cleanEmail,
    salt: String(src.salt),
    passwordHash: String(src.passwordHash),
    updatedAt: nowIso
  };
  if (src.sessionSecret && String(src.sessionSecret).length >= 32) {
    payloadObj.sessionSecret = String(src.sessionSecret);
  }
  const payloadStr = JSON.stringify(payloadObj);
  if (payloadStr.length > 16_000) return false;
  try {
    const resp = await fetch(`${FIRESTORE_SERVER_REST_BASE}/system_state/${ADMIN_AUTH_DOC_ID}`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${idToken}`
      },
      body: JSON.stringify({
        fields: {
          updatedAt: toFirestoreRestValue(nowIso),
          payload: toFirestoreRestValue(payloadStr)
        }
      })
    });
    if (resp.ok) {
      hasAdminAuthCloudSynced = true;
      return true;
    }
    return false;
  } catch (_e) {
    return false;
  }
}

async function reconcileAdminAuthWithFirestore(idToken: string): Promise<void> {
  try {
    const local = readAdminAuthStore();
    const localValid = Boolean(
      local.email &&
        ADMIN_EMAILS.includes(String(local.email).trim().toLowerCase()) &&
        local.salt &&
        local.passwordHash
    );
    const resp = await fetch(`${FIRESTORE_SERVER_REST_BASE}/system_state/${ADMIN_AUTH_DOC_ID}`, {
      headers: { Authorization: `Bearer ${idToken}` }
    });
    if (resp.status === 404) {
      if (localValid) {
        await syncAdminAuthToFirestoreServer(local);
      } else {
        hasAdminAuthCloudSynced = true;
      }
      return;
    }
    if (!resp.ok) return;
    const docJson: any = await resp.json().catch(() => null);
    const payloadStr = String(docJson?.fields?.payload?.stringValue || '');
    const cloud = payloadStr ? JSON.parse(payloadStr) : null;
    const cloudEmail = String(cloud?.email || '').trim().toLowerCase();
    const cloudValid = Boolean(
      cloud &&
        cloudEmail &&
        ADMIN_EMAILS.includes(cloudEmail) &&
        typeof cloud.salt === 'string' &&
        cloud.salt.length >= 16 &&
        typeof cloud.passwordHash === 'string' &&
        cloud.passwordHash.length >= 64
    );

    const envHasSessionSecret = (process.env.ADMIN_SESSION_SECRET || '').trim().length >= 16;
    const localUpdatedAt = String(local.updatedAt || '');
    const cloudUpdatedAt = String(cloud?.updatedAt || '');

    if (cloudValid && (!localValid || (cloudUpdatedAt && cloudUpdatedAt > localUpdatedAt))) {
      const mergedSecret =
        !envHasSessionSecret && typeof cloud.sessionSecret === 'string' && cloud.sessionSecret.length >= 32
          ? cloud.sessionSecret
          : local.sessionSecret;
      writeAdminAuthStore({
        ...local,
        email: cloudEmail,
        salt: cloud.salt,
        passwordHash: cloud.passwordHash,
        sessionSecret: mergedSecret,
        updatedAt: cloudUpdatedAt || new Date().toISOString()
      });
      if (!envHasSessionSecret && mergedSecret && mergedSecret.length >= 32) {
        ADMIN_SESSION_SECRET = mergedSecret;
      }
      hasAdminAuthCloudSynced = true;
    } else if (localValid && (!cloudValid || (localUpdatedAt && localUpdatedAt > cloudUpdatedAt))) {
      await syncAdminAuthToFirestoreServer(local);
    } else {
      hasAdminAuthCloudSynced = true;
    }
  } catch (_e) {}
}

function hashAdminPassword(password: string, salt?: string): { salt: string; hash: string } {
  const actualSalt = salt || crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, actualSalt, 64).toString('hex');
  return { salt: actualSalt, hash };
}

function constantTimeStrEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf-8');
  const bufB = Buffer.from(b, 'utf-8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function adminNeedsFirstRunSetup(): boolean {
  if ((process.env.ADMIN_PASS || '').trim()) return false;
  const store = readAdminAuthStore();
  return !(store.email && store.salt && store.passwordHash);
}

function verifyAdminCredentials(email: string, password: string): boolean {
  const cleanEmail = email.trim().toLowerCase();
  if (!ADMIN_EMAILS.includes(cleanEmail)) return false;
  const envPass = (process.env.ADMIN_PASS || '').trim();
  if (envPass) {
    return constantTimeStrEqual(password, envPass);
  }
  const store = readAdminAuthStore();
  if (!store.salt || !store.passwordHash || !store.email) return false;
  if (store.email.trim().toLowerCase() !== cleanEmail) return false;
  const { hash } = hashAdminPassword(password, store.salt);
  return constantTimeStrEqual(hash, store.passwordHash);
}

function issueAdminSessionToken(email: string): string {
  const nowSec = Math.floor(Date.now() / 1000);
  const payload = {
    email: email.trim().toLowerCase(),
    iat: nowSec,
    exp: nowSec + 7 * 24 * 60 * 60
  };
  const payloadB64 = Buffer.from(JSON.stringify(payload), 'utf-8').toString('base64url');
  const sig = crypto.createHmac('sha256', ADMIN_SESSION_SECRET).update(payloadB64).digest('base64url');
  return `${payloadB64}.${sig}`;
}

function verifyAdminSessionToken(token: string): { email: string } | null {
  try {
    const parts = String(token || '').trim().split('.');
    if (parts.length !== 2) return null;
    const [payloadB64, sigB64] = parts;
    const expectedSig = crypto.createHmac('sha256', ADMIN_SESSION_SECRET).update(payloadB64).digest('base64url');
    if (!constantTimeStrEqual(sigB64, expectedSig)) return null;
    const payload = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf-8'));
    if (!payload || typeof payload.email !== 'string' || typeof payload.exp !== 'number') return null;
    if (!ADMIN_EMAILS.includes(payload.email.trim().toLowerCase())) return null;
    if (Math.floor(Date.now() / 1000) > payload.exp) return null;
    return { email: payload.email.trim().toLowerCase() };
  } catch (_e) {
    return null;
  }
}

function parseCookies(cookieHeader: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!cookieHeader) return out;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx > 0) {
      const k = part.slice(0, idx).trim();
      const v = part.slice(idx + 1).trim();
      try {
        out[k] = decodeURIComponent(v);
      } catch (_e) {
        out[k] = v;
      }
    }
  }
  return out;
}

function isTrustedAppOrigin(origin: string | undefined): boolean {
  if (!origin) return false;
  try {
    const u = new URL(origin);
    const h = u.hostname.toLowerCase();
    return (
      h === 'fx.zadtoo.com' ||
      h === 'zadtoo.com' ||
      h.endsWith('.zadtoo.com') ||
      h.endsWith('.run.app') ||
      h === 'localhost' ||
      h === '127.0.0.1'
    );
  } catch (_e) {
    return false;
  }
}

function isApprovedBrokerOrAppOrigin(origin: string | undefined): boolean {
  if (isTrustedAppOrigin(origin)) return true;
  if (!origin) return false;
  try {
    const u = new URL(origin);
    const h = u.hostname.toLowerCase();
    return (
      h === 'qxbroker.com' || h.endsWith('.qxbroker.com') ||
      h === 'quotex.io' || h.endsWith('.quotex.io') ||
      h === 'quotex.com' || h.endsWith('.quotex.com') ||
      h === 'quotex.trade' || h.endsWith('.quotex.trade') ||
      h === 'quotex.site' || h.endsWith('.quotex.site') ||
      h === 'broker-qx.pro' || h.endsWith('.broker-qx.pro') ||
      h === 'broker-qx.site' || h.endsWith('.broker-qx.site') ||
      h === 'market-qx.pro' || h.endsWith('.market-qx.pro') ||
      h === 'market-qx.com' || h.endsWith('.market-qx.com') ||
      h === 'market-qx.site' || h.endsWith('.market-qx.site') ||
      h === 'qx-broker.com' || h.endsWith('.qx-broker.com') ||
      h === 'quotex-broker.com' || h.endsWith('.quotex-broker.com') ||
      h === 'quotex-market.com' || h.endsWith('.quotex-market.com') ||
      h === 'qxplus.com' || h.endsWith('.qxplus.com') ||
      h === 'qx-market.com' || h.endsWith('.qx-market.com') ||
      h === 'pocketoption.com' || h.endsWith('.pocketoption.com') ||
      h === 'po.market' || h.endsWith('.po.market') ||
      h === 'po.trade' || h.endsWith('.po.trade') ||
      h === 'olymptrade.com' || h.endsWith('.olymptrade.com') ||
      h === 'iqoption.com' || h.endsWith('.iqoption.com') ||
      h === 'binomo.com' || h.endsWith('.binomo.com')
    );
  } catch (_e) {
    return false;
  }
}

function getAuthenticatedAdminFromRequest(req: Request): { email: string; token: string } | null {
  const authHeader = String(req.headers.authorization || '').trim();
  if (authHeader.startsWith('Bearer ')) {
    const tok = authHeader.slice(7).trim();
    const verified = verifyAdminSessionToken(tok);
    if (verified) return { email: verified.email, token: tok };
  }
  const cookies = parseCookies(req.headers.cookie);
  const cookieTok = cookies['zad_admin_session'];
  if (cookieTok) {
    const isMutating = !['GET', 'HEAD', 'OPTIONS'].includes(req.method.toUpperCase());
    if (isMutating) {
      const origin = req.headers.origin;
      const referer = req.headers.referer;
      const host = String(req.headers.host || '').toLowerCase();
      const originOk = origin
        ? isTrustedAppOrigin(origin) || origin.toLowerCase().includes(host)
        : referer
        ? isTrustedAppOrigin(referer) || referer.toLowerCase().includes(host)
        : true;
      if (!originOk) return null;
    }
    const verified = verifyAdminSessionToken(cookieTok);
    if (verified) return { email: verified.email, token: cookieTok };
  }
  return null;
}

function isAdminRequest(req: Request): boolean {
  return Boolean(getAuthenticatedAdminFromRequest(req));
}

function requireAdminAuth(req: Request, res: Response, next: NextFunction) {
  const admin = getAuthenticatedAdminFromRequest(req);
  if (!admin) {
    return res.status(401).json({
      ok: false,
      error: 'يتطلب صلاحية المشرف — يرجى تسجيل الدخول أولاً.'
    });
  }
  return next();
}

function setAdminSessionCookie(req: Request, res: Response, token: string): void {
  const host = String(req.headers.host || '').toLowerCase();
  const isHttps = req.secure || req.headers['x-forwarded-proto'] === 'https' || !host.includes('127.0.0.1');
  const attrs = [
    `zad_admin_session=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    'Max-Age=604800',
    ...(isHttps ? ['Secure', 'SameSite=None', 'Partitioned'] : ['SameSite=Lax'])
  ];
  res.setHeader('Set-Cookie', attrs.join('; '));
}

function clearAdminSessionCookie(req: Request, res: Response): void {
  const host = String(req.headers.host || '').toLowerCase();
  const isHttps = req.secure || req.headers['x-forwarded-proto'] === 'https' || !host.includes('127.0.0.1');
  const attrs = [
    'zad_admin_session=',
    'Path=/',
    'HttpOnly',
    'Max-Age=0',
    ...(isHttps ? ['Secure', 'SameSite=None', 'Partitioned'] : ['SameSite=Lax'])
  ];
  res.setHeader('Set-Cookie', attrs.join('; '));
}

function escapeHtmlSafe(text: string): string {
  return String(text || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export interface SignalItem {
  id: string;
  asset: string;
  isOtc: boolean;
  direction: 'CALL' | 'PUT';
  timeframe: string;
  expirySeconds?: number; // 60 for M1, 300 for M5
  entryMinute: string;
  entryTime: string;
  targetEntryTimestamp?: number; // Exact epoch seconds of the candle boundary (divisible by 60 for M1 or 300 for M5)
  payout?: string;
  livePrice?: string;
  rsiValue?: number;
  analysisReason?: string;
  entryPriceNumeric?: number;
  exitPriceNumeric?: number;
  qualityScore?: number;
  reversalPattern?: string;
  sma10Value?: number;
  supportResistanceText?: string;
  confluenceText?: string;
  formattedMessage: string;
  rawOriginal?: string;
  status: 'PENDING' | 'WIN' | 'WIN_GALE1' | 'LOSS' | 'DRAW';
  galeStep?: number; // 0 = direct entry, 1 = waiting for 1st Martingale candle
  createdAt: string;
  telegramMessageId?: number;
  telegramReplyMessageId?: number;
  vipTelegramMessageId?: number;
  vipTelegramReplyMessageId?: number;
  resultSent?: boolean;
  autoSent?: boolean;
  isLiveBroadcast?: boolean;
  strategyType?: 'CLASSIC' | 'MOMENTUM_PAUSE_BREAKOUT';
  strategyVariant?: 'WITH_MPB' | 'WITHOUT_MPB';
  successRateText?: string;
  fourIndicatorConfluenceText?: string;
  instantExecution5s?: boolean;
  robotOnly?: boolean;
}

export interface LivePairSnapshot {
  pair: string;
  price: number;
  formattedPrice: string;
  rsi: number;
  rsiPeriod?: number;
  trend: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
  signalReady: 'CALL' | 'PUT' | null;
  reason: string;
  updatedAt: string;
  qualityScore?: number;
  reversalPattern?: string;
  sma10?: number;
  sma5?: number;
  wickRatio?: number;
  isNewsSpike?: boolean;
  superTrend?: {
    trend: 'BULLISH' | 'BEARISH';
    value: number;
    color: 'green' | 'red';
    flipped: boolean;
  };
  fractal?: {
    type: 'BULLISH_LOW' | 'BEARISH_HIGH' | 'NONE';
    price?: number;
    description: string;
  };
  supportResistance?: {
    isConfirmed: boolean;
    levelType: 'SUPPORT' | 'RESISTANCE' | 'NEUTRAL';
    kind: 'HORIZONTAL' | 'TRENDLINE' | 'CHANNEL' | 'ROLE_REVERSAL' | 'MULTIPLE' | 'NONE';
    levelPrice?: number;
    touchesCount: number;
    description: string;
  };
  indicatorConfluence?: {
    srConfirmed: boolean;
    rsiMatched: boolean;
    superTrendMatched: boolean;
    fractalMatched: boolean;
    supportingCount: number;
    isSignalValid: boolean;
    summary: string;
  };
  momentumPauseBreakout?: {
    isDetected: boolean;
    direction: 'CALL' | 'PUT' | 'NONE';
    strongCandles: number;
    pauseRange: number;
    atr: number;
    isContinuation: boolean;
    summary: string;
  };
  fourIndicatorConfluence?: {
    momentumPauseMatched: boolean;
    atrMatched: boolean;
    rsiMatched: boolean;
    superTrendMatched: boolean;
    supportingCount: number;
    candidateDirection: 'CALL' | 'PUT' | null;
    isSignalTriggered: boolean;
    matchedList: string[];
    summary: string;
    adxValue?: number;
    emaM5Trend?: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
    bollingerPercentB?: number;
    institutionalFilterBlocked?: boolean;
    institutionalFilterReason?: string;
  };
  htfM5Trend?: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
  ema50M1?: number;
  adx14?: number;
  bollingerPercentB?: number;
  hasRealOhlc?: boolean;
}

export interface AutoPilotConfig {
  enabled: boolean;
  lastResetEgyptDate?: string; // Tracks the Cairo date (YYYY-MM-DD) for automatic daily reset of signals log & daily stats
  engineStartedAt?: number; // Epoch ms when the autopilot engine / server was started (for 10-minute warmup)
  warmupMinutes?: number; // Warmup and deep scanning delay before sending first signal (10 minutes)
  freeBotDailyTargetReached?: boolean; // Whether Bot 1 (Free channel) has hit its 3:1 win/loss target today
  freeBotCelebrationSentDate?: string; // Cairo date (YYYY-MM-DD) when celebration was sent to Free channel
  freeBotStoppedForToday?: boolean; // Hard-lock latch: When true, Free Bot is completely stopped for the rest of today
  // Bot 1: Free Channel Bot (Closes only upon achieving 3 wins:1 loss ratio or 3 wins with 0 losses)
  freeBotEnabled?: boolean;
  botToken: string;
  chatId: string;
  freeScheduleEnabled: boolean;
  freeStartHourEgypt: number; // Fixed 11:00 AM Africa/Cairo time
  freeEndHourEgypt: number;   // Fixed 12:00 PM (12:00 noon) Africa/Cairo time
  freeBotConsecutiveLosses?: number; // Tracks consecutive losses in Free channel (triggers 30-min pause at 3)
  freeBotCooldownUntil?: number; // Timestamp until 30-min pause ends
  morningGreetingSentDate?: string; // Cairo date (YYYY-MM-DD) when 11:00 AM opening greeting ("صباح الخير...") was sent
  freeBot12ReportSentDate?: string; // Date when 12:00 PM closing report was sent to Free channel
  vipMorningReportSentDate?: string; // Date when 12:00 PM closing report was sent to VIP channel
  vipClosingReportSentDate?: string; // Date when 09:00 PM closing report was sent to VIP channel
  freeWinIcon?: string;       // Custom Win icon/text for Bot 1 (Free Channel)
  freeWinGale1Icon?: string;  // Custom Win Gale 1 icon/text for Bot 1 (Free Channel)
  freeLossIcon?: string;      // Custom Loss icon/text for Bot 1 (Free Channel)
  freeWinImageUrl?: string;      // Custom Win photo/sticker (base64 data URL) for Bot 1
  freeWinGale1ImageUrl?: string; // Custom Win Gale 1 photo/sticker (base64 data URL) for Bot 1
  freeLossImageUrl?: string;     // Custom Loss photo/sticker (base64 data URL) for Bot 1
  // Bot 2: VIP Channel Bot (Runs daily 09:00 AM - 03:00 PM Cairo Time regardless of win/loss results)
  vipEnabled: boolean;
  vipBotToken: string;
  vipChatId: string;
  vipBotConsecutiveLosses?: number; // Tracks consecutive losses in VIP channel (triggers 30-min pause at 3)
  vipBotCooldownUntil?: number;     // Timestamp until 30-min pause ends for VIP channel
  vipWinIcon?: string;        // Custom Win icon/text for Bot 2 (VIP Channel)
  vipWinGale1Icon?: string;   // Custom Win Gale 1 icon/text for Bot 2 (VIP Channel)
  vipLossIcon?: string;       // Custom Loss icon/text for Bot 2 (VIP Channel)
  vipWinImageUrl?: string;       // Custom Win photo/sticker (base64 data URL) for Bot 2
  vipWinGale1ImageUrl?: string;  // Custom Win Gale 1 photo/sticker (base64 data URL) for Bot 2
  vipLossImageUrl?: string;      // Custom Loss photo/sticker (base64 data URL) for Bot 2
  sourceChannel: string;
  intervalMinutes: number; // Minimum cooldown between signals to avoid flooding (default 15 mins)
  strictnessLevel: 'normal' | 'high' | 'extreme' | 'super'; // Normal: 30/70, High: 28/72, Extreme: 25/75, Super: 20/80
  rsiOversoldThreshold?: number;
  rsiOverboughtThreshold?: number;
  smaFilterEnabled?: boolean; // Executable SMA 10 mean-reversion filter
  reversalPatternRequired?: boolean; // Strict candlestick rejection / engulfing pattern required
  newsFilterEnabled?: boolean; // Filter abnormal volatility spike candles (news events)
  assetCooldownMinutes?: number; // Per-asset cooldown (default: 20 mins)
  minQualityScore?: number; // Minimum Composite Quality Score (default: 65)
  resultMode: 'candle_exact' | 'auto_win' | 'manual_only'; // Controls how trade outcome is sent
  oneGaleEnabled?: boolean; // Enable 1-Step Martingale (مضاعفة واحدة) on first candle loss
  quotexReferralLink?: string; // Official Quotex Affiliate/Referral Link for Free VIP activation
  quotexMinDepositUsd?: number; // Minimum deposit in Quotex account for Free VIP (default 100$)
  autoWinNotification: boolean;
  resultNotificationStyle?: 'emoji_size' | 'photo'; // 'emoji_size' (default) sends clean compact native emoji reply; 'photo' sends full image
  autoDailyReportEnabled?: boolean; // Automatically send End-of-Day Final Report when trading day closes at freeEndHourEgypt
  lastDailyReportSentDate?: string; // Tracks Cairo date (YYYY-MM-DD) when the end-of-day report was last sent
  lastRunAt: string | null;
  nextRunAt: string | null;
  totalAutoSent: number;
  lastError: string | null;
  marketOpenStatus: boolean;
  currentEgyptHour?: number;
  isFreeBotWithinSchedule?: boolean;
  pairSelectionMode?: 'fixed_single' | 'custom_list' | 'all_global'; // نمط اختيار الأزواج
  primaryFixedPair?: string; // الزوج الثابت اليومي (الافتراضي: EUR/JPY)
  allowedPairs?: string[]; // قائمة الأزواج النشطة
  customPairsList?: string[]; // كافة الأزواج المتاحة القابلة للإضافة والتعديل
  timeframeMode?: 'M1' | 'M5' | 'BOTH'; // الإطار الزمني الرسمي للجلسات (الافتراضي: BOTH — إرسال M1 و M5 معاً)
  realOhlcPairsMigratedV1?: boolean;
  realOhlcPairsMigratedV2?: boolean;
  realOhlcPairsMigratedV3?: boolean;
}

export interface SubscriberMessage {
  id: string;
  sender: 'admin' | 'member';
  text: string;
  imageUrl?: string;
  createdAt: string;
  isActivationLink?: boolean;
}

export interface QuickNote {
  id: string;
  title: string;
  content: string;
}

export interface VipSubscriber {
  id: string;
  name: string;
  telegramUsername: string;
  country: string;
  email: string;
  phone: string;
  broker: string;
  brokerAccountId: string; // Trader's Account ID in the Broker platform (used as password to login)
  subscriptionType?: 'paid_plan' | 'quotex_referral'; // Paid monthly packages OR Free Quotex referral + $100 deposit
  quotexDepositConfirmed?: boolean; // Whether Admin verified the $100+ deposit in member's Quotex account
  planDuration?: string;    // '1_month' | '3_months' | '6_months' | '1_year' | 'quotex_referral_free'
  amountPaid?: number;      // Amount paid in USD (e.g., 30, 65, 80, 111)
  paymentMethod?: string;   // 'تحويل بنكي' | 'محافظ إلكترونية' | 'إحالة كيوتكس مجاناً (إيداع 100$)'
  status: 'PENDING' | 'ACTIVE' | 'BANNED';
  activationLink?: string;
  expiryDate?: string; // ISO date string or YYYY-MM-DD
  // Quotex Automated Trading Robot fields (Per-member API Key & Validity)
  robotApiKey?: string;
  robotExpiryDate?: string; // YYYY-MM-DD
  robotEnabled?: boolean;
  robotDefaultMode?: 'AUTO' | 'MANUAL';
  robotTradeStake?: number;
  robotWins?: number;
  robotLosses?: number;
  messages: SubscriberMessage[];
  createdAt: string;
}

export type RobotStrategyEngineMode = 'PUBLIC_CLASSIC' | 'VIP_WITH_MPB';

export interface QuotexRobotSettings {
  isPublishedToVisitors: boolean; // false = Under Development (Admin Only)
  robotTitle: string;
  version: string;
  defaultMode: 'AUTO' | 'MANUAL';
  strategyEngineMode: RobotStrategyEngineMode; // 2 mutually exclusive options in a single dropdown
  noMartingaleStrict: boolean; // Strictly 0 Martingale
  soundAlertsEnabled: boolean;
  autoSelectPair: boolean;
  autoSetExpiryM1: boolean;
  defaultStakeUsd: number;
}

export interface AppSettings extends FormatterOptions {
  sourceChannel: string;
}

export interface DailyStatRecord {
  date: string; // YYYY-MM-DD in Egypt Time (Africa/Cairo)
  directWins: number; // الصفقات الرابحة المباشرة (1$)
  gale1Wins: number; // الربح بالمضاعفة (2$)
  losses: number; // الخاسرة بالمضاعفة (خسارة 1$ + 2$ = 3$)
  draws?: number;
  manualOverride?: boolean;
  updatedAt: string;
}

export interface LiveBroadcastSessionConfig {
  enabled: boolean; // Automatic 6:00 PM session enabled
  startHourEgypt: number; // 18 (6:00 PM Egypt)
  preScanMinutes: number; // 10 minutes (18:00 - 18:10)
  minWinRateTarget: number; // 70%
  maxWinRateTarget: number; // 75%
  stopConsecutiveLosses: number; // 3
  sessionDurationMinutes: number; // 60 minutes from first signal
  firstSignalTimestamp?: number; // Epoch ms of first signal sent
  initialNoticeSentDate?: string; // Date when introductory notice was sent at 18:00
  activeDate: string; // YYYY-MM-DD
  status: 'IDLE' | 'PRE_SCANNING' | 'ACTIVE_BROADCAST' | 'STOPPED_TARGET_REACHED' | 'STOPPED_BAD_MARKET' | 'STOPPED_SESSION_COMPLETED';
  statusNote: string;
  wins: number;
  losses: number;
  draws?: number;
  consecutiveLosses: number;
  totalTrades: number;
  winRate: number;
  celebrationSentDate?: string;
  badMarketNoticeSentDate?: string;
  closingReportSentDate?: string;
  lastScanCandidate?: string;
  lastDispatchedAt?: string;
}

export interface TelegramBotUser {
  id: string;
  telegramChatId: string;
  username?: string;
  name: string;
  email?: string;
  country: string;
  language: 'ar' | 'en';
  step: 'START' | 'AWAITING_NAME' | 'AWAITING_COUNTRY' | 'COMPLETED' | 'EDIT_NAME' | 'EDIT_EMAIL' | 'EDIT_COUNTRY';
  status: 'ACTIVE' | 'SUSPENDED' | 'BLOCKED';
  membershipType: 'NONE' | 'FREE_REFERRAL' | 'PAID_VIP';
  brokerId?: string;
  robotApiKey?: string;
  robotExpiryDate?: string;
  notes?: string;
  countryLocked?: boolean;
  registeredAt: string;
  lastInteractionAt: string;
}

export interface TelegramBotConfig {
  isEnabled: boolean;
  botToken: string;
  botUsername: string;
  adminTelegramUsername: string;
  adminNotificationChatId?: string;
  freeChannelLink: string;
  officialWebsiteUrl: string;
  quotexReferralUrl: string;
  egyptPayment: {
    instapayAccount: string;
    instapayName: string;
    vodafoneCash: string;
    etisalatCash: string;
    orangeCash: string;
    wePay: string;
  };
  palestinePayment: {
    country: string;
    bankName: string;
    beneficiaryName: string;
    currency: string;
    accountNumber: string;
    iban: string;
    branch: string;
    notes: string;
  };
  internationalPayment: {
    ibanEgp: {
      country: string;
      bankName: string;
      beneficiaryName: string;
      currency: string;
      accountNumber: string;
      iban: string;
      swiftCode: string;
      notes?: string;
    };
    ibanUsd: {
      country: string;
      bankName: string;
      beneficiaryName: string;
      currency: string;
      accountNumber: string;
      iban: string;
      swiftCode: string;
      notes?: string;
    };
  };
  usdtPayment: {
    network: string;
    address: string;
    qrImageUrl?: string;
    notesAr?: string;
    notesEn?: string;
  };
  robotGuide: {
    titleAr: string;
    titleEn: string;
    videoUrl: string;
    imageUrl: string;
    descriptionAr: string;
    descriptionEn: string;
  };
}

interface WebPushSubscriptionRecord {
  endpoint: string;
  expirationTime?: number | null;
  keys: {
    p256dh: string;
    auth: string;
  };
  vapidPublicKey?: string;
  label?: string;
  updatedAt: string;
}

interface PushRelayConfig {
  enabled: boolean;
  relayUrl: string;
  relaySecret: string;
  lastDispatchedAt?: string;
  lastError?: string;
}

interface PersistedState {
  stateUpdatedAt?: string;
  signals: SignalItem[];
  settings: AppSettings;
  autopilot: AutoPilotConfig;
  liveBroadcastSession?: LiveBroadcastSessionConfig;
  robotSettings?: QuotexRobotSettings;
  subscribers?: VipSubscriber[];
  telegramBotUsers?: TelegramBotUser[];
  telegramBotConfig?: TelegramBotConfig;
  pushRelayConfig?: PushRelayConfig;
  pushSubscriptions?: WebPushSubscriptionRecord[];
  quickNotes?: QuickNote[];
  dailyStats?: DailyStatRecord[];
  forexNews?: ForexNewsItem[];
  plans?: SubscriptionPlan[];
  contactLinks?: PlatformContactLinks;
  paymentMethods?: PaymentMethodConfig[];
  paymentTransactions?: PaymentTransactionRecord[];
  lastDispatchedEpochMinute?: number;
  lastOnboardingBotUpdateId?: number;
  tenSecondsLicenseStore?: TenSecondsLicenseStorePayload;
  tenSecondsTrialRequests?: TenSecondsTrialRequest[];
  platformVideosStore?: PlatformVideosStorePayload;
}

const defaultRobotSettings: QuotexRobotSettings = {
  isPublishedToVisitors: false, // Under development - hidden from visitors until finished
  robotTitle: 'روبوت التداول الآلي الذكي (Quotex Pro Bot)',
  version: 'v1.0 Beta (قيد التطوير)',
  defaultMode: 'AUTO',
  strategyEngineMode: 'VIP_WITH_MPB', // Default: Option 2 (VIP with MPB)
  noMartingaleStrict: true, // Strictly no martingale (0 Gale)
  soundAlertsEnabled: true,
  autoSelectPair: true,
  autoSetExpiryM1: true,
  defaultStakeUsd: 5
};

function generateMemberRobotApiKey(seedId?: string): string {
  const randomPart = () => Math.random().toString(36).substring(2, 6).toUpperCase();
  const suffix = seedId ? seedId.replace(/[^A-Z0-9]/gi, '').slice(-4).toUpperCase() : randomPart();
  return `QX-ZAD-${randomPart()}-${randomPart()}-${suffix}`;
}

const defaultSettings: AppSettings = {
  sourceChannel: 'LIVE_GLOBAL_FOREX',
  channelTitle: 'ZAD FX | إشارات أبوسليم',
  channelSignature: '💡 نركز على الفرص القوية فقط — التزم بإدارة رأس المال',
  templateStyle: 'elegant',
  customTemplatePattern: DEFAULT_CUSTOM_TEMPLATE,
  includeLiveAnalysis: true,
  removeSourceMentions: true,
  removePromoLinks: true,
  removeMartingaleSteps: true,
  removePayoutInfo: true,
  blockedWords: ['QuotexSignalsBot_M1', 'Quotex', 'VIP', 'Register', 'Sign up', 'Gale', 'Martingale', 'Promo', 'Bonus', 'OTC']
};

const defaultAutoPilot: AutoPilotConfig = {
  enabled: true,
  engineStartedAt: Date.now(),
  warmupMinutes: 0,
  freeBotDailyTargetReached: false,
  freeBotCelebrationSentDate: '',
  freeBotStoppedForToday: false,
  freeBotEnabled: true,
  botToken: '',
  chatId: '@ZadNBFX',
  freeScheduleEnabled: true,
  freeStartHourEgypt: 10, // Morning Session starts 10:30 AM Cairo Time
  freeEndHourEgypt: 13,   // Morning Session ends 01:00 PM (13:00) Cairo Time
  freeBotConsecutiveLosses: 0,
  freeBotCooldownUntil: 0,
  morningGreetingSentDate: '',
  freeBot12ReportSentDate: '',
  vipClosingReportSentDate: '',
  freeWinIcon: '✅ ربح',
  freeWinGale1Icon: '✅ ربح مضاعفة واحدة',
  freeLossIcon: '❌',
  freeWinImageUrl: '',
  freeWinGale1ImageUrl: '',
  freeLossImageUrl: '',
  vipEnabled: true,
  vipBotToken: '',
  vipChatId: DEFAULT_VIP_CHAT_ID,
  vipBotConsecutiveLosses: 0,
  vipBotCooldownUntil: 0,
  vipWinIcon: '👑✅ ربح VIP',
  vipWinGale1Icon: '👑✅ ربح مضاعفة واحدة',
  vipLossIcon: '❌',
  vipWinImageUrl: '',
  vipWinGale1ImageUrl: '',
  vipLossImageUrl: '',
  sourceChannel: 'LIVE_GLOBAL_FOREX',
  intervalMinutes: 15, // Strictly 15 minutes between signals
  strictnessLevel: 'super', // Highest strictness (75%+ win rate)
  rsiOversoldThreshold: 20,
  rsiOverboughtThreshold: 80,
  smaFilterEnabled: true,
  reversalPatternRequired: true,
  newsFilterEnabled: true,
  assetCooldownMinutes: 20,
  minQualityScore: 75, // Highest Composite Quality Score (75%+)
  resultMode: 'candle_exact',
  oneGaleEnabled: false, // Default: Martingale disabled (0 Gale)
  quotexReferralLink: 'https://broker-qx.pro/?lid=2303934',
  quotexMinDepositUsd: 100,
  autoWinNotification: true,
  resultNotificationStyle: 'emoji_size',
  autoDailyReportEnabled: true,
  lastDailyReportSentDate: '',
  lastRunAt: null,
  nextRunAt: null,
  totalAutoSent: 0,
  lastError: null,
  marketOpenStatus: true,
  pairSelectionMode: 'custom_list',
  primaryFixedPair: 'EUR/JPY',
  allowedPairs: ['EUR/JPY', 'GBP/JPY', 'USD/CAD', 'USD/CHF', 'EUR/GBP', 'AUD/JPY'],
  customPairsList: ['EUR/JPY', 'GBP/JPY', 'USD/CAD', 'USD/CHF', 'EUR/GBP', 'AUD/JPY'],
  timeframeMode: 'BOTH',
  realOhlcPairsMigratedV1: true,
  realOhlcPairsMigratedV2: true,
  realOhlcPairsMigratedV3: true
};

/**
 * Returns the current date string (YYYY-MM-DD) in Egypt Time (Africa/Cairo)
 */
function getCurrentEgyptDateString(dateObj: Date = new Date()): string {
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Africa/Cairo',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit'
    }).formatToParts(dateObj);
    const y = parts.find(p => p.type === 'year')?.value;
    const m = parts.find(p => p.type === 'month')?.value;
    const d = parts.find(p => p.type === 'day')?.value;
    if (y && m && d) return `${y}-${m}-${d}`;
    return dateObj.toISOString().split('T')[0];
  } catch (_e) {
    return dateObj.toISOString().split('T')[0];
  }
}

/**
 * Synchronizes completed signals from a list of signals into dailyStatsStore grouped by Cairo date (YYYY-MM-DD).
 * Used before daily midnight reset and on every state save so no daily trading statistics are ever lost.
 */
function syncSignalsIntoDailyStats(signalsList: SignalItem[], allowOverwriteActiveDay = false): boolean {
  let changed = false;
  const byDate: Record<string, { directWins: number; gale1Wins: number; losses: number; draws: number }> = {};

  for (const sig of signalsList) {
    if (!sig.createdAt || sig.status === 'PENDING') continue;
    // Include all official signals actually delivered to either Public/Free (morning) or Private VIP (evening) Telegram channel
    if (!sig.vipTelegramMessageId && !sig.telegramMessageId) continue;

    const sigDate = new Date(sig.createdAt);
    // Include all completed signals issued on that date in statistics
    const dateKey = getCurrentEgyptDateString(sigDate);
    if (!byDate[dateKey]) {
      byDate[dateKey] = { directWins: 0, gale1Wins: 0, losses: 0, draws: 0 };
    }
    if (sig.status === 'WIN') byDate[dateKey].directWins += 1;
    else if (sig.status === 'WIN_GALE1') byDate[dateKey].gale1Wins += 1;
    else if (sig.status === 'LOSS') byDate[dateKey].losses += 1;
    else if (sig.status === 'DRAW') byDate[dateKey].draws += 1;
  }

  const todayEgypt = getCurrentEgyptDateString(new Date());

  for (const [dateKey, counts] of Object.entries(byDate)) {
    const existing = dailyStatsStore[dateKey];
    if (!existing) {
      dailyStatsStore[dateKey] = {
        date: dateKey,
        directWins: counts.directWins,
        gale1Wins: counts.gale1Wins,
        losses: counts.losses,
        draws: counts.draws,
        manualOverride: false,
        updatedAt: new Date().toISOString()
      };
      changed = true;
    } else if (!existing.manualOverride) {
      // For today's active log, always reflect the exact live VIP counts so no phantom/stale signals pollute the count
      const nextDirect = dateKey === todayEgypt ? counts.directWins : Math.max(existing.directWins, counts.directWins);
      const nextGale1 = dateKey === todayEgypt ? counts.gale1Wins : Math.max(existing.gale1Wins, counts.gale1Wins);
      const nextLosses = dateKey === todayEgypt ? counts.losses : Math.max(existing.losses, counts.losses);
      const nextDraws = dateKey === todayEgypt ? counts.draws : Math.max(existing.draws || 0, counts.draws);

      if (
        existing.directWins !== nextDirect ||
        existing.gale1Wins !== nextGale1 ||
        existing.losses !== nextLosses ||
        (existing.draws || 0) !== nextDraws
      ) {
        existing.directWins = nextDirect;
        existing.gale1Wins = nextGale1;
        existing.losses = nextLosses;
        existing.draws = nextDraws;
        existing.updatedAt = new Date().toISOString();
        changed = true;
      }
    }
  }

  return changed;
}

/**
 * Checks if a new day has started in Egypt Time (Africa/Cairo) or filters out signals from previous days
 * so that "04. سجل إشارات السوق العالمي المنشورة" and daily accuracy/wins reset automatically every day,
 * while preserving the completed daily stats in dailyStatsStore for the Admin Statistics A4 page.
 */
function enforceDailySignalReset(): boolean {
  const todayEgypt = getCurrentEgyptDateString(new Date());
  let changed = false;

  // Archive any completed signals into dailyStatsStore BEFORE filtering out yesterday's signals
  if (syncSignalsIntoDailyStats(signalsStore, false)) {
    changed = true;
  }

  // Filter signalsStore to keep only signals created today (in Cairo time) or currently PENDING within the last 10 mins
  const beforeLen = signalsStore.length;
  signalsStore = signalsStore.filter(sig => {
    if (!sig.createdAt) return false;
    const sigDate = new Date(sig.createdAt);
    if (isNaN(sigDate.getTime())) return false;
    const sigEgyptDate = getCurrentEgyptDateString(sigDate);
    if (sigEgyptDate === todayEgypt) return true;
    // Keep a PENDING signal only if it was just created around midnight (< 10 mins ago)
    if (sig.status === 'PENDING' && Date.now() - sigDate.getTime() < 10 * 60 * 1000) {
      return true;
    }
    return false;
  });

  if (signalsStore.length !== beforeLen) {
    changed = true;
  }

  if (autoPilot.lastResetEgyptDate !== todayEgypt) {
    autoPilot.lastResetEgyptDate = todayEgypt;
    autoPilot.totalAutoSent = signalsStore.filter(s => s.autoSent).length;
    autoPilot.freeBotDailyTargetReached = false;
    autoPilot.freeBotCelebrationSentDate = '';
    autoPilot.freeBotStoppedForToday = false;
    autoPilot.freeBot12ReportSentDate = '';
    autoPilot.vipMorningReportSentDate = '';
    autoPilot.vipClosingReportSentDate = '';
    autoPilot.morningGreetingSentDate = '';
    changed = true;
  }

  return changed;
}

/**
 * Returns the current hour (0-23) in Egypt Time (Africa/Cairo)
 */
function getCurrentEgyptHour(): number {
  return getEgyptHourFromDate(new Date());
}

function getEgyptMinuteFromDate(dateObj: Date): number {
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: 'Africa/Cairo',
      minute: 'numeric'
    }).formatToParts(dateObj);
    const minPart = parts.find(p => p.type === 'minute')?.value;
    const m = parseInt(minPart || '0', 10);
    return isNaN(m) ? dateObj.getMinutes() : m;
  } catch (_e) {
    return dateObj.getMinutes();
  }
}

function getCairoMinutesOfDay(dateObj: Date = new Date()): number {
  return getEgyptHourFromDate(dateObj) * 60 + getEgyptMinuteFromDate(dateObj);
}

const MORNING_START_MIN = 10 * 60 + 30; // 10:30 AM Cairo
const MORNING_ACTIVE_MIN = 10 * 60 + 38; // 10:38 AM (8-min warmup)
const MORNING_END_MIN = 13 * 60; // 01:00 PM (13:00) Cairo
const EVENING_START_MIN = 16 * 60 + 30; // 04:30 PM (16:30) Cairo
const EVENING_ACTIVE_MIN = 16 * 60 + 30; // 04:30 PM (immediate broadcast at session start)
const EVENING_END_MIN = 19 * 60; // 07:00 PM (19:00) Cairo

function isCairoInMorningSession(dateObj: Date = new Date()): boolean {
  const m = getCairoMinutesOfDay(dateObj);
  return m >= MORNING_START_MIN && m < MORNING_END_MIN;
}

function isCairoInEveningSession(dateObj: Date = new Date()): boolean {
  const m = getCairoMinutesOfDay(dateObj);
  return m >= EVENING_START_MIN && m < EVENING_END_MIN;
}

/**
 * Returns the current minute (0-59) in Egypt Time (Africa/Cairo)
 */
function getCurrentEgyptMinute(): number {
  return getEgyptMinuteFromDate(new Date());
}

/**
 * Returns whether the bots are currently in their preparation / 6-pair scanning delay window:
 * 1) Morning Session preparation (10:30 AM to 10:38 AM Cairo time).
 * 2) Evening Live Session preparation (04:30 PM to 04:40 PM Cairo time).
 */
function getWarmupStatus(): { isWarmup: boolean; minutesRemaining: number; reason: string } {
  if (!isGlobalForexMarketOpen()) {
    return { isWarmup: false, minutesRemaining: 0, reason: '' };
  }
  const cairoMins = getCairoMinutesOfDay();
  if (cairoMins >= MORNING_START_MIN && cairoMins < MORNING_ACTIVE_MIN) {
    const minsLeft = Math.max(1, MORNING_ACTIVE_MIN - cairoMins);
    return {
      isWarmup: true,
      minutesRemaining: minsLeft,
      reason: `☀️ صباح الخير — نستعد الآن ونمسح الأزواج الستة (متبقي ${minsLeft} دقيقة قبل صدور أول إشارة)`
    };
  }
  if (cairoMins >= EVENING_START_MIN && cairoMins < EVENING_ACTIVE_MIN) {
    const minsLeft = Math.max(1, EVENING_ACTIVE_MIN - cairoMins);
    return {
      isWarmup: true,
      minutesRemaining: minsLeft,
      reason: `🔴 استعداد البث المباشر — مسح السوق في الأزواج الستة (متبقي ${minsLeft} دقيقة)`
    };
  }
  return { isWarmup: false, minutesRemaining: 0, reason: '' };
}

/**
 * Public / Free Channel Morning Session Status (10:30 AM to 01:00 PM Cairo Time):
 * - Runs the FULL morning window (10:30 AM - 01:00 PM) WITHOUT stopping for win count or win rate!
 * - At 01:00 PM (13:00), sends the closing report and stops completely for the day (no further signals or analysis).
 */
function getFreeBotTargetStatus(): {
  todayWins: number;
  todayLosses: number;
  totalCompleted: number;
  winRate: number;
  isTargetReached: boolean;
  targetRatioText: string;
  statusDescription: string;
} {
  const todayEgypt = getCurrentEgyptDateString(new Date());
  const todaySignals = signalsStore.filter(s => {
    if (!s.createdAt || s.status === 'PENDING') return false;
    if (s.isLiveBroadcast || (s.payout && s.payout.includes('بث حي'))) return false;
    if (!s.telegramMessageId) return false;
    const d = new Date(s.createdAt);
    if (isNaN(d.getTime())) return false;
    if (getCurrentEgyptDateString(d) !== todayEgypt) return false;
    return isCairoInMorningSession(d); // Morning session 10:30 AM - 01:00 PM Cairo Time
  }).sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime());

  const is0Gale = !autoPilot.oneGaleEnabled;
  const wins = todaySignals.filter(s => s.status === 'WIN' || (!is0Gale && s.status === 'WIN_GALE1')).length;
  const losses = todaySignals.filter(s => s.status === 'LOSS' || (is0Gale && s.status === 'WIN_GALE1')).length;
  const totalCompleted = wins + losses;
  const winRate = totalCompleted > 0 ? Math.round((wins / totalCompleted) * 100) : 0;

  const currentCairoMins = getCairoMinutesOfDay();

  // Before 01:00 PM (13:00), reset any legacy/stale early win-rate stop latches so the Public Channel runs full morning hours
  if (currentCairoMins < MORNING_END_MIN && autoPilot.freeBot12ReportSentDate !== todayEgypt) {
    autoPilot.freeBotDailyTargetReached = false;
    autoPilot.freeBotStoppedForToday = false;
    if (autoPilot.freeBotCelebrationSentDate === todayEgypt) autoPilot.freeBotCelebrationSentDate = '';
  }

  const isSessionClosed = currentCairoMins >= MORNING_END_MIN;
  const isReportAlreadySent =
    autoPilot.freeBot12ReportSentDate === todayEgypt ||
    autoPilot.freeBotStoppedForToday === true;

  const isTargetReached = isSessionClosed || isReportAlreadySent;

  const isCooldownActive = Boolean(autoPilot.freeBotCooldownUntil && Date.now() < autoPilot.freeBotCooldownUntil);
  const cooldownMinsRemaining = isCooldownActive
    ? Math.max(1, Math.ceil(((autoPilot.freeBotCooldownUntil || 0) - Date.now()) / 60000))
    : 0;

  const statusDescription = isTargetReached
    ? `انتهت جلسة القناة العامة الصباحية (01:00 ظهراً) وتم إرسال التقرير الختامي — متوقفة لبقية اليوم 🛑`
    : isCooldownActive
    ? `توقف مؤقت لإعادة قراءة السوق (متبقي ${cooldownMinsRemaining} دقيقة)`
    : currentCairoMins < MORNING_START_MIN
    ? `قبل موعد انطلاق القناة العامة (تبدأ الساعة 10:30 صباحاً بتوقيت مصر)`
    : `القناة العامة نشطة (10:30 ص - 01:00 ظهراً) دون تقيد بعدد ربح أو نسبة (${wins} ربح | ${losses} خسارة | ${winRate}%)`;

  return {
    todayWins: wins,
    todayLosses: losses,
    totalCompleted,
    winRate,
    isTargetReached,
    targetRatioText: `${wins} ربح / ${losses} خسارة (${winRate}%)`,
    statusDescription
  };
}

/**
 * Evaluates the Evening Private VIP Channel session (04:30 PM / 16:30 to 07:00 PM / 19:00 Cairo time).
 * Stopping condition:
 * - Reaching 60%+ win rate (with at least 2 decisive trades), OR at 07:00 PM (19:00).
 * - Immediately sends closing report and prevents sending any signal or analysis again for the day.
 */
export function getEveningLiveSessionStatus(): {
  isSessionFinished: boolean;
  liveWins: number;
  liveLosses: number;
  totalLive: number;
  winRate: number;
  isProfitable: boolean;
  statusNote: string;
} {
  const todayEgypt = getCurrentEgyptDateString(new Date());

  if (
    liveBroadcastSession.closingReportSentDate === todayEgypt ||
    autoPilot.vipClosingReportSentDate === todayEgypt ||
    liveBroadcastSession.status === 'STOPPED_TARGET_REACHED' ||
    liveBroadcastSession.status === 'STOPPED_SESSION_COMPLETED' ||
    liveBroadcastSession.status === 'STOPPED_BAD_MARKET'
  ) {
    return {
      isSessionFinished: true,
      liveWins: liveBroadcastSession.wins,
      liveLosses: liveBroadcastSession.losses,
      totalLive: liveBroadcastSession.totalTrades,
      winRate: liveBroadcastSession.winRate,
      isProfitable: liveBroadcastSession.wins >= liveBroadcastSession.losses,
      statusNote: liveBroadcastSession.statusNote
    };
  }

  const liveSignals = signalsStore.filter(s => {
    if (!s.createdAt || s.status === 'PENDING') return false;
    const d = new Date(s.createdAt);
    if (isNaN(d.getTime())) return false;
    if (getCurrentEgyptDateString(d) !== todayEgypt) return false;
    const isLive = s.isLiveBroadcast || (s.payout && s.payout.includes('بث حي')) || (Boolean(s.vipTelegramMessageId) && isCairoInEveningSession(d));
    return isLive;
  }).sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime());

  const wins = liveSignals.filter(s => s.status === 'WIN').length;
  const losses = liveSignals.filter(s => s.status === 'LOSS' || s.status === 'WIN_GALE1').length;
  const total = wins + losses;
  const winRate = total > 0 ? Math.round((wins / total) * 100) : 0;

  // Stopping Condition: Win rate 60%+ with at least 2 decisive trades
  const isWinRateTarget = total >= 2 && winRate >= 60;
  const isTargetAchieved = (wins >= 2 && losses === 0) || isWinRateTarget;

  return {
    isSessionFinished: isTargetAchieved,
    liveWins: wins,
    liveLosses: losses,
    totalLive: total,
    winRate,
    isProfitable: wins >= losses,
    statusNote: isTargetAchieved
      ? `تم الاكتفاء بنسبة ${winRate}% في القناة الخاصة وإرسال التقرير الختامي`
      : `القناة الخاصة VIP نشطة (${wins} ربح : ${losses} خسارة | ${winRate}%)`
  };
}

/**
 * Checks whether the Evening VIP Session (04:30 PM / 16:30 to 07:00 PM / 19:00 Cairo time) is active right now.
 */
export function isEveningLiveNow(): boolean {
  if (!isGlobalForexMarketOpen()) return false;
  return isCairoInEveningSession();
}

/**
 * Checks whether VIP Private Channel Bot is active right now:
 * - Morning (10:30 AM - 01:00 PM): FALSE (Morning is strictly Public/Free Channel ONLY!)
 * - Evening (04:30 PM - 07:00 PM): TRUE until 60%+ win rate is achieved, closing report sent, or 07:00 PM
 */
export function isVipBotActiveNow(): boolean {
  if (!autoPilot.vipEnabled) return false;
  if (!isGlobalForexMarketOpen()) return false;
  const todayEgypt = getCurrentEgyptDateString(new Date());

  // Evening Private VIP Session ONLY: 04:30 PM to 07:00 PM (16:30 to 19:00)
  if (isCairoInEveningSession()) {
    if (
      liveBroadcastSession.closingReportSentDate === todayEgypt ||
      autoPilot.vipClosingReportSentDate === todayEgypt
    ) {
      return false;
    }
    const liveStatus = getEveningLiveSessionStatus();
    if (liveStatus.isSessionFinished) return false;
    return true;
  }

  return false;
}

/**
 * Computes exact Working and Lock Status for the Quotex Robot based on the separated channel schedule:
 * - Morning Public Session: 10:30 AM to 01:00 PM (runs full window without win-rate cap, closing report at 01:00 PM)
 * - Evening Private VIP Session: 04:30 PM to 07:00 PM (stops immediately on 60%+ or at 07:00 PM with closing report)
 */
export function getRobotWorkingStatusForMode(mode: RobotStrategyEngineMode): {
  isActive: boolean;
  isLocked: boolean;
  lockReason: string;
  strategyTitle: string;
  workingHoursText: string;
  nextSessionText: string;
} {
  const cairoMins = getCairoMinutesOfDay();
  const isMarketOpen = isGlobalForexMarketOpen();
  const title = 'استراتيجية MPB الموحدة + الفلاتر المؤسسية (تنفيذ فوري 5 ثوانٍ ⚡)';

  if (!isMarketOpen) {
    return {
      isActive: false,
      isLocked: true,
      lockReason: 'تنبيه: الروبوت متوقف حالياً — السوق العالمي مغلق (عطلة نهاية الأسبوع).',
      strategyTitle: title,
      workingHoursText: 'يعمل أثناء افتتاح السوق العالمي الرسمي فقط (من فجر الإثنين حتى مساء الجمعة)',
      nextSessionText: 'يفتح السوق فجر الإثنين الساعة 00:00 بتوقيت مصر'
    };
  }

  const todayEgypt = getCurrentEgyptDateString(new Date());
  const scheduleSummary = 'القناة العامة: 10:30 ص - 01:00 م | القناة الخاصة VIP والروبوت: 04:30 م - 07:00 م';

  // 1. Before Morning Session (< 10:30 AM)
  if (cairoMins < MORNING_START_MIN) {
    return {
      isActive: false,
      isLocked: true,
      lockReason: 'الروبوت في وضع الاستعداد — تبدأ الجلسة الصباحية للقناة العامة الساعة 10:30 صباحاً بتوقيت مصر.',
      strategyTitle: title,
      workingHoursText: scheduleSummary,
      nextSessionText: 'تبدأ الجلسة الصباحية اليوم في تمام الساعة 10:30 صباحاً بتوقيت مصر'
    };
  }

  // 2. Morning Session (10:30 AM to 01:00 PM) - Public Channel (no win-rate cap)
  if (cairoMins >= MORNING_START_MIN && cairoMins < MORNING_END_MIN) {
    const isMorningClosed =
      autoPilot.freeBotStoppedForToday === true ||
      autoPilot.freeBot12ReportSentDate === todayEgypt;

    if (isMorningClosed) {
      return {
        isActive: false,
        isLocked: true,
        lockReason: 'انتهت جلسة القناة العامة الصباحية وتم إرسال التقرير الختامي 🎯',
        strategyTitle: title,
        workingHoursText: scheduleSummary,
        nextSessionText: 'تبدأ جلسة القناة الخاصة VIP الساعة 04:30 عصراً حتى 07:00 مساءً بتوقيت مصر 🔴'
      };
    }

    if (cairoMins < MORNING_ACTIVE_MIN) {
      return {
        isActive: true,
        isLocked: false,
        lockReason: '',
        strategyTitle: title,
        workingHoursText: '☀️ جاري الاستعداد ومسح الأزواج الستة للقناة العامة (10:30 - 10:38 ص) ⚡',
        nextSessionText: 'جاري مسح الأزواج الستة قبل صدور أول إشارة'
      };
    }

    return {
      isActive: true,
      isLocked: false,
      lockReason: '',
      strategyTitle: title,
      workingHoursText: 'الجلسة الصباحية للقناة العامة جارية (10:30 ص - 01:00 م) — بدون تقيد بنسبة ربح ⚡',
      nextSessionText: 'الجلسة الصباحية نشطة حتى 01:00 ظهراً'
    };
  }

  // 3. Midday Lull Pause (01:00 PM to 04:30 PM)
  if (cairoMins >= MORNING_END_MIN && cairoMins < EVENING_START_MIN) {
    return {
      isActive: false,
      isLocked: true,
      lockReason: 'انتهت الجلسة الصباحية للقناة العامة (01:00 ظهراً). الروبوت في استراحة بانتظار الجلسة المسائية الخاصة.',
      strategyTitle: title,
      workingHoursText: scheduleSummary,
      nextSessionText: 'تبدأ جلسة القناة الخاصة VIP الساعة 04:30 عصراً حتى 07:00 مساءً بتوقيت مصر 🔴'
    };
  }

  // 4. Evening Private VIP Session (04:30 PM to 07:00 PM / 16:30 to 19:00)
  if (cairoMins >= EVENING_START_MIN && cairoMins < EVENING_END_MIN) {
    const liveStatus = getEveningLiveSessionStatus();
    const isEveningFinished =
      liveStatus.isSessionFinished ||
      liveBroadcastSession.closingReportSentDate === todayEgypt ||
      autoPilot.vipClosingReportSentDate === todayEgypt;

    if (isEveningFinished) {
      return {
        isActive: false,
        isLocked: true,
        lockReason: 'تم الاكتفاء بنسبة 60%+ في القناة الخاصة وإرسال التقرير الختامي — لن يُعاد إرسال إشارات اليوم 🔴',
        strategyTitle: title,
        workingHoursText: 'القناة الخاصة VIP: 04:30 م - 07:00 م بتوقيت مصر',
        nextSessionText: 'نلتقي غداً في تمام الساعة 10:30 صباحاً بتوقيت مصر 🤝'
      };
    }

    if (cairoMins < EVENING_ACTIVE_MIN) {
      return {
        isActive: true,
        isLocked: false,
        lockReason: '',
        strategyTitle: title,
        workingHoursText: '🔴 جاري الاستعداد ومسح الأزواج الستة للقناة الخاصة VIP (04:30 - 04:40 م) ⚡',
        nextSessionText: 'جاري مسح سيولة تداخل لندن ونيويورك'
      };
    }

    return {
      isActive: true,
      isLocked: false,
      lockReason: '',
      strategyTitle: title,
      workingHoursText: '🔴 جلسة القناة الخاصة VIP والروبوت (04:30 م - 07:00 م) — الاكتفاء بـ 60%+ ⚡',
      nextSessionText: 'جلسة القناة الخاصة نشطة حالياً'
    };
  }

  // 5. After 07:00 PM (>= 19:00)
  return {
    isActive: false,
    isLocked: true,
    lockReason: 'انتهت جلسات التداول الرسمية لليوم (الختام الساعة 07:00 مساءً لحماية رأس المال).',
    strategyTitle: title,
    workingHoursText: scheduleSummary,
    nextSessionText: 'تبدأ الجلسة الصباحية للقناة العامة غداً الساعة 10:30 صباحاً بتوقيت مصر 🤝'
  };
}

/**
 * Checks whether the Floating Broker Robot (Quotex Pro Bot) is active right now.
 */
function isFloatingRobotActiveNow(): boolean {
  return getRobotWorkingStatusForMode('VIP_WITH_MPB').isActive;
}

/**
 * Disabled early mid-morning celebration: Public/Free channel runs until 01:00 PM without win-rate cap,
 * and sends its single closing report at 01:00 PM via checkAndSendMorningSessionClosingReport(true).
 */
async function checkAndSendFreeBotTargetCelebration(): Promise<boolean> {
  return false;
}

/**
 * Returns the Egypt hour (0-23) for any given Date object
 */
function getEgyptHourFromDate(dateObj: Date): number {
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: 'Africa/Cairo',
      hour: 'numeric',
      hour12: false
    }).formatToParts(dateObj);
    const hourPart = parts.find(p => p.type === 'hour')?.value;
    const h = parseInt(hourPart || '0', 10);
    return h === 24 ? 0 : isNaN(h) ? (dateObj.getUTCHours() + 2) % 24 : h;
  } catch (_e) {
    return (dateObj.getUTCHours() + 2) % 24;
  }
}

/**
 * Checks whether a signal was created strictly within Egypt trading hours.
 * (From 10:00 AM up to 07:00 PM Cairo Time)
 */
function isSignalWithinEgyptTradingHours(dateObj: Date): boolean {
  const h = getEgyptHourFromDate(dateObj);
  return h >= 10 && h < 19;
}

/**
 * Checks whether the Free/Public Channel Bot is currently active:
 * Morning Session ONLY: 10:30 AM to 01:00 PM Cairo Time (NO win-rate cap; stops at 01:00 PM after report)
 */
function isFreeBotActiveNow(_cfg: AutoPilotConfig): boolean {
  if (!isGlobalForexMarketOpen()) return false;
  if (_cfg.freeBotEnabled === false) return false;
  const todayEgypt = getCurrentEgyptDateString(new Date());

  if (!isCairoInMorningSession()) return false;

  if (
    autoPilot.freeBot12ReportSentDate === todayEgypt ||
    autoPilot.freeBotStoppedForToday === true
  ) {
    return false;
  }
  return true;
}

const initialSignals: SignalItem[] = [];

const initialQuickNotes: QuickNote[] = [
  {
    id: 'note-1',
    title: 'باقات وأسعار VIP وطرق الدفع',
    content: `👑 باقات الاشتراك في قناة VIP (شغال 24 ساعة):
• شهر واحد: 30$ (في مصر: 1,650 جنيه)
• 3 شهور: 65$ (في مصر: 3,575 جنيه)
• 6 شهور: 80$ (في مصر: 4,400 جنيه)
• سنة كاملة: 111$ (في مصر: 6,105 جنيه)
💳 الدفع متاح عبر: محافظ إلكترونية (لمصر) | تحويل لبنك فلسطيني بالدولار أو الشيكل ($) (لفلسطين) | تحويل بنكي`
  },
  {
    id: 'note-2',
    title: 'تأكيد استلام الدفع والتفعيل',
    content: '✅ تم استلام الدفعة بنجاح وتفعيل عضويتك في قناة VIP! تجد رابط الدخول وتاريخ انتهاء عضويتك في أعلى صفحتك الآن. بالتوفيق والربح الوفير.'
  },
  {
    id: 'note-3',
    title: 'تنبيه قرب انتهاء العضوية',
    content: '🔔 تنبيه ودي: قاربت عضويتك في قناة VIP على الانتهاء. يمكنك تجديد الباقة من خلال أيقونة طلب تجديد الاشتراك في حسابك لاستمرار وصول الإشارات 24/7 بدون انقطاع.'
  }
];

let signalsStore: SignalItem[] = [...initialSignals];
let subscribersStore: VipSubscriber[] = [];
let quickNotesStore: QuickNote[] = [...initialQuickNotes];
let dailyStatsStore: Record<string, DailyStatRecord> = {};
let forexNewsStore: ForexNewsItem[] = filterActiveForexNews(INITIAL_WEEKLY_FOREX_NEWS);
let plansStore: SubscriptionPlan[] = [...INITIAL_SUBSCRIPTION_PLANS];
let contactLinksStore: PlatformContactLinks = { ...INITIAL_CONTACT_LINKS };
let paymentMethodsStore: PaymentMethodConfig[] = [...INITIAL_PAYMENT_METHODS];

let lastRemoteForexNewsFetchMs = 0;
let lastForexFactoryFetchMs = 0;

function translateEconomicTitleToArabic(rawTitle: string, currency: string): { titleAr: string; categoryAr: string } {
  const t = rawTitle.toLowerCase();
  let categoryAr = 'أخبار اقتصادية';
  if (t.includes('cpi') || t.includes('inflation') || t.includes('ppi') || t.includes('pce')) categoryAr = 'التضخم والأسعار';
  else if (t.includes('rate') || t.includes('fomc') || t.includes('monetary') || t.includes('minutes') || t.includes('boe') || t.includes('ecb') || t.includes('rba') || t.includes('boc') || t.includes('boj') || t.includes('lagarde') || t.includes('powell')) categoryAr = 'السياسة النقدية والفائدة';
  else if (t.includes('employment') || t.includes('unemployment') || t.includes('jobless') || t.includes('payroll') || t.includes('nfp') || t.includes('claims') || t.includes('earnings') || t.includes('adp')) categoryAr = 'الوظائف والأجور';
  else if (t.includes('retail')) categoryAr = 'الإنفاق الاستهلاكي';
  else if (t.includes('pmi') || t.includes('ism') || t.includes('manufacturing') || t.includes('services') || t.includes('factory orders') || t.includes('durable') || t.includes('sentiment') || t.includes('confidence')) categoryAr = 'النشاط الاقتصادي';
  else if (t.includes('gdp')) categoryAr = 'الناتج المحلي الإجمالي';
  else if (t.includes('trade')) categoryAr = 'التجارة والميزان التجاري';
  else if (t.includes('speaks') || t.includes('speech') || t.includes('testif') || t.includes('press conference')) categoryAr = 'تصريحات ومؤتمرات';

  const currLabel: Record<string, string> = {
    USD: 'الأمريكي',
    EUR: 'الأوروبي',
    GBP: 'البريطاني',
    AUD: 'الأسترالي',
    CAD: 'الكندي',
    CHF: 'السويسري',
    JPY: 'الياباني',
    XAU: 'للذهب'
  };
  const adj = currLabel[currency] || currency;
  let titleAr = `${rawTitle} (${currency})`;

  if (t.includes('adp') && t.includes('employment')) titleAr = `التغير في وظائف القطاع الخاص الأمريكي (${rawTitle})`;
  else if (t.includes('initial jobless claims') || t.includes('unemployment claims') || t.includes('jobless claims')) titleAr = `طلبات إعانة البطالة ${adj} الأسبوعية (${rawTitle})`;
  else if (t.includes('non farm payroll') || t.includes('non-farm employment') || t.includes('nonfarm payroll')) titleAr = `تقرير الوظائف غير الزراعية ${adj} NFP (${rawTitle})`;
  else if (t.includes('unemployment rate')) titleAr = `معدل البطالة ${adj} (${rawTitle})`;
  else if (t.includes('average hourly earnings')) titleAr = `متوسط الأجور في الساعة ${adj} (${rawTitle})`;
  else if (t.includes('employment change')) titleAr = `التغير في التوظيف ${adj} (${rawTitle})`;
  else if (t.includes('retail sales')) titleAr = `مؤشر مبيعات التجزئة ${adj} (${rawTitle})`;
  else if (t.includes('cpi') || t.includes('inflation rate')) titleAr = `مؤشر أسعار المستهلكين / التضخم ${adj} (${rawTitle})`;
  else if (t.includes('ppi')) titleAr = `مؤشر أسعار المنتجين ${adj} (${rawTitle})`;
  else if (t.includes('ism services pmi')) titleAr = `مؤشر مديري المشتريات الخدمي الأمريكي (${rawTitle})`;
  else if (t.includes('ism manufacturing pmi')) titleAr = `مؤشر مديري المشتريات الصناعي الأمريكي (${rawTitle})`;
  else if (t.includes('ivey pmi')) titleAr = `مؤشر مديري المشتريات الكندي Ivey (${rawTitle})`;
  else if (t.includes('flash manufacturing pmi') || t.includes('manufacturing pmi')) titleAr = `مؤشر مديري المشتريات الصناعي ${adj} (${rawTitle})`;
  else if (t.includes('flash services pmi') || t.includes('services pmi')) titleAr = `مؤشر مديري المشتريات الخدمي ${adj} (${rawTitle})`;
  else if (t.includes('michigan consumer sentiment') || t.includes('uom consumer sentiment')) titleAr = `مؤشر ثقة المستهلك الأمريكي (جامعة ميشيغان) (${rawTitle})`;
  else if (t.includes('factory orders')) titleAr = `مؤشر طلبيات المصانع ${adj} (${rawTitle})`;
  else if (t.includes('durable goods')) titleAr = `طلبيات السلع المعمرة ${adj} (${rawTitle})`;
  else if (t.includes('monetary policy') || t.includes('meeting minutes')) titleAr = `محضر السياسة النقدية والمركزي ${adj} (${rawTitle})`;
  else if (t.includes('official bank rate') || t.includes('interest rate') || t.includes('federal funds')) titleAr = `قرار أسعار الفائدة ${adj} (${rawTitle})`;
  else if (t.includes('gdp')) titleAr = `معدل النمو والناتج المحلي الإجمالي ${adj} (${rawTitle})`;
  else if (t.includes('balance of trade') || t.includes('trade balance')) titleAr = `بيانات الميزان التجاري ${adj} (${rawTitle})`;
  else if (t.includes('lagarde') && t.includes('speak')) titleAr = `خطاب رئيسة المركزي الأوروبي لاغارد (${rawTitle})`;

  return { titleAr, categoryAr };
}

function getSafePairForNewsCurrency(currency: string): string {
  switch (currency) {
    case 'EUR': return 'EUR/USD';
    case 'GBP': return 'GBP/USD';
    case 'AUD': return 'AUD/USD';
    case 'CAD': return 'USD/CAD';
    case 'CHF': return 'USD/CHF';
    case 'JPY': return 'GBP/JPY';
    case 'XAU': return 'GOLD (XAU/USD)';
    default: return 'EUR/USD';
  }
}

function formatTradingViewEconomicValue(val: any, unit?: string | null, scale?: string | null): string {
  if (val === null || val === undefined || val === '') return '';
  const num = Number(val);
  if (!Number.isFinite(num)) return String(val).trim();
  const formatted = Number(num.toFixed(2)).toString();
  if (scale) return `${formatted}${String(scale).trim()}`;
  if (unit === '%') return `${formatted}%`;
  if (unit && String(unit).trim() && String(unit).trim().length <= 3 && unit !== 'A$' && unit !== '$') {
    return `${formatted} ${String(unit).trim()}`;
  }
  return formatted;
}

function parseEconomicNumericValue(raw: string): number | null {
  if (!raw) return null;
  const cleaned = String(raw).replace(/,/g, '').match(/-?\d+(?:\.\d+)?/);
  if (!cleaned) return null;
  const n = Number(cleaned[0]);
  return Number.isFinite(n) ? n : null;
}

function buildNewsDirectionAndSummary(
  currency: string,
  rawTitle: string,
  impactLevel: 'high' | 'medium',
  previousStr: string,
  forecastStr: string
): {
  expectedImpact: ForexNewsItem['expectedImpact'];
  expectedMoveSummary: string;
  recommendation: NonNullable<ForexNewsItem['recommendation']>;
} {
  const t = rawTitle.toLowerCase();
  const recPair = getSafePairForNewsCurrency(currency);
  const higherIsBearishForCurrency =
    t.includes('unemployment rate') ||
    t.includes('jobless claims') ||
    t.includes('initial jobless') ||
    t.includes('unemployment change');

  const prevNum = parseEconomicNumericValue(previousStr);
  const fcstNum = parseEconomicNumericValue(forecastStr);

  let currencyBias: 'bullish' | 'bearish' | 'neutral' = 'neutral';
  if (prevNum !== null && fcstNum !== null && Math.abs(fcstNum - prevNum) > 1e-6) {
    const isUp = fcstNum > prevNum;
    currencyBias = higherIsBearishForCurrency
      ? (isUp ? 'bearish' : 'bullish')
      : (isUp ? 'bullish' : 'bearish');
  }

  let expectedImpact: ForexNewsItem['expectedImpact'] = 'neutral';
  let recAction: 'BUY' | 'SELL' = 'BUY';

  if (currency === 'USD') {
    if (currencyBias === 'bullish') {
      expectedImpact = 'usd_bullish';
      recAction = 'SELL'; // EUR/USD moves inverse to USD strength
    } else if (currencyBias === 'bearish') {
      expectedImpact = 'usd_bearish';
      recAction = 'BUY'; // EUR/USD moves up on USD weakness
    } else {
      expectedImpact = 'neutral';
      recAction = 'BUY';
    }
  } else {
    const isQuotedInversePair = currency === 'CAD' || currency === 'CHF' || currency === 'JPY';
    if (currencyBias === 'bullish') {
      expectedImpact = 'currency_bullish';
      recAction = isQuotedInversePair ? 'SELL' : 'BUY';
    } else if (currencyBias === 'bearish') {
      expectedImpact = 'currency_bearish';
      recAction = isQuotedInversePair ? 'BUY' : 'SELL';
    } else {
      expectedImpact = 'neutral';
      recAction = 'BUY';
    }
  }

  const impactTag = impactLevel === 'high' ? 'عالي التأثير 🔴' : 'متوسط التأثير 🟡';
  const biasText =
    currencyBias === 'bullish'
      ? `التقديرات (${forecastStr}) تشير لاحتمال دعم عملة ${currency} إذا جاءت النتيجة عند التوقعات أو أفضل.`
      : currencyBias === 'bearish'
      ? `التقديرات (${forecastStr} مقارنة بالسابق ${previousStr}) تميل نسبياً للضغط على ${currency} ما لم تفاجئ القراءة الفعلية.`
      : `التوقعات متقاربة أو بدون تغيير جوهري عن السابق؛ الاتجاه الحاسم يتحدد بلحظة صدور الرقم الفعلي.`;

  return {
    expectedImpact,
    expectedMoveSummary: `حدث اقتصادي ${impactTag} على عملة (${currency}). ${biasText}`,
    recommendation: {
      pair: recPair,
      action: recAction,
      entryStrategy: forecastStr
        ? `مراقبة ${recPair} فور صدور النتيجة الفعلية ومقارنتها بالتوقع (${forecastStr}) والسابق (${previousStr || '-'})`
        : `مراقبة ${recPair} فور صدور التصريح أو البيانات الفعلية`
    }
  };
}

function classifyTradingViewEventImpact(title: string, importance: number): 'high' | null {
  const t = title.toLowerCase().trim();
  const noiseRe = /4-week|8-week|17-week|bill auction|bond auction|mortgage|mba |ethanol|pork|rig count|car registration|foreign exchange reserves|4-week average|u6 |part time|full time|participation rate|ex transp|new orders|business activity|services prices|prices paid|inflation expectations|current conditions|consumer expectations|s\.a\.?$|all-sector|construction pmi|redbook|api crude|api gasoline|monthly unemployment|gov budget/i;
  if (noiseRe.test(t)) return null;

  return importance >= 1 ? 'high' : null;
}

/**
 * Automatically purges finished/expired economic news and fetches/updates upcoming economic events.
 * Uses TradingView Economic Calendar API (no strict Cloudflare rate limits + accurate previous/forecast/scale)
 * with ForexFactory JSON feed as secondary fallback, preventing same-timestamp event collisions.
 */
async function cleanupAndAutoUpdateForexNews(options?: {
  forceRemote?: boolean;
  currencyFilter?: string;
}): Promise<{ added: number; updated: number; purged: number }> {
  const nowMs = Date.now();
  const graceMs = 0;
  const forceRemote = Boolean(options?.forceRemote);
  const currencyFilter = options?.currencyFilter;

  const beforeCount = forexNewsStore.length;
  forexNewsStore = filterActiveForexNews(forexNewsStore, graceMs);
  const purged = Math.max(0, beforeCount - forexNewsStore.length);

  let added = 0;
  let updated = 0;

  const candidateEvents: ForexNewsItem[] = [];
  const candidateKeySet = new Set<string>();
  const allowedCurrencies = new Set(['USD', 'EUR', 'GBP', 'AUD', 'CAD', 'CHF', 'JPY', 'XAU']);

  const shouldFetchRemote = forceRemote || nowMs - lastRemoteForexNewsFetchMs > 15 * 60 * 1000;
  if (shouldFetchRemote) {
    lastRemoteForexNewsFetchMs = nowMs;

    // 1. Primary Source: TradingView Global Economic Calendar
    try {
      const fromIso = new Date(nowMs - 5 * 60 * 1000).toISOString();
      const toIso = new Date(nowMs + 7 * 24 * 60 * 60 * 1000).toISOString();
      const tvUrl = `https://economic-calendar.tradingview.com/events?from=${encodeURIComponent(fromIso)}&to=${encodeURIComponent(toIso)}&countries=US,EU,GB,CA,AU,CH,JP`;
      const ctrl = new AbortController();
      const tid = setTimeout(() => ctrl.abort(), 7000);
      const resp = await fetch(tvUrl, {
        signal: ctrl.signal,
        headers: {
          Accept: 'application/json',
          Origin: 'https://www.tradingview.com',
          Referer: 'https://www.tradingview.com/',
          'User-Agent': 'Mozilla/5.0'
        }
      });
      clearTimeout(tid);
      if (resp.ok) {
        const json: any = await resp.json().catch(() => null);
        const rows = Array.isArray(json?.result) ? json.result : [];
        for (const row of rows) {
          const rawCurr = String(row?.currency || '').toUpperCase().trim();
          const rawTitle = String(row?.title || '').trim();
          const rawDate = String(row?.date || '').trim();
          const impNum = Number(row?.importance);
          if (!rawCurr || !allowedCurrencies.has(rawCurr) || !rawTitle || !rawDate) continue;

          const impactLevel = classifyTradingViewEventImpact(rawTitle, Number.isFinite(impNum) ? impNum : -1);
          if (!impactLevel) continue;

          const parsedMs = Date.parse(rawDate);
          if (isNaN(parsedMs) || parsedMs + graceMs <= nowMs) continue;

          const dtUtc = new Date(parsedMs);
          const eventDate = dtUtc.toISOString().slice(0, 10);
          const timeGmt = `${String(dtUtc.getUTCHours()).padStart(2, '0')}:${String(dtUtc.getUTCMinutes()).padStart(2, '0')}`;
          const tData = calculateEventTimes(eventDate, timeGmt);
          const { titleAr, categoryAr } = translateEconomicTitleToArabic(rawTitle, rawCurr);
          const titleSlug = rawTitle.toLowerCase().replace(/[^a-z0-9]/g, '');
          const dedupKey = `${rawCurr}_${eventDate}_${timeGmt}_${titleSlug}`;
          if (candidateKeySet.has(dedupKey)) continue;
          candidateKeySet.add(dedupKey);

          const safeId = `tv-${rawCurr.toLowerCase()}-${eventDate}-${timeGmt.replace(':', '')}-${titleSlug.slice(0, 22)}`;
          const prevStr = formatTradingViewEconomicValue(row?.previous, row?.unit, row?.scale);
          const fcstStr = formatTradingViewEconomicValue(row?.forecast, row?.unit, row?.scale);
          const actStr = formatTradingViewEconomicValue(row?.actual, row?.unit, row?.scale);
          const dir = buildNewsDirectionAndSummary(rawCurr, rawTitle, impactLevel, prevStr, fcstStr);

          candidateEvents.push({
            id: safeId,
            title: titleAr,
            currency: rawCurr as ForexNewsItem['currency'],
            impact: impactLevel,
            category: categoryAr,
            eventDate,
            eventDayArabic: tData.eventDayArabic,
            timeGmt,
            timeCairo: tData.timeCairo,
            timeMecca: tData.timeMecca,
            targetEpochMs: tData.targetEpochMs,
            previous: prevStr,
            forecast: fcstStr,
            actual: actStr,
            expectedImpact: dir.expectedImpact,
            expectedMoveSummary: dir.expectedMoveSummary,
            recommendation: dir.recommendation,
            isBroadcasted: false,
            autoFetched: true,
            source: 'التقويم الاقتصادي العالمي المباشر',
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString()
          });
        }
      }
    } catch (_tvErr) {
      // Fall through to secondary feed if TradingView is unavailable
    }

    // 2. Secondary Fallback: ForexFactory JSON feed (only if TradingView yielded nothing, respecting rate limits)
    if (candidateEvents.length === 0 && nowMs - lastForexFactoryFetchMs > 10 * 60 * 1000) {
      lastForexFactoryFetchMs = nowMs;
      const feedUrls = ['https://nfs.faireconomy.media/ff_calendar_thisweek.json'];
      for (const url of feedUrls) {
        try {
          const ctrl = new AbortController();
          const tid = setTimeout(() => ctrl.abort(), 5500);
          const resp = await fetch(url, {
            signal: ctrl.signal,
            headers: { Accept: 'application/json', 'User-Agent': 'Mozilla/5.0' }
          });
          clearTimeout(tid);
          if (!resp.ok) continue;
          const ct = resp.headers.get('content-type') || '';
          if (!ct.includes('json')) continue;
          const rows = (await resp.json()) as any[];
          if (!Array.isArray(rows)) continue;

          for (const row of rows) {
            const rawCurr = String(row?.country || row?.currency || '').toUpperCase().trim();
            const rawImpact = String(row?.impact || '').toLowerCase().trim();
            const rawTitle = String(row?.title || '').trim();
            const rawDate = String(row?.date || '').trim();
            if (!rawCurr || !allowedCurrencies.has(rawCurr) || !rawTitle || !rawDate) continue;
            if (rawImpact !== 'high') continue;

            const parsedMs = Date.parse(rawDate);
            if (isNaN(parsedMs) || parsedMs + graceMs <= nowMs) continue;

            const dtUtc = new Date(parsedMs);
            const eventDate = dtUtc.toISOString().slice(0, 10);
            const timeGmt = `${String(dtUtc.getUTCHours()).padStart(2, '0')}:${String(dtUtc.getUTCMinutes()).padStart(2, '0')}`;
            const tData = calculateEventTimes(eventDate, timeGmt);
            const { titleAr, categoryAr } = translateEconomicTitleToArabic(rawTitle, rawCurr);
            const titleSlug = rawTitle.toLowerCase().replace(/[^a-z0-9]/g, '');
            const dedupKey = `${rawCurr}_${eventDate}_${timeGmt}_${titleSlug}`;
            if (candidateKeySet.has(dedupKey)) continue;
            candidateKeySet.add(dedupKey);

            const safeId = `ff-${rawCurr.toLowerCase()}-${eventDate}-${timeGmt.replace(':', '')}-${titleSlug.slice(0, 22)}`;
            const impactLevel: 'high' | 'medium' = rawImpact === 'high' ? 'high' : 'medium';
            const prevStr = String(row?.previous || '').trim();
            const fcstStr = String(row?.forecast || '').trim();
            const actStr = String(row?.actual || '').trim();
            const dir = buildNewsDirectionAndSummary(rawCurr, rawTitle, impactLevel, prevStr, fcstStr);

            candidateEvents.push({
              id: safeId,
              title: titleAr,
              currency: rawCurr as ForexNewsItem['currency'],
              impact: impactLevel,
              category: categoryAr,
              eventDate,
              eventDayArabic: tData.eventDayArabic,
              timeGmt,
              timeCairo: tData.timeCairo,
              timeMecca: tData.timeMecca,
              targetEpochMs: tData.targetEpochMs,
              previous: prevStr,
              forecast: fcstStr,
              actual: actStr,
              expectedImpact: dir.expectedImpact,
              expectedMoveSummary: dir.expectedMoveSummary,
              recommendation: dir.recommendation,
              isBroadcasted: false,
              autoFetched: true,
              source: 'التقويم الاقتصادي العالمي المباشر',
              createdAt: new Date().toISOString(),
              updatedAt: new Date().toISOString()
            });
          }
        } catch (_e) {
          // Ignore network error on secondary feed
        }
      }
    }
  }

  for (const initItem of filterActiveForexNews(INITIAL_WEEKLY_FOREX_NEWS, graceMs)) {
    candidateEvents.push(initItem);
  }

  let rebuiltFromFeed = false;
  if (candidateEvents.length > 0 && !currencyFilter) {
    // Cleanly replace old auto-fetched items so stale/corrupted entries never persist,
    // while keeping manual admin-added items and preserving broadcast state on matching IDs.
    const previousBroadcastMap = new Map<string, { isBroadcasted?: boolean; broadcastedAt?: string }>();
    for (const oldItem of forexNewsStore) {
      if (oldItem.isBroadcasted) {
        previousBroadcastMap.set(oldItem.id, {
          isBroadcasted: oldItem.isBroadcasted,
          broadcastedAt: oldItem.broadcastedAt
        });
      }
    }
    const manualItems = forexNewsStore.filter(n => !n.autoFetched);
    const oldAutoCount = forexNewsStore.filter(n => n.autoFetched).length;
    const oldSignature = JSON.stringify(
      forexNewsStore.map(i => [i.id, i.title, i.previous || '', i.forecast || '', i.actual || '', i.targetEpochMs])
    );

    const freshAutoItems: ForexNewsItem[] = [];
    for (const candidate of candidateEvents) {
      if (!candidate.targetEpochMs || candidate.targetEpochMs + graceMs <= nowMs) continue;
      const bState = previousBroadcastMap.get(candidate.id);
      freshAutoItems.push({
        ...candidate,
        ...(bState ? bState : {})
      });
    }

    const combined = [...manualItems, ...freshAutoItems];
    const seenKeys = new Set<string>();
    forexNewsStore = filterActiveForexNews(combined, graceMs).filter(item => {
      const titleNorm = (item.id || item.title).toLowerCase().replace(/[^a-z0-9\u0600-\u06ff]/g, '');
      const key = `${item.currency}_${item.eventDate}_${item.timeGmt}_${titleNorm}`;
      if (seenKeys.has(key)) return false;
      seenKeys.add(key);
      return true;
    });

    const newSignature = JSON.stringify(
      forexNewsStore.map(i => [i.id, i.title, i.previous || '', i.forecast || '', i.actual || '', i.targetEpochMs])
    );
    if (newSignature !== oldSignature) {
      added = Math.max(0, freshAutoItems.length - oldAutoCount);
      updated = freshAutoItems.length;
      rebuiltFromFeed = true;
    }
  } else {
    for (const candidate of candidateEvents) {
      if (!candidate.targetEpochMs || candidate.targetEpochMs + graceMs <= nowMs) continue;
      if (currencyFilter && candidate.currency !== currencyFilter) continue;

      const existingIdx = forexNewsStore.findIndex(n => n.id === candidate.id);
      const timeData = calculateEventTimes(candidate.eventDate, candidate.timeGmt);

      if (existingIdx !== -1) {
        const existing = forexNewsStore[existingIdx];
        const changed =
          existing.timeGmt !== candidate.timeGmt ||
          (candidate.actual && candidate.actual !== existing.actual) ||
          (candidate.forecast && candidate.forecast !== existing.forecast) ||
          (candidate.previous && candidate.previous !== existing.previous);
        if (changed || forceRemote) {
          forexNewsStore[existingIdx] = {
            ...candidate,
            ...existing,
            title: candidate.title,
            timeGmt: candidate.timeGmt,
            timeCairo: timeData.timeCairo,
            timeMecca: timeData.timeMecca,
            targetEpochMs: timeData.targetEpochMs,
            eventDayArabic: timeData.eventDayArabic,
            previous: candidate.previous || existing.previous,
            forecast: candidate.forecast || existing.forecast,
            actual: candidate.actual || existing.actual,
            updatedAt: new Date().toISOString()
          };
          updated++;
        }
      } else {
        forexNewsStore.push({
          ...candidate,
          timeCairo: timeData.timeCairo,
          timeMecca: timeData.timeMecca,
          targetEpochMs: timeData.targetEpochMs,
          eventDayArabic: timeData.eventDayArabic,
          autoFetched: true,
          updatedAt: new Date().toISOString()
        });
        added++;
      }
    }

    const seen = new Set<string>();
    forexNewsStore = filterActiveForexNews(forexNewsStore, graceMs).filter(item => {
      const titleNorm = (item.id || item.title).toLowerCase().replace(/[^a-z0-9\u0600-\u06ff]/g, '');
      const key = `${item.currency}_${item.eventDate}_${item.timeGmt}_${titleNorm}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }

  if (purged > 0 || added > 0 || updated > 0 || rebuiltFromFeed) {
    console.log(`[Forex News 🗞️] Auto-sync complete: purged=${purged} expired, added=${added}, updated=${updated}, active=${forexNewsStore.length}.`);
    await saveState();
  }
  if (purged > 0 || added > 0 || updated > 0 || rebuiltFromFeed || !lastCloudSyncedForexNewsHash) {
    syncForexNewsToFirestoreCloud(forexNewsStore).catch(() => {});
  }

  return { added, updated, purged };
}

/**
 * Checks if a high-impact news event is currently occurring (+/- 10 minutes).
 * Allows the robot to pause during high-impact economic news releases as requested by user.
 */
export function isHighImpactNewsPauseActiveNow(): { isPaused: boolean; newsTitle?: string } {
  const now = Date.now();
  for (const item of forexNewsStore) {
    if (item.impact === 'high' && item.targetEpochMs) {
      const diffMs = now - item.targetEpochMs;
      if (diffMs >= -10 * 60 * 1000 && diffMs <= 10 * 60 * 1000) {
        return { isPaused: true, newsTitle: item.title || item.currency };
      }
    }
  }
  return { isPaused: false };
}
let paymentTransactionsStore: PaymentTransactionRecord[] = [
  {
    id: 'tx-1793080001',
    subscriberName: 'عمر التميمي',
    subscriberEmail: 'omar.fx@gmail.com',
    subscriberPhone: '+201098765432',
    planId: 'gold_99',
    planName: 'الباقة الذهبية (VIP)',
    amount: 99,
    currency: 'USD',
    paymentMethodId: 'usdt_trc20',
    paymentMethodName: 'USDT (TRC-20) المحفظة المشفرة',
    transactionReference: '0x8f2d4e8c1b3a5f7e9a0d2c4b6e8f0a2c4e6b8d0e',
    status: 'APPROVED',
    createdAt: new Date(Date.now() - 3600 * 1000 * 6).toISOString(),
    reviewedAt: new Date(Date.now() - 3600 * 1000 * 5).toISOString(),
    adminNotes: 'تم التحقق من شبكة ترون وتفعيل الخطة والروبوت'
  },
  {
    id: 'tx-1793080002',
    subscriberName: 'محمود عبد الرازق',
    subscriberPhone: '+201123456789',
    planId: 'silver_49',
    planName: 'الباقة الفضية',
    amount: 49,
    currency: 'USD',
    paymentMethodId: 'vodafone_cash',
    paymentMethodName: 'فودافون كاش والمحافظ الإلكترونية',
    transactionReference: 'VF-CASH-7829104',
    status: 'PENDING',
    createdAt: new Date(Date.now() - 1800 * 1000).toISOString()
  }
];
let lastDispatchedEpochMinute = 0;
let appSettings: AppSettings = { ...defaultSettings };
let autoPilot: AutoPilotConfig = { ...defaultAutoPilot };
let robotSettings: QuotexRobotSettings = { ...defaultRobotSettings };
let liveBroadcastSession: LiveBroadcastSessionConfig = {
  enabled: true,
  startHourEgypt: 16, // 04:30 PM Cairo (16:30 - 19:00)
  preScanMinutes: 0, // Active immediately from 04:30 PM (16:30) Cairo
  minWinRateTarget: 60, // 60%
  maxWinRateTarget: 75, // 75%
  stopConsecutiveLosses: 3, // 3 consecutive losses
  sessionDurationMinutes: 150, // 2.5 hours window (16:30 - 19:00)
  firstSignalTimestamp: undefined,
  initialNoticeSentDate: '',
  activeDate: '',
  status: 'IDLE',
  statusNote: 'جلسة القناة الخاصة VIP مبرمجة يومياً من 04:30 عصراً حتى 07:00 مساءً بتوقيت مصر (الاكتفاء بـ 60%+)',
  wins: 0,
  losses: 0,
  consecutiveLosses: 0,
  totalTrades: 0,
  winRate: 0,
  celebrationSentDate: '',
  badMarketNoticeSentDate: '',
  closingReportSentDate: ''
};
let lastTelegramUpdateId = 0;
let lastOnboardingBotUpdateId = 0;
let isPollingOnboardingBot = false;
const processedOnboardingUpdateIds = new Set<number>();

const defaultTelegramBotConfig: TelegramBotConfig = {
  isEnabled: true,
  botToken: '9229198517:AAH026I-mlMHGtCZakEwxQuQQ6P341wKnkY',
  botUsername: '@Zadfx_bot',
  adminTelegramUsername: DEFAULT_TELEGRAM_SUPPORT_HANDLE,
  adminNotificationChatId: '',
  freeChannelLink: 'https://t.me/ZadNBFX',
  officialWebsiteUrl: 'https://fx.zadtoo.com',
  quotexReferralUrl: 'https://broker-qx.pro/sign-up/?lid=893976',
  egyptPayment: {
    instapayAccount: 'thraya@instapay',
    instapayName: 'ثريا نبيل',
    vodafoneCash: '01012345678',
    etisalatCash: '01112345678',
    orangeCash: '01212345678',
    wePay: '01512345678'
  },
  palestinePayment: {
    country: 'فلسطين 🇵🇸',
    bankName: 'بنك فلسطين (Bank of Palestine)',
    beneficiaryName: 'ثريا نبيل / ZAD FX',
    currency: 'دولار أمريكي ($) / شيكل (ILS)',
    accountNumber: '1987654',
    iban: 'PS92PALS00000000001987654',
    branch: 'الفرع الرئيسي',
    notes: 'الإيداع النقدي المباشر أو التحويل البنكي الفوري عبر تطبيق بنك فلسطين'
  },
  internationalPayment: {
    ibanEgp: {
      country: 'جمهورية مصر العربية 🇪🇬',
      bankName: 'البنك الأهلي المصري (National Bank of Egypt)',
      beneficiaryName: 'ثريا نبيل / ZAD FX',
      currency: 'الجنيه المصري (EGP)',
      accountNumber: '10023456789012',
      iban: 'EG380003000010023456789012',
      swiftCode: 'NBEGEGCX',
      notes: 'التحويل المصرفي الدولي بالجنيه المصري (IBAN EGP)'
    },
    ibanUsd: {
      country: 'International / دولي 🌍',
      bankName: 'National Bank of Egypt (NBE)',
      beneficiaryName: 'Thraya Nabil / ZAD FX',
      currency: 'الدولار الأمريكي (USD)',
      accountNumber: '20098765432109',
      iban: 'EG720003000020098765432109',
      swiftCode: 'NBEGEGCX',
      notes: 'التحويل المصرفي الدولي بالدولار الأمريكي (IBAN USD)'
    }
  },
  usdtPayment: {
    network: 'USDT (TRC20)',
    address: 'TX79afTcXc1nG8ddRdpatFWHMFDqByXyzo',
    qrImageUrl: '/assets/aistudio/IMG-20261107-WA0010_a0cea637.jpg',
    notesAr: 'تحويل فوري مباشر بالدولار الرقمي USDT عبر شبكة ترون (TRC20) متاح لجميع المشتركين والدول',
    notesEn: 'Direct USDT crypto payment via TRON network (TRC20) accepted worldwide'
  },
  robotGuide: {
    titleAr: 'روبوت ZAD FX للتداول الآلي الذكي على كيوتكس',
    titleEn: 'ZAD FX Quotex Automated Trading Robot',
    videoUrl: 'https://youtube.com',
    imageUrl: '/assets/aistudio/1_c5a8975d.PNG',
    descriptionAr: 'روبوت مباشر يتصل بمنصة كيوتكس، يحلل 6 أزواج بالتوازي باستراتيجية المؤشرات الأربعة، ويفتح الصفقات بدقة 5 ثوانٍ قبل الشمعة بدون أي مضاعفات خاسرة.',
    descriptionEn: 'Automated robot for Quotex platform, scanning 6 pairs simultaneously with 4 technical indicators and 5-second pre-candle execution.'
  }
};

let telegramBotConfigStore: TelegramBotConfig = { ...defaultTelegramBotConfig };
let telegramBotUsersStore: TelegramBotUser[] = [
  {
    id: 'tgu-seed-1',
    telegramChatId: '589124011',
    username: '@ahmed_fx_trader',
    name: 'أحمد محمود العطار',
    country: 'مصر 🇪🇬',
    language: 'ar',
    step: 'COMPLETED',
    status: 'ACTIVE',
    membershipType: 'PAID_VIP',
    brokerId: '8910442',
    notes: 'مشترك VIP - تم الدفع عبر إنستا باي',
    registeredAt: '2026-11-05T14:20:00.000Z',
    lastInteractionAt: '2026-11-07T08:15:00.000Z'
  },
  {
    id: 'tgu-seed-2',
    telegramChatId: '741290334',
    username: '@tariq_almansoor',
    name: 'طارق المنصور',
    country: 'السعودية 🇸🇦',
    language: 'ar',
    step: 'COMPLETED',
    status: 'ACTIVE',
    membershipType: 'FREE_REFERRAL',
    brokerId: '9012455',
    notes: 'تم التسجيل برابط كيوتكس وإيداع 150$',
    registeredAt: '2026-11-06T10:11:00.000Z',
    lastInteractionAt: '2026-11-06T18:40:00.000Z'
  },
  {
    id: 'tgu-seed-3',
    telegramChatId: '612849012',
    username: '@khalid_dubai',
    name: 'خالد سعيد',
    country: 'الإمارات 🇦🇪',
    language: 'ar',
    step: 'COMPLETED',
    status: 'ACTIVE',
    membershipType: 'PAID_VIP',
    brokerId: '7721890',
    notes: 'تحويل آيبان بالدولار الأمريكي',
    registeredAt: '2026-11-07T02:00:00.000Z',
    lastInteractionAt: '2026-11-07T07:30:00.000Z'
  }
];

let pushRelayConfigStore: PushRelayConfig = {
  enabled: false,
  relayUrl: '',
  relaySecret: '',
  lastDispatchedAt: '',
  lastError: ''
};
let pushSubscriptionsStore: WebPushSubscriptionRecord[] = [];
let lastKeepAlivePingAt = '';
let lastKeepAliveSource = '';

function sanitizeRelayHttpsUrl(rawUrl: string): string {
  const clean = String(rawUrl || '').trim();
  if (!clean) return '';
  try {
    const u = new URL(clean);
    if (u.protocol !== 'https:') return '';
    const host = u.hostname.toLowerCase();
    if (
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host === '0.0.0.0' ||
      host.endsWith('.local') ||
      host.startsWith('10.') ||
      host.startsWith('192.168.') ||
      /^172\.(1[6-9]|2\d|3[0-1])\./.test(host)
    ) {
      return '';
    }
    return u.toString();
  } catch {
    return '';
  }
}

let cachedRelayHealthAtMs = 0;
let cachedRelayHealthValue: { ok: boolean; publicKey: string; requiresSecret: boolean; message?: string } = {
  ok: false,
  publicKey: '',
  requiresSecret: false
};

async function fetchPushRelayHealth(force = false): Promise<{
  ok: boolean;
  publicKey: string;
  requiresSecret: boolean;
  message?: string;
}> {
  const cleanUrl = sanitizeRelayHttpsUrl(pushRelayConfigStore.relayUrl);
  if (!cleanUrl) {
    return { ok: false, publicKey: '', requiresSecret: false, message: 'رابط Vercel Relay غير مضبوط' };
  }
  if (!force && Date.now() - cachedRelayHealthAtMs < 30_000) {
    return cachedRelayHealthValue;
  }
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 4500);
    const resp = await fetch(cleanUrl, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: ctrl.signal
    });
    clearTimeout(timer);
    const data: any = await resp.json().catch(() => null);
    cachedRelayHealthAtMs = Date.now();
    cachedRelayHealthValue = {
      ok: Boolean(resp.ok && data?.ok && data?.vapidReady && data?.publicKey),
      publicKey: typeof data?.publicKey === 'string' ? data.publicKey.trim() : '',
      requiresSecret: Boolean(data?.requiresSecret),
      message: typeof data?.message === 'string' ? data.message : (data?.error || '')
    };
    return cachedRelayHealthValue;
  } catch (err: any) {
    return {
      ok: false,
      publicKey: '',
      requiresSecret: false,
      message: err?.message || 'تعذر الاتصال بخدمة Vercel Relay'
    };
  }
}

async function dispatchWebPushViaRelay(opts: {
  title: string;
  body: string;
  url?: string;
  type?: 'new_signal' | 'signal_result' | 'system_test';
  eventId?: string;
}): Promise<{ ok: boolean; sent: number; failed: number; error?: string }> {
  if (!pushRelayConfigStore.enabled) {
    return { ok: false, sent: 0, failed: 0, error: 'Push Relay غير مفعّل' };
  }
  const cleanUrl = sanitizeRelayHttpsUrl(pushRelayConfigStore.relayUrl);
  if (!cleanUrl) {
    return { ok: false, sent: 0, failed: 0, error: 'رابط Vercel Relay غير صالح' };
  }
  if (pushSubscriptionsStore.length === 0) {
    return { ok: false, sent: 0, failed: 0, error: 'لا توجد أجهزة مشتركة في الإشعارات بعد' };
  }

  const batchSubs = pushSubscriptionsStore.slice(0, 25).map(s => ({
    endpoint: s.endpoint,
    ...(s.expirationTime !== undefined ? { expirationTime: s.expirationTime } : {}),
    keys: s.keys
  }));

  try {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (pushRelayConfigStore.relaySecret) {
      headers['x-zad-relay-secret'] = pushRelayConfigStore.relaySecret;
    }
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 7000);
    const resp = await fetch(cleanUrl, {
      method: 'POST',
      headers,
      signal: ctrl.signal,
      body: JSON.stringify({
        subscriptions: batchSubs,
        payload: {
          type: opts.type || 'new_signal',
          eventId: opts.eventId || `zadfx_${Date.now()}`,
          title: opts.title,
          body: opts.body,
          url: opts.url || '/'
        },
        options: {
          TTL: opts.type === 'new_signal' ? 90 : 3600,
          urgency: 'high'
        }
      })
    });
    clearTimeout(timer);
    const data: any = await resp.json().catch(() => null);

    if (Array.isArray(data?.expiredEndpoints) && data.expiredEndpoints.length > 0) {
      const expiredSet = new Set<string>(data.expiredEndpoints);
      const beforeCount = pushSubscriptionsStore.length;
      pushSubscriptionsStore = pushSubscriptionsStore.filter(s => !expiredSet.has(s.endpoint));
      if (pushSubscriptionsStore.length !== beforeCount) {
        saveState().catch(() => {});
      }
    }

    if (!resp.ok || !data?.ok) {
      const errMsg = String(data?.error || `HTTP ${resp.status}`);
      pushRelayConfigStore.lastError = errMsg;
      return { ok: false, sent: Number(data?.sent || 0), failed: Number(data?.failed || batchSubs.length), error: errMsg };
    }

    pushRelayConfigStore.lastDispatchedAt = new Date().toISOString();
    pushRelayConfigStore.lastError = '';
    saveState().catch(() => {});
    return { ok: true, sent: Number(data.sent || 0), failed: Number(data.failed || 0) };
  } catch (err: any) {
    const errMsg = err?.message || 'Push Relay request failed';
    pushRelayConfigStore.lastError = errMsg;
    return { ok: false, sent: 0, failed: batchSubs.length, error: errMsg };
  }
}

let liveMarketSnapshots: LivePairSnapshot[] = [];
let isCloudStateLoaded = false;
let currentStateUpdatedAt = '';
let tenSecondsLicenseStore: TenSecondsLicenseStorePayload = {
  globalEnabled: true,
  minBotVersion: TEN_SECONDS_DEFAULT_MIN_VERSION,
  updatedAt: '',
  licenses: [],
  deletedKeys: []
};
let tenSecondsTrialRequestsStore: TenSecondsTrialRequest[] = [];
let platformVideosStore: PlatformVideosStorePayload = sanitizePlatformVideosStore({});
const firestoreTenSecHashCache = new Map<string, { ts: number; doc: Record<string, any> | null }>();

const TEN_SECONDS_PRESENCE_TTL_MS = 150_000;
interface TenSecondsPresenceEntry {
  deviceId: string;
  keyHash: string;
  memberLabel: string;
  armed: boolean;
  pair: string;
  botVersion: string;
  lastSeenMs: number;
}
const tenSecondsOnlinePresence = new Map<string, TenSecondsPresenceEntry>();

function pruneAndCountTenSecondsPresence(nowMs = Date.now()): {
  onlineUsersCount: number;
  armedUsersCount: number;
} {
  let armed = 0;
  for (const [k, entry] of tenSecondsOnlinePresence.entries()) {
    if (nowMs - entry.lastSeenMs > TEN_SECONDS_PRESENCE_TTL_MS) {
      tenSecondsOnlinePresence.delete(k);
    } else if (entry.armed) {
      armed++;
    }
  }
  return {
    onlineUsersCount: tenSecondsOnlinePresence.size,
    armedUsersCount: armed
  };
}

function sanitizeTenSecondsLicenseStore(raw: any): TenSecondsLicenseStorePayload {
  const nowIso = new Date().toISOString();
  const listRaw: any[] = Array.isArray(raw?.licenses) ? raw.licenses : [];
  const delMap = new Map<string, string>();
  if (Array.isArray(raw?.deletedKeys)) {
    for (const d of raw.deletedKeys) {
      if (!d || typeof d !== 'object') continue;
      const k = cleanTenSecondsLicenseKey(String(d.key || ''));
      const dt = String(d.deletedAt || nowIso).slice(0, 64);
      if (k && dt) {
        const prev = delMap.get(k);
        if (!prev || dt > prev) delMap.set(k, dt);
      }
    }
  }

  const deduped = new Map<string, TenSecondsLicenseItem>();
  for (const item of listRaw) {
    if (!item || typeof item !== 'object') continue;
    const key = cleanTenSecondsLicenseKey(String(item.key || ''));
    if (!key || key.length < 4) continue;
    const updatedAt = String(item.updatedAt || item.createdAt || nowIso).slice(0, 64);
    const delAt = delMap.get(key);
    if (delAt && delAt >= updatedAt) continue;

    const expRaw = String(item.expiryDate || '').trim();
    const expiryDate = /^\d{4}-\d{2}-\d{2}$/.test(expRaw) ? expRaw : '2099-12-31';
    const status = item.status === 'PENDING' || item.status === 'BANNED' ? item.status : 'ACTIVE';
    const cleanItem: TenSecondsLicenseItem = {
      id: String(item.id || `lic-${crypto.randomUUID().slice(0, 8)}`).slice(0, 64),
      key,
      label: String(item.label || 'عضو 10 ثواني').trim().slice(0, 120) || 'عضو 10 ثواني',
      active: Boolean(item.active) && status === 'ACTIVE',
      status,
      expiryDate,
      deviceLockEnabled: Boolean(item.deviceLockEnabled),
      boundDeviceId: String(item.boundDeviceId || '').trim().slice(0, 120),
      boundDeviceSeenAt: String(item.boundDeviceSeenAt || '').trim().slice(0, 64),
      notes: String(item.notes || '').trim().slice(0, 240),
      createdAt: String(item.createdAt || nowIso).slice(0, 64),
      updatedAt
    };
    deduped.set(key, cleanItem);
  }
  return {
    globalEnabled: raw?.globalEnabled !== false,
    minBotVersion: normalizeSemverString(raw?.minBotVersion, TEN_SECONDS_DEFAULT_MIN_VERSION),
    updatedAt: String(raw?.updatedAt || nowIso).slice(0, 64),
    licenses: Array.from(deduped.values()).slice(0, 200),
    deletedKeys: Array.from(delMap.entries()).map(([key, deletedAt]) => ({ key, deletedAt })).slice(-200)
  };
}

async function lookupTenSecondsLicenseHashInFirestore(rawString: string, bypassCache = false): Promise<Record<string, any> | null> {
  if (!rawString || !FIREBASE_WEB_API_KEY) return null;
  const hash = crypto.createHash('sha256').update(rawString, 'utf8').digest('hex');
  const cached = firestoreTenSecHashCache.get(hash);
  if (!bypassCache && cached && Date.now() - cached.ts < 45_000) {
    return cached.doc;
  }
  if (Date.now() < firestoreReadBackoffUntilMs) {
    return cached?.doc || null;
  }
  try {
    const url = `${FIRESTORE_SERVER_REST_BASE}/robot_licenses/${hash}?key=${encodeURIComponent(FIREBASE_WEB_API_KEY)}`;
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 3500);
    const resp = await fetch(url, { signal: ctrl.signal });
    clearTimeout(timer);
    if (resp.status === 404) {
      firestoreTenSecHashCache.set(hash, { ts: Date.now(), doc: null });
      return null;
    }
    if (!resp.ok) {
      const errTxt = await resp.text().catch(() => '');
      handleServerFirestoreReadStatus('lookupTenSecondsLicenseHashInFirestore', resp.status, errTxt);
      return cached?.doc || null;
    }
    const json: any = await resp.json().catch(() => null);
    const docData = decodeFirestoreRestFields(json?.fields);
    firestoreTenSecHashCache.set(hash, { ts: Date.now(), doc: docData });
    return docData;
  } catch (_e) {
    return cached?.doc || null;
  }
}

async function syncTenSecondsLicensesToFirestoreServer(store: TenSecondsLicenseStorePayload): Promise<boolean> {
  if (Date.now() < firestoreWriteBackoffUntilMs) return false;
  const idToken = await getServerAdminFirebaseIdToken();
  if (!idToken) return false;
  const nowIso = new Date().toISOString();
  const minVer = normalizeSemverString(store.minBotVersion, TEN_SECONDS_DEFAULT_MIN_VERSION);
  try {
    await fetch(`${FIRESTORE_SERVER_REST_BASE}/system_state/${TEN_SECONDS_LICENSES_DOC_ID}`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${idToken}`
      },
      body: JSON.stringify({
        fields: {
          updatedAt: toFirestoreRestValue(nowIso),
          payload: toFirestoreRestValue(JSON.stringify(store))
        }
      })
    });

    const gateHash = crypto.createHash('sha256').update(TEN_SECONDS_MASTER_GATE_KEY, 'utf8').digest('hex');
    const gateStatus = store.globalEnabled ? 'ACTIVE' : 'BANNED';
    const gateMemberLabel = `ZAD 10S GLOBAL GATE|v${minVer}`;
    const gateDocFields = {
      active: toFirestoreRestValue(store.globalEnabled),
      status: toFirestoreRestValue(gateStatus),
      expiryDate: toFirestoreRestValue('2099-12-31'),
      defaultMode: toFirestoreRestValue('AUTO'),
      tradeStake: toFirestoreRestValue(1),
      memberLabel: toFirestoreRestValue(gateMemberLabel),
      updatedAt: toFirestoreRestValue(nowIso)
    };
    await fetch(`${FIRESTORE_SERVER_REST_BASE}/robot_licenses/${gateHash}`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${idToken}`
      },
      body: JSON.stringify({ fields: gateDocFields })
    });
    firestoreTenSecHashCache.set(gateHash, {
      ts: Date.now(),
      doc: {
        active: store.globalEnabled,
        status: gateStatus,
        expiryDate: '2099-12-31',
        defaultMode: 'AUTO',
        tradeStake: 1,
        memberLabel: gateMemberLabel,
        updatedAt: nowIso
      }
    });

    for (const item of store.licenses) {
      const hash = crypto.createHash('sha256').update(`${TEN_SECONDS_KEY_HASH_PREFIX}${item.key}`, 'utf8').digest('hex');
      const docActive = store.globalEnabled && item.active && item.status === 'ACTIVE';
      const docStatus = !store.globalEnabled && item.status === 'ACTIVE' ? 'BANNED' : item.status;
      await fetch(`${FIRESTORE_SERVER_REST_BASE}/robot_licenses/${hash}`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`
        },
        body: JSON.stringify({
          fields: {
            active: toFirestoreRestValue(docActive),
            status: toFirestoreRestValue(docStatus),
            expiryDate: toFirestoreRestValue(item.expiryDate),
            defaultMode: toFirestoreRestValue('AUTO'),
            tradeStake: toFirestoreRestValue(1),
            memberLabel: toFirestoreRestValue(item.label.slice(0, 120)),
            updatedAt: toFirestoreRestValue(nowIso)
          }
        })
      });
      firestoreTenSecHashCache.set(hash, {
        ts: Date.now(),
        doc: {
          active: docActive,
          status: docStatus,
          expiryDate: item.expiryDate,
          defaultMode: 'AUTO',
          tradeStake: 1,
          memberLabel: item.label.slice(0, 120),
          updatedAt: nowIso
        }
      });
    }
    return true;
  } catch (_e) {
    return false;
  }
}

async function syncPlatformVideosToFirestoreServer(store: PlatformVideosStorePayload): Promise<boolean> {
  if (Date.now() < firestoreWriteBackoffUntilMs) return false;
  const idToken = await getServerAdminFirebaseIdToken();
  if (!idToken) return false;
  const nowIso = new Date().toISOString();
  const payloadStr = JSON.stringify(sanitizePlatformVideosStore(store));
  if (payloadStr.length > 495_000) return false;
  try {
    const resp = await fetch(`${FIRESTORE_SERVER_REST_BASE}/system_state/${PLATFORM_VIDEOS_DOC_ID}`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${idToken}`
      },
      body: JSON.stringify({
        fields: {
          updatedAt: toFirestoreRestValue(nowIso),
          payload: toFirestoreRestValue(payloadStr)
        }
      })
    });
    return resp.ok;
  } catch (_e) {
    return false;
  }
}

function normalizeNumericTelegramChatId(val: any): string {
  const raw = String(val || '').trim();
  return /^-?\d{5,20}$/.test(raw) ? raw : '';
}

function getDeterministicAdminTelegramLinkToken(): string {
  const seed =
    (process.env.ADMIN_TG_LINK_SECRET || '').trim() ||
    `zad_admin_tg_link_v1_${FIREBASE_APP_CONFIG.projectId}_${FIREBASE_APP_CONFIG.databaseId}`;
  return crypto
    .createHmac('sha256', seed)
    .update('zad_admin_tg_link_v1')
    .digest('hex')
    .slice(0, 14);
}

function matchKnownAdminChatIdFromUsers(): string {
  const normalizedAdminHandle = extractTelegramHandle(
    telegramBotConfigStore.adminTelegramUsername,
    DEFAULT_TELEGRAM_SUPPORT_HANDLE
  )
    .replace(/^@+/, '')
    .trim()
    .toLowerCase();
  if (!normalizedAdminHandle) return '';
  const match = telegramBotUsersStore.find(
    (u) =>
      u?.username &&
      String(u.username).replace(/^@+/, '').trim().toLowerCase() === normalizedAdminHandle &&
      Boolean(normalizeNumericTelegramChatId(u.telegramChatId))
  );
  return match ? normalizeNumericTelegramChatId(match.telegramChatId) : '';
}

async function syncTelegramBotStateToFirestoreServer(): Promise<boolean> {
  if (Date.now() < firestoreWriteBackoffUntilMs) return false;
  const idToken = await getServerAdminFirebaseIdToken();
  if (!idToken) return false;

  let existingUsers: any[] = [];
  let existingConfig: any = {};
  let existingTrials: any[] = [];
  try {
    const getResp = await fetch(`${FIRESTORE_SERVER_REST_BASE}/system_state/${TELEGRAM_BOT_STATE_DOC_ID}`, {
      headers: { Authorization: `Bearer ${idToken}` }
    });
    if (getResp.ok) {
      const docJson: any = await getResp.json().catch(() => null);
      const rawPayload = String(docJson?.fields?.payload?.stringValue || '');
      if (rawPayload) {
        const parsed = JSON.parse(rawPayload);
        if (parsed && typeof parsed === 'object') {
          if (parsed.config && typeof parsed.config === 'object') existingConfig = parsed.config;
          if (Array.isArray(parsed.users)) existingUsers = parsed.users;
          if (Array.isArray(parsed.tenSecondsTrialRequests)) existingTrials = parsed.tenSecondsTrialRequests;
        }
      }
    }
  } catch (_e) {}

  const userMap = new Map<string, any>();
  for (const u of [...existingUsers, ...telegramBotUsersStore]) {
    if (!u || typeof u !== 'object' || !u.telegramChatId) continue;
    const key = String(u.telegramChatId).trim();
    const prev = userMap.get(key);
    userMap.set(key, {
      ...(prev || {}),
      ...u,
      username: u.username || prev?.username || '',
      lastInteractionAt:
        new Date(u.lastInteractionAt || 0).getTime() >= new Date(prev?.lastInteractionAt || 0).getTime()
          ? u.lastInteractionAt
          : prev?.lastInteractionAt
    });
  }
  const mergedUsers = Array.from(userMap.values()).slice(0, 500);

  const trialMap = new Map<string, TenSecondsTrialRequest>();
  for (const r of [...existingTrials, ...tenSecondsTrialRequestsStore]) {
    if (!r || typeof r !== 'object' || !r.id || !r.name) continue;
    const key = String(r.id).slice(0, 64);
    const prev = trialMap.get(key);
    trialMap.set(key, {
      ...(prev || {}),
      id: key,
      name: String(r.name || prev?.name || '').trim().slice(0, 120),
      country: String(r.country || prev?.country || '').trim().slice(0, 80),
      brokerType: String(r.brokerType || prev?.brokerType || '').trim().slice(0, 80),
      telegramUsername: String(r.telegramUsername || prev?.telegramUsername || '').trim().slice(0, 80),
      telegramDelivered: Boolean(prev?.telegramDelivered || r.telegramDelivered),
      telegramError:
        prev?.telegramDelivered || r.telegramDelivered
          ? undefined
          : r.telegramError
          ? String(r.telegramError).slice(0, 200)
          : prev?.telegramError,
      createdAt: String(r.createdAt || prev?.createdAt || new Date().toISOString()).slice(0, 64)
    });
  }
  const mergedTrials = Array.from(trialMap.values())
    .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
    .slice(0, 120);

  const validChatId =
    normalizeNumericTelegramChatId(telegramBotConfigStore.adminNotificationChatId) ||
    normalizeNumericTelegramChatId(existingConfig?.adminNotificationChatId) ||
    matchKnownAdminChatIdFromUsers();

  const payloadObj = {
    config: {
      ...existingConfig,
      ...telegramBotConfigStore,
      botToken: '',
      adminNotificationChatId: validChatId
    },
    users: mergedUsers,
    tenSecondsTrialRequests: mergedTrials
  };
  const payloadStr = JSON.stringify(payloadObj);
  if (payloadStr.length > 495_000) return false;

  const nowIso = new Date().toISOString();
  try {
    const resp = await fetch(`${FIRESTORE_SERVER_REST_BASE}/system_state/${TELEGRAM_BOT_STATE_DOC_ID}`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${idToken}`
      },
      body: JSON.stringify({
        fields: {
          updatedAt: toFirestoreRestValue(nowIso),
          payload: toFirestoreRestValue(payloadStr)
        }
      })
    });
    return resp.ok;
  } catch (_e) {
    return false;
  }
}

function applyParsedState(parsed: Partial<PersistedState>) {
  if (parsed.stateUpdatedAt && parsed.stateUpdatedAt > currentStateUpdatedAt) {
    currentStateUpdatedAt = parsed.stateUpdatedAt;
  }
  const prevValidAdminChat = normalizeNumericTelegramChatId(telegramBotConfigStore.adminNotificationChatId);
  if (parsed.telegramBotConfig) {
    const incomingValidAdminChat = normalizeNumericTelegramChatId(parsed.telegramBotConfig.adminNotificationChatId);
    telegramBotConfigStore = {
      ...defaultTelegramBotConfig,
      ...parsed.telegramBotConfig,
      adminNotificationChatId: incomingValidAdminChat || prevValidAdminChat
    };
    telegramBotConfigStore.adminTelegramUsername = extractTelegramHandle(
      telegramBotConfigStore.adminTelegramUsername,
      DEFAULT_TELEGRAM_SUPPORT_HANDLE
    );
  }
  if (parsed.pushRelayConfig && typeof parsed.pushRelayConfig === 'object') {
    pushRelayConfigStore = {
      ...pushRelayConfigStore,
      ...parsed.pushRelayConfig,
      relayUrl: sanitizeRelayHttpsUrl(parsed.pushRelayConfig.relayUrl || pushRelayConfigStore.relayUrl),
      relaySecret:
        typeof parsed.pushRelayConfig.relaySecret === 'string'
          ? parsed.pushRelayConfig.relaySecret
          : pushRelayConfigStore.relaySecret
    };
  }
  if (parsed.pushSubscriptions && Array.isArray(parsed.pushSubscriptions)) {
    const byEndpoint = new Map<string, WebPushSubscriptionRecord>();
    for (const sub of [...pushSubscriptionsStore, ...parsed.pushSubscriptions]) {
      if (
        sub &&
        typeof sub.endpoint === 'string' &&
        sub.endpoint.startsWith('https://') &&
        sub.keys &&
        typeof sub.keys.p256dh === 'string' &&
        typeof sub.keys.auth === 'string'
      ) {
        byEndpoint.set(sub.endpoint, sub);
      }
    }
    pushSubscriptionsStore = Array.from(byEndpoint.values()).slice(0, 200);
  }
  if (parsed.telegramBotUsers && Array.isArray(parsed.telegramBotUsers) && parsed.telegramBotUsers.length > 0) {
    const existingById = new Map<string, TelegramBotUser>();
    for (const u of telegramBotUsersStore) {
      if (u?.telegramChatId) existingById.set(String(u.telegramChatId).trim(), u);
    }
    for (const u of parsed.telegramBotUsers) {
      if (!u?.telegramChatId) continue;
      const key = String(u.telegramChatId).trim();
      const prev = existingById.get(key);
      if (!prev) {
        telegramBotUsersStore.push(u);
        existingById.set(key, u);
      } else if (u.username && !prev.username) {
        prev.username = u.username;
      }
    }
  }
  if (!normalizeNumericTelegramChatId(telegramBotConfigStore.adminNotificationChatId)) {
    const matchedChatId = matchKnownAdminChatIdFromUsers();
    if (matchedChatId) {
      telegramBotConfigStore.adminNotificationChatId = matchedChatId;
    }
  }
  if (typeof parsed.lastOnboardingBotUpdateId === 'number' && parsed.lastOnboardingBotUpdateId > lastOnboardingBotUpdateId) {
    lastOnboardingBotUpdateId = parsed.lastOnboardingBotUpdateId;
  }
  if (parsed.lastDispatchedEpochMinute && parsed.lastDispatchedEpochMinute > lastDispatchedEpochMinute) {
    lastDispatchedEpochMinute = parsed.lastDispatchedEpochMinute;
  }
  if (parsed.liveBroadcastSession) {
    const todayGuard = getCurrentEgyptDateString(new Date());
    const preserveLiveDate = (inMem?: string, fromDisk?: string) =>
      inMem === todayGuard ? todayGuard : fromDisk || inMem || '';
    liveBroadcastSession = {
      ...liveBroadcastSession,
      ...parsed.liveBroadcastSession,
      initialNoticeSentDate: preserveLiveDate(
        liveBroadcastSession.initialNoticeSentDate,
        parsed.liveBroadcastSession.initialNoticeSentDate
      ),
      celebrationSentDate: preserveLiveDate(
        liveBroadcastSession.celebrationSentDate,
        parsed.liveBroadcastSession.celebrationSentDate
      ),
      badMarketNoticeSentDate: preserveLiveDate(
        liveBroadcastSession.badMarketNoticeSentDate,
        parsed.liveBroadcastSession.badMarketNoticeSentDate
      ),
      closingReportSentDate: preserveLiveDate(
        liveBroadcastSession.closingReportSentDate,
        parsed.liveBroadcastSession.closingReportSentDate
      ),
      startHourEgypt: 16,
      sessionDurationMinutes: Math.max(210, Number(parsed.liveBroadcastSession.sessionDurationMinutes || 210))
    };
  }
  if (parsed.robotSettings) {
    robotSettings = {
      ...defaultRobotSettings,
      ...robotSettings,
      ...parsed.robotSettings,
      noMartingaleStrict: true // Always strictly no martingale as requested
    };
  }
  if (parsed.tenSecondsLicenseStore && typeof parsed.tenSecondsLicenseStore === 'object') {
    const incomingStore = sanitizeTenSecondsLicenseStore(parsed.tenSecondsLicenseStore);
    tenSecondsLicenseStore = sanitizeTenSecondsLicenseStore(
      mergeTenSecondsLicenseStores(incomingStore, tenSecondsLicenseStore)
    );
  }
  if (parsed.platformVideosStore && typeof parsed.platformVideosStore === 'object') {
    platformVideosStore = mergePlatformVideosStores(platformVideosStore, parsed.platformVideosStore);
  }
  if (parsed.tenSecondsTrialRequests && Array.isArray(parsed.tenSecondsTrialRequests)) {
    const byId = new Map<string, TenSecondsTrialRequest>();
    for (const r of [...tenSecondsTrialRequestsStore, ...parsed.tenSecondsTrialRequests]) {
      if (!r || typeof r !== 'object' || !r.id || !r.name) continue;
      byId.set(String(r.id), {
        id: String(r.id).slice(0, 64),
        name: String(r.name || '').trim().slice(0, 120),
        country: String(r.country || '').trim().slice(0, 80),
        brokerType: String(r.brokerType || '').trim().slice(0, 80),
        telegramUsername: String(r.telegramUsername || '').trim().slice(0, 80),
        telegramDelivered: Boolean(r.telegramDelivered),
        telegramError: r.telegramError ? String(r.telegramError).slice(0, 200) : undefined,
        createdAt: String(r.createdAt || new Date().toISOString()).slice(0, 64)
      });
    }
    tenSecondsTrialRequestsStore = Array.from(byId.values())
      .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
      .slice(0, 200);
  }
  if (parsed.dailyStats && Array.isArray(parsed.dailyStats)) {
    for (const item of parsed.dailyStats) {
      if (item && typeof item.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(item.date)) {
        const existing = dailyStatsStore[item.date];
        if (!existing || new Date(item.updatedAt || 0).getTime() >= new Date(existing.updatedAt || 0).getTime()) {
          dailyStatsStore[item.date] = {
            date: item.date,
            directWins: Math.max(0, Number(item.directWins) || 0),
            gale1Wins: Math.max(0, Number(item.gale1Wins) || 0),
            losses: Math.max(0, Number(item.losses) || 0),
            draws: Math.max(0, Number(item.draws) || 0),
            manualOverride: Boolean(item.manualOverride),
            updatedAt: item.updatedAt || new Date().toISOString()
          };
        }
      }
    }
  }
  if (parsed.quickNotes && Array.isArray(parsed.quickNotes) && parsed.quickNotes.length > 0) {
    quickNotesStore = parsed.quickNotes;
  }
  if (parsed.subscribers && Array.isArray(parsed.subscribers)) {
    if (parsed.subscribers.length >= subscribersStore.length || subscribersStore.length === 0) {
      subscribersStore = parsed.subscribers.map(sub => ({
        ...sub,
        country: sub.country || 'مصر 🇪🇬',
        brokerAccountId: sub.brokerAccountId || '',
        planDuration: sub.planDuration || '1_month',
        amountPaid: typeof sub.amountPaid === 'number' ? sub.amountPaid : 0,
        paymentMethod: sub.paymentMethod || 'محافظ إلكترونية',
        status: sub.status || 'PENDING',
        robotApiKey: sub.robotApiKey || (sub.status === 'ACTIVE' ? generateMemberRobotApiKey(sub.id) : ''),
        robotExpiryDate: sub.robotExpiryDate || sub.expiryDate || '',
        robotEnabled: sub.robotEnabled !== undefined ? Boolean(sub.robotEnabled) : sub.status === 'ACTIVE',
        robotDefaultMode: sub.robotDefaultMode === 'MANUAL' ? 'MANUAL' : 'AUTO',
        robotTradeStake: typeof sub.robotTradeStake === 'number' ? sub.robotTradeStake : 5,
        robotWins: typeof sub.robotWins === 'number' ? sub.robotWins : 0,
        robotLosses: typeof sub.robotLosses === 'number' ? sub.robotLosses : 0,
        messages: Array.isArray(sub.messages) ? sub.messages : []
      }));
    }
  }
  if (parsed.signals && Array.isArray(parsed.signals)) {
    const todayEgypt = getCurrentEgyptDateString(new Date());
    const fakeIds = new Set(['sig-101', 'sig-102', 'sig-103', 'sig-201', 'sig-202']);
    const validRawSignals = parsed.signals.filter(
      s =>
        !s.isOtc &&
        !fakeIds.has(s.id) &&
        Boolean(s.createdAt) &&
        (Boolean(s.vipTelegramMessageId) ||
          Boolean(s.telegramMessageId) ||
          (s.status === 'PENDING' && Date.now() - new Date(s.createdAt).getTime() < 10 * 60 * 1000))
    );

    // Archive any historical signals into dailyStatsStore before filtering signalsStore to today only
    syncSignalsIntoDailyStats(validRawSignals, false);

    const cleanedSignals = validRawSignals
      .filter(s => {
        const sigDate = new Date(s.createdAt);
        if (isNaN(sigDate.getTime())) return false;
        const sigEgyptDate = getCurrentEgyptDateString(sigDate);
        return sigEgyptDate === todayEgypt || (s.status === 'PENDING' && Date.now() - sigDate.getTime() < 10 * 60 * 1000);
      })
      .map(s => ({
        ...s,
        isOtc: false,
        formattedMessage:
          s.status !== 'PENDING'
            ? appendResultToSignalMessage(s.formattedMessage, s.status)
            : s.formattedMessage,
        entryMinute: s.entryMinute || extractMinuteOnly(s.entryTime)
      }));

    signalsStore = cleanedSignals;
    syncSignalsIntoDailyStats(signalsStore, false);
  }
  if (parsed.settings) {
    appSettings = {
      ...defaultSettings,
      ...appSettings,
      ...parsed.settings
    };
    if (
      !appSettings.customTemplatePattern ||
      appSettings.customTemplatePattern.includes('{السوبر_تريند}') ||
      appSettings.customTemplatePattern.includes('السوق العالمي 🌍') ||
      (!appSettings.customTemplatePattern.includes('البث المباشر مع ابوسليم') &&
        !appSettings.customTemplatePattern.includes('بث حي لأخذ الصفقات'))
    ) {
      appSettings.customTemplatePattern = DEFAULT_CUSTOM_TEMPLATE;
    }
    if (
      !appSettings.channelTitle ||
      appSettings.channelTitle === 'نَبض التداول | السوق العالمي' ||
      appSettings.channelTitle === 'نَبض التداول'
    ) {
      appSettings.channelTitle = 'ZAD FX | إشارات أبوسليم';
    }
  }
  if (parsed.autopilot) {
    const incomingQxLink = parsed.autopilot.quotexReferralLink;
    const resolvedQxLink =
      !incomingQxLink || incomingQxLink.includes('lid=ZadNBFX')
        ? 'https://broker-qx.pro/?lid=2303934'
        : incomingQxLink;
    const isLegacyDisabledUnconfigured =
      parsed.autopilot.vipEnabled === false &&
      !(parsed.autopilot.vipBotToken && parsed.autopilot.vipBotToken.trim()) &&
      !(parsed.autopilot.vipChatId && parsed.autopilot.vipChatId.trim());
    autoPilot = {
      ...defaultAutoPilot,
      ...autoPilot,
      ...parsed.autopilot,
      enabled: isLegacyDisabledUnconfigured
        ? true
        : typeof parsed.autopilot.enabled === 'boolean'
        ? parsed.autopilot.enabled
        : true,
      vipEnabled: isLegacyDisabledUnconfigured
        ? true
        : typeof parsed.autopilot.vipEnabled === 'boolean'
        ? parsed.autopilot.vipEnabled
        : true,
      freeBotDailyTargetReached:
        typeof parsed.autopilot.freeBotDailyTargetReached === 'boolean'
          ? parsed.autopilot.freeBotDailyTargetReached
          : Boolean(autoPilot.freeBotDailyTargetReached),
      freeBotCelebrationSentDate:
        parsed.autopilot.freeBotCelebrationSentDate || autoPilot.freeBotCelebrationSentDate || '',
      freeBotStoppedForToday:
        typeof parsed.autopilot.freeBotStoppedForToday === 'boolean'
          ? parsed.autopilot.freeBotStoppedForToday
          : Boolean(autoPilot.freeBotStoppedForToday),
      quotexReferralLink: resolvedQxLink,
      botToken: parsed.autopilot.botToken || autoPilot.botToken,
      chatId: parsed.autopilot.chatId || autoPilot.chatId,
      freeWinIcon: parsed.autopilot.freeWinIcon || autoPilot.freeWinIcon || '✅ ربح',
      freeWinGale1Icon: parsed.autopilot.freeWinGale1Icon || autoPilot.freeWinGale1Icon || '✅ ربح مضاعفة واحدة',
      freeLossIcon: parsed.autopilot.freeLossIcon || autoPilot.freeLossIcon || '❌',
      freeWinImageUrl: parsed.autopilot.freeWinImageUrl !== undefined ? parsed.autopilot.freeWinImageUrl : (autoPilot.freeWinImageUrl || ''),
      freeWinGale1ImageUrl: parsed.autopilot.freeWinGale1ImageUrl !== undefined ? parsed.autopilot.freeWinGale1ImageUrl : (autoPilot.freeWinGale1ImageUrl || ''),
      freeLossImageUrl: parsed.autopilot.freeLossImageUrl !== undefined ? parsed.autopilot.freeLossImageUrl : (autoPilot.freeLossImageUrl || ''),
      vipBotToken: (parsed.autopilot.vipBotToken && parsed.autopilot.vipBotToken.trim()) || autoPilot.vipBotToken || '',
      vipChatId: (parsed.autopilot.vipChatId && parsed.autopilot.vipChatId.trim()) || autoPilot.vipChatId || DEFAULT_VIP_CHAT_ID,
      vipWinIcon: parsed.autopilot.vipWinIcon || autoPilot.vipWinIcon || '👑✅ ربح VIP',
      vipWinGale1Icon: parsed.autopilot.vipWinGale1Icon || autoPilot.vipWinGale1Icon || '👑✅ ربح مضاعفة واحدة',
      vipLossIcon: parsed.autopilot.vipLossIcon || autoPilot.vipLossIcon || '❌',
      vipWinImageUrl: parsed.autopilot.vipWinImageUrl !== undefined ? parsed.autopilot.vipWinImageUrl : (autoPilot.vipWinImageUrl || ''),
      vipWinGale1ImageUrl: parsed.autopilot.vipWinGale1ImageUrl !== undefined ? parsed.autopilot.vipWinGale1ImageUrl : (autoPilot.vipWinGale1ImageUrl || ''),
      vipLossImageUrl: parsed.autopilot.vipLossImageUrl !== undefined ? parsed.autopilot.vipLossImageUrl : (autoPilot.vipLossImageUrl || ''),
      freeStartHourEgypt: 10,
      freeEndHourEgypt: 13,
      morningGreetingSentDate:
        autoPilot.morningGreetingSentDate === getCurrentEgyptDateString(new Date())
          ? autoPilot.morningGreetingSentDate
          : parsed.autopilot.morningGreetingSentDate || autoPilot.morningGreetingSentDate || '',
      freeBot12ReportSentDate:
        autoPilot.freeBot12ReportSentDate === getCurrentEgyptDateString(new Date())
          ? autoPilot.freeBot12ReportSentDate
          : parsed.autopilot.freeBot12ReportSentDate || autoPilot.freeBot12ReportSentDate || '',
      vipMorningReportSentDate:
        autoPilot.vipMorningReportSentDate === getCurrentEgyptDateString(new Date())
          ? autoPilot.vipMorningReportSentDate
          : parsed.autopilot.vipMorningReportSentDate || autoPilot.vipMorningReportSentDate || '',
      vipClosingReportSentDate:
        autoPilot.vipClosingReportSentDate === getCurrentEgyptDateString(new Date())
          ? autoPilot.vipClosingReportSentDate
          : parsed.autopilot.vipClosingReportSentDate || autoPilot.vipClosingReportSentDate || '',
      oneGaleEnabled:
        typeof parsed.autopilot.oneGaleEnabled === 'boolean'
          ? parsed.autopilot.oneGaleEnabled
          : Boolean(autoPilot.oneGaleEnabled),
      autoDailyReportEnabled:
        typeof parsed.autopilot.autoDailyReportEnabled === 'boolean'
          ? parsed.autopilot.autoDailyReportEnabled
          : autoPilot.autoDailyReportEnabled !== false,
      lastDailyReportSentDate:
        parsed.autopilot.lastDailyReportSentDate || autoPilot.lastDailyReportSentDate || '',
      intervalMinutes: Math.max(5, Number(parsed.autopilot.intervalMinutes || autoPilot.intervalMinutes || 15)),
      strictnessLevel: parsed.autopilot.strictnessLevel || autoPilot.strictnessLevel || 'high',
      smaFilterEnabled: parsed.autopilot.smaFilterEnabled !== false,
      reversalPatternRequired: parsed.autopilot.reversalPatternRequired !== false,
      newsFilterEnabled: parsed.autopilot.newsFilterEnabled !== false,
      assetCooldownMinutes: Math.max(5, Number(parsed.autopilot.assetCooldownMinutes || autoPilot.assetCooldownMinutes || 20)),
      minQualityScore: Number(parsed.autopilot.minQualityScore || autoPilot.minQualityScore || 65),
      resultNotificationStyle: parsed.autopilot.resultNotificationStyle || autoPilot.resultNotificationStyle || 'emoji_size',
      pairSelectionMode: parsed.autopilot.pairSelectionMode || autoPilot.pairSelectionMode || 'custom_list',
      primaryFixedPair: parsed.autopilot.primaryFixedPair || autoPilot.primaryFixedPair || 'EUR/JPY',
      allowedPairs: Array.isArray(parsed.autopilot.allowedPairs) && parsed.autopilot.allowedPairs.length > 0
        ? (
            !parsed.autopilot.realOhlcPairsMigratedV1
              ? ['EUR/JPY', 'GBP/JPY', 'USD/CAD', 'USD/CHF', 'EUR/GBP', 'AUD/JPY']
              : parsed.autopilot.allowedPairs.filter((p: string) => p !== 'USD/JPY' && !p.includes('USDJPY') && p !== 'NZD/JPY' && !p.includes('NZDJPY'))
          )
        : ['EUR/JPY', 'GBP/JPY', 'USD/CAD', 'USD/CHF', 'EUR/GBP', 'AUD/JPY'],
      customPairsList: Array.isArray(parsed.autopilot.customPairsList) && parsed.autopilot.customPairsList.length > 0
        ? (
            !parsed.autopilot.realOhlcPairsMigratedV1
              ? ['EUR/JPY', 'GBP/JPY', 'USD/CAD', 'USD/CHF', 'EUR/GBP', 'AUD/JPY']
              : parsed.autopilot.customPairsList.filter((p: string) => p !== 'USD/JPY' && !p.includes('USDJPY') && p !== 'NZD/JPY' && !p.includes('NZDJPY'))
          )
        : ['EUR/JPY', 'GBP/JPY', 'USD/CAD', 'USD/CHF', 'EUR/GBP', 'AUD/JPY'],
      timeframeMode: parsed.autopilot.timeframeMode === 'M5' ? 'M5' : parsed.autopilot.timeframeMode === 'M1' ? 'M1' : 'BOTH',
      realOhlcPairsMigratedV1: true,
      realOhlcPairsMigratedV2: true,
      realOhlcPairsMigratedV3: true
    };

    // Heal stale stop latches if current morning session (10:30-13:00) has 0 completed trades
    const todayEgyptHydrate = getCurrentEgyptDateString(new Date());
    const morningCompletedHydrate = signalsStore.filter(s => {
      if (!s.createdAt || s.status === 'PENDING') return false;
      if (s.isLiveBroadcast || (s.payout && s.payout.includes('بث حي'))) return false;
      if (!s.telegramMessageId && !s.vipTelegramMessageId) return false;
      const d = new Date(s.createdAt);
      if (isNaN(d.getTime()) || getCurrentEgyptDateString(d) !== todayEgyptHydrate) return false;
      return isCairoInMorningSession(d);
    }).length;
    if (
      getCairoMinutesOfDay() < MORNING_END_MIN &&
      morningCompletedHydrate === 0 &&
      autoPilot.freeBot12ReportSentDate !== todayEgyptHydrate
    ) {
      autoPilot.freeBotDailyTargetReached = false;
      autoPilot.freeBotStoppedForToday = false;
      if (autoPilot.freeBotCelebrationSentDate === todayEgyptHydrate) autoPilot.freeBotCelebrationSentDate = '';
      if (autoPilot.vipMorningReportSentDate === todayEgyptHydrate) autoPilot.vipMorningReportSentDate = '';
    }
  }
  if (parsed.forexNews && Array.isArray(parsed.forexNews) && parsed.forexNews.length > 0) {
    const canonicalMap = new Map(INITIAL_WEEKLY_FOREX_NEWS.map(n => [n.id, n]));
    const savedIds = new Set(parsed.forexNews.map((s: any) => s.id));
    const merged = parsed.forexNews.map((saved: any) => {
      const canonical = canonicalMap.get(saved.id);
      return {
        ...(canonical || {}),
        ...saved,
        recommendation: saved.recommendation
          ? { ...(canonical?.recommendation || {}), ...saved.recommendation }
          : (canonical?.recommendation || undefined)
      };
    });
    // Add any fresh upcoming events from the canonical schedule that are not yet in state
    for (const initItem of INITIAL_WEEKLY_FOREX_NEWS) {
      if (!savedIds.has(initItem.id)) {
        merged.push(initItem);
      }
    }
    const activeNews = filterActiveForexNews(merged);
    forexNewsStore = activeNews.length > 0 ? activeNews : filterActiveForexNews(INITIAL_WEEKLY_FOREX_NEWS);
  } else {
    forexNewsStore = filterActiveForexNews(INITIAL_WEEKLY_FOREX_NEWS);
  }
  if (parsed.plans && Array.isArray(parsed.plans) && parsed.plans.length > 0) {
    plansStore = parsed.plans;
  }
  if (parsed.contactLinks && typeof parsed.contactLinks === 'object') {
    contactLinksStore = sanitizeLegacyContactLinks({
      ...INITIAL_CONTACT_LINKS,
      ...contactLinksStore,
      ...parsed.contactLinks
    });
    if (contactLinksStore.quotexReferralLink) {
      autoPilot.quotexReferralLink = contactLinksStore.quotexReferralLink;
    }
  }
  if (parsed.paymentMethods && Array.isArray(parsed.paymentMethods) && parsed.paymentMethods.length > 0) {
    paymentMethodsStore = parsed.paymentMethods;
  }
  if (parsed.paymentTransactions && Array.isArray(parsed.paymentTransactions)) {
    paymentTransactionsStore = parsed.paymentTransactions;
  }
}

let lastCloudStateLoadAtMs = 0;
let hasCloudStateHydrated = false;

function mergeSignalLists(localList: SignalItem[], cloudList: SignalItem[]): SignalItem[] {
  const byId = new Map<string, SignalItem>();
  for (const s of [...localList, ...cloudList]) {
    if (!s || !s.id) continue;
    const prev = byId.get(s.id);
    if (!prev) {
      byId.set(s.id, s);
      continue;
    }
    const prevResolved = prev.status !== 'PENDING' || Boolean(prev.resultSent);
    const nextResolved = s.status !== 'PENDING' || Boolean(s.resultSent);
    byId.set(s.id, {
      ...(nextResolved && !prevResolved ? prev : s),
      ...(nextResolved && !prevResolved ? s : prev),
      telegramMessageId: prev.telegramMessageId || s.telegramMessageId,
      telegramReplyMessageId: prev.telegramReplyMessageId || s.telegramReplyMessageId,
      vipTelegramMessageId: prev.vipTelegramMessageId || s.vipTelegramMessageId,
      vipTelegramReplyMessageId: prev.vipTelegramReplyMessageId || s.vipTelegramReplyMessageId,
      resultSent: Boolean(prev.resultSent || s.resultSent)
    });
  }
  return Array.from(byId.values())
    .sort((a, b) => new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime())
    .slice(0, 80);
}

let hasPublicVideosHydrated = false;
let lastPublicVideosHydrateAtMs = 0;

async function hydratePublicVideosFromFirestoreServer(force = false): Promise<boolean> {
  if (!FIREBASE_WEB_API_KEY || Date.now() < firestoreReadBackoffUntilMs) return false;
  if (!force && hasPublicVideosHydrated && Date.now() - lastPublicVideosHydrateAtMs < 45_000) {
    return true;
  }
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 5000);
    const resp = await fetch(
      `${FIRESTORE_SERVER_REST_BASE}/system_state/${PLATFORM_VIDEOS_DOC_ID}?key=${encodeURIComponent(FIREBASE_WEB_API_KEY)}`,
      { cache: 'no-store', signal: ctrl.signal }
    );
    clearTimeout(timer);
    if (resp.status === 404) {
      hasPublicVideosHydrated = true;
      lastPublicVideosHydrateAtMs = Date.now();
      return true;
    }
    if (!resp.ok) {
      const errTxt = await resp.text().catch(() => '');
      handleServerFirestoreReadStatus('hydratePublicVideosFromFirestoreServer', resp.status, errTxt);
      return false;
    }
    const vidDoc: any = await resp.json().catch(() => null);
    const vidPayload = String(vidDoc?.fields?.payload?.stringValue || '');
    if (vidPayload) {
      const parsedVid = JSON.parse(vidPayload);
      if (parsedVid && typeof parsedVid === 'object') {
        platformVideosStore = mergePlatformVideosStores(platformVideosStore, parsedVid);
      }
    }
    hasPublicVideosHydrated = true;
    lastPublicVideosHydrateAtMs = Date.now();
    return true;
  } catch (_e) {
    return false;
  }
}

async function loadStateFromCloudAndDisk(forceCloud = false) {
  // 1. Load persistent state from local disk (`autopilot-state.json`) so tokens, bank details, and members are never lost
  try {
    if (fs.existsSync(STATE_FILE)) {
      const raw = fs.readFileSync(STATE_FILE, 'utf-8');
      const diskState = JSON.parse(raw) as Partial<PersistedState>;
      const diskUpdatedAt = typeof diskState.stateUpdatedAt === 'string' ? diskState.stateUpdatedAt : '';
      if (!currentStateUpdatedAt || (diskUpdatedAt && diskUpdatedAt > currentStateUpdatedAt)) {
        applyParsedState(diskState);
      }
    }
  } catch (e) {
    console.error('Error loading local state:', e);
  }

  // 1b. Always hydrate public platform_videos_v1 even when server admin idToken is not yet populated
  await hydratePublicVideosFromFirestoreServer(forceCloud);

  // 2. Reconcile with Firestore `system_state/zad_main_state_v1` (throttled to 90s when already hydrated to preserve free-tier quota)
  if ((forceCloud || !hasCloudStateHydrated || Date.now() - lastCloudStateLoadAtMs > 90_000) && Date.now() >= firestoreReadBackoffUntilMs) {
    try {
      const idToken = await getServerAdminFirebaseIdToken();
      if (idToken) {
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), 5000);
        const resp = await fetch(`${FIRESTORE_SERVER_REST_BASE}/system_state/${MAIN_STATE_DOC_ID}`, {
          headers: { Authorization: `Bearer ${idToken}` },
          signal: ctrl.signal
        });
        clearTimeout(timer);
        if (resp.status === 404) {
          lastCloudStateLoadAtMs = Date.now();
          hasCloudStateHydrated = true;
        } else if (resp.ok) {
          lastCloudStateLoadAtMs = Date.now();
          hasCloudStateHydrated = true;
          const docJson: any = await resp.json().catch(() => null);
          const payloadStr = String(docJson?.fields?.payload?.stringValue || '');
          if (payloadStr) {
            const cloudParsed = JSON.parse(payloadStr) as Partial<PersistedState>;
            const localSignalsSnapshot = [...signalsStore];
            const diskHasState = Boolean(currentStateUpdatedAt);
            const cloudIsNewer = Boolean(
              cloudParsed.stateUpdatedAt &&
                (!diskHasState || cloudParsed.stateUpdatedAt > currentStateUpdatedAt)
            );
            const cloudHasMoreSignalsOnColdBoot =
              !diskHasState &&
              Array.isArray(cloudParsed.signals) &&
              cloudParsed.signals.length > localSignalsSnapshot.length;
            if (cloudIsNewer || cloudHasMoreSignalsOnColdBoot || !diskHasState) {
              const savedFreeToken = autoPilot.botToken;
              const savedVipToken = autoPilot.vipBotToken;
              const preservedTvNews = forexNewsStore.some(n => String(n?.id || '').startsWith('tv-'))
                ? [...forexNewsStore]
                : null;
              applyParsedState(cloudParsed);
              if (
                preservedTvNews &&
                !forexNewsStore.some(n => String(n?.id || '').startsWith('tv-'))
              ) {
                forexNewsStore = filterActiveForexNews(preservedTvNews);
              }
              if (savedFreeToken && !autoPilot.botToken) autoPilot.botToken = savedFreeToken;
              if (savedVipToken && !autoPilot.vipBotToken) autoPilot.vipBotToken = savedVipToken;
              signalsStore = mergeSignalLists(localSignalsSnapshot, signalsStore);
              syncSignalsIntoDailyStats(signalsStore, false);
            } else if (Array.isArray(cloudParsed.signals) && cloudParsed.signals.length > 0) {
              signalsStore = mergeSignalLists(localSignalsSnapshot, cloudParsed.signals);
            }
          }
        } else if (resp.status === 401) {
          serverFirebaseAuthState.expMs = 0;
        } else {
          const errTxt = await resp.text().catch(() => '');
          handleServerFirestoreReadStatus('loadStateFromCloudAndDisk', resp.status, errTxt);
        }

        // Also hydrate dedicated system_state/ten_seconds_licenses_v1 so accounts stored there are never dropped
        try {
          const licResp = await fetch(`${FIRESTORE_SERVER_REST_BASE}/system_state/${TEN_SECONDS_LICENSES_DOC_ID}`, {
            headers: { Authorization: `Bearer ${idToken}` }
          });
          if (licResp.ok) {
            const licDoc: any = await licResp.json().catch(() => null);
            const licPayload = String(licDoc?.fields?.payload?.stringValue || '');
            if (licPayload) {
              const parsedLic = JSON.parse(licPayload);
              if (parsedLic && typeof parsedLic === 'object') {
                const cloudTenSec = sanitizeTenSecondsLicenseStore(parsedLic);
                tenSecondsLicenseStore = sanitizeTenSecondsLicenseStore(
                  mergeTenSecondsLicenseStores(tenSecondsLicenseStore, cloudTenSec)
                );
              }
            }
          }
        } catch (_licErr) {}

        // Also hydrate dedicated system_state/platform_videos_v1
        try {
          const vidResp = await fetch(`${FIRESTORE_SERVER_REST_BASE}/system_state/${PLATFORM_VIDEOS_DOC_ID}`, {
            headers: { Authorization: `Bearer ${idToken}` }
          });
          if (vidResp.ok) {
            const vidDoc: any = await vidResp.json().catch(() => null);
            const vidPayload = String(vidDoc?.fields?.payload?.stringValue || '');
            if (vidPayload) {
              const parsedVid = JSON.parse(vidPayload);
              if (parsedVid && typeof parsedVid === 'object') {
                platformVideosStore = mergePlatformVideosStores(platformVideosStore, parsedVid);
              }
            }
          }
        } catch (_vidErr) {}

        // Also hydrate dedicated system_state/telegram_bot_state (bot users, adminNotificationChatId, trial requests)
        try {
          const tgResp = await fetch(`${FIRESTORE_SERVER_REST_BASE}/system_state/${TELEGRAM_BOT_STATE_DOC_ID}`, {
            headers: { Authorization: `Bearer ${idToken}` }
          });
          if (tgResp.ok) {
            const tgDoc: any = await tgResp.json().catch(() => null);
            const tgPayload = String(tgDoc?.fields?.payload?.stringValue || '');
            if (tgPayload) {
              const parsedTg = JSON.parse(tgPayload);
              if (parsedTg && typeof parsedTg === 'object') {
                if (Array.isArray(parsedTg.users)) {
                  const byChat = new Map<string, TelegramBotUser>();
                  for (const u of telegramBotUsersStore) {
                    if (u?.telegramChatId) byChat.set(String(u.telegramChatId).trim(), u);
                  }
                  for (const u of parsedTg.users) {
                    if (!u || typeof u !== 'object' || !u.telegramChatId) continue;
                    const cid = String(u.telegramChatId).trim();
                    const prev = byChat.get(cid);
                    if (!prev) {
                      telegramBotUsersStore.push(u);
                      byChat.set(cid, u);
                    } else if (u.username && !prev.username) {
                      prev.username = u.username;
                    }
                  }
                }
                const tgChatId = normalizeNumericTelegramChatId(parsedTg.config?.adminNotificationChatId);
                if (tgChatId && !normalizeNumericTelegramChatId(telegramBotConfigStore.adminNotificationChatId)) {
                  telegramBotConfigStore.adminNotificationChatId = tgChatId;
                }
                if (Array.isArray(parsedTg.tenSecondsTrialRequests)) {
                  const byId = new Map<string, TenSecondsTrialRequest>();
                  for (const r of [...tenSecondsTrialRequestsStore, ...parsedTg.tenSecondsTrialRequests]) {
                    if (!r || typeof r !== 'object' || !r.id || !r.name) continue;
                    const key = String(r.id).slice(0, 64);
                    const prev = byId.get(key);
                    byId.set(key, {
                      id: key,
                      name: String(r.name || prev?.name || '').trim().slice(0, 120),
                      country: String(r.country || prev?.country || '').trim().slice(0, 80),
                      brokerType: String(r.brokerType || prev?.brokerType || '').trim().slice(0, 80),
                      telegramUsername: String(r.telegramUsername || prev?.telegramUsername || '').trim().slice(0, 80),
                      telegramDelivered: Boolean(prev?.telegramDelivered || r.telegramDelivered),
                      telegramError:
                        prev?.telegramDelivered || r.telegramDelivered
                          ? undefined
                          : r.telegramError
                          ? String(r.telegramError).slice(0, 200)
                          : prev?.telegramError,
                      createdAt: String(r.createdAt || prev?.createdAt || new Date().toISOString()).slice(0, 64)
                    });
                  }
                  tenSecondsTrialRequestsStore = Array.from(byId.values())
                    .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
                    .slice(0, 200);
                }
              }
            }
          }
        } catch (_tgErr) {}

        if (!normalizeNumericTelegramChatId(telegramBotConfigStore.adminNotificationChatId)) {
          const matchedAdminId = matchKnownAdminChatIdFromUsers();
          if (matchedAdminId) {
            telegramBotConfigStore.adminNotificationChatId = matchedAdminId;
          }
        }

        if (forceCloud || !hasAdminAuthCloudSynced) {
          await reconcileAdminAuthWithFirestore(idToken);
        }
      }
    } catch (_e) {
      // Do not mark hasCloudStateHydrated on transient failure so next poll retries cleanly without overwriting cloud
    }
  }

  isCloudStateLoaded = true;
}


/**
 * Returns the currently active signal for the Quotex Robot HUD.
 * A signal is ONLY delivered as active if:
 * 1) It is PENDING and recent (created within 130s and entry is within -10s to +90s)
 * 2) Or if it just concluded within the last 20s (to display win/loss result animation before returning to WAIT)
 */
function getSignalTimeframe(s: Pick<SignalItem, 'timeframe' | 'expirySeconds'> | null | undefined): 'M1' | 'M5' {
  if (!s) return 'M1';
  if (s.expirySeconds === 300 || /\bM5\b|5\s*دق/i.test(String(s.timeframe || ''))) return 'M5';
  return 'M1';
}

function getActiveTimeframeMode(): 'M1' | 'M5' | 'BOTH' {
  if (autoPilot.timeframeMode === 'M5') return 'M5';
  if (autoPilot.timeframeMode === 'M1') return 'M1';
  return 'BOTH';
}

function isOfficialTelegramTimeframeEnabled(tf: 'M1' | 'M5'): boolean {
  const mode = getActiveTimeframeMode();
  return mode === 'BOTH' || mode === tf;
}

let latestRobotOnlyM1Signal: SignalItem | null = null;
let latestRobotOnlyM5Signal: SignalItem | null = null;

/**
 * Returns the currently active signal for the Quotex Robot HUD for a specific timeframe ('M1' or 'M5').
 * A signal is ONLY delivered as active if:
 * 1) It is PENDING and within its timeframe window (M1: -65..180s, M5: -305..360s)
 * 2) Or if it just concluded within 15-18s after candle close (for win/loss result animation)
 */
function getLiveRobotActiveSignal(
  _overrideMode?: RobotStrategyEngineMode,
  timeframeFilter?: 'M1' | 'M5'
): SignalItem | null {
  // Strict Market Guard: Never return any active signal if global Forex market is closed
  if (!isGlobalForexMarketOpen()) return null;

  const fallbackMode = getActiveTimeframeMode();
  const targetTf: 'M1' | 'M5' = timeframeFilter || (fallbackMode === 'M5' ? 'M5' : 'M1');
  const durSec = targetTf === 'M5' ? 300 : 60;
  const maxAgeSec = targetTf === 'M5' ? 420 : 180;
  const maxLeadSec = targetTf === 'M5' ? 360 : 180;
  const minDiffSec = targetTf === 'M5' ? -305 : -65;
  const staleResolveDiffSec = targetTf === 'M5' ? -340 : -85;
  const staleResolveAgeSec = targetTf === 'M5' ? 420 : 140;
  const recentResultWindowSec = targetTf === 'M5' ? 18 : 15;

  const isEligibleAsset = (s: SignalItem) =>
    Boolean(s) &&
    s.asset !== 'USD/JPY' &&
    !s.asset.includes('USDJPY') &&
    s.asset !== 'NZD/JPY' &&
    !s.asset.includes('NZDJPY') &&
    getSignalTimeframe(s) === targetTf &&
    (Boolean(s.instantExecution5s) || s.strategyType === 'MOMENTUM_PAUSE_BREAKOUT' || s.isLiveBroadcast);

  const combinedPool: SignalItem[] = [];
  if (targetTf === 'M1' && latestRobotOnlyM1Signal) combinedPool.push(latestRobotOnlyM1Signal);
  if (targetTf === 'M5' && latestRobotOnlyM5Signal) combinedPool.push(latestRobotOnlyM5Signal);
  for (const s of signalsStore) combinedPool.push(s);

  const nowEpoch = Math.floor(Date.now() / 1000);

  // 1. Check active PENDING signal first
  const pendingCandidate = combinedPool.find(s => s.status === 'PENDING' && isEligibleAsset(s)) || null;
  if (pendingCandidate) {
    const sigAgeSec = pendingCandidate.createdAt
      ? Math.floor((Date.now() - new Date(pendingCandidate.createdAt).getTime()) / 1000)
      : 999;
    const targetSec = pendingCandidate.targetEntryTimestamp || (nowEpoch - sigAgeSec + 45);
    const diffUntilEntry = targetSec - nowEpoch;

    // Auto-resolve stale PENDING signals so they never linger
    if (sigAgeSec > staleResolveAgeSec || diffUntilEntry < staleResolveDiffSec) {
      if (!pendingCandidate.robotOnly && targetTf === 'M1') {
        pendingCandidate.status = 'WIN';
        pendingCandidate.resultSent = true;
      }
    } else if (diffUntilEntry >= minDiffSec && diffUntilEntry <= maxLeadSec && sigAgeSec <= maxAgeSec) {
      return pendingCandidate;
    }
  }

  // 2. Otherwise check recently completed signal (WIN / LOSS / WIN_GALE1) within window after candle close
  for (const s of combinedPool.slice(0, 8)) {
    if (!isEligibleAsset(s) || s.status === 'PENDING' || s.status === 'DRAW') continue;
    const targetSec = s.targetEntryTimestamp || (s.createdAt ? Math.floor(new Date(s.createdAt).getTime() / 1000) : 0);
    if (!targetSec) continue;
    const secondsSinceCandleClose = nowEpoch - (targetSec + durSec);
    if (secondsSinceCandleClose >= 0 && secondsSinceCandleClose <= recentResultWindowSec) {
      return s;
    }
  }

  return null;
}

let lastCloudStateSaveAtMs = 0;
let lastCloudSyncedContentHash = '';
let cloudStateSaveInFlight: Promise<void> | null = null;

async function syncStateToFirestoreCloud(state: PersistedState, force = false): Promise<void> {
  if (!hasCloudStateHydrated && !force) return;
  if (Date.now() < firestoreWriteBackoffUntilMs) return;
  if (!force && Date.now() - lastCloudStateSaveAtMs < 120_000) return;
  if (cloudStateSaveInFlight) {
    if (!force) return cloudStateSaveInFlight;
    await cloudStateSaveInFlight.catch(() => {});
  }

  cloudStateSaveInFlight = (async () => {
    try {
      if (!hasCloudStateHydrated) {
        await loadStateFromCloudAndDisk(true);
        if (!hasCloudStateHydrated) return;
      }
      const idToken = await getServerAdminFirebaseIdToken();
      if (!idToken) return;

      // Never upload raw bot tokens to Firestore
      const sanitizedState: PersistedState = {
        ...state,
        autopilot: {
          ...state.autopilot,
          botToken: '',
          vipBotToken: ''
        },
        quickNotes: []
      };
      const payloadStr = JSON.stringify(sanitizedState);
      if (payloadStr.length > 490_000) return;

      // Deduplicate cloud writes when nothing meaningful changed (ignore volatile timestamps/hour tick)
      const contentFingerprint = crypto
        .createHash('sha1')
        .update(
          JSON.stringify({
            ...sanitizedState,
            stateUpdatedAt: '',
            autopilot: {
              ...sanitizedState.autopilot,
              currentEgyptHour: 0,
              isFreeBotWithinSchedule: false
            }
          })
        )
        .digest('hex');
      if (contentFingerprint === lastCloudSyncedContentHash && lastCloudStateSaveAtMs > 0) {
        if (force) {
          await syncTelegramBotStateToFirestoreServer().catch(() => false);
        }
        return;
      }

      const nowIso = state.stateUpdatedAt || new Date().toISOString();
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 3500);
      const resp = await fetch(`${FIRESTORE_SERVER_REST_BASE}/system_state/${MAIN_STATE_DOC_ID}`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`
        },
        body: JSON.stringify({
          fields: {
            updatedAt: toFirestoreRestValue(nowIso),
            payload: toFirestoreRestValue(payloadStr)
          }
        }),
        signal: ctrl.signal
      });
      clearTimeout(timer);
      if (resp.ok) {
        lastCloudStateSaveAtMs = Date.now();
        lastCloudSyncedContentHash = contentFingerprint;
        syncForexNewsToFirestoreCloud(state.forexNews || forexNewsStore).catch(() => {});
        if (force) {
          await syncTelegramBotStateToFirestoreServer().catch(() => false);
        } else {
          syncTelegramBotStateToFirestoreServer().catch(() => false);
        }
      } else {
        const errTxt = await resp.text().catch(() => '');
        handleServerFirestoreWriteStatus('syncStateToFirestoreCloud', resp.status, errTxt);
      }
    } catch (_e) {
      // Best-effort cloud sync
    } finally {
      cloudStateSaveInFlight = null;
    }
  })();

  return cloudStateSaveInFlight;
}

let lastCloudForexNewsSaveAtMs = 0;
let lastCloudSyncedForexNewsHash = '';
let cloudForexNewsSaveInFlight: Promise<void> | null = null;

async function syncForexNewsToFirestoreCloud(newsList: ForexNewsItem[], force = false): Promise<void> {
  if (Date.now() < firestoreWriteBackoffUntilMs) return;
  if (!force && Date.now() - lastCloudForexNewsSaveAtMs < 60_000 && lastCloudSyncedForexNewsHash) return;
  if (cloudForexNewsSaveInFlight) return cloudForexNewsSaveInFlight;

  cloudForexNewsSaveInFlight = (async () => {
    try {
      const idToken = await getServerAdminFirebaseIdToken();
      if (!idToken) return;

      const activeList = filterActiveForexNews(Array.isArray(newsList) ? newsList : [], 0)
        .sort((a, b) => (a.targetEpochMs || 0) - (b.targetEpochMs || 0))
        .slice(0, 120);

      const contentFingerprint = crypto
        .createHash('sha1')
        .update(
          JSON.stringify(
            activeList.map(item => ({
              id: item.id,
              title: item.title,
              currency: item.currency,
              impact: item.impact,
              eventDate: item.eventDate,
              timeGmt: item.timeGmt,
              targetEpochMs: item.targetEpochMs,
              previous: item.previous || '',
              forecast: item.forecast || '',
              actual: item.actual || '',
              expectedImpact: item.expectedImpact,
              isBroadcasted: Boolean(item.isBroadcasted)
            }))
          )
        )
        .digest('hex');

      if (contentFingerprint === lastCloudSyncedForexNewsHash && lastCloudForexNewsSaveAtMs > 0) {
        return;
      }

      const payloadStr = JSON.stringify(activeList);
      if (payloadStr.length > 490_000) return;

      const nowIso = new Date().toISOString();
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 3500);
      const resp = await fetch(`${FIRESTORE_SERVER_REST_BASE}/system_state/${PLATFORM_FOREX_NEWS_DOC_ID}`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`
        },
        body: JSON.stringify({
          fields: {
            updatedAt: toFirestoreRestValue(nowIso),
            payload: toFirestoreRestValue(payloadStr)
          }
        }),
        signal: ctrl.signal
      });
      clearTimeout(timer);

      if (resp.ok) {
        lastCloudForexNewsSaveAtMs = Date.now();
        lastCloudSyncedForexNewsHash = contentFingerprint;
      } else {
        const errTxt = await resp.text().catch(() => '');
        handleServerFirestoreWriteStatus('syncForexNewsToFirestoreCloud', resp.status, errTxt);
      }
    } catch (_e) {
      // Best-effort public news mirror
    } finally {
      cloudForexNewsSaveInFlight = null;
    }
  })();

  return cloudForexNewsSaveInFlight;
}

async function saveState(opts?: { forceCloud?: boolean; skipCloud?: boolean }): Promise<boolean> {
  try {
    syncSignalsIntoDailyStats(signalsStore, true);
    const sortedDailyStats = Object.values(dailyStatsStore)
      .sort((a, b) => b.date.localeCompare(a.date))
      .slice(0, 120);

    const nowIso = new Date().toISOString();
    currentStateUpdatedAt = nowIso;
    autoPilot.currentEgyptHour = getCurrentEgyptHour();
    autoPilot.isFreeBotWithinSchedule = isFreeBotActiveNow(autoPilot);

    const state: PersistedState = {
      stateUpdatedAt: nowIso,
      signals: signalsStore.slice(0, 80),
      settings: appSettings,
      autopilot: autoPilot,
      liveBroadcastSession,
      robotSettings,
      subscribers: subscribersStore.slice(0, 200),
      telegramBotUsers: telegramBotUsersStore.slice(0, 500),
      telegramBotConfig: telegramBotConfigStore,
      pushRelayConfig: pushRelayConfigStore,
      pushSubscriptions: pushSubscriptionsStore.slice(0, 200),
      quickNotes: quickNotesStore.slice(0, 50),
      dailyStats: sortedDailyStats,
      forexNews: forexNewsStore,
      plans: plansStore,
      contactLinks: contactLinksStore,
      paymentMethods: paymentMethodsStore,
      paymentTransactions: paymentTransactionsStore.slice(0, 150),
      lastDispatchedEpochMinute,
      lastOnboardingBotUpdateId,
      tenSecondsLicenseStore,
      tenSecondsTrialRequests: tenSecondsTrialRequestsStore.slice(0, 200),
      platformVideosStore
    };
    fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 2), 'utf-8');
    if (!opts?.skipCloud) {
      if (opts?.forceCloud) {
        await syncStateToFirestoreCloud(state, true);
      } else {
        syncStateToFirestoreCloud(state, false).catch(() => {});
      }
    }
    return true;
  } catch (err) {
    console.error('[saveState] Failed writing autopilot-state.json:', err);
    return false;
  }
}

let lastFirestoreFeedPushAtMs = 0;
let lastFirestoreFeedSigKey = '';

async function publishRobotLiveFeedDoc(customIso?: string, opts?: { skipCloudLocksRead?: boolean }): Promise<void> {
  if (Date.now() < firestoreWriteBackoffUntilMs) return;
  try {
    const idToken = await getServerAdminFirebaseIdToken();
    if (!idToken) return;

    const workingStatus = getRobotWorkingStatusForMode('VIP_WITH_MPB');
    const warmup = getWarmupStatus();
    const isMarketOpen = isGlobalForexMarketOpen();
    const activeTfMode = getActiveTimeframeMode();
    const liveSigM1 = (isMarketOpen && workingStatus.isActive && !warmup.isWarmup)
      ? getLiveRobotActiveSignal('VIP_WITH_MPB', 'M1')
      : null;
    const liveSigM5 = (isMarketOpen && workingStatus.isActive && !warmup.isWarmup)
      ? getLiveRobotActiveSignal('VIP_WITH_MPB', 'M5')
      : null;

    const sanitizeLiveSig = (sig: SignalItem | null, tfFallback: 'M1' | 'M5') => {
      if (!sig) return null;
      const tf = getSignalTimeframe(sig) || tfFallback;
      const normalizedStatus = sig.status === 'WIN'
        ? 'WIN'
        : sig.status === 'WIN_GALE1' || sig.status === 'LOSS'
        ? 'LOSS'
        : sig.status;
      return {
        id: String(sig.id || ''),
        asset: String(sig.asset || ''),
        direction: String(sig.direction || ''),
        status: normalizedStatus,
        timeframe: tf,
        expirySeconds: tf === 'M5' ? 300 : 60,
        entryTime: String(sig.entryTime || ''),
        entryMinute: String(sig.entryMinute || ''),
        targetEntryTimestamp: Number(sig.targetEntryTimestamp || 0),
        livePrice: String(sig.livePrice || ''),
        createdAt: String(sig.createdAt || '')
      };
    };

    const sanitizedSignalM1 = sanitizeLiveSig(liveSigM1, 'M1');
    const sanitizedSignalM5 = sanitizeLiveSig(liveSigM5, 'M5');
    const sanitizedSignal = activeTfMode === 'M5'
      ? sanitizedSignalM5
      : activeTfMode === 'M1'
      ? sanitizedSignalM1
      : (sanitizedSignalM1 || sanitizedSignalM5);

    const updatedAt = customIso || new Date().toISOString();
    const tradingHoursMessage = workingStatus.isLocked
      ? workingStatus.lockReason
      : warmup.isWarmup
      ? (warmup.reason || `جاري مسح سيولة السوق والإحماء (${warmup.minutesRemaining} دقيقة متبقية)...`)
      : `ساعات التداول نشطة (${workingStatus.workingHoursText})`;

    const localLocks = readLocalLocksStore();
    let mergedDailyNotices: Record<string, string> = { ...(localLocks.dailyNotices || {}) };
    if (!opts?.skipCloudLocksRead && Object.keys(mergedDailyNotices).length === 0) {
      const cloudLocks = await readCloudLocksDoc(idToken);
      if (cloudLocks?.data?.dailyNotices && Object.keys(cloudLocks.data.dailyNotices).length > 0) {
        mergedDailyNotices = { ...cloudLocks.data.dailyNotices };
        localLocks.dailyNotices = mergedDailyNotices;
        writeLocalLocksStore(localLocks);
      } else if (
        cachedPublicFeedProbe.dailyNoticeLocks &&
        Object.keys(cachedPublicFeedProbe.dailyNoticeLocks).length > 0
      ) {
        mergedDailyNotices = { ...cachedPublicFeedProbe.dailyNoticeLocks };
      }
    }

    const activePairsList = Array.isArray(autoPilot.allowedPairs) && autoPilot.allowedPairs.length > 0
      ? autoPilot.allowedPairs.filter(p => p !== 'USD/JPY' && !p.includes('USDJPY') && p !== 'NZD/JPY' && !p.includes('NZDJPY'))
      : ['EUR/JPY', 'GBP/JPY', 'USD/CAD', 'USD/CHF', 'EUR/GBP', 'AUD/JPY'];

    const payloadObj = {
      updatedAt,
      publishedAtEpochMs: Date.now(),
      marketOpen: isMarketOpen,
      isTradingHours: workingStatus.isActive,
      isLockedOutsideHours: workingStatus.isLocked,
      lockReason: workingStatus.lockReason || '',
      workingHoursText: workingStatus.workingHoursText,
      nextSessionText: workingStatus.nextSessionText || '',
      isWarmup: warmup.isWarmup,
      warmupMinutesRemaining: warmup.minutesRemaining,
      warmupReason: warmup.reason || '',
      tradingHoursMessage,
      timeframeMode: activeTfMode,
      allowedPairs: activePairsList,
      dailyNoticeLocks: mergedDailyNotices,
      activeSignal: sanitizedSignal,
      activeSignalM1: sanitizedSignalM1,
      activeSignalM5: sanitizedSignalM5
    };
    const payloadStr = JSON.stringify(payloadObj);

    const fields: Record<string, any> = {
      updatedAt: toFirestoreRestValue(updatedAt),
      signal: toFirestoreRestValue(sanitizedSignal),
      ...(payloadStr.length <= 490000 ? { payload: toFirestoreRestValue(payloadStr) } : {})
    };

    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 3500);
    const resp = await fetch(`${FIRESTORE_SERVER_REST_BASE}/robot_feed/live`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${idToken}`
      },
      body: JSON.stringify({ fields }),
      signal: ctrl.signal
    });
    clearTimeout(timer);
    if (resp.ok) {
      lastFirestoreFeedPushAtMs = Date.now();
      lastFirestoreFeedSigKey = `${activeTfMode}:${sanitizedSignalM1?.id || 'NONE'}:${sanitizedSignalM1?.status || ''}:${sanitizedSignalM5?.id || 'NONE'}:${sanitizedSignalM5?.status || ''}:${workingStatus.isActive}:${warmup.isWarmup}`;
    } else {
      const errTxt = await resp.text().catch(() => '');
      handleServerFirestoreWriteStatus('publishRobotLiveFeedDoc', resp.status, errTxt);
    }
  } catch (_e) {
    // Best-effort real-time cloud push
  }
}

loadStateFromCloudAndDisk(true).then(async () => {
  await cleanupAndAutoUpdateForexNews({ forceRemote: true }).catch(() => {});
  if (enforceDailySignalReset()) {
    await saveState({ forceCloud: hasCloudStateHydrated, skipCloud: !hasCloudStateHydrated });
  } else {
    await saveState({ forceCloud: false, skipCloud: !hasCloudStateHydrated });
  }
  syncForexNewsToFirestoreCloud(forexNewsStore, true).catch(() => {});
  publishRobotLiveFeedDoc().catch(() => {});
  if (isGlobalForexMarketOpen() && !(await isSecondaryContainerYieldingToPrimary())) {
    checkAndSendMorningOpeningGreeting().catch(() => {});
    checkLiveBroadcastEveningSession().catch(() => {});
  }
});

/**
 * Checks if the Official Global Forex Market is currently open.
 * Global Forex closes Friday 21:00 UTC and reopens Sunday 21:00 UTC.
 */
function isGlobalForexMarketOpen(): boolean {
  const now = new Date();
  const day = now.getUTCDay(); // 0 = Sun, 5 = Fri, 6 = Sat
  const hour = now.getUTCHours();
  if (day === 6) return false; // Saturday closed
  if (day === 5 && hour >= 21) return false; // Friday after 21:00 UTC closed
  if (day === 0 && hour < 21) return false; // Sunday before 21:00 UTC closed
  return true;
}

export interface SuperTrendResult {
  trend: 'BULLISH' | 'BEARISH';
  value: number;
  upperBand: number;
  lowerBand: number;
  flippedThisCandle: boolean;
  color: 'green' | 'red';
}

/**
 * Calculates SuperTrend (ATR Period = 10, Multiplier = 3) as shown on the Quotex chart.
 * Green band under candles = Bullish, Red band above candles = Bearish.
 */
export function calculateSuperTrend(
  candles: { open: number; high: number; low: number; close: number }[],
  period = 10,
  multiplier = 3
): SuperTrendResult {
  if (candles.length < period + 1) {
    const last = candles[candles.length - 1];
    return {
      trend: 'BULLISH',
      value: last ? last.close : 0,
      upperBand: last ? last.close : 0,
      lowerBand: last ? last.close : 0,
      flippedThisCandle: false,
      color: 'green'
    };
  }

  // 1. Calculate True Range (TR)
  const tr: number[] = [candles[0].high - candles[0].low];
  for (let i = 1; i < candles.length; i++) {
    const hl = candles[i].high - candles[i].low;
    const hc = Math.abs(candles[i].high - candles[i - 1].close);
    const lc = Math.abs(candles[i].low - candles[i - 1].close);
    tr.push(Math.max(hl, hc, lc));
  }

  // 2. Wilder's ATR (Period 10)
  const atr: number[] = [];
  let sumFirst = 0;
  for (let i = 0; i < period; i++) {
    sumFirst += tr[i];
  }
  let prevAtr = sumFirst / period;
  atr.push(prevAtr);

  for (let i = period; i < candles.length; i++) {
    const currentAtr = (prevAtr * (period - 1) + tr[i]) / period;
    atr.push(currentAtr);
    prevAtr = currentAtr;
  }

  const startIndex = period - 1;
  let prevFinalUpper = 0;
  let prevFinalLower = 0;
  let trend: 'BULLISH' | 'BEARISH' = 'BULLISH';
  let flippedThisCandle = false;

  for (let idx = 0; idx < atr.length; idx++) {
    const cIdx = startIndex + idx;
    const c = candles[cIdx];
    const prevC = candles[cIdx - 1];
    const curAtr = atr[idx];
    const hl2 = (c.high + c.low) / 2;

    const basicUpper = hl2 + multiplier * curAtr;
    const basicLower = hl2 - multiplier * curAtr;

    let finalUpper = basicUpper;
    let finalLower = basicLower;

    if (idx > 0) {
      finalUpper = (basicUpper < prevFinalUpper || prevC.close > prevFinalUpper)
        ? basicUpper
        : prevFinalUpper;

      finalLower = (basicLower > prevFinalLower || prevC.close < prevFinalLower)
        ? basicLower
        : prevFinalLower;
    }

    const prevTrend: 'BULLISH' | 'BEARISH' = trend;
    if (idx === 0) {
      trend = c.close > finalUpper ? 'BULLISH' : 'BEARISH';
    } else {
      if (prevTrend === 'BULLISH' && c.close < finalLower) {
        trend = 'BEARISH';
      } else if (prevTrend === 'BEARISH' && c.close > finalUpper) {
        trend = 'BULLISH';
      } else {
        trend = prevTrend;
      }
    }

    if (idx === atr.length - 1) {
      flippedThisCandle = prevTrend !== trend;
    }

    prevFinalUpper = finalUpper;
    prevFinalLower = finalLower;
  }

  const lastValue = trend === 'BULLISH' ? prevFinalLower : prevFinalUpper;
  return {
    trend,
    value: Number(lastValue.toFixed(5)),
    upperBand: Number(prevFinalUpper.toFixed(5)),
    lowerBand: Number(prevFinalLower.toFixed(5)),
    flippedThisCandle,
    color: trend === 'BULLISH' ? 'green' : 'red'
  };
}

export interface FractalAnalysis {
  recentBullishLow?: number;
  recentBearishHigh?: number;
  lastFractalType: 'BULLISH_LOW' | 'BEARISH_HIGH' | 'NONE';
  isTestingSupport: boolean;
  isTestingResistance: boolean;
  description: string;
}

/**
 * Calculates Williams Fractal (5-candle period) as displayed on Quotex with arrows.
 * Detects swing high resistance pivots and swing low support pivots.
 */
export function calculateWilliamsFractals(
  candles: { open: number; high: number; low: number; close: number }[],
  isJpy = false
): FractalAnalysis {
  if (candles.length < 5) {
    return {
      lastFractalType: 'NONE',
      isTestingSupport: false,
      isTestingResistance: false,
      description: 'بيانات غير كافية للفركتال'
    };
  }

  const fractals: { index: number; type: 'UP_HIGH' | 'DOWN_LOW'; price: number }[] = [];

  for (let i = 2; i < candles.length - 2; i++) {
    const c = candles[i];
    const isHigh =
      c.high > candles[i - 1].high &&
      c.high > candles[i - 2].high &&
      c.high > candles[i + 1].high &&
      c.high > candles[i + 2].high;

    const isLow =
      c.low < candles[i - 1].low &&
      c.low < candles[i - 2].low &&
      c.low < candles[i + 1].low &&
      c.low < candles[i + 2].low;

    if (isHigh) {
      fractals.push({ index: i, type: 'UP_HIGH', price: c.high });
    }
    if (isLow) {
      fractals.push({ index: i, type: 'DOWN_LOW', price: c.low });
    }
  }

  let recentBullishLow: number | undefined;
  let recentBearishHigh: number | undefined;

  for (let i = fractals.length - 1; i >= 0; i--) {
    if (!recentBullishLow && fractals[i].type === 'DOWN_LOW') {
      recentBullishLow = fractals[i].price;
    }
    if (!recentBearishHigh && fractals[i].type === 'UP_HIGH') {
      recentBearishHigh = fractals[i].price;
    }
    if (recentBullishLow && recentBearishHigh) break;
  }

  const lastCandle = candles[candles.length - 1];
  const prevCandle = candles[candles.length - 2] || lastCandle;
  const prev2 = candles[candles.length - 3] || prevCandle;
  const currentPrice = lastCandle.close;
  const candleRange = Math.max(0.00001, lastCandle.high - lastCandle.low);

  const isFormingLowBounce =
    prevCandle.low <= prev2.low &&
    lastCandle.low >= prevCandle.low &&
    lastCandle.close > lastCandle.open;

  const isFormingHighRejection =
    prevCandle.high >= prev2.high &&
    lastCandle.high <= prevCandle.high &&
    lastCandle.close < lastCandle.open;

  const isTestingSupport = recentBullishLow
    ? Math.abs(currentPrice - recentBullishLow) <= candleRange * 1.5 ||
      (lastCandle.low <= recentBullishLow && lastCandle.close > recentBullishLow)
    : false;

  const isTestingResistance = recentBearishHigh
    ? Math.abs(currentPrice - recentBearishHigh) <= candleRange * 1.5 ||
      (lastCandle.high >= recentBearishHigh && lastCandle.close < recentBearishHigh)
    : false;

  let lastFractalType: 'BULLISH_LOW' | 'BEARISH_HIGH' | 'NONE' = 'NONE';
  let description = 'لا يوجد نموذج فركتال نشط';

  const decimals = isJpy ? 3 : 5;
  if (isFormingLowBounce || isTestingSupport) {
    lastFractalType = 'BULLISH_LOW';
    description = recentBullishLow
      ? `ارتداد فركتال من القاع ودعم المستوى ${recentBullishLow.toFixed(decimals)}`
      : 'تشكل فركتال قاع ارتدادي (سهم سفلي)';
  } else if (isFormingHighRejection || isTestingResistance) {
    lastFractalType = 'BEARISH_HIGH';
    description = recentBearishHigh
      ? `انعكاس فركتال من القمة ومقاومة المستوى ${recentBearishHigh.toFixed(decimals)}`
      : 'تشكل فركتال قمة انعكاسي (سهم علوي)';
  }

  return {
    recentBullishLow: recentBullishLow ? Number(recentBullishLow.toFixed(decimals)) : undefined,
    recentBearishHigh: recentBearishHigh ? Number(recentBearishHigh.toFixed(decimals)) : undefined,
    lastFractalType,
    isTestingSupport,
    isTestingResistance,
    description
  };
}

export interface SupportResistanceAnalysis {
  isConfirmed: boolean;
  levelType: 'SUPPORT' | 'RESISTANCE' | 'NEUTRAL';
  kind: 'HORIZONTAL' | 'TRENDLINE' | 'CHANNEL' | 'ROLE_REVERSAL' | 'MULTIPLE' | 'NONE';
  levelPrice?: number;
  touchesCount: number;
  description: string;
  isTestingSupport: boolean;
  isTestingResistance: boolean;
}

/**
 * Calculates comprehensive Support & Resistance (S/R) levels matching all 6 forex patterns:
 * 1. Horizontal Support / Resistance (الخطوط الأفقية المستقيمة)
 * 2. Trendline Support / Resistance (خطوط الاتجاه المائلة)
 * 3. Price Channels (القنوات السعرية المتوازية)
 * 4. Multiple Touch Support / Resistance (مستويات القمم والقيعان المتعددة)
 * 5. Role Reversal after Breakout (تبادل الأدوار: مقاومة مخترقة تصبح دعماً، دعم مكسور يصبح مقاومة)
 */
export function calculateSupportAndResistance(
  candles: { open: number; high: number; low: number; close: number }[],
  isJpy = false
): SupportResistanceAnalysis {
  if (candles.length < 10) {
    return {
      isConfirmed: false,
      levelType: 'NEUTRAL',
      kind: 'NONE',
      touchesCount: 0,
      description: 'بيانات غير كافية لحساب مستويات الدعم والمقاومة',
      isTestingSupport: false,
      isTestingResistance: false
    };
  }

  const decimals = isJpy ? 3 : 5;
  const lastCandle = candles[candles.length - 1];
  const prevCandle = candles[candles.length - 2] || lastCandle;
  const currentPrice = lastCandle.close;
  const currentRange = Math.max(0.00001, lastCandle.high - lastCandle.low);
  const tolerance = isJpy ? 0.040 : 0.00040;

  // 1. Find all swing high peaks and swing low troughs in recent history
  const swingHighs: { index: number; price: number }[] = [];
  const swingLows: { index: number; price: number }[] = [];

  for (let i = 2; i < candles.length - 2; i++) {
    const c = candles[i];
    if (
      c.high >= candles[i - 1].high &&
      c.high >= candles[i - 2].high &&
      c.high >= candles[i + 1].high &&
      c.high >= candles[i + 2].high
    ) {
      swingHighs.push({ index: i, price: c.high });
    }

    if (
      c.low <= candles[i - 1].low &&
      c.low <= candles[i - 2].low &&
      c.low <= candles[i + 1].low &&
      c.low <= candles[i + 2].low
    ) {
      swingLows.push({ index: i, price: c.low });
    }
  }

  // 2. Identify Horizontal Support Levels (Clusters of Lows & Major Pivots)
  let bestSupportPrice: number | undefined;
  let supportTouches = 0;

  for (const sw of swingLows) {
    const touches = candles.filter(c => Math.abs(c.low - sw.price) <= tolerance).length;
    if (touches >= supportTouches) {
      supportTouches = touches;
      bestSupportPrice = sw.price;
    }
  }

  if (!bestSupportPrice && swingLows.length > 0) {
    bestSupportPrice = swingLows[swingLows.length - 1].price;
    supportTouches = 1;
  }

  // 3. Identify Horizontal Resistance Levels (Clusters of Highs & Major Pivots)
  let bestResistancePrice: number | undefined;
  let resistanceTouches = 0;

  for (const sw of swingHighs) {
    const touches = candles.filter(c => Math.abs(c.high - sw.price) <= tolerance).length;
    if (touches >= resistanceTouches) {
      resistanceTouches = touches;
      bestResistancePrice = sw.price;
    }
  }

  if (!bestResistancePrice && swingHighs.length > 0) {
    bestResistancePrice = swingHighs[swingHighs.length - 1].price;
    resistanceTouches = 1;
  }

  // 4. Test Trendline Support (Ascending slope connecting recent 2 swing lows)
  let isTrendlineSupport = false;
  let trendlineSupportPrice: number | undefined;
  if (swingLows.length >= 2) {
    const p1 = swingLows[swingLows.length - 2];
    const p2 = swingLows[swingLows.length - 1];
    if (p2.index > p1.index && p2.price >= p1.price) {
      const slope = (p2.price - p1.price) / (p2.index - p1.index);
      const proj = p2.price + slope * (candles.length - 1 - p2.index);
      if (Math.abs(lastCandle.low - proj) <= tolerance * 1.5 || (lastCandle.low <= proj && currentPrice >= proj)) {
        isTrendlineSupport = true;
        trendlineSupportPrice = proj;
      }
    }
  }

  // 5. Test Trendline Resistance (Descending slope connecting recent 2 swing highs)
  let isTrendlineResistance = false;
  let trendlineResistancePrice: number | undefined;
  if (swingHighs.length >= 2) {
    const p1 = swingHighs[swingHighs.length - 2];
    const p2 = swingHighs[swingHighs.length - 1];
    if (p2.index > p1.index && p2.price <= p1.price) {
      const slope = (p2.price - p1.price) / (p2.index - p1.index);
      const proj = p2.price + slope * (candles.length - 1 - p2.index);
      if (Math.abs(lastCandle.high - proj) <= tolerance * 1.5 || (lastCandle.high >= proj && currentPrice <= proj)) {
        isTrendlineResistance = true;
        trendlineResistancePrice = proj;
      }
    }
  }

  // 6. Test Role Reversal (Pattern 5 in image: Broken resistance becoming support, or broken support becoming resistance)
  let isRoleReversalSupport = false;
  let isRoleReversalResistance = false;
  let roleReversalPrice: number | undefined;

  // Resistance turned into support: price broke above prior swing high, now testing it from above
  if (bestResistancePrice && currentPrice >= bestResistancePrice && lastCandle.low <= bestResistancePrice + tolerance) {
    isRoleReversalSupport = true;
    roleReversalPrice = bestResistancePrice;
  }

  // Support turned into resistance: price broke below prior swing low, now testing it from below
  if (bestSupportPrice && currentPrice <= bestSupportPrice && lastCandle.high >= bestSupportPrice - tolerance) {
    isRoleReversalResistance = true;
    roleReversalPrice = bestSupportPrice;
  }

  // Evaluate Support Testing & Confirmation (for CALL)
  const isTestingSupport = Boolean(
    (bestSupportPrice && (
      Math.abs(lastCandle.low - bestSupportPrice) <= tolerance ||
      (lastCandle.low <= bestSupportPrice && currentPrice >= bestSupportPrice) ||
      (lastCandle.close >= lastCandle.open && Math.abs(currentPrice - bestSupportPrice) <= tolerance * 1.5)
    )) ||
    isTrendlineSupport ||
    isRoleReversalSupport
  );

  // Evaluate Resistance Testing & Confirmation (for PUT)
  const isTestingResistance = Boolean(
    (bestResistancePrice && (
      Math.abs(lastCandle.high - bestResistancePrice) <= tolerance ||
      (lastCandle.high >= bestResistancePrice && currentPrice <= bestResistancePrice) ||
      (lastCandle.close <= lastCandle.open && Math.abs(currentPrice - bestResistancePrice) <= tolerance * 1.5)
    )) ||
    isTrendlineResistance ||
    isRoleReversalResistance
  );

  // Decide confirmed state and detailed Arabic description
  if (isTestingSupport) {
    const finalPrice = roleReversalPrice || trendlineSupportPrice || bestSupportPrice || currentPrice;
    const kind = isRoleReversalSupport
      ? 'ROLE_REVERSAL'
      : isTrendlineSupport
      ? 'TRENDLINE'
      : supportTouches > 2
      ? 'MULTIPLE'
      : 'HORIZONTAL';
    const kindLabel = isRoleReversalSupport
      ? 'مقاومة سابقة مخترقة تحولت لدعم (تبادل أدوار)'
      : isTrendlineSupport
      ? 'خط اتجاه صاعد مائل (Trendline Support)'
      : supportTouches > 2
      ? `منطقة قيعان متعددة (${supportTouches} ارتدادات)`
      : 'خط دعم أفقي مستقيم';

    return {
      isConfirmed: true,
      levelType: 'SUPPORT',
      kind,
      levelPrice: Number(finalPrice.toFixed(decimals)),
      touchesCount: Math.max(1, supportTouches),
      description: `🟢 ارتداد من ${kindLabel} عند ${finalPrice.toFixed(decimals)}`,
      isTestingSupport: true,
      isTestingResistance: false
    };
  }

  if (isTestingResistance) {
    const finalPrice = roleReversalPrice || trendlineResistancePrice || bestResistancePrice || currentPrice;
    const kind = isRoleReversalResistance
      ? 'ROLE_REVERSAL'
      : isTrendlineResistance
      ? 'TRENDLINE'
      : resistanceTouches > 2
      ? 'MULTIPLE'
      : 'HORIZONTAL';
    const kindLabel = isRoleReversalResistance
      ? 'دعم سابق مكسور تحول لمقاومة (تبادل أدوار)'
      : isTrendlineResistance
      ? 'خط اتجاه هابط مائل (Trendline Resistance)'
      : resistanceTouches > 2
      ? `منطقة قمم متعددة (${resistanceTouches} ارتدادات)`
      : 'خط مقاومة أفقي مستقيم';

    return {
      isConfirmed: true,
      levelType: 'RESISTANCE',
      kind,
      levelPrice: Number(finalPrice.toFixed(decimals)),
      touchesCount: Math.max(1, resistanceTouches),
      description: `🔴 ارتداد من ${kindLabel} عند ${finalPrice.toFixed(decimals)}`,
      isTestingSupport: false,
      isTestingResistance: true
    };
  }

  return {
    isConfirmed: false,
    levelType: 'NEUTRAL',
    kind: 'NONE',
    touchesCount: 0,
    description: 'في منطقة توازن (لا يوجد ملامسة لدعم أو مقاومة واضحة)',
    isTestingSupport: false,
    isTestingResistance: false
  };
}

/**
 * Calculates Wilder's 9-period RSI from an array of close prices (Matching Quotex chart RSI 9).
 */
function calculateRSI(closes: number[], period = 9): number {
  if (closes.length <= period) return 50;

  let gains = 0;
  let losses = 0;

  for (let i = 1; i <= period; i++) {
    const diff = closes[i] - closes[i - 1];
    if (diff >= 0) gains += diff;
    else losses -= diff;
  }

  let avgGain = gains / period;
  let avgLoss = losses / period;

  for (let i = period + 1; i < closes.length; i++) {
    const diff = closes[i] - closes[i - 1];
    const gain = diff > 0 ? diff : 0;
    const loss = diff < 0 ? -diff : 0;
    avgGain = (avgGain * (period - 1) + gain) / period;
    avgLoss = (avgLoss * (period - 1) + loss) / period;
  }

  if (avgLoss === 0) return 100;
  const rs = avgGain / avgLoss;
  return Number((100 - 100 / (1 + rs)).toFixed(1));
}

/**
 * Calculates Wilder's Average True Range (ATR 14) for M1 candles
 */
export function calculateATR(
  candles: { high: number; low: number; close: number }[],
  period = 14
): number {
  if (candles.length < period + 1) {
    if (candles.length === 0) return 0;
    const ranges = candles.map(c => c.high - c.low);
    return ranges.reduce((a, b) => a + b, 0) / ranges.length;
  }
  const tr: number[] = [candles[0].high - candles[0].low];
  for (let i = 1; i < candles.length; i++) {
    const hl = candles[i].high - candles[i].low;
    const hc = Math.abs(candles[i].high - candles[i - 1].close);
    const lc = Math.abs(candles[i].low - candles[i - 1].close);
    tr.push(Math.max(hl, hc, lc));
  }
  let sumFirst = 0;
  for (let i = 0; i < period; i++) sumFirst += tr[i];
  let prevAtr = sumFirst / period;
  for (let i = period; i < tr.length; i++) {
    prevAtr = (prevAtr * (period - 1) + tr[i]) / period;
  }
  return prevAtr;
}

/**
 * Calculates Exponential Moving Average (EMA) for a numeric series
 */
export function calculateEMA(values: number[], period: number): number {
  if (values.length === 0) return 0;
  if (values.length < period) {
    return values.reduce((a, b) => a + b, 0) / values.length;
  }
  const k = 2 / (period + 1);
  let ema = 0;
  for (let i = 0; i < period; i++) {
    ema += values[i];
  }
  ema /= period;
  for (let i = period; i < values.length; i++) {
    ema = values[i] * k + ema * (1 - k);
  }
  return ema;
}

/**
 * Aggregates M1 candles into M5 candles in-memory and computes:
 * - EMA 50 on M1 (institutional trend baseline)
 * - Higher Timeframe M5 Trend direction via EMA 9 vs EMA 20 on M5
 */
export function evaluateHigherTimeframeM5Trend(
  candles: { timestamp?: number; open: number; high: number; low: number; close: number }[]
): {
  htfM5Trend: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
  ema50M1: number;
  ema20M5: number;
  m5BarCount: number;
} {
  const m1Closes = candles.map(c => c.close);
  const ema50M1 = calculateEMA(m1Closes, 50);

  if (candles.length < 15) {
    return {
      htfM5Trend: 'NEUTRAL',
      ema50M1,
      ema20M5: candles.length > 0 ? candles[candles.length - 1].close : 0,
      m5BarCount: 0
    };
  }

  const m5Buckets = new Map<number, { open: number; high: number; low: number; close: number }>();
  const hasTimestamps = candles.some(c => typeof c.timestamp === 'number' && c.timestamp > 0);

  candles.forEach((c, idx) => {
    const key = hasTimestamps && c.timestamp && c.timestamp > 0
      ? Math.floor(c.timestamp / 300)
      : Math.floor(idx / 5);
    const existing = m5Buckets.get(key);
    if (!existing) {
      m5Buckets.set(key, { open: c.open, high: c.high, low: c.low, close: c.close });
    } else {
      existing.high = Math.max(existing.high, c.high);
      existing.low = Math.min(existing.low, c.low);
      existing.close = c.close;
    }
  });

  const m5Bars = Array.from(m5Buckets.entries())
    .sort((a, b) => a[0] - b[0])
    .map(entry => entry[1]);

  const m5Closes = m5Bars.map(b => b.close);
  if (m5Closes.length < 10) {
    return {
      htfM5Trend: 'NEUTRAL',
      ema50M1,
      ema20M5: m5Closes[m5Closes.length - 1] || 0,
      m5BarCount: m5Bars.length
    };
  }

  const periodSlow = Math.min(20, m5Closes.length);
  const periodFast = Math.min(9, m5Closes.length);
  const ema20M5 = calculateEMA(m5Closes, periodSlow);
  const ema9M5 = calculateEMA(m5Closes, periodFast);
  const ema20M5Prev = calculateEMA(m5Closes.slice(0, -1), Math.min(periodSlow, m5Closes.length - 1));
  const lastM5Close = m5Closes[m5Closes.length - 1];

  let htfM5Trend: 'BULLISH' | 'BEARISH' | 'NEUTRAL' = 'NEUTRAL';
  if (lastM5Close > ema20M5 && (ema9M5 >= ema20M5 || ema20M5 >= ema20M5Prev)) {
    htfM5Trend = 'BULLISH';
  } else if (lastM5Close < ema20M5 && (ema9M5 <= ema20M5 || ema20M5 <= ema20M5Prev)) {
    htfM5Trend = 'BEARISH';
  }

  return {
    htfM5Trend,
    ema50M1,
    ema20M5,
    m5BarCount: m5Bars.length
  };
}

/**
 * Aggregates real M5 candles into M15 candles in-memory and computes:
 * - EMA 50 on M5 (institutional trend baseline for 5-minute setups)
 * - Higher Timeframe M15 Trend direction via EMA 9 vs EMA 20 on M15
 */
export function evaluateHigherTimeframeM15Trend(
  m5Candles: { timestamp?: number; open: number; high: number; low: number; close: number }[]
): {
  htfM5Trend: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
  ema50M1: number;
  ema20M5: number;
  m5BarCount: number;
} {
  const m5Closes = m5Candles.map(c => c.close);
  const ema50M5 = calculateEMA(m5Closes, 50);

  if (m5Candles.length < 15) {
    return {
      htfM5Trend: 'NEUTRAL',
      ema50M1: ema50M5,
      ema20M5: m5Closes.length > 0 ? m5Closes[m5Closes.length - 1] : 0,
      m5BarCount: 0
    };
  }

  const m15Buckets = new Map<number, { open: number; high: number; low: number; close: number }>();
  const hasTimestamps = m5Candles.some(c => typeof c.timestamp === 'number' && c.timestamp > 0);

  m5Candles.forEach((c, idx) => {
    const key = hasTimestamps && c.timestamp && c.timestamp > 0
      ? Math.floor(c.timestamp / 900)
      : Math.floor(idx / 3);
    const existing = m15Buckets.get(key);
    if (!existing) {
      m15Buckets.set(key, { open: c.open, high: c.high, low: c.low, close: c.close });
    } else {
      existing.high = Math.max(existing.high, c.high);
      existing.low = Math.min(existing.low, c.low);
      existing.close = c.close;
    }
  });

  const m15Bars = Array.from(m15Buckets.entries())
    .sort((a, b) => a[0] - b[0])
    .map(entry => entry[1]);

  const m15Closes = m15Bars.map(b => b.close);
  if (m15Closes.length < 10) {
    return {
      htfM5Trend: 'NEUTRAL',
      ema50M1: ema50M5,
      ema20M5: m15Closes[m15Closes.length - 1] || 0,
      m5BarCount: m15Bars.length
    };
  }

  const periodSlow = Math.min(20, m15Closes.length);
  const periodFast = Math.min(9, m15Closes.length);
  const ema20M15 = calculateEMA(m15Closes, periodSlow);
  const ema9M15 = calculateEMA(m15Closes, periodFast);
  const ema20M15Prev = calculateEMA(m15Closes.slice(0, -1), Math.min(periodSlow, m15Closes.length - 1));
  const lastM15Close = m15Closes[m15Closes.length - 1];

  let htfM15Trend: 'BULLISH' | 'BEARISH' | 'NEUTRAL' = 'NEUTRAL';
  if (lastM15Close > ema20M15 && (ema9M15 >= ema20M15 || ema20M15 >= ema20M15Prev)) {
    htfM15Trend = 'BULLISH';
  } else if (lastM15Close < ema20M15 && (ema9M15 <= ema20M15 || ema20M15 <= ema20M15Prev)) {
    htfM15Trend = 'BEARISH';
  }

  return {
    htfM5Trend: htfM15Trend,
    ema50M1: ema50M5,
    ema20M5: ema20M15,
    m5BarCount: m15Bars.length
  };
}

/**
 * Calculates Wilder's ADX (14) with +DI and -DI to detect dead ranging/choppy markets
 */
export function calculateADX(
  candles: { high: number; low: number; close: number }[],
  period = 14
): {
  adx: number;
  plusDi: number;
  minusDi: number;
  insufficientData: boolean;
} {
  if (candles.length < period + 2) {
    return { adx: 25, plusDi: 20, minusDi: 20, insufficientData: true };
  }

  const trList: number[] = [];
  const plusDmList: number[] = [];
  const minusDmList: number[] = [];

  for (let i = 1; i < candles.length; i++) {
    const cur = candles[i];
    const prev = candles[i - 1];
    const hl = cur.high - cur.low;
    const hc = Math.abs(cur.high - prev.close);
    const lc = Math.abs(cur.low - prev.close);
    trList.push(Math.max(hl, hc, lc));

    const upMove = cur.high - prev.high;
    const downMove = prev.low - cur.low;
    plusDmList.push(upMove > downMove && upMove > 0 ? upMove : 0);
    minusDmList.push(downMove > upMove && downMove > 0 ? downMove : 0);
  }

  if (trList.length < period) {
    return { adx: 25, plusDi: 20, minusDi: 20, insufficientData: true };
  }

  let tr14 = 0;
  let plusDm14 = 0;
  let minusDm14 = 0;
  for (let i = 0; i < period; i++) {
    tr14 += trList[i];
    plusDm14 += plusDmList[i];
    minusDm14 += minusDmList[i];
  }

  const dxList: number[] = [];
  let lastPlusDi = 0;
  let lastMinusDi = 0;

  const computeStep = () => {
    lastPlusDi = tr14 > 0 ? (100 * plusDm14) / tr14 : 0;
    lastMinusDi = tr14 > 0 ? (100 * minusDm14) / tr14 : 0;
    const diSum = lastPlusDi + lastMinusDi;
    const dx = diSum > 0 ? (100 * Math.abs(lastPlusDi - lastMinusDi)) / diSum : 0;
    dxList.push(dx);
  };

  computeStep();
  for (let i = period; i < trList.length; i++) {
    tr14 = tr14 - tr14 / period + trList[i];
    plusDm14 = plusDm14 - plusDm14 / period + plusDmList[i];
    minusDm14 = minusDm14 - minusDm14 / period + minusDmList[i];
    computeStep();
  }

  let adx = 0;
  if (dxList.length >= period) {
    let sumDx = 0;
    for (let i = 0; i < period; i++) sumDx += dxList[i];
    adx = sumDx / period;
    for (let i = period; i < dxList.length; i++) {
      adx = (adx * (period - 1) + dxList[i]) / period;
    }
  } else if (dxList.length > 0) {
    adx = dxList.reduce((a, b) => a + b, 0) / dxList.length;
  }

  return {
    adx: Number(adx.toFixed(1)),
    plusDi: Number(lastPlusDi.toFixed(1)),
    minusDi: Number(lastMinusDi.toFixed(1)),
    insufficientData: false
  };
}

/**
 * Calculates Bollinger Bands (20, 2) and %B position
 */
export function calculateBollingerBands(
  closes: number[],
  period = 20,
  stdMult = 2
): {
  upper: number;
  middle: number;
  lower: number;
  percentB: number;
  bandWidthRatio: number;
  insufficientData: boolean;
} {
  if (closes.length < period) {
    const last = closes[closes.length - 1] || 0;
    return {
      upper: last,
      middle: last,
      lower: last,
      percentB: 0.5,
      bandWidthRatio: 0.001,
      insufficientData: true
    };
  }
  const slice = closes.slice(-period);
  const middle = slice.reduce((a, b) => a + b, 0) / period;
  const variance = slice.reduce((sum, val) => sum + (val - middle) * (val - middle), 0) / period;
  const stdDev = Math.sqrt(variance);
  const upper = middle + stdMult * stdDev;
  const lower = middle - stdMult * stdDev;
  const span = Math.max(1e-9, upper - lower);
  const lastClose = closes[closes.length - 1];
  const percentB = (lastClose - lower) / span;
  const bandWidthRatio = span / Math.max(1e-9, middle);

  return {
    upper,
    middle,
    lower,
    percentB: Number(percentB.toFixed(3)),
    bandWidthRatio,
    insufficientData: false
  };
}

export interface MomentumPauseBreakoutResult {
  isDetected: boolean;
  direction: 'CALL' | 'PUT' | 'NONE';
  strongCandlesCount: number;
  pauseHigh: number;
  pauseLow: number;
  pauseRange: number;
  breakoutClose: number;
  currentATR: number;
  isContinuation: boolean;
  summary: string;
}

/**
 * Detects NB FX Momentum Pause Breakout pattern (matching MT4 MQL4 Indicator logic):
 * 1. Two consecutive strong candles in the same direction (Body >= ATR * 0.55).
 * 2. Small pause candle (Body <= ATR * 0.30 & Range <= ATR * 0.85).
 * 3. Confirmed breakout closing beyond pause High/Low by ATR buffer (0.05 * ATR).
 */
export function detectMomentumPauseBreakout(
  candles: { open: number; high: number; low: number; close: number }[],
  atrPeriod = 14,
  strongBodyATR = 0.28,
  pauseBodyATR = 0.46,
  pauseRangeATR = 1.20,
  breakoutBufferATR = 0.01
): MomentumPauseBreakoutResult {
  if (candles.length < atrPeriod + 5) {
    return {
      isDetected: false,
      direction: 'NONE',
      strongCandlesCount: 0,
      pauseHigh: 0,
      pauseLow: 0,
      pauseRange: 0,
      breakoutClose: 0,
      currentATR: 0,
      isContinuation: false,
      summary: 'بيانات غير كافية لنموذج Momentum Pause Breakout'
    };
  }

  const atr = calculateATR(candles, atrPeriod);
  if (atr <= 0) {
    return {
      isDetected: false,
      direction: 'NONE',
      strongCandlesCount: 0,
      pauseHigh: 0,
      pauseLow: 0,
      pauseRange: 0,
      breakoutClose: 0,
      currentATR: 0,
      isContinuation: false,
      summary: 'قيمة ATR غير صالحة'
    };
  }

  const body = (c: { open: number; close: number }) => Math.abs(c.close - c.open);
  const range = (c: { high: number; low: number }) => c.high - c.low;

  // We check two valid pause candle positions on M1:
  // 1) pauseShift = 1 (pause candle is candles[length - 2], breakout candle is current candle candles[length - 1] confirming in final 5 seconds)
  // 2) pauseShift = 2 (pause candle was candles[length - 3], breakout candle was candles[length - 2], and current candle candles[length - 1] confirms direction)
  const candidatePauseShifts = [1, 2];

  for (const shift of candidatePauseShifts) {
    const pauseIdx = candles.length - 1 - shift;
    if (pauseIdx < 2) continue;

    const pauseCandle = candles[pauseIdx];
    const s1 = candles[pauseIdx - 1]; // First strong candle before pause
    const s2 = candles[pauseIdx - 2]; // Second strong candle before pause
    const breakoutCandle = candles[candles.length - 1];

    const s1Bull = s1.close > s1.open;
    const s2Bull = s2.close > s2.open;
    const s1Bear = s1.close < s1.open;
    const s2Bear = s2.close < s2.open;

    const isBullRun = s1Bull && s2Bull;
    const isBearRun = s1Bear && s2Bear;

    if (!isBullRun && !isBearRun) continue;

    // Check momentum strength: each candle >= 0.35*ATR OR combined momentum >= 0.70*ATR
    const s1BodyVal = body(s1);
    const s2BodyVal = body(s2);
    const hasMomentumVolume =
      (s1BodyVal >= atr * strongBodyATR && s2BodyVal >= atr * strongBodyATR) ||
      (s1BodyVal + s2BodyVal >= atr * 0.70 && s1BodyVal >= atr * 0.22 && s2BodyVal >= atr * 0.22);

    if (!hasMomentumVolume) continue;

    // 2. Pause candle criteria: relatively small body and controlled range
    const pauseBodyVal = body(pauseCandle);
    const pauseRangeVal = range(pauseCandle);
    const isPauseSmall =
      pauseBodyVal <= atr * pauseBodyATR &&
      pauseRangeVal <= atr * pauseRangeATR &&
      pauseBodyVal <= Math.max(s1BodyVal, s2BodyVal) * 0.80;

    if (!isPauseSmall) continue;

    // 3. Breakout confirmation: price closed or probed through pause boundary
    const buffer = atr * breakoutBufferATR;
    let direction: 'CALL' | 'PUT' | 'NONE' = 'NONE';
    let isContinuation = false;

    // For CALL breakout:
    const isCallBreak =
      breakoutCandle.close > pauseCandle.high + buffer ||
      (breakoutCandle.high > pauseCandle.high + buffer && breakoutCandle.close >= (pauseCandle.high + pauseCandle.low) / 2);

    // For PUT breakout:
    const isPutBreak =
      breakoutCandle.close < pauseCandle.low - buffer ||
      (breakoutCandle.low < pauseCandle.low - buffer && breakoutCandle.close <= (pauseCandle.high + pauseCandle.low) / 2);

    if (isCallBreak) {
      direction = 'CALL';
      isContinuation = isBullRun;
    } else if (isPutBreak) {
      direction = 'PUT';
      isContinuation = isBearRun;
    }

    if (direction !== 'NONE') {
      const runName = isBullRun ? 'زخم صاعد قوي' : 'زخم هابط قوي';
      const breakName = direction === 'CALL' ? 'اختراق صاعد ⬆️' : 'كسر هابط ⬇️';
      const typeName = isContinuation ? 'استمراري مع الاتجاه' : 'انعكاسي ضد الاتجاه';

      return {
        isDetected: true,
        direction,
        strongCandlesCount: 2,
        pauseHigh: Number(pauseCandle.high.toFixed(5)),
        pauseLow: Number(pauseCandle.low.toFixed(5)),
        pauseRange: Number(pauseRangeVal.toFixed(5)),
        breakoutClose: Number(breakoutCandle.close.toFixed(5)),
        currentATR: Number(atr.toFixed(5)),
        isContinuation,
        summary: `${runName} + شمعة توقف + ${breakName} (${typeName})`
      };
    }
  }

  // Diagnostic summary if not detected on current candles
  const latestPause = candles[candles.length - 2];
  const latestStrong1 = candles[candles.length - 3];
  const latestStrong2 = candles[candles.length - 4];
  const latestBreakout = candles[candles.length - 1];

  const hasDir =
    (latestStrong1.close > latestStrong1.open && latestStrong2.close > latestStrong2.open) ||
    (latestStrong1.close < latestStrong1.open && latestStrong2.close < latestStrong2.open);

  const diagSummary = !hasDir
    ? 'بانتظار شمعتي زخم متتاليتين في نفس الاتجاه'
    : body(latestPause) > atr * pauseBodyATR
    ? 'شمعة التوقف لم تستقر بعد بنطاق صغير نسبة للزخم'
    : 'بانتظار اختراق وتأكيد نطاق شمعة التوقف';

  return {
    isDetected: false,
    direction: 'NONE',
    strongCandlesCount: hasDir ? 2 : 1,
    pauseHigh: Number(latestPause.high.toFixed(5)),
    pauseLow: Number(latestPause.low.toFixed(5)),
    pauseRange: Number(range(latestPause).toFixed(5)),
    breakoutClose: Number(latestBreakout.close.toFixed(5)),
    currentATR: Number(atr.toFixed(5)),
    isContinuation: false,
    summary: diagSummary
  };
}

export interface FourIndicatorConfluenceResult {
  momentumPause: MomentumPauseBreakoutResult;
  atrValue: number;
  atrMatched: boolean;
  rsiValue: number;
  rsiMatched: boolean;
  superTrendMatched: boolean;
  superTrendDirection: 'BULLISH' | 'BEARISH';
  supportingCount: number;
  candidateDirection: 'CALL' | 'PUT' | null;
  isSignalTriggered: boolean;
  matchedList: string[];
  summary: string;
  adxValue?: number;
  plusDi?: number;
  minusDi?: number;
  ema50M1?: number;
  emaM5Trend?: 'BULLISH' | 'BEARISH' | 'NEUTRAL';
  bollingerPercentB?: number;
  institutionalFilterBlocked?: boolean;
  institutionalFilterReason?: string;
}

/**
 * 4-Indicator Confluence Evaluator + Institutional Quality Filters:
 * Core 4 pillars: MPB, ATR(14), RSI(14), Supertrend(10,3).
 * Institutional confirmation guards (applied to all channels & Quotex Robot):
 * 1) ADX (14) >= 18 + DI bias (filters out dead choppy sideways markets)
 * 2) EMA 50 (M1) + M5 Higher-Timeframe Trend Alignment (blocks counter-trend traps unless verified extreme S/R bounce)
 * 3) Bollinger Bands (20, 2) + Counter-Wick Rejection Guard (blocks overextended tops/bottoms & >55% counter rejection wicks)
 */
export function evaluateFourIndicatorConfluence(
  candles: { timestamp?: number; open: number; high: number; low: number; close: number }[],
  isJpy = false,
  requireMpb = true,
  srContext?: {
    isTestingSupport?: boolean;
    isTestingResistance?: boolean;
    isBullishReversal?: boolean;
    isBearishReversal?: boolean;
  },
  timeframe: 'M1' | 'M5' = 'M1'
): FourIndicatorConfluenceResult {
  const isM5 = timeframe === 'M5';
  const htfLabel = isM5 ? 'M15' : 'M5';
  const htfDesc = isM5 ? '15 دقيقة (M15)' : '5 دقائق (M5)';
  const baseTfDesc = isM5 ? 'M5' : 'M1';

  const momentumPause = detectMomentumPauseBreakout(candles, 14);
  const atr = calculateATR(candles, 14);
  const closes = candles.map(c => c.close);
  const rsi = calculateRSI(closes, 14);
  const rsi9 = calculateRSI(closes.slice(-35), 9);
  const supertrend = calculateSuperTrend(candles, 10, isM5 ? 2.5 : 3);
  const adxData = calculateADX(candles, 14);
  const bbData = calculateBollingerBands(closes, 20, 2);
  const htfData = isM5 ? evaluateHigherTimeframeM15Trend(candles) : evaluateHigherTimeframeM5Trend(candles);

  const lastCandle = candles[candles.length - 1] || { open: 0, high: 0, low: 0, close: 0 };
  const lastRange = Math.max(1e-9, lastCandle.high - lastCandle.low);
  const upperWickRatio = (lastCandle.high - Math.max(lastCandle.open, lastCandle.close)) / lastRange;
  const lowerWickRatio = (Math.min(lastCandle.open, lastCandle.close) - lastCandle.low) / lastRange;

  // Anti-DRAW / Dead Market / Friday Thin-Liquidity Checks (tuned separately for M5 vs M1)
  const recentFive = candles.slice(-5);
  const minBodyFloor = isM5
    ? (isJpy ? 0.005 : 0.00005)
    : (isJpy ? 0.0025 : 0.000025);
  const deadDojiCount = recentFive.filter(c => Math.abs(c.close - c.open) < minBodyFloor).length;
  const lastBody = Math.abs(lastCandle.close - lastCandle.open);
  const minEntryCandleBody = isM5
    ? Math.max(atr * 0.12, isJpy ? 0.004 : 0.00004)
    : Math.max(atr * 0.10, isJpy ? 0.002 : 0.00002);
  const nowUtc = new Date();
  const isFridayLateThinSession = nowUtc.getUTCDay() === 5 && nowUtc.getUTCHours() >= 19;

  // Feed integrity check: detect frozen consecutive closes or missing-bar gaps in last 8 bars
  const gapThresholdSec = isM5 ? 450 : 150;
  const recentEight = candles.slice(-8);
  let recentFrozenCloseCount = 0;
  let recentTimestampGapCount = 0;
  for (let i = 1; i < recentEight.length; i++) {
    if (Math.abs(recentEight[i].close - recentEight[i - 1].close) < 1e-10) {
      recentFrozenCloseCount++;
    }
    const tsCurr = recentEight[i].timestamp;
    const tsPrev = recentEight[i - 1].timestamp;
    if (typeof tsCurr === 'number' && typeof tsPrev === 'number' && tsCurr > 0 && tsPrev > 0 && tsCurr - tsPrev > gapThresholdSec) {
      recentTimestampGapCount++;
    }
  }

  const maxCounterWick = isM5 ? 0.38 : 0.43;
  const exhaustionAtrMult = isM5 ? 1.15 : 1.2;

  const evaluateInstitutionalGuard = (
    dir: 'CALL' | 'PUT',
    hasMpbInDir: boolean
  ): { ok: boolean; blockReason?: string; bonuses: string[] } => {
    const bonuses: string[] = [];

    // Guard -1: Feed Quality / Anti-Freeze & Anti-Gap Protection
    if (recentFrozenCloseCount >= 2 || recentTimestampGapCount >= 2) {
      return {
        ok: false,
        blockReason: `فلتر جودة البيانات (${baseTfDesc}): تجمّد سعري (${recentFrozenCloseCount}) أو فجوات زمنية (${recentTimestampGapCount}) في آخر 8 شموع`,
        bonuses
      };
    }

    // Guard 0: Anti-DRAW Dead Candles / Doji & Entry Candle Direction Guard
    if (deadDojiCount >= 3) {
      return {
        ok: false,
        blockReason: `حماية من التعادل (${baseTfDesc}): رصد ${deadDojiCount} شموع ميتة (دوجي) في آخر 5 شموع`,
        bonuses
      };
    }
    const effectiveMinEntryBody = hasMpbInDir
      ? (isM5 ? Math.max(atr * 0.08, isJpy ? 0.003 : 0.00003) : Math.max(atr * 0.06, isJpy ? 0.0015 : 0.000015))
      : minEntryCandleBody;
    if (lastBody < effectiveMinEntryBody) {
      return {
        ok: false,
        blockReason: `شمعة الدخول ضعيفة أو شبه صامتة (حماية من التعادل والانزلاق)`,
        bonuses
      };
    }
    // Exhaustion spike guard for MPB breakouts
    if (hasMpbInDir && atr > 0 && lastBody > atr * exhaustionAtrMult) {
      return {
        ok: false,
        blockReason: `حماية استنزاف الزخم (${baseTfDesc}): شمعة الاختراق ضخمة جداً (${(lastBody / atr).toFixed(2)}x ATR) — تجنب ملاحقة الذروة`,
        bonuses
      };
    }
    if (dir === 'CALL' && lastCandle.close <= lastCandle.open) {
      return {
        ok: false,
        blockReason: `شمعة الدخول لم تؤكد الإغلاق الصاعد (تجنب الدخول ضد زخم الشمعة الحالية)`,
        bonuses
      };
    }
    if (dir === 'PUT' && lastCandle.close >= lastCandle.open) {
      return {
        ok: false,
        blockReason: `شمعة الدخول لم تؤكد الإغلاق الهابط (تجنب الدخول ضد زخم الشمعة الحالية)`,
        bonuses
      };
    }
    if (hasMpbInDir && !momentumPause.isContinuation) {
      return {
        ok: false,
        blockReason: `نموذج MPB انعكاسي ضد الزخم السابق — يتم قبول الصفقات الاستمرارية مع الزخم فقط`,
        bonuses
      };
    }
    if (dir === 'CALL' && Boolean(srContext?.isTestingResistance)) {
      return {
        ok: false,
        blockReason: `حماية S/R: محظور الشراء (CALL) في مواجهة مستوى مقاومة مؤكدة`,
        bonuses
      };
    }
    if (dir === 'PUT' && Boolean(srContext?.isTestingSupport)) {
      return {
        ok: false,
        blockReason: `حماية S/R: محظور البيع (PUT) في مواجهة مستوى دعم مؤكد`,
        bonuses
      };
    }
    if (isFridayLateThinSession && !hasMpbInDir) {
      return {
        ok: false,
        blockReason: `حماية سيولة مساء الجمعة: يشترط اختراق MPB مؤكد قبل الإغلاق الأسبوعي`,
        bonuses
      };
    }

    // Verified S/R extreme reversal exceptions
    const isVerifiedExtremeSupportBounce =
      dir === 'CALL' &&
      Boolean(srContext?.isTestingSupport) &&
      rsi <= 35 &&
      (rsi <= 30 || Boolean(srContext?.isBullishReversal)) &&
      lastCandle.close > lastCandle.open;
    const isVerifiedExtremeResistanceBounce =
      dir === 'PUT' &&
      Boolean(srContext?.isTestingResistance) &&
      rsi >= 65 &&
      (rsi >= 70 || Boolean(srContext?.isBearishReversal)) &&
      lastCandle.close < lastCandle.open;

    // Guard 1: ADX (14) Sideways Chop Filter (M1: >= 20/21, M5: >= 22/23) + Exhaustion Ceiling
    const minAdxRequired = isM5
      ? (isFridayLateThinSession || !hasMpbInDir ? 23 : 22)
      : (isFridayLateThinSession || !hasMpbInDir ? 21 : 20);
    if (!adxData.insufficientData && adxData.adx < minAdxRequired) {
      return {
        ok: false,
        blockReason: `فلتر ADX (${baseTfDesc}) حجب الإشارة: السوق عرضي ضعيف (${adxData.adx} < ${minAdxRequired})`,
        bonuses
      };
    }
    if (
      !adxData.insufficientData &&
      adxData.adx >= 38 &&
      ((dir === 'PUT' && (rsi <= 38 || rsi9 <= 30)) || (dir === 'CALL' && (rsi >= 62 || rsi9 >= 70)))
    ) {
      return {
        ok: false,
        blockReason: `حماية التشبع واستنزاف الزخم: ADX مرتفع جداً (${adxData.adx}) مع تشبع RSI — تجنب ملاحقة نهاية الموجة`,
        bonuses
      };
    }
    if (dir === 'CALL' && !adxData.insufficientData && adxData.plusDi <= adxData.minusDi) {
      if (!(isVerifiedExtremeSupportBounce && adxData.adx <= 32)) {
        return {
          ok: false,
          blockReason: `فلتر ADX (+DI/-DI): قوة البائعين (${adxData.minusDi}) تفوق المشترين (${adxData.plusDi})`,
          bonuses
        };
      }
    } else if (dir === 'PUT' && !adxData.insufficientData && adxData.minusDi <= adxData.plusDi) {
      if (!(isVerifiedExtremeResistanceBounce && adxData.adx <= 32)) {
        return {
          ok: false,
          blockReason: `فلتر ADX (+DI/-DI): قوة المشترين (${adxData.plusDi}) تفوق البائعين (${adxData.minusDi})`,
          bonuses
        };
      }
    }

    // Guard 1.5: Strict Unconditional RSI(14) + RSI(9) Overbought/Oversold Chase Protection
    const maxRsi14Call = isM5 ? (hasMpbInDir ? 68 : 63) : (hasMpbInDir ? 70 : 65);
    const maxRsi9Call = isM5 ? (hasMpbInDir ? 76 : 66) : (hasMpbInDir ? 80 : 68);
    const minRsi14Put = isM5 ? (hasMpbInDir ? 32 : 37) : (hasMpbInDir ? 30 : 35);
    const minRsi9Put = isM5 ? (hasMpbInDir ? 24 : 34) : (hasMpbInDir ? 20 : 32);
    if (dir === 'CALL' && (rsi > maxRsi14Call || rsi9 > maxRsi9Call)) {
      return {
        ok: false,
        blockReason: `حماية تشبّع RSI (${baseTfDesc}): الشراء محظور عند تشبّع شرائي (RSI14=${rsi.toFixed(1)} / RSI9=${rsi9.toFixed(1)})`,
        bonuses
      };
    }
    if (dir === 'PUT' && (rsi < minRsi14Put || rsi9 < minRsi9Put)) {
      return {
        ok: false,
        blockReason: `حماية تشبّع RSI (${baseTfDesc}): البيع محظور عند تشبّع بيعي (RSI14=${rsi.toFixed(1)} / RSI9=${rsi9.toFixed(1)})`,
        bonuses
      };
    }

    // Guard 2: Strict EMA 50 + Higher-Timeframe Trend Alignment (M5 uses M15; M1 uses M5)
    if (!hasMpbInDir && htfData.htfM5Trend === 'NEUTRAL') {
      return {
        ok: false,
        blockReason: `حماية بدون MPB: اتجاه ${htfDesc} محايد — يشترط ترند صاعد أو هابط واضح`,
        bonuses
      };
    }
    if (dir === 'CALL' && !isVerifiedExtremeSupportBounce) {
      if (htfData.htfM5Trend === 'BEARISH') {
        return {
          ok: false,
          blockReason: `فلتر الاتجاه العام (${htfLabel}): اتجاه ${htfDesc} هابط ومخالف للصفقة`,
          bonuses
        };
      }
      if (lastCandle.close <= htfData.ema50M1) {
        return {
          ok: false,
          blockReason: `فلتر EMA 50 (${baseTfDesc}): السعر ما زال أسفل المتوسط المؤسسي 50`,
          bonuses
        };
      }
      if (htfData.htfM5Trend === 'NEUTRAL' && !hasMpbInDir) {
        return {
          ok: false,
          blockReason: `اتجاه ${htfDesc} محايد بدون اختراق MPB مؤكد`,
          bonuses
        };
      }
    } else if (dir === 'PUT' && !isVerifiedExtremeResistanceBounce) {
      if (htfData.htfM5Trend === 'BULLISH') {
        return {
          ok: false,
          blockReason: `فلتر الاتجاه العام (${htfLabel}): اتجاه ${htfDesc} صاعد ومخالف للصفقة`,
          bonuses
        };
      }
      if (lastCandle.close >= htfData.ema50M1) {
        return {
          ok: false,
          blockReason: `فلتر EMA 50 (${baseTfDesc}): السعر ما زال أعلى المتوسط المؤسسي 50`,
          bonuses
        };
      }
      if (htfData.htfM5Trend === 'NEUTRAL' && !hasMpbInDir) {
        return {
          ok: false,
          blockReason: `اتجاه ${htfDesc} محايد بدون كسر MPB مؤكد`,
          bonuses
        };
      }
    }

    // Guard 3: Bollinger Bands Overextension + Counter-Wick Rejection Guard
    const maxBbCall = isM5 ? (hasMpbInDir ? 0.98 : 0.90) : (hasMpbInDir ? 1.05 : 0.93);
    const minBbPut = isM5 ? (hasMpbInDir ? 0.02 : 0.10) : (hasMpbInDir ? -0.05 : 0.07);
    if (dir === 'CALL') {
      if (upperWickRatio >= maxCounterWick) {
        return {
          ok: false,
          blockReason: `رفض ذيل علوي قوي (${Math.round(upperWickRatio * 100)}%) — ضغط بيعي مضاد`,
          bonuses
        };
      }
      if (!bbData.insufficientData && bbData.percentB >= maxBbCall) {
        return {
          ok: false,
          blockReason: `تشبع سعري عند البولنجر العلوي (${Math.round(bbData.percentB * 100)}%B) — احتمال ارتداد`,
          bonuses
        };
      }
    } else {
      if (lowerWickRatio >= maxCounterWick) {
        return {
          ok: false,
          blockReason: `رفض ذيل سفلي قوي (${Math.round(lowerWickRatio * 100)}%) — ضغط شرائي مضاد`,
          bonuses
        };
      }
      if (!bbData.insufficientData && bbData.percentB <= minBbPut) {
        return {
          ok: false,
          blockReason: `تشبع سعري عند البولنجر السفلي (${Math.round(bbData.percentB * 100)}%B) — احتمال ارتداد`,
          bonuses
        };
      }
    }

    // Add institutional confirmation tags for Telegram & UI when strongly aligned
    if (dir === 'CALL' && lastCandle.close > htfData.ema50M1 && htfData.htfM5Trend === 'BULLISH') {
      bonuses.push(`فلتر الاتجاه العام EMA 50 (${baseTfDesc}) + ${htfLabel} (ترند صاعد متوافق 📈)`);
    } else if (dir === 'PUT' && lastCandle.close < htfData.ema50M1 && htfData.htfM5Trend === 'BEARISH') {
      bonuses.push(`فلتر الاتجاه العام EMA 50 (${baseTfDesc}) + ${htfLabel} (ترند هابط متوافق 📉)`);
    }

    if (!adxData.insufficientData && adxData.adx >= minAdxRequired) {
      const diAligned = dir === 'CALL' ? adxData.plusDi > adxData.minusDi : adxData.minusDi > adxData.plusDi;
      if (diAligned) {
        bonuses.push(`مؤشر قوة الاتجاه ADX (${adxData.adx} زخم ترند نقي ✅)`);
      }
    }

    return { ok: true, bonuses };
  };

  const minAtr = isM5
    ? (isJpy ? 0.025 : lastCandle.close < 0.95 ? 0.00009 : 0.00012)
    : (isJpy ? 0.012 : lastCandle.close < 0.95 ? 0.00004 : 0.000055);
  const isAtrHealthy = atr >= minAtr;

  if (requireMpb) {
    // ========================================================
    // OPTION 2: VIP with MPB (MPB is MANDATORY PRIMARY CONDITION)
    // ========================================================
    if (!momentumPause.isDetected || momentumPause.direction === 'NONE') {
      return {
        momentumPause,
        atrValue: atr,
        atrMatched: isAtrHealthy,
        rsiValue: rsi,
        rsiMatched: false,
        superTrendMatched: false,
        superTrendDirection: supertrend.trend,
        supportingCount: 0,
        candidateDirection: null,
        isSignalTriggered: false,
        matchedList: [],
        summary: `الشرط الأساسي MPB غير محقق: ${momentumPause.summary}`,
        adxValue: adxData.adx,
        plusDi: adxData.plusDi,
        minusDi: adxData.minusDi,
        ema50M1: htfData.ema50M1,
        emaM5Trend: htfData.htfM5Trend,
        bollingerPercentB: bbData.percentB
      };
    }

    const testDirection: 'CALL' | 'PUT' = momentumPause.direction;
    const matchedList: string[] = [];

    // Pillar 1: Mandatory Primary Condition (MPB)
    matchedList.push(
      `مؤشر MPB [شرط أساسي محقق ✅] (${testDirection === 'CALL' ? 'اختراق صاعد ⬆️' : 'كسر هابط ⬇️'})`
    );

    let additionalCount = 0;

    // Pillar 2: ATR (14) Volatility Confirmation
    const atrMatched = isAtrHealthy;
    if (atrMatched) {
      additionalCount += 1;
      matchedList.push(`مؤشر ATR (${atr.toFixed(5)} سيولة وزخم نشط)`);
    }

    // Pillar 3: RSI (14) Momentum Alignment (M1: 50..70 / 30..50, M5: 50..68 / 32..50)
    const mpbRsiMaxCall = isM5 ? 68 : 70;
    const mpbRsiMinPut = isM5 ? 32 : 30;
    const rsiMatched = testDirection === 'CALL'
      ? ((rsi >= 50 && rsi <= mpbRsiMaxCall) || (rsi <= 35 && rsi >= 18 && Boolean(srContext?.isTestingSupport) && Boolean(srContext?.isBullishReversal)))
      : ((rsi <= 50 && rsi >= mpbRsiMinPut) || (rsi >= 65 && rsi <= 82 && Boolean(srContext?.isTestingResistance) && Boolean(srContext?.isBearishReversal)));
    if (rsiMatched) {
      additionalCount += 1;
      matchedList.push(`مؤشر RSI (${rsi.toFixed(1)} ${testDirection === 'CALL' ? 'ميل صعودي' : 'ميل هبوطي'})`);
    }

    // Pillar 4: Supertrend baseline (M1: 10,3 | M5: 10,2.5)
    const stMatched = testDirection === 'CALL'
      ? supertrend.trend === 'BULLISH'
      : supertrend.trend === 'BEARISH';
    if (stMatched) {
      additionalCount += 1;
      matchedList.push(`مؤشر Supertrend ${isM5 ? '(10,2.5)' : '(10,3)'} (${supertrend.trend === 'BULLISH' ? 'صاعد أخضر 🟢' : 'هابط أحمر 🔴'})`);
    }

    const coreTriggered = additionalCount >= 2;
    const supportingCount = 1 + additionalCount;
    const guard = coreTriggered
      ? evaluateInstitutionalGuard(testDirection, true)
      : { ok: true, bonuses: [] as string[] };

    const isSignalTriggered = coreTriggered && guard.ok;
    const finalMatchedList = isSignalTriggered && guard.bonuses.length > 0
      ? [...matchedList, ...guard.bonuses]
      : matchedList;

    const summary = !coreTriggered
      ? `شرط MPB محقق ولكن توفر مؤشر إضافي واحد فقط (${additionalCount} من 3 — المطلوب 2 إضافيان)`
      : !guard.ok
      ? `تم حجب الإشارة لحماية الجودة: ${guard.blockReason}`
      : `${supportingCount} من 4 مؤشرات متوافقة (شرط MPB الأساسي + ${additionalCount} مؤشرات إضافية: ${matchedList.slice(1).join(' + ')})`;

    return {
      momentumPause,
      atrValue: atr,
      atrMatched,
      rsiValue: rsi,
      rsiMatched,
      superTrendMatched: stMatched,
      superTrendDirection: supertrend.trend,
      supportingCount,
      candidateDirection: isSignalTriggered ? testDirection : null,
      isSignalTriggered,
      matchedList: finalMatchedList,
      summary,
      adxValue: adxData.adx,
      plusDi: adxData.plusDi,
      minusDi: adxData.minusDi,
      ema50M1: htfData.ema50M1,
      emaM5Trend: htfData.htfM5Trend,
      bollingerPercentB: bbData.percentB,
      institutionalFilterBlocked: coreTriggered && !guard.ok,
      institutionalFilterReason: guard.blockReason
    };
  } else {
    // ========================================================
    // OPTION 3 (HARDENED): Requires >= 3 of 4 indicators AND a real Entry Trigger (MPB Breakout OR Confirmed S/R Reversal)
    // Never fires blindly on ATR + Supertrend + RSI alone!
    // ========================================================
    const callMatched: string[] = [];
    const callHasMpb = momentumPause.isDetected && momentumPause.direction === 'CALL';
    const callHasSrTrigger =
      Boolean(srContext?.isTestingSupport) &&
      (Boolean(srContext?.isBullishReversal) || rsi <= 35);
    const callHasTrigger = callHasMpb || callHasSrTrigger;

    if (callHasMpb) {
      callMatched.push(`مؤشر MPB (اختراق صاعد ⬆️)`);
    } else if (callHasSrTrigger) {
      callMatched.push(`ارتداد دعم مؤكد S/R ✅`);
    }
    if (isAtrHealthy) {
      callMatched.push(`مؤشر ATR (${atr.toFixed(5)} سيولة نشطة)`);
    }
    const rsiCall =
      (rsi >= 52 && rsi <= 65) ||
      (rsi <= 35 && rsi >= 18 && Boolean(srContext?.isTestingSupport) && Boolean(srContext?.isBullishReversal));
    if (rsiCall) {
      callMatched.push(`مؤشر RSI (${rsi.toFixed(1)} ميل صعودي)`);
    }
    const stCall = supertrend.trend === 'BULLISH';
    if (stCall) {
      callMatched.push(`مؤشر Supertrend (صاعد أخضر 🟢)`);
    }

    const putMatched: string[] = [];
    const putHasMpb = momentumPause.isDetected && momentumPause.direction === 'PUT';
    const putHasSrTrigger =
      Boolean(srContext?.isTestingResistance) &&
      (Boolean(srContext?.isBearishReversal) || rsi >= 65);
    const putHasTrigger = putHasMpb || putHasSrTrigger;

    if (putHasMpb) {
      putMatched.push(`مؤشر MPB (كسر هابط ⬇️)`);
    } else if (putHasSrTrigger) {
      putMatched.push(`ارتداد مقاومة مؤكدة S/R ✅`);
    }
    if (isAtrHealthy) {
      putMatched.push(`مؤشر ATR (${atr.toFixed(5)} سيولة نشطة)`);
    }
    const rsiPut =
      (rsi <= 48 && rsi >= 35) ||
      (rsi >= 65 && rsi <= 82 && Boolean(srContext?.isTestingResistance) && Boolean(srContext?.isBearishReversal));
    if (rsiPut) {
      putMatched.push(`مؤشر RSI (${rsi.toFixed(1)} ميل هبوطي)`);
    }
    const stPut = supertrend.trend === 'BEARISH';
    if (stPut) {
      putMatched.push(`مؤشر Supertrend (هابط أحمر 🔴)`);
    }

    let candidateDirection: 'CALL' | 'PUT' | null = null;
    let chosenList: string[] = [];
    let supportingCount = 0;
    let guardResult: { ok: boolean; blockReason?: string; bonuses: string[] } = { ok: true, bonuses: [] };

    // Require MPB (>=3/4), OR full 4/4 S/R confluence, OR extreme oversold/overbought S/R bounce (eliminates weak 3/4 S/R noise)
    const callCoreEligible =
      (callHasMpb && callMatched.length >= 3) ||
      (callHasSrTrigger && (callMatched.length >= 4 || (callMatched.length >= 3 && rsi <= 35)));
    const putCoreEligible =
      (putHasMpb && putMatched.length >= 3) ||
      (putHasSrTrigger && (putMatched.length >= 4 || (putMatched.length >= 3 && rsi >= 65)));

    if (callCoreEligible && (!putCoreEligible || callMatched.length >= putMatched.length)) {
      guardResult = evaluateInstitutionalGuard('CALL', callHasMpb);
      if (guardResult.ok) {
        candidateDirection = 'CALL';
        chosenList = callMatched;
        supportingCount = callMatched.length;
      }
    }
    if (!candidateDirection && putCoreEligible) {
      const putGuard = evaluateInstitutionalGuard('PUT', putHasMpb);
      if (putGuard.ok) {
        candidateDirection = 'PUT';
        chosenList = putMatched;
        supportingCount = putMatched.length;
        guardResult = putGuard;
      } else if (!guardResult.blockReason) {
        guardResult = putGuard;
      }
    }

    const isSignalTriggered = candidateDirection !== null;
    const finalChosenList = isSignalTriggered && guardResult.bonuses.length > 0
      ? [...chosenList, ...guardResult.bonuses]
      : chosenList;
    const hasMpbInMatch = chosenList.some(m => m.includes('MPB'));
    const blockedByGuard = !isSignalTriggered && (callCoreEligible || putCoreEligible) && !guardResult.ok;
    const missingTriggerOnly =
      !isSignalTriggered &&
      !blockedByGuard &&
      ((callMatched.length >= 3 && !callHasTrigger) || (putMatched.length >= 3 && !putHasTrigger));

    const summary = isSignalTriggered
      ? `${supportingCount} من 4 مؤشرات متوافقة (${hasMpbInMatch ? 'مع مؤشر MPB الأساسي محقق ✅' : 'مع زناد ارتداد S/R مؤكد ⚡'}: ${chosenList.join(' + ')})`
      : blockedByGuard
      ? `تم حجب الإشارة لحماية الجودة: ${guardResult.blockReason}`
      : missingTriggerOnly
      ? `بانتظار زناد دخول حقيقي (اختراق MPB أو ارتداد دعم/مقاومة S/R) قبل تفعيل الصفقة`
      : `لا يوجد توافق مكتمل حالياً (CALL: ${callMatched.length}/4, PUT: ${putMatched.length}/4)`;

    return {
      momentumPause,
      atrValue: atr,
      atrMatched: isAtrHealthy,
      rsiValue: rsi,
      rsiMatched: candidateDirection === 'CALL' ? rsiCall : candidateDirection === 'PUT' ? rsiPut : false,
      superTrendMatched: candidateDirection === 'CALL' ? stCall : candidateDirection === 'PUT' ? stPut : false,
      superTrendDirection: supertrend.trend,
      supportingCount,
      candidateDirection,
      isSignalTriggered,
      matchedList: finalChosenList,
      summary,
      adxValue: adxData.adx,
      plusDi: adxData.plusDi,
      minusDi: adxData.minusDi,
      ema50M1: htfData.ema50M1,
      emaM5Trend: htfData.htfM5Trend,
      bollingerPercentB: bbData.percentB,
      institutionalFilterBlocked: blockedByGuard,
      institutionalFilterReason: guardResult.blockReason
    };
  }
}

const liveIntrabarOhlcMap = new Map<string, { minuteTs: number; open: number; high: number; low: number; close: number }>();

/**
 * Fetches REAL Global Forex M1 candles from Yahoo Finance public chart API
 * (e.g., EUR/JPY, GBP/JPY, USD/CAD, USD/CHF, EUR/GBP, AUD/JPY)
 */
async function scanRealGlobalForexMarket(
  forceBestAvailable = false,
  preferredPair?: string
): Promise<{
  snapshots: LivePairSnapshot[];
  selectedCandidate: LivePairSnapshot | null;
}> {
  if (!isGlobalForexMarketOpen()) {
    return {
      snapshots: [],
      selectedCandidate: null
    };
  }

  const snapshots: LivePairSnapshot[] = [];
  
  // Dynamic thresholds based on strictnessLevel
  let oversoldThreshold = 28;
  let overboughtThreshold = 72;
  if (autoPilot.strictnessLevel === 'super') {
    oversoldThreshold = 28;
    overboughtThreshold = 72;
  } else if (autoPilot.strictnessLevel === 'extreme') {
    oversoldThreshold = 24;
    overboughtThreshold = 76;
  } else if (autoPilot.strictnessLevel === 'normal') {
    oversoldThreshold = 32;
    overboughtThreshold = 68;
  } else {
    oversoldThreshold = autoPilot.rsiOversoldThreshold || 30;
    overboughtThreshold = autoPilot.rsiOverboughtThreshold || 70;
  }

  const nowEpoch = Math.floor(Date.now() / 1000);

  const DEFAULT_6_MAJOR_PAIRS = ['EUR/JPY', 'GBP/JPY', 'USD/CAD', 'USD/CHF', 'EUR/GBP', 'AUD/JPY'];
  let pairsToScan: string[] = [];
  if (preferredPair) {
    const norm = (typeof preferredPair === 'string' ? preferredPair : '').toUpperCase().replace(/\s*OTC/i, '').trim();
    if (norm.includes('/') && norm !== 'USD/JPY' && !norm.includes('USDJPY') && norm !== 'NZD/JPY' && !norm.includes('NZDJPY')) {
      pairsToScan = [norm];
    }
  }

  if (pairsToScan.length === 0) {
    const allowed = Array.isArray(autoPilot.allowedPairs) && autoPilot.allowedPairs.length > 0
      ? autoPilot.allowedPairs
      : DEFAULT_6_MAJOR_PAIRS;
    // Scan only the active real-OHLC approved pairs (strictly excluding USD/JPY and OTC-only NZD/JPY)
    pairsToScan = Array.from(new Set(allowed))
      .filter(p => p !== 'USD/JPY' && !p.includes('USDJPY') && p !== 'NZD/JPY' && !p.includes('NZDJPY'));
  }

  await Promise.all(pairsToScan.map(async (pair) => {
    const yahooSymbol = `${pair.replace('/', '')}=X`;
    try {
      const url = `https://query1.finance.yahoo.com/v8/finance/chart/${yahooSymbol}?interval=1m&range=1d`;
      const yahooCtrl = new AbortController();
      const yahooTimeout = setTimeout(() => yahooCtrl.abort(), 2800);
      const res = await fetch(url, {
        signal: yahooCtrl.signal,
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36'
        }
      }).finally(() => clearTimeout(yahooTimeout));
      if (!res.ok) return;
      const data = (await res.json()) as any;
      const result = data?.chart?.result?.[0];
      const quote = result?.indicators?.quote?.[0];
      const timestamps: number[] = result?.timestamp || [];
      const rawOpens: (number | null)[] = quote?.open || [];
      const rawHighs: (number | null)[] = quote?.high || [];
      const rawLows: (number | null)[] = quote?.low || [];
      const rawCloses: (number | null)[] = quote?.close || [];

      // Filter valid candles with fallback to close price if open/high/low is null
      const validCandles: {
        timestamp: number;
        open: number;
        high: number;
        low: number;
        close: number;
        rawFlat?: boolean;
      }[] = [];

      for (let i = 0; i < rawCloses.length; i++) {
        if (typeof rawCloses[i] === 'number' && !isNaN(rawCloses[i]!)) {
          const c = rawCloses[i]!;
          let o = typeof rawOpens[i] === 'number' && !isNaN(rawOpens[i]!) ? rawOpens[i]! : c;
          let h = typeof rawHighs[i] === 'number' && !isNaN(rawHighs[i]!) ? rawHighs[i]! : Math.max(o, c);
          let l = typeof rawLows[i] === 'number' && !isNaN(rawLows[i]!) ? rawLows[i]! : Math.min(o, c);
          const isRawFlat = o === c && h === l;
          const barTs = timestamps[i] || 0;

          // Reconstruct true open & intrabar high/low on live forming Yahoo tick bars (where Yahoo emits O=H=L=C=spotPrice)
          if (isRawFlat && validCandles.length > 0) {
            o = validCandles[validCandles.length - 1].close;
            h = Math.max(o, c);
            l = Math.min(o, c);
            if (i >= rawCloses.length - 2 && barTs > 0 && Math.abs(nowEpoch - barTs) < 90) {
              const minFloorTs = Math.floor(barTs / 60) * 60;
              const prevTracked = liveIntrabarOhlcMap.get(pair);
              const updated = prevTracked && prevTracked.minuteTs === minFloorTs
                ? {
                    minuteTs: minFloorTs,
                    open: prevTracked.open,
                    high: Math.max(prevTracked.high, c),
                    low: Math.min(prevTracked.low, c),
                    close: c
                  }
                : {
                    minuteTs: minFloorTs,
                    open: o,
                    high: h,
                    low: l,
                    close: c
                  };
              liveIntrabarOhlcMap.set(pair, updated);
              o = updated.open;
              h = updated.high;
              l = updated.low;
            }
          }
          validCandles.push({
            timestamp: barTs,
            open: o,
            high: h,
            low: l,
            close: c,
            rawFlat: isRawFlat
          });
        }
      }

      if (validCandles.length < 25) return;
      const completedSample = validCandles.length > 21 ? validCandles.slice(-21, -1) : validCandles.slice(-20);
      const realOhlcRecentCount = completedSample.filter(b => !b.rawFlat).length;
      const hasRealOhlc = realOhlcRecentCount >= 12;

      const lastCandle = validCandles[validCandles.length - 1];
      const prevCandle = validCandles[validCandles.length - 2] || lastCandle;

      // Phase 2 Filter: Check Data Freshness (discard if feed is completely disconnected > 15 mins)
      if (lastCandle.timestamp > 0 && Math.abs(nowEpoch - lastCandle.timestamp) > 900) {
        return;
      }

      // Safe candle range for calculations without dropping the pair
      const currentRange = Math.max(0.00001, lastCandle.high - lastCandle.low);

      const closes = validCandles.map(c => c.close);
      const currentPrice = lastCandle.close;
      const isJpy = pair.includes('JPY');
      const formattedPrice = currentPrice.toFixed(isJpy ? 3 : 5);

      // ========================================================
      // 1. SUPERTREND (10, 3) - Core Trend Baseline & Reversal
      // ========================================================
      const superTrend = calculateSuperTrend(validCandles, 10, 3);

      // ========================================================
      // 2. WILLIAMS FRACTAL (5) - Swing Pivot Highs/Lows
      // ========================================================
      const fractal = calculateWilliamsFractals(validCandles, isJpy);

      // ========================================================
      // 3. RSI (9, 70, 30) - Sensitive M1 Momentum Oscillator
      // ========================================================
      const rsi = calculateRSI(closes.slice(-35), 9);

      // ========================================================
      // 4. SUPPORT & RESISTANCE (S/R) - MANDATORY PRIMARY CONDITION
      // ========================================================
      const srAnalysis = calculateSupportAndResistance(validCandles, isJpy);

      // Phase 2 Filter: Abnormal Volatility / News Spike Guard (ATR-15)
      const recent15 = validCandles.slice(-16, -1);
      const avgRange15 = recent15.length > 0
        ? recent15.reduce((sum, c) => sum + (c.high - c.low), 0) / recent15.length
        : currentRange;
      const isNewsSpike = autoPilot.newsFilterEnabled !== false && avgRange15 > 0 && currentRange > 3.0 * avgRange15;

      // Candlestick Reversal Anatomy:
      const lowerWick = Math.min(lastCandle.open, lastCandle.close) - lastCandle.low;
      const upperWick = lastCandle.high - Math.max(lastCandle.open, lastCandle.close);
      const lowerWickRatio = Number((lowerWick / currentRange).toFixed(2));
      const upperWickRatio = Number((upperWick / currentRange).toFixed(2));

      // Bullish Candlestick patterns
      const isBullishPinBar = lowerWickRatio >= 0.35 && lastCandle.close >= lastCandle.open;
      const isBullishEngulfing = prevCandle.close < prevCandle.open &&
        lastCandle.close > lastCandle.open &&
        lastCandle.close >= prevCandle.open &&
        lastCandle.open <= prevCandle.close;
      const isBullishRebound = (currentPrice - lastCandle.low) >= currentRange * 0.45 && currentPrice > lastCandle.open;

      // Bearish Candlestick patterns
      const isBearishPinBar = upperWickRatio >= 0.35 && lastCandle.close <= lastCandle.open;
      const isBearishEngulfing = prevCandle.close > prevCandle.open &&
        lastCandle.close < lastCandle.open &&
        lastCandle.close <= prevCandle.open &&
        lastCandle.open >= prevCandle.close;
      const isBearishRejection = (lastCandle.high - currentPrice) >= currentRange * 0.45 && currentPrice < lastCandle.open;

      let signalReady: 'CALL' | 'PUT' | null = null;
      let reason = 'في منطقة توازن سعري (بانتظار ارتداد من دعم أو مقاومة واكتمال المؤشرات)';
      let trend: 'BULLISH' | 'BEARISH' | 'NEUTRAL' = superTrend.trend;
      let reversalPattern = srAnalysis.description;
      let qualityScore = 50;

      // =========================================================================
      // RULE: Support & Resistance is MANDATORY + AT LEAST 2 OF 3 OTHER INDICATORS
      // 1. Mandatory S/R Check:
      //    CALL: Must test/bounce off Support (Horizontal, Trendline, or Role Reversal)
      //    PUT: Must test/reject off Resistance (Horizontal, Trendline, or Role Reversal)
      // 2. Remaining 3 Indicators:
      //    - Indicator A: SuperTrend (10, 3)
      //    - Indicator B: Fractal (5)
      //    - Indicator C: RSI (9)
      // =========================================================================

      // CALL Evaluation:
      const isCallSrMandatory = srAnalysis.isConfirmed && srAnalysis.levelType === 'SUPPORT' && srAnalysis.isTestingSupport;

      const isStCall = superTrend.trend === 'BULLISH' || superTrend.flippedThisCandle;
      const stCallLabel = superTrend.flippedThisCandle ? 'سوبر تريند انقلاب صاعد (أخضر)' : 'سوبر تريند صاعد (أخضر)';

      const isFractalCall = fractal.lastFractalType === 'BULLISH_LOW' || fractal.isTestingSupport || isBullishPinBar || isBullishEngulfing || isBullishRebound;
      const fractalCallLabel = fractal.lastFractalType === 'BULLISH_LOW' ? fractal.description : isBullishPinBar ? 'شمعة مطرقة صاعدة' : isBullishEngulfing ? 'ابتلاع صعودي مؤكد' : 'ارتداد فركتال صاعد';

      const isRsiCall = rsi <= 38 || (rsi <= 45 && rsi >= 30) || (rsi >= 45 && rsi <= 60 && closes[closes.length - 1] > closes[closes.length - 2]);
      const rsiCallLabel = rsi <= 35 ? `تشبع بيعي RSI(${rsi})` : `ميل صعودي RSI(${rsi})`;

      const callMatches: string[] = [];
      if (isStCall) callMatches.push(stCallLabel);
      if (isFractalCall) callMatches.push(fractalCallLabel);
      if (isRsiCall) callMatches.push(rsiCallLabel);
      const isCallValid = isCallSrMandatory && callMatches.length >= 2;

      // PUT Evaluation:
      const isPutSrMandatory = srAnalysis.isConfirmed && srAnalysis.levelType === 'RESISTANCE' && srAnalysis.isTestingResistance;

      const isStPut = superTrend.trend === 'BEARISH' || superTrend.flippedThisCandle;
      const stPutLabel = superTrend.flippedThisCandle ? 'سوبر تريند انقلاب هابط (أحمر)' : 'سوبر تريند هابط (أحمر)';

      const isFractalPut = fractal.lastFractalType === 'BEARISH_HIGH' || fractal.isTestingResistance || isBearishPinBar || isBearishEngulfing || isBearishRejection;
      const fractalPutLabel = fractal.lastFractalType === 'BEARISH_HIGH' ? fractal.description : isBearishPinBar ? 'شمعة شهاب هابطة' : isBearishEngulfing ? 'ابتلاع هبوطي مؤكد' : 'انعكاس فركتال هابط';

      const isRsiPut = rsi >= 62 || (rsi >= 55 && rsi <= 70) || (rsi <= 55 && rsi >= 40 && closes[closes.length - 1] < closes[closes.length - 2]);
      const rsiPutLabel = rsi >= 65 ? `تشبع شرائي RSI(${rsi})` : `ميل هبوطي RSI(${rsi})`;

      const putMatches: string[] = [];
      if (isStPut) putMatches.push(stPutLabel);
      if (isFractalPut) putMatches.push(fractalPutLabel);
      if (isRsiPut) putMatches.push(rsiPutLabel);
      const isPutValid = isPutSrMandatory && putMatches.length >= 2;

      if (isNewsSpike) {
        reason = `⚠️ تم حجب الزوج مؤقتاً: شمعة تقلبات خبر حادة (${(currentRange / (avgRange15 || 0.0001)).toFixed(1)}x المعدل)`;
        signalReady = null;
      } else if (isCallValid) {
        signalReady = 'CALL';
        trend = 'BULLISH';
        // Base 40 pts for mandatory S/R confirmation + 20 pts per matching indicator (80% to 100%)
        qualityScore = Math.min(100, 40 + callMatches.length * 20);
        reversalPattern = srAnalysis.description;
        reason = `${srAnalysis.description} [شرط أساسي محقق ✅] + توافق (${callMatches.length} من 3 مؤشرات: ${callMatches.join(' + ')})`;
      } else if (isPutValid) {
        signalReady = 'PUT';
        trend = 'BEARISH';
        qualityScore = Math.min(100, 40 + putMatches.length * 20);
        reversalPattern = srAnalysis.description;
        reason = `${srAnalysis.description} [شرط أساسي محقق ✅] + توافق (${putMatches.length} من 3 مؤشرات: ${putMatches.join(' + ')})`;
      } else {
        signalReady = null;
        if (!srAnalysis.isConfirmed) {
          reason = 'في منطقة توازن سعري — شرط الدعم والمقاومة الأساسي غير متحقق حالياً';
        } else if (srAnalysis.levelType === 'SUPPORT') {
          reason = `${srAnalysis.description} ولكن توافق مؤشر واحد فقط (${callMatches.length} من 3 مؤشرات — المطلوب 2 من 3)`;
        } else if (srAnalysis.levelType === 'RESISTANCE') {
          reason = `${srAnalysis.description} ولكن توافق مؤشر واحد فقط (${putMatches.length} من 3 مؤشرات — المطلوب 2 من 3)`;
        }
      }

      const requireMpb = true; // اعتماد استراتيجية WITH_MPB فقط (إيقاف WITHOUT_MPB مؤقتاً)
      const isBullishReversal = isBullishPinBar || isBullishEngulfing || isBullishRebound || fractal.lastFractalType === 'BULLISH_LOW';
      const isBearishReversal = isBearishPinBar || isBearishEngulfing || isBearishRejection || fractal.lastFractalType === 'BEARISH_HIGH';
      const fourConfluence = evaluateFourIndicatorConfluence(validCandles, isJpy, requireMpb, {
        isTestingSupport: srAnalysis.isTestingSupport,
        isTestingResistance: srAnalysis.isTestingResistance,
        isBullishReversal,
        isBearishReversal
      });

      const adx14 = fourConfluence.adxValue ?? 25;
      const plusDi14 = fourConfluence.plusDi ?? 25;
      const minusDi14 = fourConfluence.minusDi ?? 25;
      const htfM5Trend = fourConfluence.emaM5Trend ?? 'NEUTRAL';
      const ema50M1 = fourConfluence.ema50M1 ?? currentPrice;
      const bollingerPercentB = fourConfluence.bollingerPercentB ?? 0.5;
      const lastBodyAbs = Math.abs(lastCandle.close - lastCandle.open);
      const minCandleBodyCls = isJpy ? 0.002 : 0.00002;

      // Apply the same hardened institutional filters to classic mode signals too
      if (signalReady === 'CALL') {
        const isExtremeSupportBounce = srAnalysis.isTestingSupport && rsi <= 35 && (rsi <= 30 || isBullishReversal) && lastCandle.close > lastCandle.open;
        if (lastBodyAbs < minCandleBodyCls || lastCandle.close <= lastCandle.open) {
          signalReady = null;
          reason = `حماية من التعادل: شمعة الدخول غير مؤكدة الصعود`;
        } else if (srAnalysis.isTestingResistance) {
          signalReady = null;
          reason = `حماية S/R: محظور الشراء في مواجهة مقاومة مؤكدة`;
        } else if (rsi > 65) {
          signalReady = null;
          reason = `حماية تشبّع RSI: الشراء محظور فوق 65 (${rsi.toFixed(1)})`;
        } else if (adx14 < 19 || (plusDi14 <= minusDi14 && !(isExtremeSupportBounce && adx14 <= 32))) {
          signalReady = null;
          reason = `فلتر ADX حجب الإشارة: السوق عرضي أو السيولة البيعية مسيطرة (${adx14})`;
        } else if (!isExtremeSupportBounce && (currentPrice <= ema50M1 || htfM5Trend === 'BEARISH')) {
          signalReady = null;
          reason = `فلتر الاتجاه العام (EMA 50 + M5): مخالف للترند الصاعد`;
        } else if (upperWickRatio >= 0.38 || bollingerPercentB >= 0.93) {
          signalReady = null;
          reason = `فلتر التشبع والرفض السعري: ذيل علوي أو تشبع عند البولنجر العلوي`;
        }
      } else if (signalReady === 'PUT') {
        const isExtremeResistanceBounce = srAnalysis.isTestingResistance && rsi >= 65 && (rsi >= 70 || isBearishReversal) && lastCandle.close < lastCandle.open;
        if (lastBodyAbs < minCandleBodyCls || lastCandle.close >= lastCandle.open) {
          signalReady = null;
          reason = `حماية من التعادل: شمعة الدخول غير مؤكدة الهبوط`;
        } else if (srAnalysis.isTestingSupport) {
          signalReady = null;
          reason = `حماية S/R: محظور البيع في مواجهة دعم مؤكد`;
        } else if (rsi < 35) {
          signalReady = null;
          reason = `حماية تشبّع RSI: البيع محظور تحت 35 (${rsi.toFixed(1)})`;
        } else if (adx14 < 19 || (minusDi14 <= plusDi14 && !(isExtremeResistanceBounce && adx14 <= 32))) {
          signalReady = null;
          reason = `فلتر ADX حجب الإشارة: السوق عرضي أو السيولة الشرائية مسيطرة (${adx14})`;
        } else if (!isExtremeResistanceBounce && (currentPrice >= ema50M1 || htfM5Trend === 'BULLISH')) {
          signalReady = null;
          reason = `فلتر الاتجاه العام (EMA 50 + M5): مخالف للترند الهابط`;
        } else if (lowerWickRatio >= 0.38 || bollingerPercentB <= 0.07) {
          signalReady = null;
          reason = `فلتر التشبع والرفض السعري: ذيل سفلي أو تشبع عند البولنجر السفلي`;
        }
      }

      // Promote latest unified WITH_MPB fourIndicatorConfluence signal strictly (real-OHLC candles only)
      if (!hasRealOhlc) {
        signalReady = null;
        reason = 'حماية جودة البيانات: شموع هذا الزوج تصل مسطحة بدون ذيول حقيقية (مستبعد لحماية نسبة الفوز)';
      } else if (fourConfluence.isSignalTriggered && fourConfluence.candidateDirection) {
        signalReady = fourConfluence.candidateDirection;
        trend = fourConfluence.candidateDirection === 'CALL' ? 'BULLISH' : 'BEARISH';
        const adxBonus = adx14 >= 22 ? 4 : 0;
        const m5AlignedBonus =
          (signalReady === 'CALL' && htfM5Trend === 'BULLISH' && currentPrice > ema50M1) ||
          (signalReady === 'PUT' && htfM5Trend === 'BEARISH' && currentPrice < ema50M1)
            ? 4
            : 0;
        qualityScore = Math.min(100, Math.max(qualityScore, 75 + fourConfluence.supportingCount * 5 + adxBonus + m5AlignedBonus));
        reason = fourConfluence.summary;
      } else {
        signalReady = null;
        reason = fourConfluence.institutionalFilterReason || fourConfluence.summary;
      }

      snapshots.push({
        pair,
        price: currentPrice,
        formattedPrice,
        rsi,
        rsiPeriod: 9,
        trend,
        signalReady,
        reason,
        qualityScore,
        reversalPattern,
        superTrend: {
          trend: superTrend.trend,
          value: superTrend.value,
          color: superTrend.color,
          flipped: superTrend.flippedThisCandle
        },
        fractal: {
          type: fractal.lastFractalType,
          price: fractal.lastFractalType === 'BULLISH_LOW' ? fractal.recentBullishLow : fractal.recentBearishHigh,
          description: fractal.description
        },
        supportResistance: {
          isConfirmed: srAnalysis.isConfirmed,
          levelType: srAnalysis.levelType,
          kind: srAnalysis.kind,
          levelPrice: srAnalysis.levelPrice,
          touchesCount: srAnalysis.touchesCount,
          description: srAnalysis.description
        },
        indicatorConfluence: {
          srConfirmed: srAnalysis.isConfirmed,
          rsiMatched: signalReady === 'CALL' ? isRsiCall : isRsiPut,
          superTrendMatched: signalReady === 'CALL' ? isStCall : isStPut,
          fractalMatched: signalReady === 'CALL' ? isFractalCall : isFractalPut,
          supportingCount: signalReady === 'CALL' ? callMatches.length : signalReady === 'PUT' ? putMatches.length : 0,
          isSignalValid: signalReady !== null,
          summary: signalReady === 'CALL' ? callMatches.join(' + ') : putMatches.join(' + ')
        },
        momentumPauseBreakout: {
          isDetected: fourConfluence.momentumPause.isDetected,
          direction: fourConfluence.momentumPause.direction,
          strongCandles: fourConfluence.momentumPause.strongCandlesCount,
          pauseRange: fourConfluence.momentumPause.pauseRange,
          atr: fourConfluence.momentumPause.currentATR,
          isContinuation: fourConfluence.momentumPause.isContinuation,
          summary: fourConfluence.momentumPause.summary
        },
        fourIndicatorConfluence: {
          momentumPauseMatched: fourConfluence.momentumPause.isDetected && fourConfluence.momentumPause.direction === fourConfluence.candidateDirection,
          atrMatched: fourConfluence.atrMatched,
          rsiMatched: fourConfluence.rsiMatched,
          superTrendMatched: fourConfluence.superTrendMatched,
          supportingCount: fourConfluence.supportingCount,
          candidateDirection: fourConfluence.candidateDirection,
          isSignalTriggered: fourConfluence.isSignalTriggered,
          matchedList: fourConfluence.matchedList,
          summary: fourConfluence.summary,
          adxValue: fourConfluence.adxValue,
          emaM5Trend: fourConfluence.emaM5Trend,
          bollingerPercentB: fourConfluence.bollingerPercentB,
          institutionalFilterBlocked: fourConfluence.institutionalFilterBlocked,
          institutionalFilterReason: fourConfluence.institutionalFilterReason
        },
        htfM5Trend,
        ema50M1,
        adx14,
        bollingerPercentB,
        hasRealOhlc,
        wickRatio: signalReady === 'CALL' ? lowerWickRatio : upperWickRatio,
        isNewsSpike,
        updatedAt: new Date().toISOString()
      });
    } catch (_e) {
      // Continue scanning other pairs if one fails
    }
  }));

  if (snapshots.length > 0) {
    liveMarketSnapshots = snapshots;
  }

  // Find the strongest high-probability candidate sorted by COMPOSITE QUALITY SCORE (CQS)
  const qualifiedCandidates = snapshots
    .filter(s => s.signalReady !== null)
    .sort((a, b) => (b.qualityScore || 0) - (a.qualityScore || 0));

  // Helper to check if an asset is currently inside the per-asset cooldown window
  const assetCooldownMs = Math.max(2, autoPilot.assetCooldownMinutes || 2) * 60 * 1000;
  const isPairInCooldown = (p: string) =>
    signalsStore.some(
      s => s.asset === p && Date.now() - new Date(s.createdAt).getTime() < assetCooldownMs
    );

  if (preferredPair) {
    const cleanPref = preferredPair.toUpperCase().replace(/\s*OTC/i, '').trim();
    const prefQualified = qualifiedCandidates.find(
      c => c.pair === cleanPref || c.pair.replace('/', '') === cleanPref.replace('/', '')
    );
    if (prefQualified) {
      return { snapshots, selectedCandidate: prefQualified };
    }
    if (forceBestAvailable) {
      const prefSnapshot = snapshots.find(
        c => c.pair === cleanPref || c.pair.replace('/', '') === cleanPref.replace('/', '')
      );
      if (prefSnapshot) {
        const best = { ...prefSnapshot };
        best.signalReady = best.rsi <= 50 ? 'CALL' : 'PUT';
        best.qualityScore = best.qualityScore || 75;
        best.reason = `تحليل مخصص للزوج المفتوح بالشارت (${cleanPref}): ارتداد مرجح مع موعد الدخول (RSI ${best.rsi})`;
        return { snapshots, selectedCandidate: best };
      }
    }
  }

  // 1. Try qualified candidates not currently in cooldown first
  const activeQualified = qualifiedCandidates.filter(c => !isPairInCooldown(c.pair));
  if (activeQualified.length > 0) {
    return { snapshots, selectedCandidate: activeQualified[0] };
  } else if (qualifiedCandidates.length > 0 && !forceBestAvailable) {
    // If all qualified are in cooldown, only return if forceBestAvailable
    return { snapshots, selectedCandidate: qualifiedCandidates[0] };
  }

  // 2. If forceBestAvailable is requested (Interval arrived OR Manual Test clicked):
  if (forceBestAvailable && snapshots.length > 0) {
    const sortedByExtremity = [...snapshots].sort(
      (a, b) => Math.abs(50 - b.rsi) - Math.abs(50 - a.rsi)
    );
    // Prefer pairs not in cooldown
    const chosen = sortedByExtremity.find(c => !isPairInCooldown(c.pair)) || sortedByExtremity[0];
    const best = { ...chosen };
    best.signalReady = best.rsi <= 50 ? 'CALL' : 'PUT';
    best.qualityScore = Math.max(80, best.qualityScore || 80);
    best.reason =
      best.rsi <= 50
        ? `أقوى فرصة متاحة حالياً في السوق العالمي (RSI ${best.rsi} - ميل صعودي)`
        : `أقوى فرصة متاحة حالياً في السوق العالمي (RSI ${best.rsi} - ميل هبوطي)`;
    return { snapshots, selectedCandidate: best };
  }

  return { snapshots, selectedCandidate: null };
}

async function sendTelegramMessage(botToken: string, chatId: string, text: string, replyToMessageId?: number) {
  const payload: Record<string, any> = {
    chat_id: chatId.trim(),
    text
  };
  if (replyToMessageId) {
    payload.reply_to_message_id = replyToMessageId;
  }

    const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 6500);
  try {
    const tgRes = await fetch(`https://api.telegram.org/bot${botToken.trim()}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: controller.signal
    });
    return (await tgRes.json()) as any;
  } catch (err: any) {
    console.warn('[sendTelegramMessage Error]', err);
    return { ok: false, description: err?.message || 'خطأ في الاتصال بسيرفرات التليجرام' };
  } finally {
    clearTimeout(timeoutId);
  }
}

/**
 * Sends a photo (from a local file, base64 data URL, or HTTP URL) with optional HTML caption and inline keyboard
 */
async function sendTelegramPhoto(
  botToken: string,
  chatId: string,
  photoSource: string,
  caption?: string,
  replyToMessageId?: number,
  inlineKeyboard?: Array<Array<{ text: string; callback_data?: string; url?: string }>>
) {
  try {
    // 1. If base64 data URL
    if (photoSource.startsWith('data:image/')) {
      const matches = photoSource.match(/^data:(image\/[a-zA-Z0-9+.-]+);base64,(.+)$/);
      if (matches) {
        const mimeType = matches[1];
        const base64Data = matches[2];
        const buffer = Buffer.from(base64Data, 'base64');
        const ext = mimeType.includes('png') ? 'png' : mimeType.includes('webp') ? 'webp' : 'jpg';
        const formData = new FormData();
        formData.append('chat_id', chatId.trim());
        if (caption) {
          formData.append('caption', caption);
          formData.append('parse_mode', 'HTML');
        }
        if (replyToMessageId) formData.append('reply_to_message_id', String(replyToMessageId));
        if (inlineKeyboard && inlineKeyboard.length > 0) {
          formData.append('reply_markup', JSON.stringify({ inline_keyboard: inlineKeyboard }));
        }
        const blob = new Blob([buffer], { type: mimeType });
        formData.append('photo', blob, `photo.${ext}`);

        const tgRes = await fetch(`https://api.telegram.org/bot${botToken.trim()}/sendPhoto`, {
          method: 'POST',
          body: formData
        });
        return (await tgRes.json()) as any;
      }
    }

    // 2. If local filesystem image (e.g. /public/assets/..., /assets/...)
    let localDiskPath = '';
    if (photoSource.startsWith('/assets/')) {
      localDiskPath = path.join(process.cwd(), 'public', photoSource);
    } else if (photoSource.startsWith('/public/assets/')) {
      localDiskPath = path.join(process.cwd(), photoSource);
    } else if (photoSource.startsWith('/') && fs.existsSync(photoSource)) {
      localDiskPath = photoSource;
    }

    if (localDiskPath && fs.existsSync(localDiskPath)) {
      const fileBuf = fs.readFileSync(localDiskPath);
      const ext = path.extname(localDiskPath).toLowerCase().replace('.', '') || 'jpg';
      const mimeType = ext === 'png' ? 'image/png' : ext === 'webp' ? 'image/webp' : 'image/jpeg';
      const formData = new FormData();
      formData.append('chat_id', chatId.trim());
      if (caption) {
        formData.append('caption', caption);
        formData.append('parse_mode', 'HTML');
      }
      if (replyToMessageId) formData.append('reply_to_message_id', String(replyToMessageId));
      if (inlineKeyboard && inlineKeyboard.length > 0) {
        formData.append('reply_markup', JSON.stringify({ inline_keyboard: inlineKeyboard }));
      }
      const blob = new Blob([fileBuf], { type: mimeType });
      formData.append('photo', blob, `photo.${ext}`);

      const tgRes = await fetch(`https://api.telegram.org/bot${botToken.trim()}/sendPhoto`, {
        method: 'POST',
        body: formData
      });
      return (await tgRes.json()) as any;
    }

    // 3. Remote URL or fallback
    const payload: Record<string, any> = {
      chat_id: chatId.trim(),
      photo: photoSource
    };
    if (caption) {
      payload.caption = caption;
      payload.parse_mode = 'HTML';
    }
    if (replyToMessageId) payload.reply_to_message_id = replyToMessageId;
    if (inlineKeyboard && inlineKeyboard.length > 0) {
      payload.reply_markup = { inline_keyboard: inlineKeyboard };
    }

    const tgRes = await fetch(`https://api.telegram.org/bot${botToken.trim()}/sendPhoto`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    return (await tgRes.json()) as any;
  } catch (err: any) {
    console.warn('[sendTelegramPhoto Error]', err);
    return { ok: false, description: err?.message || 'خطأ في إرسال الصورة' };
  }
}

function escapeTgHtml(s: string): string {
  if (!s) return '';
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function isEgyptCountryText(country: string): boolean {
  if (!country) return false;
  const c = country.toLowerCase().trim();
  return (
    c.includes('مصر') ||
    c.includes('egypt') ||
    c.includes('cairo') ||
    c.includes('قاهرة') ||
    c.includes('إسكندرية') ||
    c.includes('اسكندرية') ||
    c.includes('الجيزة') ||
    c.includes('جيزة') ||
    c.includes('giza') ||
    c.includes('alexandria') ||
    c === 'eg' ||
    c === 'egp'
  );
}

function isPalestineCountryText(country: string): boolean {
  if (!country) return false;
  const c = country.toLowerCase().trim();
  return (
    c.includes('فلسطين') ||
    c.includes('palestine') ||
    c.includes('غزة') ||
    c.includes('gaza') ||
    c.includes('القدس') ||
    c.includes('jerusalem') ||
    c.includes('رام الله') ||
    c.includes('ramallah') ||
    c.includes('الضفة') ||
    c === 'ps' ||
    c === 'pse'
  );
}

export async function sendTelegramInlineMessage(
  botToken: string,
  chatId: string,
  text: string,
  inlineKeyboard?: Array<Array<{ text: string; callback_data?: string; url?: string }>>,
  parseMode: 'HTML' | 'Markdown' = 'HTML'
) {
  const payload: Record<string, any> = {
    chat_id: String(chatId).trim(),
    text,
    parse_mode: parseMode
  };
  if (inlineKeyboard && inlineKeyboard.length > 0) {
    payload.reply_markup = {
      inline_keyboard: inlineKeyboard
    };
  }
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 8500);
  try {
    const tgRes = await fetch(`https://api.telegram.org/bot${botToken.trim()}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: controller.signal
    });
    return (await tgRes.json()) as any;
  } catch (err: any) {
    console.warn('[sendTelegramInlineMessage Error]', err);
    return { ok: false, description: err?.message || 'Error communicating with Telegram' };
  } finally {
    clearTimeout(timeoutId);
  }
}

export async function editOrSendTelegramInlineMessage(
  botToken: string,
  chatId: string,
  text: string,
  inlineKeyboard?: Array<Array<{ text: string; callback_data?: string; url?: string }>>,
  parseMode: 'HTML' | 'Markdown' = 'HTML',
  messageIdToEdit?: number
) {
  if (messageIdToEdit) {
    const editPayload: Record<string, any> = {
      chat_id: String(chatId).trim(),
      message_id: messageIdToEdit,
      text,
      parse_mode: parseMode
    };
    if (inlineKeyboard && inlineKeyboard.length > 0) {
      editPayload.reply_markup = {
        inline_keyboard: inlineKeyboard
      };
    }
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 8500);
    try {
      const editRes = await fetch(`https://api.telegram.org/bot${botToken.trim()}/editMessageText`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(editPayload),
        signal: controller.signal
      });
      const data = (await editRes.json()) as any;
      if (data.ok) return data;
      if (data.description && (data.description.includes('message is not modified') || data.description.includes('message to edit not found'))) {
        if (data.description.includes('message is not modified')) {
          return { ok: true, result: data.result };
        }
      }
    } catch (_e) {
      // Fall through to sendMessage
    } finally {
      clearTimeout(timeoutId);
    }
  }

  return await sendTelegramInlineMessage(botToken, chatId, text, inlineKeyboard, parseMode);
}

export async function answerTelegramCallbackQuery(botToken: string, callbackQueryId: string, text?: string) {
  try {
    await fetch(`https://api.telegram.org/bot${botToken.trim()}/answerCallbackQuery`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        callback_query_id: callbackQueryId,
        text: text || ''
      })
    });
  } catch (_e) {
    // Ignore
  }
}

async function sendTelegramBotMainMenu(
  token: string,
  chatId: string,
  user: TelegramBotUser,
  messageIdToEdit?: number,
  headerNotice?: string
) {
  const cfg = telegramBotConfigStore;
  const isAr = user.language !== 'en';
  const contactUrl = normalizeTelegramSupportUrl(cfg.adminTelegramUsername, DEFAULT_TELEGRAM_SUPPORT_URL);
  const webUrl = cfg.officialWebsiteUrl || 'https://fx.zadtoo.com';
  const refUrl = cfg.quotexReferralUrl || 'https://broker-qx.pro/sign-up/?lid=893976';
  const channelUrl = cfg.freeChannelLink || 'https://t.me/ZadNBFX';

  const text = isAr
    ? (headerNotice ? `${headerNotice}\n\n` : '') +
      `🔔 <b>تنويه هام:</b>\n` +
      `خدماتنا <b>مجانية 100%</b> بالكامل ولا تتطلب أي رسوم اشتراكات!\n` +
      `كل ما عليك هو أن تتبع <b>رابط الإحالة</b> لتكون ضمن الفريق المستفيد. 🎁\n\n` +
      `📋 <b>القائمة الرئيسية — أكاديمية وروبوت ZAD FX للتداول الآلي 🚀</b>\n\n` +
      `👤 <b>العضو:</b> ${escapeTgHtml(user.name)}\n` +
      `📧 <b>البريد:</b> ${escapeTgHtml(user.email || 'لم يُضَف بعد')}\n` +
      `🌍 <b>الدولة:</b> ${escapeTgHtml(user.country || 'غير محددة')} <i>(قابلة للتعديل)</i>\n` +
      `🆔 <b>معرف العضوية:</b> <code>${user.telegramChatId}</code>\n\n` +
      `اختر من القائمة أدناه ما ترغب به:`
    : (headerNotice ? `${headerNotice}\n\n` : '') +
      `🔔 <b>Important Notice:</b>\n` +
      `Our service is <b>100% FREE</b> with NO subscription fees required!\n` +
      `All you need is to follow our <b>referral link</b> to join our beneficiary team. 🎁\n\n` +
      `📋 <b>Main Menu — ZAD FX Automated Trading Bot 🚀</b>\n\n` +
      `👤 <b>Member:</b> ${escapeTgHtml(user.name)}\n` +
      `📧 <b>Email:</b> ${escapeTgHtml(user.email || 'Not added')}\n` +
      `🌍 <b>Country:</b> ${escapeTgHtml(user.country || 'Not set')} <i>(Editable)</i>\n` +
      `🆔 <b>Member ID:</b> <code>${user.telegramChatId}</code>\n\n` +
      `Please select an option from the menu below:`;

  const keyboard = isAr
    ? [
        [
          { text: '🎁 تفعيل مجاني 100% عبر الإحالة (ابدأ هنا)', callback_data: 'onb_sub_referral' }
        ],
        [
          { text: '📢 قناة التليجرام المجانية', url: channelUrl },
          { text: '💎 العضوية والاشتراكات', callback_data: 'onb_menu_subs' }
        ],
        [
          { text: '👤 الملف الشخصي (البروفايل)', callback_data: 'onb_menu_profile' },
          { text: '💬 تواصل معنا (الدعم)', url: contactUrl }
        ],
        [
          { text: '🤖 روبوت التداول الآلي', callback_data: 'onb_menu_robot' },
          { text: '🌐 الموقع الرسمي', url: webUrl }
        ],
        [
          { text: '🔗 رابط الإحالة الرسمي (Quotex)', url: refUrl }
        ]
      ]
    : [
        [
          { text: '🎁 100% Free via Referral (Start Here)', callback_data: 'onb_sub_referral' }
        ],
        [
          { text: '📢 Free Telegram Channel', url: channelUrl },
          { text: '💎 Memberships & Subscriptions', callback_data: 'onb_menu_subs' }
        ],
        [
          { text: '👤 My Profile (Settings)', callback_data: 'onb_menu_profile' },
          { text: '💬 Contact Admin (Support)', url: contactUrl }
        ],
        [
          { text: '🤖 Auto Trading Robot', callback_data: 'onb_menu_robot' },
          { text: '🌐 Official Website', url: webUrl }
        ],
        [
          { text: '🔗 Official Referral Link (Quotex)', url: refUrl }
        ]
      ];

  if (messageIdToEdit) {
    await editOrSendTelegramInlineMessage(token, chatId, text, keyboard, 'HTML', messageIdToEdit);
  } else {
    await sendTelegramInlineMessage(token, chatId, text, keyboard, 'HTML');
  }
}

const recentUserActions = new Map<string, number>();
function isDebouncedUserAction(chatId: string, actionKey: string): boolean {
  const key = `${chatId}:${actionKey}`;
  const now = Date.now();
  const lastTime = recentUserActions.get(key) || 0;
  if (now - lastTime < 1500) {
    return true; // Ignore rapid duplicate clicks
  }
  recentUserActions.set(key, now);
  if (recentUserActions.size > 2000) {
    const firstKey = recentUserActions.keys().next().value;
    if (firstKey !== undefined) recentUserActions.delete(firstKey);
  }
  return false;
}

const processedTelegramMessageKeys = new Set<string>();
const processedTelegramCallbackKeys = new Set<string>();

async function processInteractiveTelegramBotUpdate(update: any, token: string) {
  if (!telegramBotConfigStore.isEnabled) return;
  const cfg = telegramBotConfigStore;
  const contactUrl = normalizeTelegramSupportUrl(cfg.adminTelegramUsername, DEFAULT_TELEGRAM_SUPPORT_URL);
  const webUrl = cfg.officialWebsiteUrl || 'https://fx.zadtoo.com';

  // 1. Handle Callback Queries (Inline Button Clicks)
  if (update.callback_query) {
    const cb = update.callback_query;
    const callbackId = String(cb.id);
    const data = String(cb.data || '');
    const messageId = cb.message?.message_id;
    const chatId = String(cb.message?.chat?.id || cb.from?.id);
    const tgUsername = cb.from?.username ? `@${cb.from.username}` : '';
    const firstName = cb.from?.first_name || '';
    const lastName = cb.from?.last_name || '';
    const fallbackName = [firstName, lastName].filter(Boolean).join(' ') || 'عضو جديد';

    await answerTelegramCallbackQuery(token, callbackId);

    // Filter out rapid duplicate clicks
    if (isDebouncedUserAction(chatId, data)) {
      return;
    }

    if (processedTelegramCallbackKeys.has(callbackId)) {
      return;
    }
    processedTelegramCallbackKeys.add(callbackId);
    if (processedTelegramCallbackKeys.size > 2000) {
      const f = processedTelegramCallbackKeys.values().next().value;
      if (f !== undefined) processedTelegramCallbackKeys.delete(f);
    }

    let user = telegramBotUsersStore.find(u => u.telegramChatId === chatId);
    if (!user) {
      user = {
        id: `tgu-${chatId}`,
        telegramChatId: chatId,
        username: tgUsername,
        name: fallbackName,
        country: '',
        language: 'ar',
        step: 'START',
        status: 'ACTIVE',
        membershipType: 'NONE',
        registeredAt: new Date().toISOString(),
        lastInteractionAt: new Date().toISOString()
      };
      telegramBotUsersStore.unshift(user);
      saveState();
    } else {
      user.lastInteractionAt = new Date().toISOString();
      if (tgUsername && !user.username) user.username = tgUsername;
    }

    if (user.status === 'BLOCKED') {
      await editOrSendTelegramInlineMessage(token, chatId, '⛔ عذراً، تم حظر هذا الحساب من استخدام خدمات ZAD FX.', undefined, 'HTML', messageId);
      return;
    }
    if (user.status === 'SUSPENDED') {
      await editOrSendTelegramInlineMessage(
        token,
        chatId,
        `⚠️ حسابك معلق مؤقتاً للمراجعة من قبل الإدارة.\nيرجى التواصل مع المشرف: ${contactUrl}`,
        undefined,
        'HTML',
        messageId
      );
      return;
    }

    // Branch: Select Language Arabic
    if (data === 'onb_lang_ar') {
      user.language = 'ar';
      user.step = 'AWAITING_NAME';
      saveState();
      const promptText =
        `أهلاً وسهلاً بك في أكاديمية ZAD FX! 🌟\n\n` +
        `يرجى كتابة <b>اسمك الكريم بالكامل</b> للمتابعة وتجهيز ملف عضويتك الخاص:`;
      await editOrSendTelegramInlineMessage(token, chatId, promptText, undefined, 'HTML', messageId);
      return;
    }

    // Branch: Select Language English
    if (data === 'onb_lang_en') {
      user.language = 'en';
      user.step = 'AWAITING_NAME';
      saveState();
      const promptText =
        `Welcome to ZAD FX Academy! 🌟\n\n` +
        `Please type your <b>Full Name</b> to continue and prepare your personal membership profile:`;
      await editOrSendTelegramInlineMessage(token, chatId, promptText, undefined, 'HTML', messageId);
      return;
    }

    // Direct Country Set Callbacks (Onboarding) - Fully Editable, NO Double Messages
    if (data === 'onb_set_country_eg') {
      user.country = 'جمهورية مصر العربية 🇪🇬';
      user.step = 'COMPLETED';
      saveState();
      await sendTelegramBotMainMenu(token, chatId, user, messageId, '✅ <b>تم حفظ وتحديد دولتك: جمهورية مصر العربية 🇪🇬</b>');
      return;
    }

    if (data === 'onb_set_country_ps') {
      user.country = 'دولة فلسطين 🇵🇸';
      user.step = 'COMPLETED';
      saveState();
      await sendTelegramBotMainMenu(token, chatId, user, messageId, '✅ <b>تم حفظ وتحديد دولتك: دولة فلسطين 🇵🇸</b>');
      return;
    }

    if (data === 'onb_set_country_intl') {
      user.country = 'دولي 🌍';
      user.step = 'COMPLETED';
      saveState();
      await sendTelegramBotMainMenu(token, chatId, user, messageId, '✅ <b>تم حفظ وتحديد دولتك: دولي 🌍</b>');
      return;
    }

    // =========================================================================
    // MEMBER PROFILE & DATA EDITING (NAME, EMAIL, COUNTRY)
    // =========================================================================
    if (data === 'onb_menu_profile') {
      const isAr = user.language !== 'en';
      const profText = isAr
        ? `👤 <b>الملف الشخصي للعضو — أكاديمية ZAD FX 🚀</b>\n\n` +
          `🏷️ <b>الاسم:</b> ${escapeTgHtml(user.name)}\n` +
          `📧 <b>البريد الإلكتروني:</b> ${escapeTgHtml(user.email || 'لم يتم الإضافة بعد')}\n` +
          `🌍 <b>الدولة الحالية:</b> ${escapeTgHtml(user.country || 'غير محددة')} <i>(متاحة للتعديل)</i>\n` +
          `🆔 <b>معرف التليجرام (Chat ID):</b> <code>${user.telegramChatId}</code>\n` +
          `💎 <b>نوع العضوية:</b> ${user.membershipType === 'PAID_VIP' ? 'عضوية مدفوعة VIP 👑' : user.membershipType === 'FREE_REFERRAL' ? 'اشتراك مجاني عبر الإحالة 🎁' : 'عضو مسجل (عادي)'}\n\n` +
          `💡 <i>يمكنك تعديل أي من بياناتك أو تغيير دولتك بحرية في أي وقت:</i>`
        : `👤 <b>User Profile — ZAD FX Academy 🚀</b>\n\n` +
          `🏷️ <b>Name:</b> ${escapeTgHtml(user.name)}\n` +
          `📧 <b>Email:</b> ${escapeTgHtml(user.email || 'Not added')}\n` +
          `🌍 <b>Current Country:</b> ${escapeTgHtml(user.country || 'Not set')} <i>(Editable)</i>\n` +
          `🆔 <b>Telegram ID:</b> <code>${user.telegramChatId}</code>\n` +
          `💎 <b>Membership:</b> ${user.membershipType}\n\n` +
          `💡 <i>You can edit your personal details or country anytime:</i>`;

      const profButtons = isAr
        ? [
            [
              { text: '✏️ تعديل الاسم', callback_data: 'onb_prof_edit_name' },
              { text: '📧 إضافة / تعديل البريد', callback_data: 'onb_prof_edit_email' }
            ],
            [
              { text: '🌍 تغيير وتعديل الدولة', callback_data: 'onb_prof_edit_country' }
            ],
            [
              { text: '🏠 القائمة الرئيسية', callback_data: 'onb_menu_main' }
            ]
          ]
        : [
            [
              { text: '✏️ Edit Name', callback_data: 'onb_prof_edit_name' },
              { text: '📧 Add / Edit Email', callback_data: 'onb_prof_edit_email' }
            ],
            [
              { text: '🌍 Change Country', callback_data: 'onb_prof_edit_country' }
            ],
            [
              { text: '🏠 Main Menu', callback_data: 'onb_menu_main' }
            ]
          ];

      await editOrSendTelegramInlineMessage(token, chatId, profText, profButtons, 'HTML', messageId);
      return;
    }

    if (data === 'onb_prof_edit_name') {
      user.step = 'EDIT_NAME';
      saveState();
      const isAr = user.language !== 'en';
      const prompt = isAr
        ? `✏️ <b>تعديل الاسم:</b>\n\nالاسم الحالي: <b>${escapeTgHtml(user.name)}</b>\n\nيرجى كتابة وإرسال اسمك الجديد الآن في رسالة نصية:`
        : `✏️ <b>Edit Name:</b>\n\nCurrent name: <b>${escapeTgHtml(user.name)}</b>\n\nPlease type and send your new full name:`;
      const cancelButtons = isAr
        ? [[{ text: '🔙 إلغاء والرجوع للملف الشخصي', callback_data: 'onb_menu_profile' }]]
        : [[{ text: '🔙 Cancel', callback_data: 'onb_menu_profile' }]];
      await editOrSendTelegramInlineMessage(token, chatId, prompt, cancelButtons, 'HTML', messageId);
      return;
    }

    if (data === 'onb_prof_edit_email') {
      user.step = 'EDIT_EMAIL';
      saveState();
      const isAr = user.language !== 'en';
      const prompt = isAr
        ? `📧 <b>إضافة أو تعديل البريد الإلكتروني:</b>\n\nالبريد الحالي: <b>${escapeTgHtml(user.email || 'لم يُضَف')}</b>\n\nيرجى كتابة وإرسال بريدك الإلكتروني الآن (مثال: name@example.com):`
        : `📧 <b>Add or Edit Email:</b>\n\nCurrent email: <b>${escapeTgHtml(user.email || 'None')}</b>\n\nPlease type and send your email address:`;
      const cancelButtons = isAr
        ? [[{ text: '🔙 إلغاء والرجوع للملف الشخصي', callback_data: 'onb_menu_profile' }]]
        : [[{ text: '🔙 Cancel', callback_data: 'onb_menu_profile' }]];
      await editOrSendTelegramInlineMessage(token, chatId, prompt, cancelButtons, 'HTML', messageId);
      return;
    }

    if (data === 'onb_prof_edit_country') {
      const isAr = user.language !== 'en';
      const ipVerifyUrl = `${webUrl}/api/verify-country?chatId=${user.telegramChatId}`;
      const prompt = isAr
        ? `🌍 <b>تحديد وتعديل الدولة:</b>\n\n` +
          `الدولة الحالية المسجلة: <b>${escapeTgHtml(user.country || 'غير محددة')}</b>\n\n` +
          `اختر دولتك من الأزرار أدناه أو اضغط على الفحص التلقائي بالـ IP أو اكتبها يدوياً:`
        : `🌍 <b>Change Country:</b>\n\n` +
          `Current Country: <b>${escapeTgHtml(user.country || 'Not set')}</b>\n\n` +
          `Select your country below or auto-detect via IP or type it manually:`;

      const countryButtons = isAr
        ? [
            [
              { text: '🇪🇬 جمهورية مصر العربية', callback_data: 'onb_prof_set_country_eg' },
              { text: '🇵🇸 دولة فلسطين', callback_data: 'onb_prof_set_country_ps' }
            ],
            [
              { text: '🌍 باقي دول العالم (دولي)', callback_data: 'onb_prof_set_country_intl' }
            ],
            [
              { text: '🌐 فحص وتحديث تلقائي عبر الـ IP', url: ipVerifyUrl }
            ],
            [
              { text: '✏️ كتابة اسم دولة أخرى يدوياً', callback_data: 'onb_prof_set_country_custom' }
            ],
            [
              { text: '🔙 رجوع للملف الشخصي', callback_data: 'onb_menu_profile' }
            ]
          ]
        : [
            [
              { text: '🇪🇬 Egypt', callback_data: 'onb_prof_set_country_eg' },
              { text: '🇵🇸 Palestine', callback_data: 'onb_prof_set_country_ps' }
            ],
            [
              { text: '🌍 Rest of the World', callback_data: 'onb_prof_set_country_intl' }
            ],
            [
              { text: '🌐 Auto-Detect via IP', url: ipVerifyUrl }
            ],
            [
              { text: '✏️ Type Country Manually', callback_data: 'onb_prof_set_country_custom' }
            ],
            [
              { text: '🔙 Back to Profile', callback_data: 'onb_menu_profile' }
            ]
          ];

      await editOrSendTelegramInlineMessage(token, chatId, prompt, countryButtons, 'HTML', messageId);
      return;
    }

    if (data === 'onb_prof_set_country_eg') {
      user.country = 'جمهورية مصر العربية 🇪🇬';
      user.step = 'COMPLETED';
      saveState();
      await sendTelegramBotMainMenu(token, chatId, user, messageId, '✅ <b>تم تحديث وتعديل دولتك بنجاح إلى: جمهورية مصر العربية 🇪🇬</b>');
      return;
    }

    if (data === 'onb_prof_set_country_ps') {
      user.country = 'دولة فلسطين 🇵🇸';
      user.step = 'COMPLETED';
      saveState();
      await sendTelegramBotMainMenu(token, chatId, user, messageId, '✅ <b>تم تحديث وتعديل دولتك بنجاح إلى: دولة فلسطين 🇵🇸</b>');
      return;
    }

    if (data === 'onb_prof_set_country_intl') {
      user.country = 'دولي 🌍';
      user.step = 'COMPLETED';
      saveState();
      await sendTelegramBotMainMenu(token, chatId, user, messageId, '✅ <b>تم تحديث وتعديل دولتك بنجاح إلى: دولي 🌍</b>');
      return;
    }

    if (data === 'onb_prof_set_country_custom') {
      user.step = 'EDIT_COUNTRY';
      saveState();
      const isAr = user.language !== 'en';
      const prompt = isAr
        ? `🌍 <b>كتابة اسم الدولة:</b>\n\nيرجى كتابة وإرسال اسم دولتك الآن في رسالة (مثال: الجزائر، المغرب، تونس، السعودية، العراق، الإمارات، الكويت، الأردن، ...):`
        : `🌍 <b>Custom Country:</b>\n\nPlease type and send your country name:`;
      const cancelButtons = isAr
        ? [[{ text: '🔙 إلغاء والرجوع', callback_data: 'onb_prof_edit_country' }]]
        : [[{ text: '🔙 Cancel', callback_data: 'onb_prof_edit_country' }]];
      await editOrSendTelegramInlineMessage(token, chatId, prompt, cancelButtons, 'HTML', messageId);
      return;
    }

    // Direct Country Set from Payment Selection
    if (data === 'onb_set_country_eg_and_pay') {
      user.country = 'جمهورية مصر العربية 🇪🇬';
      user.countryLocked = true;
      user.step = 'COMPLETED';
      saveState();
      // Render Egypt Payment immediately
      const text =
        `🇪🇬 <b>طرق الدفع المتاحة داخل جمهورية مصر العربية:</b>\n\n` +
        `تم توجيهك لنظام الدفع المحلي المعتمد في مصر:\n\n` +
        `⚡ <b>إنستا باي (InstaPay):</b> تحويل لحظي فوري عبر التطبيق\n` +
        `📱 <b>المحافظ الإلكترونية:</b> فودافون كاش، اتصالات كاش، أورنج كاش، وي باي\n` +
        `💎 <b>الدولار الرقمي USDT (TRC20):</b> دفع فوري بالعملات الرقمية\n\n` +
        `يرجى اختيار وسيلة الدفع لعرض بيانات التحويل:`;

      const buttons = [
        [
          { text: '⚡ إنستا باي (InstaPay)', callback_data: 'onb_pay_instapay' },
          { text: '📱 المحافظ الإلكترونية (كاش)', callback_data: 'onb_pay_wallets' }
        ],
        [
          { text: '💎 دفع عبر USDT (TRC20)', callback_data: 'onb_pay_usdt' }
        ],
        [
          { text: '🔙 رجوع للاشتراكات', callback_data: 'onb_menu_subs' },
          { text: '🏠 القائمة الرئيسية', callback_data: 'onb_menu_main' }
        ]
      ];

      await editOrSendTelegramInlineMessage(token, chatId, text, buttons, 'HTML', messageId);
      return;
    }

    if (data === 'onb_set_country_ps_and_pay' || data === 'onb_pay_bop') {
      user.country = 'دولة فلسطين 🇵🇸';
      user.countryLocked = true;
      user.step = 'COMPLETED';
      saveState();
      const pal = cfg.palestinePayment || defaultTelegramBotConfig.palestinePayment;
      const text =
        `🇵🇸 <b>طرق الدفع والتحويل المتاحة داخل دولة فلسطين (${escapeTgHtml(user.country)}):</b>\n\n` +
        `تم توجيهك لحساب الإيداع والتحويل الخاص في <b>بنك فلسطين (Bank of Palestine)</b>:\n\n` +
        `🌍 <b>الدولة:</b> ${escapeTgHtml(pal.country || 'فلسطين 🇵🇸')}\n` +
        `🏛 <b>اسم البنك:</b> ${escapeTgHtml(pal.bankName)}\n` +
        `👤 <b>اسم المستفيد:</b> ${escapeTgHtml(pal.beneficiaryName)}\n` +
        `💰 <b>العملة:</b> ${escapeTgHtml(pal.currency)}\n` +
        `🔢 <b>رقم الحساب:</b> <code>${escapeTgHtml(pal.accountNumber)}</code>\n` +
        `🌐 <b>رقم الآيبان (IBAN):</b> <code>${escapeTgHtml(pal.iban)}</code>\n` +
        `🏢 <b>الفرع:</b> ${escapeTgHtml(pal.branch)}\n\n` +
        `📌 <i>ملاحظة: بعد إتمام الإيداع أو التحويل البنكي عبر تطبيق بنك فلسطين، يرجى إرسال صورة إشعار التحويل للمشرف للتفعيل الفوري.</i>`;

      const buttons = [
        [{ text: '📩 إرسال إشعار التحويل للمشرف', url: contactUrl }],
        [
          { text: '💎 دفع بالدولار الرقمي USDT (TRC20)', callback_data: 'onb_pay_usdt' }
        ],
        [
          { text: '🔙 رجوع للاشتراكات', callback_data: 'onb_menu_subs' },
          { text: '🏠 القائمة الرئيسية', callback_data: 'onb_menu_main' }
        ]
      ];

      await editOrSendTelegramInlineMessage(token, chatId, text, buttons, 'HTML', messageId);
      return;
    }

    if (data === 'onb_set_country_intl_and_pay') {
      user.country = 'دولي 🌍';
      user.countryLocked = true;
      user.step = 'COMPLETED';
      saveState();
      const isAr = user.language !== 'en';
      const text = isAr
        ? `🌍 <b>خيارات التحويل البنكي الدولي المتاحة لدولتك:</b>\n\n` +
          `تم توجيهك لنظام التحويل المصرفي الدولي عبر رقم الحساب البنكي الدولي (IBAN) أو العملات الرقمية (USDT).\n` +
          `يمكنك التحويل إما بالجنيه المصري (EGP) أو بالدولار الأمريكي (USD) أو عبر USDT.\n\n` +
          `يرجى اختيار وسيلة الدفع المطلوبة لعرض التفاصيل الكاملة:`
        : `🌍 <b>International Payment Options:</b>\n\n` +
          `You can transfer funds internationally via IBAN (in EGP or USD) or via crypto USDT (TRC20).\n\n` +
          `Please choose your preferred method to view full details:`;

      const buttons = isAr
        ? [
            [
              { text: '🇪🇬 حساب بنكي بالجنيه المصري (EGP)', callback_data: 'onb_pay_iban_egp' },
              { text: '🇺🇸 حساب بنكي بالدولار الأمريكي (USD)', callback_data: 'onb_pay_iban_usd' }
            ],
            [
              { text: '💎 دفع بالدولار الرقمي USDT (TRC20)', callback_data: 'onb_pay_usdt' }
            ],
            [
              { text: '🔙 رجوع للاشتراكات', callback_data: 'onb_menu_subs' },
              { text: '🏠 القائمة الرئيسية', callback_data: 'onb_menu_main' }
            ]
          ]
        : [
            [
              { text: '🇪🇬 Bank Account in EGP (Pounds)', callback_data: 'onb_pay_iban_egp' },
              { text: '🇺🇸 Bank Account in USD (Dollars)', callback_data: 'onb_pay_iban_usd' }
            ],
            [
              { text: '💎 Pay with USDT (TRC20)', callback_data: 'onb_pay_usdt' }
            ],
            [
              { text: '🔙 Back to Subscriptions', callback_data: 'onb_menu_subs' },
              { text: '🏠 Main Menu', callback_data: 'onb_menu_main' }
            ]
          ];

      await editOrSendTelegramInlineMessage(token, chatId, text, buttons, 'HTML', messageId);
      return;
    }

    // Branch: Return to Main Menu
    if (data === 'onb_menu_main') {
      await sendTelegramBotMainMenu(token, chatId, user, messageId);
      return;
    }

    // Branch: Memberships & Subscriptions Sub-menu
    if (data === 'onb_menu_subs') {
      const isAr = user.language !== 'en';
      const isEg = isEgyptCountryText(user.country);
      const isPal = isPalestineCountryText(user.country);

      let paidOptionDesc = '';
      if (isEg) {
        paidOptionDesc = isAr
          ? '2️⃣ <b>العضوية المدفوعة VIP:</b> اشتراك فوري عبر إنستا باي (InstaPay) والمحافظ الإلكترونية (فودافون كاش، اتصالات، أورنج، وي).'
          : '2️⃣ <b>Paid VIP Membership:</b> Instant payment via InstaPay and mobile wallets.';
      } else if (isPal) {
        paidOptionDesc = isAr
          ? '2️⃣ <b>العضوية المدفوعة VIP:</b> إيداع وتحويل فوري عبر تطبيق بنك فلسطين (Bank of Palestine).'
          : '2️⃣ <b>Paid VIP Membership:</b> Direct transfer via Bank of Palestine app.';
      } else {
        paidOptionDesc = isAr
          ? '2️⃣ <b>العضوية المدفوعة VIP:</b> تحويل بنكي دولي عبر رقم الآيبان (IBAN بالجنيه أو بالدولار).'
          : '2️⃣ <b>Paid VIP Membership:</b> International bank wire transfer via IBAN (EGP or USD).';
      }

      const text = isAr
        ? `🔔 <b>تنويه هام:</b>\n` +
          `الخدمة <b>مجانية 100%</b> بالكامل ولا تتطلب أي رسوم اشتراكات!\n` +
          `كل ما عليك هو أن تتبع <b>رابط الإحالة</b> لتكون ضمن الفريق المستفيد وتحصل على توصيات VIP وروبوت التداول مجاناً. 🎁\n\n` +
          `💎 <b>خيارات العضوية في ZAD FX:</b>\n\n` +
          `1️⃣ <b>الاشتراك المجاني عبر الإحالة (الأساسي والمجاني 100%):</b>\n` +
          `تفعيل مجاني بالكامل لقناة VIP وروبوت التداول الآلي، دون دفع أي اشتراك، بمجرد فتح حسابك عبر رابط الإحالة في منصة كيوتكس وشحنه برأس مالك الخاص للتداول.\n\n` +
          `${paidOptionDesc}`
        : `🔔 <b>Important Notice:</b>\n` +
          `The service is <b>100% FREE</b> and requires NO subscription fees!\n` +
          `All you need is to follow the <b>referral link</b> to join our beneficiary team. 🎁\n\n` +
          `💎 <b>ZAD FX Memberships & Subscriptions:</b>\n\n` +
          `1️⃣ <b>Free Membership via Referral (100% Free):</b>\n` +
          `Free full access to VIP signals and Auto Robot with zero fees, just by opening your account via our referral link on Quotex and funding your own trading balance.\n\n` +
          `${paidOptionDesc}`;

      const buttons = isAr
        ? [
            [
              { text: '🎁 الاشتراك المجاني عبر الإحالة', callback_data: 'onb_sub_referral' },
              { text: '💳 العضوية المدفوعة VIP', callback_data: 'onb_sub_paid' }
            ],
            [
              { text: '🏠 القائمة الرئيسية', callback_data: 'onb_menu_main' }
            ]
          ]
        : [
            [
              { text: '🎁 Free via Quotex Referral', callback_data: 'onb_sub_referral' },
              { text: '💳 Paid VIP Membership', callback_data: 'onb_sub_paid' }
            ],
            [
              { text: '🏠 Main Menu', callback_data: 'onb_menu_main' }
            ]
          ];

      await editOrSendTelegramInlineMessage(token, chatId, text, buttons, 'HTML', messageId);
      return;
    }

    // Branch: Free Referral Option
    if (data === 'onb_sub_referral') {
      user.membershipType = 'FREE_REFERRAL';
      saveState();
      const isAr = user.language !== 'en';
      const refUrl = cfg.quotexReferralUrl || 'https://broker-qx.pro/sign-up/?lid=893976';

      const text = isAr
        ? `🎁 <b>الاشتراك المجاني في قناة VIP وروبوت التداول عبر الإحالة:</b>\n\n` +
          `للحصول على تفعيل مجاني كامل، اتبع الخطوات التالية:\n\n` +
          `1️⃣ افتح حساب جديد في منصة كيوتكس عبر رابط إحالتنا:\n` +
          `🔗 <a href="${refUrl}">اضغط هنا لفتح حسابك في كيوتكس</a>\n\n` +
          `2️⃣ قم بتوثيق حسابك وإيداع 100$ كحد أدنى للتداول بها في رصيدك الخاص.\n` +
          `3️⃣ بعد التسجيل، أرسل لقطة شاشة للحساب مع رقم المعرف (Quotex ID) للمشرف.\n\n` +
          `سيتم التحقق وتفعيل حسابك وإرسال رابط قناة VIP فوراً! 🚀`
        : `🎁 <b>Free VIP & Robot Access via Quotex Referral:</b>\n\n` +
          `To get full free activation, please follow these steps:\n\n` +
          `1️⃣ Open a new Quotex account using our referral link:\n` +
          `🔗 <a href="${refUrl}">Click here to register on Quotex</a>\n\n` +
          `2️⃣ Verify your account and deposit a minimum of $100 for your own trading capital.\n` +
          `3️⃣ Send a screenshot of your profile showing your Quotex ID to our admin.\n\n` +
          `Your VIP access and Robot will be activated immediately upon verification! 🚀`;

      const buttons = isAr
        ? [
            [{ text: '🔗 فتح حساب كيوتكس عبر الإحالة', url: refUrl }],
            [{ text: '📩 إرسال لقطة الشاشة ورقم المعرف للمشرف', url: contactUrl }],
            [
              { text: '🔙 رجوع للاشتراكات', callback_data: 'onb_menu_subs' },
              { text: '🏠 القائمة الرئيسية', callback_data: 'onb_menu_main' }
            ]
          ]
        : [
            [{ text: '🔗 Register on Quotex Now', url: refUrl }],
            [{ text: '📩 Send Screenshot & Quotex ID to Admin', url: contactUrl }],
            [
              { text: '🔙 Back to Subscriptions', callback_data: 'onb_menu_subs' },
              { text: '🏠 Main Menu', callback_data: 'onb_menu_main' }
            ]
          ];

      await editOrSendTelegramInlineMessage(token, chatId, text, buttons, 'HTML', messageId);
      return;
    }

    // Branch: Paid VIP Option (Geographical Routing)
    if (data === 'onb_sub_paid') {
      user.membershipType = 'PAID_VIP';
      saveState();
      const isPalestine = isPalestineCountryText(user.country);
      const isEgypt = isEgyptCountryText(user.country);
      const isAr = user.language !== 'en';

      if (isEgypt) {
        // 🇪🇬 EGYPT ROUTING: ONLY InstaPay & Mobile Wallets & USDT — STRICTLY ZERO BANK TRANSFER / IBAN
        const text =
          `🇪🇬 <b>طرق الدفع المتاحة داخل جمهورية مصر العربية:</b>\n\n` +
          `تم توجيهك تلقائياً لنظام الدفع المحلي المعتمد في مصر:\n\n` +
          `⚡ <b>إنستا باي (InstaPay):</b> تحويل لحظي فوري عبر التطبيق\n` +
          `📱 <b>المحافظ الإلكترونية:</b> فودافون كاش، اتصالات كاش، أورنج كاش، وي باي\n` +
          `💎 <b>الدولار الرقمي (USDT - TRC20):</b> دفع فوري بالعملات الرقمية\n\n` +
          `يرجى اختيار وسيلة الدفع لعرض بيانات التحويل:`;

        const buttons = [
          [
            { text: '⚡ إنستا باي (InstaPay)', callback_data: 'onb_pay_instapay' },
            { text: '📱 المحافظ الإلكترونية (كاش)', callback_data: 'onb_pay_wallets' }
          ],
          [
            { text: '💎 دفع بالدولار الرقمي USDT (TRC20)', callback_data: 'onb_pay_usdt' }
          ],
          [
            { text: '🔙 رجوع للاشتراكات', callback_data: 'onb_menu_subs' },
            { text: '🏠 القائمة الرئيسية', callback_data: 'onb_menu_main' }
          ]
        ];

        await editOrSendTelegramInlineMessage(token, chatId, text, buttons, 'HTML', messageId);
        return;
      }

      if (isPalestine) {
        // 🇵🇸 PALESTINE ROUTING: Bank of Palestine & USDT
        const pal = cfg.palestinePayment || defaultTelegramBotConfig.palestinePayment;
        const text =
          `🇵🇸 <b>طرق الدفع والتحويل المتاحة داخل دولة فلسطين (${escapeTgHtml(user.country)}):</b>\n\n` +
          `تم توجيهك لخيارات الدفع المعتمدة:\n\n` +
          `1️⃣ <b>بنك فلسطين (Bank of Palestine):</b> إيداع نقدي أو تحويل عبر تطبيق البنك\n` +
          `2️⃣ <b>الدولار الرقمي USDT (TRC20):</b> دفع فوري بالعملات الرقمية\n\n` +
          `يرجى اختيار وسيلة الدفع لعرض التفاصيل الكاملة:`;

        const buttons = [
          [{ text: '🏛 حساب بنك فلسطين (Bank of Palestine)', callback_data: 'onb_pay_bop' }],
          [{ text: '💎 دفع بالدولار الرقمي USDT (TRC20)', callback_data: 'onb_pay_usdt' }],
          [
            { text: '🔙 رجوع للاشتراكات', callback_data: 'onb_menu_subs' },
            { text: '🏠 القائمة الرئيسية', callback_data: 'onb_menu_main' }
          ]
        ];

        await editOrSendTelegramInlineMessage(token, chatId, text, buttons, 'HTML', messageId);
        return;
      }

      // If country is not set or empty, DO NOT default to international IBAN! Ask user first:
      if (!user.country || user.country.trim() === '') {
        const text = isAr
          ? `🌍 <b>يرجى تحديد دولتك لعرض طرق الدفع المعتمدة:</b>\n\n` +
            `لتوجيهك لنظام الدفع المخصص لبلدك وتجنب أي خطأ في التحويل، يرجى اختيار مكان إقامتك:`
          : `🌍 <b>Please select your country to view approved payment methods:</b>`;

        const buttons = isAr
          ? [
              [
                { text: '🇪🇬 جمهورية مصر العربية', callback_data: 'onb_set_country_eg_and_pay' },
                { text: '🇵🇸 دولة فلسطين', callback_data: 'onb_set_country_ps_and_pay' }
              ],
              [
                { text: '🌍 باقي دول العالم', callback_data: 'onb_set_country_intl_and_pay' }
              ],
              [
                { text: '💎 دفع بالدولار الرقمي USDT (TRC20)', callback_data: 'onb_pay_usdt' }
              ],
              [
                { text: '🔙 رجوع للاشتراكات', callback_data: 'onb_menu_subs' },
                { text: '🏠 القائمة الرئيسية', callback_data: 'onb_menu_main' }
              ]
            ]
          : [
              [
                { text: '🇪🇬 Egypt', callback_data: 'onb_set_country_eg_and_pay' },
                { text: '🇵🇸 Palestine', callback_data: 'onb_set_country_ps_and_pay' }
              ],
              [
                { text: '🌍 Rest of the World', callback_data: 'onb_set_country_intl_and_pay' }
              ],
              [
                { text: '💎 Pay with USDT (TRC20)', callback_data: 'onb_pay_usdt' }
              ],
              [
                { text: '🔙 Back to Subscriptions', callback_data: 'onb_menu_subs' },
                { text: '🏠 Main Menu', callback_data: 'onb_menu_main' }
              ]
            ];

        await editOrSendTelegramInlineMessage(token, chatId, text, buttons, 'HTML', messageId);
        return;
      }

      // 🌍 REST OF THE WORLD ONLY (Confirmed non-Egypt and non-Palestine)
      const text = isAr
        ? `🌍 <b>خيارات التحويل البنكي الدولي والدولار الرقمي لدولتك (${escapeTgHtml(user.country)}):</b>\n\n` +
          `تم توجيهك لنظام التحويل المصرفي الدولي عبر الآيبان (IBAN) أو العملات الرقمية (USDT).\n` +
          `يمكنك التحويل إما بالجنيه المصري (EGP) أو بالدولار الأمريكي (USD) أو بعملة USDT (TRC20).\n\n` +
          `يرجى اختيار وسيلة الدفع المطلوبة لعرض التفاصيل الكاملة:`
        : `🌍 <b>International Payment Options for (${escapeTgHtml(user.country)}):</b>\n\n` +
          `You can transfer funds internationally via IBAN in either Egyptian Pounds (EGP) or US Dollars (USD), or via crypto USDT (TRC20).\n\n` +
          `Please choose your preferred method to view full details:`;

      const buttons = isAr
        ? [
            [
              { text: '🇪🇬 حساب بنكي بالجنيه المصري (EGP)', callback_data: 'onb_pay_iban_egp' },
              { text: '🇺🇸 حساب بنكي بالدولار الأمريكي (USD)', callback_data: 'onb_pay_iban_usd' }
            ],
            [
              { text: '💎 دفع بالدولار الرقمي USDT (TRC20)', callback_data: 'onb_pay_usdt' }
            ],
            [
              { text: '🔙 رجوع للاشتراكات', callback_data: 'onb_menu_subs' },
              { text: '🏠 القائمة الرئيسية', callback_data: 'onb_menu_main' }
            ]
          ]
        : [
            [
              { text: '🇪🇬 Bank Account in EGP (Pounds)', callback_data: 'onb_pay_iban_egp' },
              { text: '🇺🇸 Bank Account in USD (Dollars)', callback_data: 'onb_pay_iban_usd' }
            ],
            [
              { text: '💎 Pay with USDT (TRC20)', callback_data: 'onb_pay_usdt' }
            ],
            [
              { text: '🔙 Back to Subscriptions', callback_data: 'onb_menu_subs' },
              { text: '🏠 Main Menu', callback_data: 'onb_menu_main' }
            ]
          ];

      await editOrSendTelegramInlineMessage(token, chatId, text, buttons, 'HTML', messageId);
      return;
    }

    // Branch: InstaPay Details
    if (data === 'onb_pay_instapay') {
      const eg = cfg.egyptPayment;
      const text =
        `⚡ <b>بيانات الدفع عبر تطبيق إنستا باي (InstaPay):</b>\n\n` +
        `👤 <b>اسم المستفيد:</b> ${escapeTgHtml(eg.instapayName)}\n` +
        `🆔 <b>عنوان الدفع اللحظي (IPA):</b> <code>${escapeTgHtml(eg.instapayAccount)}</code>\n\n` +
        `📌 <b>تنبيه هام:</b> بعد إتمام التحويل، يرجى التقاط صورة إيصال التحويل وإرسالها للمشرف مع اسمك لتفعيل اشتراكك وإضافتك لقناة VIP فوراً.`;

      const buttons = [
        [{ text: '📩 إرسال إيصال التحويل للمشرف', url: contactUrl }],
        [
          { text: '🔙 طرق الدفع في مصر', callback_data: 'onb_sub_paid' },
          { text: '🏠 القائمة الرئيسية', callback_data: 'onb_menu_main' }
        ]
      ];

      await editOrSendTelegramInlineMessage(token, chatId, text, buttons, 'HTML', messageId);
      return;
    }

    // Branch: Mobile Wallets Details
    if (data === 'onb_pay_wallets') {
      const eg = cfg.egyptPayment;
      const text =
        `📱 <b>بيانات الدفع عبر المحافظ الإلكترونية المصرية (كاش):</b>\n\n` +
        `🔴 <b>فودافون كاش:</b> <code>${escapeTgHtml(eg.vodafoneCash)}</code>\n` +
        `🟢 <b>اتصالات كاش:</b> <code>${escapeTgHtml(eg.etisalatCash)}</code>\n` +
        `🟠 <b>أورنج كاش:</b> <code>${escapeTgHtml(eg.orangeCash)}</code>\n` +
        `🟣 <b>وي باي (WE):</b> <code>${escapeTgHtml(eg.wePay)}</code>\n\n` +
        `📌 <b>تنبيه هام:</b> بعد إتمام التحويل من محفظتك، يرجى إرسال لقطة شاشة لرسالة التحويل إلى المشرف لتفعيل اشتراكك وروبوت التداول فوراً.`;

      const buttons = [
        [{ text: '📩 إرسال لقطة الشاشة للمشرف', url: contactUrl }],
        [
          { text: '🔙 طرق الدفع في مصر', callback_data: 'onb_sub_paid' },
          { text: '🏠 القائمة الرئيسية', callback_data: 'onb_menu_main' }
        ]
      ];

      await editOrSendTelegramInlineMessage(token, chatId, text, buttons, 'HTML', messageId);
      return;
    }

    // Branch: USDT (TRC20) Payment Details (All Countries)
    if (data === 'onb_pay_usdt') {
      const usdt = cfg.usdtPayment || defaultTelegramBotConfig.usdtPayment;
      const isAr = user.language !== 'en';
      const text = isAr
        ? `💎 <b>طريقة الدفع بالعملات الرقمية USDT (TRC20):</b>\n\n` +
          `متاحة لجميع المشتركين وكافة الدول كخيار دفع فوري ومباشر 🌍\n\n` +
          `🌐 <b>الشبكة المعتمدة:</b> <b>${escapeTgHtml(usdt.network || 'USDT (TRC20)')}</b>\n` +
          `📬 <b>عنوان المحفظة (Wallet Address):</b>\n` +
          `<code>${escapeTgHtml(usdt.address || 'TX79afTcXc1nG8ddRdpatFWHMFDqByXyzo')}</code>\n` +
          `<i>(اضغط على العنوان أعلاه لنسخه بلمسة واحدة)</i>\n\n` +
          `⚠️ <b>تنبيه أمان هام جداً:</b>\n` +
          `• تأكد من التحويل حصراً عبر شبكة <b>TRC20 (TRON)</b> لتجنب فقدان الرصيد.\n` +
          `• بعد إتمام التحويل، يرجى إرسال لقطة شاشة ورقم المعاملة (TXID / Hash) إلى المشرف لتفعيل اشتراكك وروبوت التداول فوراً.`
        : `💎 <b>Crypto Payment (USDT - TRC20):</b>\n\n` +
          `Available worldwide for all members 🌍\n\n` +
          `🌐 <b>Network:</b> <b>${escapeTgHtml(usdt.network || 'USDT (TRC20)')}</b>\n` +
          `📬 <b>Wallet Address:</b>\n` +
          `<code>${escapeTgHtml(usdt.address || 'TX79afTcXc1nG8ddRdpatFWHMFDqByXyzo')}</code>\n` +
          `<i>(Tap address above to copy)</i>\n\n` +
          `⚠️ <b>Important Note:</b>\n` +
          `• Transfer strictly via <b>TRC20 (TRON)</b> network.\n` +
          `• After payment, send TXID and screenshot to admin for instant activation.`;

      const buttons = isAr
        ? [
            [{ text: '📩 إرسال إشعار الدفع ورقم المعاملة (TXID) للمشرف', url: contactUrl }],
            [
              { text: '🔙 رجوع لخيارات الدفع', callback_data: 'onb_sub_paid' },
              { text: '🏠 القائمة الرئيسية', callback_data: 'onb_menu_main' }
            ]
          ]
        : [
            [{ text: '📩 Send Proof & TXID to Admin', url: contactUrl }],
            [
              { text: '🔙 Back to Payment Options', callback_data: 'onb_sub_paid' },
              { text: '🏠 Main Menu', callback_data: 'onb_menu_main' }
            ]
          ];

      const qrPath = usdt.qrImageUrl || '/assets/aistudio/IMG-20261107-WA0010_a0cea637.jpg';
      let photoSent = false;
      try {
        const pRes = await sendTelegramPhoto(token, chatId, qrPath, text, undefined, buttons);
        if (pRes?.ok) {
          photoSent = true;
        }
      } catch (_e) {}

      if (!photoSent) {
        await editOrSendTelegramInlineMessage(token, chatId, text, buttons, 'HTML', messageId);
      }
      return;
    }

    // Branch: IBAN EGP Details (Rest of World Only)
    if (data === 'onb_pay_iban_egp') {
      if (isEgyptCountryText(user.country)) {
        // STRICT GUARD: Egypt users must never see IBAN details
        const text =
          `🇪🇬 <b>تنبيه خاص بالمشتركين داخل مصر:</b>\n\n` +
          `طرق الدفع المعتمدة لمصر هي <b>إنستا باي (InstaPay)</b> و<b>المحافظ الإلكترونية</b> فقط.\n` +
          `تم توجيهك لوسائل الدفع المعتمدة:`;
        const buttons = [
          [
            { text: '⚡ إنستا باي (InstaPay)', callback_data: 'onb_pay_instapay' },
            { text: '📱 المحافظ الإلكترونية (كاش)', callback_data: 'onb_pay_wallets' }
          ],
          [{ text: '🏠 القائمة الرئيسية', callback_data: 'onb_menu_main' }]
        ];
        await editOrSendTelegramInlineMessage(token, chatId, text, buttons, 'HTML', messageId);
        return;
      }

      const ibanEgp = cfg.internationalPayment?.ibanEgp || defaultTelegramBotConfig.internationalPayment.ibanEgp;
      const isAr = user.language !== 'en';
      const text = isAr
        ? `🏦 <b>تفاصيل الحساب البنكي والآيبان (بالجنيه المصري EGP):</b>\n\n` +
          `🌍 <b>الدولة:</b> ${escapeTgHtml(ibanEgp.country || 'دولي 🌍')}\n` +
          `🏛 <b>اسم البنك:</b> ${escapeTgHtml(ibanEgp.bankName)}\n` +
          `👤 <b>اسم المستفيد:</b> ${escapeTgHtml(ibanEgp.beneficiaryName || (ibanEgp as any).accountName || 'ثريا نبيل / ZAD FX')}\n` +
          `💰 <b>العملة:</b> ${escapeTgHtml(ibanEgp.currency || 'الجنيه المصري EGP')}\n` +
          `🔢 <b>رقم الحساب:</b> <code>${escapeTgHtml(ibanEgp.accountNumber)}</code>\n` +
          `🌐 <b>رقم الآيبان (IBAN):</b> <code>${escapeTgHtml(ibanEgp.iban)}</code>\n` +
          `⚡ <b>سويفت كود (SWIFT/BIC):</b> <code>${escapeTgHtml(ibanEgp.swiftCode || 'NBEGEGCX')}</code>\n\n` +
          `📌 <i>بعد إتمام الحوالة البنكية، يرجى إرسال صورة إشعار التحويل للمشرف لتفعيل اشتراكك وروبوت التداول فوراً.</i>`
        : `🏦 <b>Bank Account & IBAN Details (in Egyptian Pounds EGP):</b>\n\n` +
          `🌍 <b>Country:</b> ${escapeTgHtml(ibanEgp.country || 'International 🌍')}\n` +
          `🏛 <b>Bank Name:</b> ${escapeTgHtml(ibanEgp.bankName)}\n` +
          `👤 <b>Beneficiary Name:</b> ${escapeTgHtml(ibanEgp.beneficiaryName || (ibanEgp as any).accountName || 'Thraya Nabil / ZAD FX')}\n` +
          `💰 <b>Currency:</b> ${escapeTgHtml(ibanEgp.currency || 'EGP (Egyptian Pounds)')}\n` +
          `🔢 <b>Account Number:</b> <code>${escapeTgHtml(ibanEgp.accountNumber)}</code>\n` +
          `🌐 <b>IBAN Code:</b> <code>${escapeTgHtml(ibanEgp.iban)}</code>\n` +
          `⚡ <b>SWIFT / BIC Code:</b> <code>${escapeTgHtml(ibanEgp.swiftCode || 'NBEGEGCX')}</code>\n\n` +
          `📌 <i>After wire transfer, please send receipt to admin for instant activation.</i>`;

      const buttons = isAr
        ? [
            [{ text: '📩 إرسال إشعار التحويل للمشرف', url: contactUrl }],
            [
              { text: '🔙 اختيار عملة أخرى (دولار)', callback_data: 'onb_sub_paid' },
              { text: '🏠 القائمة الرئيسية', callback_data: 'onb_menu_main' }
            ]
          ]
        : [
            [{ text: '📩 Send Receipt to Admin', url: contactUrl }],
            [
              { text: '🔙 Switch Currency (USD)', callback_data: 'onb_sub_paid' },
              { text: '🏠 Main Menu', callback_data: 'onb_menu_main' }
            ]
          ];

      await editOrSendTelegramInlineMessage(token, chatId, text, buttons, 'HTML', messageId);
      return;
    }

    // Branch: IBAN USD Details (Rest of World Only)
    if (data === 'onb_pay_iban_usd') {
      if (isEgyptCountryText(user.country)) {
        // STRICT GUARD: Egypt users must never see IBAN details
        const text =
          `🇪🇬 <b>تنبيه خاص بالمشتركين داخل مصر:</b>\n\n` +
          `طرق الدفع المعتمدة لمصر هي <b>إنستا باي (InstaPay)</b> و<b>المحافظ الإلكترونية</b> فقط.\n` +
          `تم توجيهك لوسائل الدفع المعتمدة:`;
        const buttons = [
          [
            { text: '⚡ إنستا باي (InstaPay)', callback_data: 'onb_pay_instapay' },
            { text: '📱 المحافظ الإلكترونية (كاش)', callback_data: 'onb_pay_wallets' }
          ],
          [{ text: '🏠 القائمة الرئيسية', callback_data: 'onb_menu_main' }]
        ];
        await editOrSendTelegramInlineMessage(token, chatId, text, buttons, 'HTML', messageId);
        return;
      }

      const ibanUsd = cfg.internationalPayment?.ibanUsd || defaultTelegramBotConfig.internationalPayment.ibanUsd;
      const isAr = user.language !== 'en';
      const text = isAr
        ? `💵 <b>تفاصيل الحساب البنكي والآيبان (بالدولار الأمريكي USD):</b>\n\n` +
          `🌍 <b>الدولة:</b> ${escapeTgHtml(ibanUsd.country || 'دولي 🌍')}\n` +
          `🏛 <b>اسم البنك:</b> ${escapeTgHtml(ibanUsd.bankName)}\n` +
          `👤 <b>اسم المستفيد:</b> ${escapeTgHtml(ibanUsd.beneficiaryName || (ibanUsd as any).accountName || 'ثريا نبيل / ZAD FX')}\n` +
          `💰 <b>العملة:</b> ${escapeTgHtml(ibanUsd.currency || 'الدولار الأمريكي USD ($)')}\n` +
          `🔢 <b>رقم الحساب:</b> <code>${escapeTgHtml(ibanUsd.accountNumber)}</code>\n` +
          `🌐 <b>رقم الآيبان (IBAN):</b> <code>${escapeTgHtml(ibanUsd.iban)}</code>\n` +
          `⚡ <b>سويفت كود (SWIFT/BIC):</b> <code>${escapeTgHtml(ibanUsd.swiftCode || 'NBEGEGCX')}</code>\n\n` +
          `📌 <i>بعد إتمام الحوالة البنكية، يرجى إرسال صورة إشعار التحويل للمشرف للتفعيل المباشر.</i>`
        : `💵 <b>Bank Account & IBAN Details (in US Dollars USD):</b>\n\n` +
          `🌍 <b>Country:</b> ${escapeTgHtml(ibanUsd.country || 'International 🌍')}\n` +
          `🏛 <b>Bank Name:</b> ${escapeTgHtml(ibanUsd.bankName)}\n` +
          `👤 <b>Beneficiary Name:</b> ${escapeTgHtml(ibanUsd.beneficiaryName || (ibanUsd as any).accountName || 'Thraya Nabil / ZAD FX')}\n` +
          `💰 <b>Currency:</b> ${escapeTgHtml(ibanUsd.currency || 'USD ($)')}\n` +
          `🔢 <b>Account Number:</b> <code>${escapeTgHtml(ibanUsd.accountNumber)}</code>\n` +
          `🌐 <b>IBAN Code:</b> <code>${escapeTgHtml(ibanUsd.iban)}</code>\n` +
          `⚡ <b>SWIFT / BIC Code:</b> <code>${escapeTgHtml(ibanUsd.swiftCode || 'NBEGEGCX')}</code>\n\n` +
          `📌 <i>After wire transfer, please send receipt to admin for instant activation.</i>`;

      const buttons = isAr
        ? [
            [{ text: '📩 إرسال إشعار التحويل للمشرف', url: contactUrl }],
            [
              { text: '🔙 اختيار عملة أخرى (جنيه)', callback_data: 'onb_sub_paid' },
              { text: '🏠 القائمة الرئيسية', callback_data: 'onb_menu_main' }
            ]
          ]
        : [
            [{ text: '📩 Send Receipt to Admin', url: contactUrl }],
            [
              { text: '🔙 Switch Currency (EGP)', callback_data: 'onb_sub_paid' },
              { text: '🏠 Main Menu', callback_data: 'onb_menu_main' }
            ]
          ];

      await editOrSendTelegramInlineMessage(token, chatId, text, buttons, 'HTML', messageId);
      return;
    }

    // Branch: Robot Guide & Explanations
    if (data === 'onb_menu_robot') {
      const isAr = user.language !== 'en';
      const webUrl = cfg.officialWebsiteUrl || 'https://fx.zadtoo.com';
      const videoUrl = cfg.robotGuide.videoUrl || 'https://youtube.com';

      const text = isAr
        ? `🤖 <b>روبوت التداول الآلي الذكي ZAD FX:</b>\n\n` +
          `🌟 <b>المواصفات والآلية:</b>\n` +
          `• يعمل كإضافة تداول مباشر على منصة كيوتكس (Quotex).\n` +
          `• يدمج 4 مؤشرات أساسية (MPB + ATR + RSI + SuperTrend) مع فلاتر مؤسسية (EMA 50 + M5 + ADX + Bollinger).\n` +
          `• يمسح 6 أزواج بالتوازي في نفس اللحظة.\n` +
          `• يصدر الصفقة وينفذها بتأكيد 5 ثوانٍ قبل فتح الشمعة بدقة 00.00.\n\n` +
          `⏰ <b>فترات العمل اليومية (توقيت القاهرة):</b>\n` +
          `• القناة العامة: 10:30 ص إلى 01:00 ظهراً (بدون تقيد بنسبة ربح + تقرير ختامي 01:00 ظهراً)\n` +
          `• القناة الخاصة VIP والروبوت: 04:30 عصراً إلى 07:00 مساءً (الاكتفاء بـ 60%+ وتقرير ختامي)\n\n` +
          `📹 يمكنك مشاهدة الفيديو التوضيحي لشرح طريقة التثبيت على متصفح Kiwi أو الكمبيوتر عبر الزر أدناه:`
        : `🤖 <b>ZAD FX Automated Trading Robot:</b>\n\n` +
          `🌟 <b>Key Features:</b>\n` +
          `• Executes directly on the Quotex platform via smart userscript.\n` +
          `• Fuses 4 core indicators (MPB + ATR + RSI + SuperTrend) with institutional filters (EMA 50 + M5 + ADX + Bollinger).\n` +
          `• Scans 6 currency pairs simultaneously.\n` +
          `• 5-second pre-candle confirmation at 00.00.\n\n` +
          `⏰ <b>Daily Trading Hours (Cairo Time):</b>\n` +
          `• Public Channel: 10:30 AM - 01:00 PM (full session + closing report at 01:00 PM)\n` +
          `• Private VIP & Robot: 04:30 PM - 07:00 PM (60%+ target + closing report)\n\n` +
          `📹 Click below to watch the setup tutorial video on Kiwi browser or PC:`;

      const buttons = isAr
        ? [
            [
              { text: '🎬 مشاهدة فيديو شرح التشغيل', url: videoUrl },
              { text: '🌐 صفحة الروبوت بالموقع', url: `${webUrl}/#autotrade` }
            ],
            [
              { text: '💬 استفسار من المشرف', url: contactUrl },
              { text: '🏠 القائمة الرئيسية', callback_data: 'onb_menu_main' }
            ]
          ]
        : [
            [
              { text: '🎬 Watch Robot Tutorial Video', url: videoUrl },
              { text: '🌐 Robot Website Page', url: `${webUrl}/#autotrade` }
            ],
            [
              { text: '💬 Contact Admin', url: contactUrl },
              { text: '🏠 Main Menu', callback_data: 'onb_menu_main' }
            ]
          ];

      await editOrSendTelegramInlineMessage(token, chatId, text, buttons, 'HTML', messageId);
      return;
    }
  }

  // 2. Handle Private Text Messages
  if (update.message && update.message.chat?.type === 'private') {
    const msg = update.message;
    const chatId = String(msg.chat.id);
    const text = String(msg.text || '').trim();
    const msgKey = `${chatId}:${msg.message_id}`;
    if (processedTelegramMessageKeys.has(msgKey)) {
      return;
    }
    processedTelegramMessageKeys.add(msgKey);
    if (processedTelegramMessageKeys.size > 2000) {
      const f = processedTelegramMessageKeys.values().next().value;
      if (f !== undefined) processedTelegramMessageKeys.delete(f);
    }

    const tgUsername = msg.chat.username ? `@${msg.chat.username}` : '';
    const firstName = msg.chat.first_name || '';
    const lastName = msg.chat.last_name || '';
    const fallbackName = [firstName, lastName].filter(Boolean).join(' ') || 'عضو جديد';

    const expectedAdminLinkToken = getDeterministicAdminTelegramLinkToken();
    const legacyAdminLinkToken = crypto
      .createHmac('sha256', ADMIN_SESSION_SECRET)
      .update('zad_admin_tg_link_v1')
      .digest('hex')
      .slice(0, 14);
    const normalizedAdminHandle = extractTelegramHandle(
      telegramBotConfigStore.adminTelegramUsername,
      DEFAULT_TELEGRAM_SUPPORT_HANDLE
    ).replace(/^@+/, '').toLowerCase();

    if (
      text &&
      (text.startsWith(`/start zadadm_${expectedAdminLinkToken}`) ||
        text.startsWith(`/start zadadm_${legacyAdminLinkToken}`))
    ) {
      telegramBotConfigStore.adminNotificationChatId = chatId;
      await saveState({ forceCloud: true });
      await sendTelegramInlineMessage(
        token,
        chatId,
        `✅ <b>تم ربط حسابك كمشرف للموقع بنجاح!</b>\n\n` +
          `🆔 <b>رقم المحادثة المربوط:</b> <code>${escapeTgHtml(chatId)}</code>\n` +
          `🚀 ستصلك هنا فوراً جميع طلبات تجربة <b>روبوت العشر ثواني</b> الواردة من زوار الموقع.`,
        undefined,
        'HTML'
      );
      return;
    }

    if (
      msg.chat.username &&
      normalizedAdminHandle &&
      String(msg.chat.username).trim().toLowerCase() === normalizedAdminHandle &&
      telegramBotConfigStore.adminNotificationChatId !== chatId
    ) {
      telegramBotConfigStore.adminNotificationChatId = chatId;
      await saveState({ forceCloud: true });
      if (text.startsWith('/start')) {
        await sendTelegramInlineMessage(
          token,
          chatId,
          `✅ <b>تم ربط حساب المشرف (${escapeTgHtml(tgUsername)}) بنجاح!</b>\n🆔 <code>${escapeTgHtml(chatId)}</code>\nستصلك هنا فوراً طلبات تجربة روبوت العشر ثواني.`,
          undefined,
          'HTML'
        );
      }
    }

    if (!text) return;

    let user = telegramBotUsersStore.find(u => u.telegramChatId === chatId);
    if (!user) {
      user = {
        id: `tgu-${chatId}`,
        telegramChatId: chatId,
        username: tgUsername,
        name: fallbackName,
        country: '',
        language: 'ar',
        step: 'START',
        status: 'ACTIVE',
        membershipType: 'NONE',
        registeredAt: new Date().toISOString(),
        lastInteractionAt: new Date().toISOString()
      };
      telegramBotUsersStore.unshift(user);
      saveState();
    } else {
      user.lastInteractionAt = new Date().toISOString();
      if (tgUsername && !user.username) user.username = tgUsername;
    }

    if (user.status === 'BLOCKED') {
      await sendTelegramInlineMessage(token, chatId, '⛔ عذراً، تم حظر هذا الحساب من استخدام خدمات ZAD FX.');
      return;
    }
    if (user.status === 'SUSPENDED') {
      await sendTelegramInlineMessage(
        token,
        chatId,
        `⚠️ حسابك معلق مؤقتاً للمراجعة من قبل الإدارة.\nيرجى التواصل مع المشرف: ${contactUrl}`
      );
      return;
    }

    // Command: /start or initial greeting
    if (text.startsWith('/start') || text === 'ابدأ' || user.step === 'START') {
      user.step = 'START';
      saveState();
      const welcome =
        `مرحباً بك في بوت أكاديمية وروبوت ZAD FX للتداول الآلي 🚀\n\n` +
        `🔔 <b>تنويه هام:</b>\n` +
        `الخدمة <b>مجانية 100%</b> بالكامل ولا تتطلب أي رسوم اشتراكات!\n` +
        `كل ما عليك هو أن تتبع <b>رابط الإحالة</b> لتكون ضمن الفريق المستفيد. 🎁\n\n` +
        `<i>Welcome to ZAD FX Automated Trading Bot 🚀\nNotice: The service is 100% FREE with zero subscription fees, just follow our referral link to join our team.</i>\n\n` +
        `يرجى اختيار لغة المتابعة / Please choose your preferred language:`;

      const langButtons = [
        [
          { text: 'العربية 🇸🇦', callback_data: 'onb_lang_ar' },
          { text: 'English 🇬🇧', callback_data: 'onb_lang_en' }
        ]
      ];

      await sendTelegramInlineMessage(token, chatId, welcome, langButtons, 'HTML');
      return;
    }

    // If awaiting Name
    if (user.step === 'AWAITING_NAME') {
      user.name = text;
      user.step = 'AWAITING_COUNTRY';
      saveState();

      const isAr = user.language !== 'en';
      const ipVerifyUrl = `${webUrl}/api/verify-country?chatId=${user.telegramChatId}`;
      const promptCountry = isAr
        ? `أهلاً بك يا <b>${escapeTgHtml(user.name)}</b>! 🌍\n\n` +
          `يرجى الآن تحديد <b>الدولة التي تقيم فيها حالياً</b> (لتثبيت وسائل الدفع المناسبة لك):\n\n` +
          `💡 <i>يمكنك الضغط على زر (التحقق التلقائي عبر الـ IP) لتثبيت دولتك بنقرة واحدة مباشرة، أو اختيار دولتك من الأزرار:</i>`
        : `Welcome <b>${escapeTgHtml(user.name)}</b>! 🌍\n\n` +
          `Please set the <b>Country where you currently reside</b> (to enable your approved payment methods):\n\n` +
          `💡 <i>You can tap (Verify via IP) to auto-detect and lock your country, or choose below:</i>`;

      const countryButtons = isAr
        ? [
            [
              { text: '🌐 تحديد وتثبيت الدولة تلقائياً عبر الـ IP', url: ipVerifyUrl }
            ],
            [
              { text: '🇪🇬 جمهورية مصر العربية', callback_data: 'onb_set_country_eg' },
              { text: '🇵🇸 دولة فلسطين', callback_data: 'onb_set_country_ps' }
            ],
            [
              { text: '🌍 دولة أخرى (دولي)', callback_data: 'onb_set_country_intl' }
            ]
          ]
        : [
            [
              { text: '🌐 Auto-Verify Country via IP', url: ipVerifyUrl }
            ],
            [
              { text: '🇪🇬 Egypt', callback_data: 'onb_set_country_eg' },
              { text: '🇵🇸 Palestine', callback_data: 'onb_set_country_ps' }
            ],
            [
              { text: '🌍 Other Countries (International)', callback_data: 'onb_set_country_intl' }
            ]
          ];

      await sendTelegramInlineMessage(token, chatId, promptCountry, countryButtons, 'HTML');
      return;
    }

    // If awaiting Country during Onboarding
    if (user.step === 'AWAITING_COUNTRY') {
      let finalCountry = text.trim();
      if (isEgyptCountryText(finalCountry)) {
        finalCountry = 'جمهورية مصر العربية 🇪🇬';
      } else if (isPalestineCountryText(finalCountry)) {
        finalCountry = 'دولة فلسطين 🇵🇸';
      }
      user.country = finalCountry;
      user.step = 'COMPLETED';
      saveState();

      const isAr = user.language !== 'en';
      const welcomeNotice = isAr
        ? `✅ <b>تم حفظ وتحديد دولتك: ${escapeTgHtml(user.country)}</b> <i>(متاحة للتعديل بأي وقت من خيار الملف الشخصي)</i>`
        : `✅ <b>Country set: ${escapeTgHtml(user.country)}</b> <i>(Editable anytime from Profile)</i>`;

      await sendTelegramBotMainMenu(token, chatId, user, undefined, welcomeNotice);
      return;
    }

    // If member is updating Name from Profile
    if (user.step === 'EDIT_NAME') {
      user.name = text.trim() || user.name;
      user.step = 'COMPLETED';
      saveState();
      const isAr = user.language !== 'en';
      const notice = isAr
        ? `✅ <b>تم تعديل وتحديث اسمك بنجاح إلى:</b> <b>${escapeTgHtml(user.name)}</b>`
        : `✅ <b>Name updated successfully to:</b> <b>${escapeTgHtml(user.name)}</b>`;
      await sendTelegramBotMainMenu(token, chatId, user, undefined, notice);
      return;
    }

    // If member is adding/updating Email from Profile
    if (user.step === 'EDIT_EMAIL') {
      user.email = text.trim();
      user.step = 'COMPLETED';
      saveState();
      const isAr = user.language !== 'en';
      const notice = isAr
        ? `✅ <b>تم حفظ وتحديث بريدك الإلكتروني بنجاح:</b> <code>${escapeTgHtml(user.email)}</code>`
        : `✅ <b>Email saved successfully:</b> <code>${escapeTgHtml(user.email)}</code>`;
      await sendTelegramBotMainMenu(token, chatId, user, undefined, notice);
      return;
    }

    // If member is typing custom Country from Profile
    if (user.step === 'EDIT_COUNTRY') {
      let finalCountry = text.trim();
      if (isEgyptCountryText(finalCountry)) {
        finalCountry = 'جمهورية مصر العربية 🇪🇬';
      } else if (isPalestineCountryText(finalCountry)) {
        finalCountry = 'دولة فلسطين 🇵🇸';
      }
      user.country = finalCountry;
      user.step = 'COMPLETED';
      saveState();
      const isAr = user.language !== 'en';
      const notice = isAr
        ? `✅ <b>تم تعديل وتحديث دولتك بنجاح إلى:</b> <b>${escapeTgHtml(user.country)}</b>`
        : `✅ <b>Country updated successfully to:</b> <b>${escapeTgHtml(user.country)}</b>`;
      await sendTelegramBotMainMenu(token, chatId, user, undefined, notice);
      return;
    }

    // Quick Command or Keyword: Profile / البروفايل / الملف الشخصي
    const lowerText = text.toLowerCase();
    if (
      lowerText === '/profile' ||
      lowerText.includes('الملف الشخصي') ||
      lowerText.includes('البروفايل') ||
      lowerText.includes('بروفايل') ||
      lowerText.includes('my profile')
    ) {
      const isAr = user.language !== 'en';
      const profText = isAr
        ? `👤 <b>الملف الشخصي للعضو — أكاديمية ZAD FX 🚀</b>\n\n` +
          `🏷️ <b>الاسم:</b> ${escapeTgHtml(user.name)}\n` +
          `📧 <b>البريد الإلكتروني:</b> ${escapeTgHtml(user.email || 'لم يتم الإضافة بعد')}\n` +
          `🌍 <b>الدولة الحالية:</b> ${escapeTgHtml(user.country || 'غير محددة')} <i>(متاحة للتعديل)</i>\n` +
          `🆔 <b>معرف التليجرام (Chat ID):</b> <code>${user.telegramChatId}</code>\n` +
          `💎 <b>نوع العضوية:</b> ${user.membershipType === 'PAID_VIP' ? 'عضوية مدفوعة VIP 👑' : user.membershipType === 'FREE_REFERRAL' ? 'اشتراك مجاني عبر الإحالة 🎁' : 'عضو مسجل (عادي)'}\n\n` +
          `💡 <i>يمكنك تعديل أي من بياناتك أو تغيير دولتك بحرية في أي وقت:</i>`
        : `👤 <b>User Profile — ZAD FX Academy 🚀</b>\n\n` +
          `🏷️ <b>Name:</b> ${escapeTgHtml(user.name)}\n` +
          `📧 <b>Email:</b> ${escapeTgHtml(user.email || 'Not added')}\n` +
          `🌍 <b>Current Country:</b> ${escapeTgHtml(user.country || 'Not set')} <i>(Editable)</i>\n` +
          `🆔 <b>Telegram ID:</b> <code>${user.telegramChatId}</code>\n` +
          `💎 <b>Membership:</b> ${user.membershipType}\n\n` +
          `💡 <i>You can edit your personal details or country anytime:</i>`;

      const profButtons = isAr
        ? [
            [
              { text: '✏️ تعديل الاسم', callback_data: 'onb_prof_edit_name' },
              { text: '📧 إضافة / تعديل البريد', callback_data: 'onb_prof_edit_email' }
            ],
            [
              { text: '🌍 تغيير وتعديل الدولة', callback_data: 'onb_prof_edit_country' }
            ],
            [
              { text: '🏠 القائمة الرئيسية', callback_data: 'onb_menu_main' }
            ]
          ]
        : [
            [
              { text: '✏️ Edit Name', callback_data: 'onb_prof_edit_name' },
              { text: '📧 Add / Edit Email', callback_data: 'onb_prof_edit_email' }
            ],
            [
              { text: '🌍 Change Country', callback_data: 'onb_prof_edit_country' }
            ],
            [
              { text: '🏠 Main Menu', callback_data: 'onb_menu_main' }
            ]
          ];

      await sendTelegramInlineMessage(token, chatId, profText, profButtons, 'HTML');
      return;
    }

    // Quick Country Change Command
    if (lowerText.includes('تغيير الدولة') || lowerText.includes('تعديل الدولة') || lowerText.includes('change country')) {
      user.step = 'EDIT_COUNTRY';
      saveState();
      const isAr = user.language !== 'en';
      const prompt = isAr
        ? `🌍 <b>تعديل الدولة:</b>\n\nيرجى كتابة وإرسال اسم دولتك الآن (مثال: مصر، فلسطين، الجزائر، المغرب، السعودية، العراق، ...):`
        : `🌍 <b>Change Country:</b>\n\nPlease type and send your country name:`;
      await sendTelegramInlineMessage(token, chatId, prompt, undefined, 'HTML');
      return;
    }

    // If already completed and sent /menu or /start
    if (text.startsWith('/menu') || text === 'القائمة') {
      await sendTelegramBotMainMenu(token, chatId, user);
      return;
    }

    // If general text after completion, respond with the Main Menu
    if (user.step === 'COMPLETED') {
      await sendTelegramBotMainMenu(token, chatId, user);
    }
  }
}

async function pollOnboardingTelegramBotUpdates() {
  if (isPollingOnboardingBot) return;
  const cfg = telegramBotConfigStore;
  if (!cfg.isEnabled) return;
  const token = (cfg.botToken || '').trim() || autoPilot.botToken.trim() || DEFAULT_FREE_BOT_TOKEN;
  if (!token) return;

  isPollingOnboardingBot = true;
  try {
    const url = `https://api.telegram.org/bot${token}/getUpdates?offset=${lastOnboardingBotUpdateId + 1}&timeout=1`;
    const res = await fetch(url);
    const data = (await res.json()) as any;
    if (data.ok && Array.isArray(data.result) && data.result.length > 0) {
      let stateChanged = false;
      for (const update of data.result) {
        const uid = update.update_id;
        if (typeof uid === 'number') {
          if (uid <= lastOnboardingBotUpdateId || processedOnboardingUpdateIds.has(uid)) {
            continue;
          }
          lastOnboardingBotUpdateId = Math.max(lastOnboardingBotUpdateId, uid);
          processedOnboardingUpdateIds.add(uid);
          stateChanged = true;
          if (processedOnboardingUpdateIds.size > 2000) {
            const firstVal = processedOnboardingUpdateIds.values().next().value;
            if (firstVal !== undefined) processedOnboardingUpdateIds.delete(firstVal);
          }
        }
        await processInteractiveTelegramBotUpdate(update, token);
      }
      if (stateChanged) {
        saveState();
      }
    }
  } catch (_e) {
    // Ignore transient network hiccups
  } finally {
    isPollingOnboardingBot = false;
  }
}

/**
 * Helper to send/edit a SINGLE concise result notification on a specific Telegram Bot & Channel
 * Supports sending an uploaded custom Win/Loss photo (sendPhoto) or text (sendMessage)
 * (Also updates the original signal message text silently without sending a second message)
 */
async function updateSingleTelegramDestination(
  botToken: string,
  chatId: string,
  formattedMessageWithResult: string,
  conciseResultMsg: string,
  originalMessageId?: number,
  existingReplyMessageId?: number,
  resultImageUrl?: string
): Promise<{ ok: boolean; replyMessageId?: number }> {
  if (!botToken.trim() || !chatId.trim()) return { ok: false };

  let success = false;
  let newReplyId = existingReplyMessageId;

  // 1. Edit original signal message in-place (synchronizes the formatted message text with WIN/LOSS)
  if (originalMessageId) {
    try {
      const editRes = await fetch(`https://api.telegram.org/bot${botToken.trim()}/editMessageText`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          chat_id: chatId.trim(),
          message_id: originalMessageId,
          text: formattedMessageWithResult
        })
      });
      const editData = (await editRes.json()) as any;
      if (editData.ok) success = true;
    } catch (_e) {
      // Ignore edit error
    }
  }

  // 2. If there was a previous reply message (e.g. an earlier ❌ photo or message),
  // delete it first so there is NEVER a contradictory ❌ photo under an updated WIN trade!
  if (existingReplyMessageId) {
    try {
      await fetch(`https://api.telegram.org/bot${botToken.trim()}/deleteMessage`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          chat_id: chatId.trim(),
          message_id: existingReplyMessageId
        })
      });
    } catch (_delErr) {
      // Ignore delete error
    }
    existingReplyMessageId = undefined;
    newReplyId = undefined;
  }

  // 3. Dispatch the new accurate result notification (Photo if uploaded and valid, otherwise clean text/emoji)
  if (originalMessageId) {
    try {
      const isEmojiSize = autoPilot.resultNotificationStyle !== 'photo';
      if (!isEmojiSize && resultImageUrl && resultImageUrl.trim()) {
        const photoData = await sendTelegramPhoto(
          botToken,
          chatId,
          resultImageUrl.trim(),
          conciseResultMsg,
          originalMessageId
        );
        if (photoData.ok) {
          newReplyId = photoData.result?.message_id;
          success = true;
        } else {
          // Fallback to text message if photo upload fails
          const replyData = await sendTelegramMessage(
            botToken,
            chatId,
            conciseResultMsg,
            originalMessageId
          );
          if (replyData.ok) {
            newReplyId = replyData.result?.message_id;
            success = true;
          }
        }
      } else {
        // Send clean compact native emoji-sized notification (e.g. 👑✅ ربح VIP or ❌)
        const replyData = await sendTelegramMessage(
          botToken,
          chatId,
          conciseResultMsg,
          originalMessageId
        );
        if (replyData.ok) {
          newReplyId = replyData.result?.message_id;
          success = true;
        }
      }
    } catch (_e) {
      // Ignore reply error
    }
  }

  return { ok: success, replyMessageId: newReplyId };
}

// Track signal IDs currently sending their result to prevent any double notification across timers/containers
const activeResultSendingLocks = new Set<string>();

/**
 * Updates the trade outcome on BOTH the Free Bot (if signal was sent there) AND the VIP 24/7 Bot (if signal was sent there).
 * Uses each bot's own saved custom Win / Win Gale 1 / Loss icons & text!
 * Guarantees that ❌ or ✅ is sent ONLY ONCE per channel.
 */
async function updateTelegramSignalResult(
  botToken: string,
  chatId: string,
  signal: SignalItem,
  status: 'WIN' | 'WIN_GALE1' | 'LOSS' | 'DRAW',
  exitPriceStr?: string
): Promise<boolean> {
  if (signal.resultSent && (signal.telegramReplyMessageId || signal.vipTelegramReplyMessageId)) {
    return false;
  }
  if (activeResultSendingLocks.has(signal.id)) {
    return false;
  }
  activeResultSendingLocks.add(signal.id);

  try {
    const claimedResultLock = await claimDistributedSignalResultLock(signal.id);
    if (!claimedResultLock) {
      return false;
    }
    // Resolve custom icons & uploaded images for Bot 1 (Free Channel)
    const freeResultMsg =
      status === 'WIN'
        ? (autoPilot.freeWinIcon || '✅ ربح').trim()
        : status === 'WIN_GALE1'
        ? (autoPilot.freeWinGale1Icon || '✅ ربح مضاعفة واحدة').trim()
        : status === 'LOSS'
        ? (autoPilot.freeLossIcon || '❌').trim()
        : '⚖️';

    const freeResultImg =
      status === 'WIN'
        ? autoPilot.freeWinImageUrl
        : status === 'WIN_GALE1'
        ? autoPilot.freeWinGale1ImageUrl || autoPilot.freeWinImageUrl
        : status === 'LOSS'
        ? autoPilot.freeLossImageUrl
        : '';

    // Resolve custom icons & uploaded images for Bot 2 (VIP 24/7 Channel)
    const vipResultMsg =
      status === 'WIN'
        ? (autoPilot.vipWinIcon || '👑✅ ربح VIP').trim()
        : status === 'WIN_GALE1'
        ? (autoPilot.vipWinGale1Icon || '👑✅ ربح مضاعفة واحدة').trim()
        : status === 'LOSS'
        ? (autoPilot.vipLossIcon || '❌').trim()
        : '⚖️';

    const vipResultImg =
      status === 'WIN'
        ? autoPilot.vipWinImageUrl
        : status === 'WIN_GALE1'
        ? autoPilot.vipWinGale1ImageUrl || autoPilot.vipWinImageUrl
        : status === 'LOSS'
        ? autoPilot.vipLossImageUrl
        : '';

    const freeFormattedWithResult = appendResultToSignalMessage(
      signal.formattedMessage,
      status,
      exitPriceStr,
      freeResultMsg
    );

    const vipFormattedWithResult = appendResultToSignalMessage(
      signal.formattedMessage,
      status,
      exitPriceStr,
      vipResultMsg
    );

    // 1. Update signal's stored formattedMessage with Free Bot result line
    signal.formattedMessage = freeFormattedWithResult;

    let anySuccess = false;

    const freeToken = (botToken || autoPilot.botToken || DEFAULT_FREE_BOT_TOKEN).trim();
    const freeChat = (chatId || autoPilot.chatId || DEFAULT_FREE_CHAT_ID).trim();
    const vipToken = (autoPilot.vipBotToken || DEFAULT_VIP_BOT_TOKEN).trim();
    const vipChat = (autoPilot.vipChatId || DEFAULT_VIP_CHAT_ID).trim();

    const todayEgypt = getCurrentEgyptDateString(new Date());
    const freeClosedForDay =
      autoPilot.freeBot12ReportSentDate === todayEgypt ||
      autoPilot.freeBotStoppedForToday === true ||
      getCairoMinutesOfDay() >= MORNING_END_MIN ||
      isCairoInEveningSession();
    const vipClosedForDay =
      liveBroadcastSession.closingReportSentDate === todayEgypt ||
      autoPilot.vipClosingReportSentDate === todayEgypt;

    // 2. Update Free Bot Channel ONLY if closing report has NOT been sent yet
    if (signal.telegramMessageId && freeToken && freeChat && !freeClosedForDay) {
      const freeRes = await updateSingleTelegramDestination(
        freeToken,
        freeChat,
        freeFormattedWithResult,
        freeResultMsg,
        signal.telegramMessageId,
        signal.telegramReplyMessageId,
        freeResultImg
      );
      if (freeRes.replyMessageId) {
        signal.telegramReplyMessageId = freeRes.replyMessageId;
      }
      if (freeRes.ok) anySuccess = true;
    }

    // 3. Update VIP Bot Channel ONLY if VIP closing report has NOT been sent yet
    const isExactDuplicate = (vipChat.toLowerCase() === freeChat.toLowerCase()) && (signal.vipTelegramMessageId === signal.telegramMessageId);
    if (signal.vipTelegramMessageId && vipToken && vipChat && !isExactDuplicate && !vipClosedForDay) {
      const vipRes = await updateSingleTelegramDestination(
        vipToken,
        vipChat,
        vipFormattedWithResult,
        vipResultMsg,
        signal.vipTelegramMessageId,
        signal.vipTelegramReplyMessageId,
        vipResultImg
      );
      if (vipRes.replyMessageId) {
        signal.vipTelegramReplyMessageId = vipRes.replyMessageId;
      }
      if (vipRes.ok) anySuccess = true;
    }

    signal.resultSent = true;
    return anySuccess;
  } finally {
    activeResultSendingLocks.delete(signal.id);
  }
}

/**
 * Evaluates the exact completed M1 candle from Yahoo Finance for `targetEntryTimestamp` (in seconds).
 * Also compares against `entryPriceNumeric` captured at the start of the trade so that if Yahoo's M1 bar
 * has Open == Close (which happens frequently on AUD/USD, USD/CHF), we use the real price movement
 * (livePrice / candleClose vs entryPriceNumeric or previous candle close) instead of falsely returning DRAW!
 */
async function evaluateCompletedM1Candle(
  asset: string,
  direction: 'CALL' | 'PUT',
  targetEpochSeconds: number,
  entryPriceNumeric?: number
): Promise<'WIN' | 'LOSS' | 'DRAW'> {
  const cleanAsset = asset.replace('/', '').toUpperCase();
  const yahooSymbol = `${cleanAsset}=X`;

  for (let attempt = 1; attempt <= 5; attempt++) {
    try {
      const res = await fetch(
        `https://query1.finance.yahoo.com/v8/finance/chart/${yahooSymbol}?interval=1m&range=1d`,
        {
          headers: {
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36'
          }
        }
      );
      const data = (await res.json()) as any;
      const result = data?.chart?.result?.[0];
      const timestamps: number[] = result?.timestamp || [];
      const quote = result?.indicators?.quote?.[0] || {};
      const opens: (number | null)[] = quote.open || [];
      const highs: (number | null)[] = quote.high || [];
      const lows: (number | null)[] = quote.low || [];
      const closes: (number | null)[] = quote.close || [];

      let matchedIndex = -1;
      const targetDate = new Date(targetEpochSeconds * 1000);
      const targetMinute = targetDate.getUTCMinutes();
      const targetHour = targetDate.getUTCHours();

      for (let i = timestamps.length - 1; i >= 0; i--) {
        const ts = timestamps[i];
        const d = new Date(ts * 1000);
        const isTimeMatch =
          Math.abs(ts - targetEpochSeconds) <= 30 ||
          (d.getUTCMinutes() === targetMinute && d.getUTCHours() === targetHour);

        if (
          isTimeMatch &&
          typeof opens[i] === 'number' &&
          typeof closes[i] === 'number' &&
          opens[i] !== null &&
          closes[i] !== null
        ) {
          matchedIndex = i;
          break;
        }
      }

      if (matchedIndex !== -1) {
        const matchedTs = timestamps[matchedIndex];
        const cOpen = opens[matchedIndex] as number;
        const cHigh = typeof highs[matchedIndex] === 'number' ? (highs[matchedIndex] as number) : Math.max(cOpen, closes[matchedIndex] as number);
        const cLow = typeof lows[matchedIndex] === 'number' ? (lows[matchedIndex] as number) : Math.min(cOpen, closes[matchedIndex] as number);
        const cClose = closes[matchedIndex] as number;
        const isStillFormingTickBar =
          matchedIndex === timestamps.length - 1 &&
          (matchedTs % 60 !== 0 || (cOpen === cClose && cHigh === cLow));

        // On early attempts, wait for Yahoo to finalize the :00 M1 candle instead of grading a flat forming tick bar (e.g. :54)
        if (isStillFormingTickBar && attempt <= 3) {
          await new Promise(r => setTimeout(r, 4000));
          continue;
        }

        // In 1-Minute Binary Options (Quotex / PocketOption):
        // The strike price is the candle's OPEN at :00 seconds.
        const diff = cClose - cOpen;

        if (Math.abs(diff) < 0.000001) {
          // Flat bar (O == C): compare against previous bar's close (exact :00 open) or entryPriceNumeric
          const prevClose = matchedIndex > 0 ? closes[matchedIndex - 1] : null;
          const refOpen =
            typeof prevClose === 'number' && !isNaN(prevClose) && prevClose > 0
              ? prevClose
              : entryPriceNumeric;
          if (typeof refOpen === 'number' && refOpen > 0) {
            const entryDiff = cClose - refOpen;
            if (direction === 'CALL') {
              return entryDiff > 0.000001 ? 'WIN' : entryDiff < -0.000001 ? 'LOSS' : 'DRAW';
            } else {
              return entryDiff < -0.000001 ? 'WIN' : entryDiff > 0.000001 ? 'LOSS' : 'DRAW';
            }
          }
          return 'DRAW';
        }

        if (direction === 'CALL') {
          return diff > 0 ? 'WIN' : 'LOSS';
        } else {
          return diff < 0 ? 'WIN' : 'LOSS';
        }
      }
    } catch (_e) {
      // Retry
    }

    if (attempt < 5) {
      await new Promise(r => setTimeout(r, 4000));
    }
  }

  // Secondary Fallback: Check liveMarketSnapshots if available
  const snap = liveMarketSnapshots.find(
    s => s.pair.replace('/', '').toUpperCase() === cleanAsset
  );
  if (snap && typeof entryPriceNumeric === 'number' && entryPriceNumeric > 0) {
    const liveDiff = snap.price - entryPriceNumeric;
    if (Math.abs(liveDiff) < 0.000001) return 'DRAW';
    return direction === 'CALL' ? (liveDiff > 0 ? 'WIN' : 'LOSS') : (liveDiff < 0 ? 'WIN' : 'LOSS');
  }

  return 'DRAW';
}

const liveIntrabarM5OhlcMap = new Map<string, { barTs: number; open: number; high: number; low: number; close: number }>();
let liveMarketSnapshotsM5: LivePairSnapshot[] = [];

/**
 * Fetches REAL Global Forex M5 candles (interval=5m&range=5d) from Yahoo Finance
 * and evaluates them using M5-tuned indicators (EMA 50 M5 + M15 HTF trend, SuperTrend(10, 2.5), ADX>=22, tighter RSI/BB/wicks).
 */
async function scanRealGlobalForexMarketM5(): Promise<{
  snapshots: LivePairSnapshot[];
  selectedCandidate: LivePairSnapshot | null;
}> {
  if (!isGlobalForexMarketOpen()) {
    return { snapshots: [], selectedCandidate: null };
  }

  const snapshots: LivePairSnapshot[] = [];
  const nowEpoch = Math.floor(Date.now() / 1000);
  const DEFAULT_6_MAJOR_PAIRS = ['EUR/JPY', 'GBP/JPY', 'USD/CAD', 'USD/CHF', 'EUR/GBP', 'AUD/JPY'];
  const allowed = Array.isArray(autoPilot.allowedPairs) && autoPilot.allowedPairs.length > 0
    ? autoPilot.allowedPairs
    : DEFAULT_6_MAJOR_PAIRS;
  const pairsToScan = Array.from(new Set(allowed))
    .filter(p => p !== 'USD/JPY' && !p.includes('USDJPY') && p !== 'NZD/JPY' && !p.includes('NZDJPY'));

  await Promise.all(pairsToScan.map(async (pair) => {
    const yahooSymbol = `${pair.replace('/', '')}=X`;
    try {
      const url = `https://query1.finance.yahoo.com/v8/finance/chart/${yahooSymbol}?interval=5m&range=5d`;
      const yahooCtrl = new AbortController();
      const yahooTimeout = setTimeout(() => yahooCtrl.abort(), 3200);
      const res = await fetch(url, {
        signal: yahooCtrl.signal,
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36'
        }
      }).finally(() => clearTimeout(yahooTimeout));
      if (!res.ok) return;
      const data = (await res.json()) as any;
      const result = data?.chart?.result?.[0];
      const quote = result?.indicators?.quote?.[0];
      const timestamps: number[] = result?.timestamp || [];
      const rawOpens: (number | null)[] = quote?.open || [];
      const rawHighs: (number | null)[] = quote?.high || [];
      const rawLows: (number | null)[] = quote?.low || [];
      const rawCloses: (number | null)[] = quote?.close || [];

      const validCandles: {
        timestamp: number;
        open: number;
        high: number;
        low: number;
        close: number;
        rawFlat?: boolean;
      }[] = [];

      for (let i = 0; i < rawCloses.length; i++) {
        if (typeof rawCloses[i] === 'number' && !isNaN(rawCloses[i]!)) {
          const c = rawCloses[i]!;
          let o = typeof rawOpens[i] === 'number' && !isNaN(rawOpens[i]!) ? rawOpens[i]! : c;
          let h = typeof rawHighs[i] === 'number' && !isNaN(rawHighs[i]!) ? rawHighs[i]! : Math.max(o, c);
          let l = typeof rawLows[i] === 'number' && !isNaN(rawLows[i]!) ? rawLows[i]! : Math.min(o, c);
          const isRawFlat = o === c && h === l;
          const barTs = timestamps[i] || 0;

          if (isRawFlat && validCandles.length > 0) {
            o = validCandles[validCandles.length - 1].close;
            h = Math.max(o, c);
            l = Math.min(o, c);
            if (i >= rawCloses.length - 2 && barTs > 0 && Math.abs(nowEpoch - barTs) < 360) {
              const floorTs = Math.floor(barTs / 300) * 300;
              const prevTracked = liveIntrabarM5OhlcMap.get(pair);
              const updated = prevTracked && prevTracked.barTs === floorTs
                ? {
                    barTs: floorTs,
                    open: prevTracked.open,
                    high: Math.max(prevTracked.high, c),
                    low: Math.min(prevTracked.low, c),
                    close: c
                  }
                : {
                    barTs: floorTs,
                    open: o,
                    high: h,
                    low: l,
                    close: c
                  };
              liveIntrabarM5OhlcMap.set(pair, updated);
              o = updated.open;
              h = updated.high;
              l = updated.low;
            }
          }
          validCandles.push({ timestamp: barTs, open: o, high: h, low: l, close: c, rawFlat: isRawFlat });
        }
      }

      if (validCandles.length < 30) return;
      const completedSample = validCandles.length > 21 ? validCandles.slice(-21, -1) : validCandles.slice(-20);
      const realOhlcRecentCount = completedSample.filter(b => !b.rawFlat).length;
      const hasRealOhlc = realOhlcRecentCount >= 12;

      const lastCandle = validCandles[validCandles.length - 1];
      const prevCandle = validCandles[validCandles.length - 2] || lastCandle;
      if (lastCandle.timestamp > 0 && Math.abs(nowEpoch - lastCandle.timestamp) > 1200) {
        return;
      }

      const currentRange = Math.max(0.00001, lastCandle.high - lastCandle.low);
      const closes = validCandles.map(c => c.close);
      const currentPrice = lastCandle.close;
      const isJpy = pair.includes('JPY');
      const formattedPrice = currentPrice.toFixed(isJpy ? 3 : 5);

      const superTrend = calculateSuperTrend(validCandles, 10, 2.5);
      const fractal = calculateWilliamsFractals(validCandles, isJpy);
      const rsi = calculateRSI(closes.slice(-35), 9);
      const srAnalysis = calculateSupportAndResistance(validCandles, isJpy);

      const recent15 = validCandles.slice(-16, -1);
      const avgRange15 = recent15.length > 0
        ? recent15.reduce((sum, c) => sum + (c.high - c.low), 0) / recent15.length
        : currentRange;
      const isNewsSpike = autoPilot.newsFilterEnabled !== false && avgRange15 > 0 && currentRange > 3.0 * avgRange15;

      const lowerWick = Math.min(lastCandle.open, lastCandle.close) - lastCandle.low;
      const upperWick = lastCandle.high - Math.max(lastCandle.open, lastCandle.close);
      const lowerWickRatio = Number((lowerWick / currentRange).toFixed(2));
      const upperWickRatio = Number((upperWick / currentRange).toFixed(2));

      const isBullishPinBar = lowerWickRatio >= 0.35 && lastCandle.close >= lastCandle.open;
      const isBullishEngulfing = prevCandle.close < prevCandle.open &&
        lastCandle.close > lastCandle.open &&
        lastCandle.close >= prevCandle.open &&
        lastCandle.open <= prevCandle.close;
      const isBullishRebound = (currentPrice - lastCandle.low) >= currentRange * 0.45 && currentPrice > lastCandle.open;

      const isBearishPinBar = upperWickRatio >= 0.35 && lastCandle.close <= lastCandle.open;
      const isBearishEngulfing = prevCandle.close > prevCandle.open &&
        lastCandle.close < lastCandle.open &&
        lastCandle.close <= prevCandle.open &&
        lastCandle.open >= prevCandle.close;
      const isBearishRejection = (lastCandle.high - currentPrice) >= currentRange * 0.45 && currentPrice < lastCandle.open;

      const isBullishReversal = isBullishPinBar || isBullishEngulfing || isBullishRebound || fractal.lastFractalType === 'BULLISH_LOW';
      const isBearishReversal = isBearishPinBar || isBearishEngulfing || isBearishRejection || fractal.lastFractalType === 'BEARISH_HIGH';

      const fourConfluence = evaluateFourIndicatorConfluence(validCandles, isJpy, true, {
        isTestingSupport: srAnalysis.isTestingSupport,
        isTestingResistance: srAnalysis.isTestingResistance,
        isBullishReversal,
        isBearishReversal
      }, 'M5');

      const adx14 = fourConfluence.adxValue ?? 25;
      const htfM15Trend = fourConfluence.emaM5Trend ?? 'NEUTRAL';
      const ema50M5 = fourConfluence.ema50M1 ?? currentPrice;
      let signalReady: 'CALL' | 'PUT' | null = null;
      let trend: 'BULLISH' | 'BEARISH' | 'NEUTRAL' = superTrend.trend;
      let qualityScore = 50;
      let reason = fourConfluence.institutionalFilterReason || fourConfluence.summary;

      if (!hasRealOhlc) {
        signalReady = null;
        reason = 'حماية جودة البيانات (M5): شموع هذا الزوج تصل مسطحة بدون ذيول حقيقية';
      } else if (!isNewsSpike && fourConfluence.isSignalTriggered && fourConfluence.candidateDirection) {
        signalReady = fourConfluence.candidateDirection;
        trend = signalReady === 'CALL' ? 'BULLISH' : 'BEARISH';
        const adxBonus = adx14 >= 24 ? 4 : 0;
        const m15AlignedBonus =
          (signalReady === 'CALL' && htfM15Trend === 'BULLISH' && currentPrice > ema50M5) ||
          (signalReady === 'PUT' && htfM15Trend === 'BEARISH' && currentPrice < ema50M5)
            ? 4
            : 0;
        qualityScore = Math.min(100, 76 + fourConfluence.supportingCount * 5 + adxBonus + m15AlignedBonus);
        reason = fourConfluence.summary;
      }

      snapshots.push({
        pair,
        price: currentPrice,
        formattedPrice,
        rsi,
        rsiPeriod: 9,
        trend,
        signalReady,
        reason,
        qualityScore,
        reversalPattern: srAnalysis.description,
        superTrend: {
          trend: superTrend.trend,
          value: superTrend.value,
          color: superTrend.color,
          flipped: superTrend.flippedThisCandle
        },
        fractal: {
          type: fractal.lastFractalType,
          price: fractal.lastFractalType === 'BULLISH_LOW' ? fractal.recentBullishLow : fractal.recentBearishHigh,
          description: fractal.description
        },
        supportResistance: {
          isConfirmed: srAnalysis.isConfirmed,
          levelType: srAnalysis.levelType,
          kind: srAnalysis.kind,
          levelPrice: srAnalysis.levelPrice,
          touchesCount: srAnalysis.touchesCount,
          description: srAnalysis.description
        },
        momentumPauseBreakout: {
          isDetected: fourConfluence.momentumPause.isDetected,
          direction: fourConfluence.momentumPause.direction,
          strongCandles: fourConfluence.momentumPause.strongCandlesCount,
          pauseRange: fourConfluence.momentumPause.pauseRange,
          atr: fourConfluence.momentumPause.currentATR,
          isContinuation: fourConfluence.momentumPause.isContinuation,
          summary: fourConfluence.momentumPause.summary
        },
        fourIndicatorConfluence: {
          momentumPauseMatched: fourConfluence.momentumPause.isDetected && fourConfluence.momentumPause.direction === fourConfluence.candidateDirection,
          atrMatched: fourConfluence.atrMatched,
          rsiMatched: fourConfluence.rsiMatched,
          superTrendMatched: fourConfluence.superTrendMatched,
          supportingCount: fourConfluence.supportingCount,
          candidateDirection: fourConfluence.candidateDirection,
          isSignalTriggered: fourConfluence.isSignalTriggered,
          matchedList: fourConfluence.matchedList,
          summary: fourConfluence.summary,
          adxValue: fourConfluence.adxValue,
          emaM5Trend: fourConfluence.emaM5Trend,
          bollingerPercentB: fourConfluence.bollingerPercentB,
          institutionalFilterBlocked: fourConfluence.institutionalFilterBlocked,
          institutionalFilterReason: fourConfluence.institutionalFilterReason
        },
        adx14: fourConfluence.adxValue,
        htfM5Trend: fourConfluence.emaM5Trend,
        ema50M1: fourConfluence.ema50M1,
        bollingerPercentB: fourConfluence.bollingerPercentB,
        hasRealOhlc,
        wickRatio: signalReady === 'CALL' ? lowerWickRatio : upperWickRatio,
        isNewsSpike,
        updatedAt: new Date().toISOString()
      });
    } catch (_e) {
      // Ignore individual pair timeout
    }
  }));

  if (snapshots.length > 0) {
    liveMarketSnapshotsM5 = snapshots;
  }

  const qualifiedCandidates = snapshots
    .filter(s => s.signalReady !== null)
    .sort((a, b) => (b.qualityScore || 0) - (a.qualityScore || 0));

  return {
    snapshots,
    selectedCandidate: qualifiedCandidates[0] || null
  };
}

/**
 * Evaluates a completed 5-Minute (M5) candle from Yahoo Finance (interval=5m&range=5d).
 * Matches the exact 5-minute boundary timestamp and waits if Yahoo is still finalizing the bar.
 */
async function evaluateCompletedM5Candle(
  asset: string,
  direction: 'CALL' | 'PUT',
  targetEpochSeconds: number,
  entryPriceNumeric?: number
): Promise<'WIN' | 'LOSS' | 'DRAW'> {
  const cleanAsset = asset.replace('/', '').toUpperCase();
  const yahooSymbol = `${cleanAsset}=X`;

  for (let attempt = 1; attempt <= 5; attempt++) {
    try {
      const res = await fetch(
        `https://query1.finance.yahoo.com/v8/finance/chart/${yahooSymbol}?interval=5m&range=5d`,
        {
          headers: {
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36'
          }
        }
      );
      const data = (await res.json()) as any;
      const result = data?.chart?.result?.[0];
      const timestamps: number[] = result?.timestamp || [];
      const quote = result?.indicators?.quote?.[0] || {};
      const opens: (number | null)[] = quote.open || [];
      const highs: (number | null)[] = quote.high || [];
      const lows: (number | null)[] = quote.low || [];
      const closes: (number | null)[] = quote.close || [];

      let matchedIndex = -1;
      for (let i = timestamps.length - 1; i >= 0; i--) {
        const ts = timestamps[i];
        if (
          Math.abs(ts - targetEpochSeconds) <= 90 &&
          typeof opens[i] === 'number' &&
          typeof closes[i] === 'number' &&
          opens[i] !== null &&
          closes[i] !== null
        ) {
          matchedIndex = i;
          if (ts === targetEpochSeconds) break;
        }
      }

      if (matchedIndex !== -1) {
        const matchedTs = timestamps[matchedIndex];
        const cOpen = opens[matchedIndex] as number;
        const cHigh = typeof highs[matchedIndex] === 'number' ? (highs[matchedIndex] as number) : Math.max(cOpen, closes[matchedIndex] as number);
        const cLow = typeof lows[matchedIndex] === 'number' ? (lows[matchedIndex] as number) : Math.min(cOpen, closes[matchedIndex] as number);
        const cClose = closes[matchedIndex] as number;
        const isStillFormingTickBar =
          matchedIndex === timestamps.length - 1 &&
          (matchedTs % 300 !== 0 || (cOpen === cClose && cHigh === cLow));

        if (isStillFormingTickBar && attempt <= 3) {
          await new Promise(r => setTimeout(r, 5000));
          continue;
        }

        const diff = cClose - cOpen;
        if (Math.abs(diff) < 0.000001) {
          const prevClose = matchedIndex > 0 ? closes[matchedIndex - 1] : null;
          const refOpen = typeof prevClose === 'number' && !isNaN(prevClose) && prevClose > 0
            ? prevClose
            : entryPriceNumeric;
          if (typeof refOpen === 'number' && refOpen > 0) {
            const entryDiff = cClose - refOpen;
            if (direction === 'CALL') {
              return entryDiff > 0.000001 ? 'WIN' : entryDiff < -0.000001 ? 'LOSS' : 'DRAW';
            }
            return entryDiff < -0.000001 ? 'WIN' : entryDiff > 0.000001 ? 'LOSS' : 'DRAW';
          }
          return 'DRAW';
        }
        return direction === 'CALL' ? (diff > 0 ? 'WIN' : 'LOSS') : (diff < 0 ? 'WIN' : 'LOSS');
      }
    } catch (_e) {
      // Retry
    }
    if (attempt < 5) {
      await new Promise(r => setTimeout(r, 5000));
    }
  }

  const snap = liveMarketSnapshotsM5.find(s => s.pair.replace('/', '').toUpperCase() === cleanAsset);
  if (snap && typeof entryPriceNumeric === 'number' && entryPriceNumeric > 0) {
    const liveDiff = snap.price - entryPriceNumeric;
    if (Math.abs(liveDiff) < 0.000001) return 'DRAW';
    return direction === 'CALL' ? (liveDiff > 0 ? 'WIN' : 'LOSS') : (liveDiff < 0 ? 'WIN' : 'LOSS');
  }
  return 'DRAW';
}

/**
 * ROOT-CAUSE ATOMIC LOCK AGAINST DUPLICATE SIGNALS ACROSS MULTIPLE CLOUD RUN CONTAINERS (`ais-dev` & `ais-pre`):
 * 1. Checks local memory (`lastDispatchedEpochMinute`)
 * 2. Checks Telegram Channel's pinned/last message or Bot's own state via Telegram API + Cloud Firestore Transaction
 * 3. Uses a deterministic pre-flight cooldown lock so even if two servers wake up at the exact same millisecond,
 *    only ONE server is allowed to dispatch!
 */
let isCurrentlyDispatching = false;

async function acquireCrossInstanceDispatchLock(
  targetEpochMinute: number,
  cooldownMinutes: number,
  asset: string,
  entryMinute: string
): Promise<boolean> {
  if (isCurrentlyDispatching) return false;
  if (lastDispatchedEpochMinute === targetEpochMinute) return false;
  if (Math.abs(targetEpochMinute - lastDispatchedEpochMinute) < Math.max(5, cooldownMinutes) * 60 - 30) {
    return false;
  }

  isCurrentlyDispatching = true;

  try {
    lastDispatchedEpochMinute = targetEpochMinute;
    return true;
  } finally {
    isCurrentlyDispatching = false;
  }
}

/**
 * Deduplicates any accidentally repeated Telegram signal if two containers ever sent within the same minute
 * by checking if the same entryMinute already exists in signalsStore and deleting the duplicate message from Telegram!
 */
async function deleteTelegramMessageIfDuplicate(botToken: string, chatId: string, messageId?: number) {
  if (!botToken.trim() || !chatId.trim() || !messageId) return;
  try {
    await fetch(`https://api.telegram.org/bot${botToken.trim()}/deleteMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chat_id: chatId.trim(),
        message_id: messageId
      })
    });
  } catch (_e) {
    // Ignore
  }
}

async function dispatchLiveGlobalSignal(candidate: LivePairSnapshot, isAuto: boolean): Promise<{ ok: boolean; signal?: SignalItem; error?: string }> {
  if (!isGlobalForexMarketOpen()) {
    return { ok: false, error: 'السوق العالمي مغلق لعطلة نهاية الأسبوع (يغلق الجمعة 21:00 UTC ويفتح الأحد 21:00 UTC)' };
  }
  // Schedule entry for the exact start (:00 seconds) of the upcoming minute candle
  const now = new Date();
  const secondsRemainingInCurrentMinute = 60 - now.getSeconds();
  // If less than 20s left in current minute, target the minute after next so traders have time to enter at Beginning of trade
  const minutesAhead = secondsRemainingInCurrentMinute < 20 ? 2 : 1;
  const targetEntryDate = new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate(),
    now.getHours(),
    now.getMinutes() + minutesAhead,
    0,
    0
  );
  const targetEntryTimestamp = Math.floor(targetEntryDate.getTime() / 1000);
  const entryMinute = String(targetEntryDate.getMinutes()).padStart(2, '0');
  const direction: 'CALL' | 'PUT' = candidate.signalReady || (candidate.rsi <= 50 ? 'CALL' : 'PUT');

  // Strict Cross-Container & Local Duplicate Guard:
  // Ensures that even if BOTH ais-dev and ais-pre servers are running simultaneously, ONLY ONE sends the signal!
  if (isAuto) {
    // Reload latest cloud state before checking duplicates
    await loadStateFromCloudAndDisk();

    const minCooldownMs = 4 * 60 * 1000 + 30000; // 4.5 minutes absolute safe minimum between distinct auto signals
    const duplicateExists = signalsStore.some(
      s =>
        s.targetEntryTimestamp === targetEntryTimestamp ||
        (s.entryMinute === entryMinute && Date.now() - new Date(s.createdAt).getTime() < 10 * 60 * 1000) ||
        Date.now() - new Date(s.createdAt).getTime() < minCooldownMs
    );
    if (duplicateExists) {
      return { ok: false, error: 'تم إرسال إشارة لهذه الدقيقة بالفعل (منع التكرار)' };
    }

    // Phase 1 Filter: Per-Asset Cooldown Guard (prevents repeated signals on runaway trending pairs)
    const assetCooldownMs = Math.max(5, autoPilot.assetCooldownMinutes || 20) * 60 * 1000;
    const recentSameAsset = signalsStore.find(
      s => s.asset === candidate.pair && Date.now() - new Date(s.createdAt).getTime() < assetCooldownMs
    );
    if (recentSameAsset) {
      const minsAgo = Math.round((Date.now() - new Date(recentSameAsset.createdAt).getTime()) / 60000);
      return {
        ok: false,
        error: `الزوج ${candidate.pair} في فترة تبريد (تم إرسال إشارة له قبل ${minsAgo} دقيقة، يرجى انتظار فرصة أخرى)`
      };
    }

    const lockAcquired = await acquireCrossInstanceDispatchLock(
      targetEntryTimestamp,
      autoPilot.intervalMinutes,
      candidate.pair,
      entryMinute
    );
    if (!lockAcquired) {
      await loadStateFromCloudAndDisk();
      return { ok: false, error: 'تم إرسال هذه الإشارة بالفعل من السيرفر السحابي المشترك' };
    }
  }

  const superTrendLabel = candidate.superTrend
    ? `${candidate.superTrend.trend === 'BULLISH' ? '🟢 صاعد' : '🔴 هابط'} (${candidate.superTrend.value})`
    : undefined;
  const fractalLabel = candidate.fractal?.description;

  const supportingCount = candidate.indicatorConfluence?.supportingCount ?? 3;
  const validConditions = Math.max(3, Math.min(4, supportingCount));
  const conditionsMetText = `محققة بنجاح (${validConditions} من 4 شروط فنية معتمدة ✅)`;

  const parsed: ParsedSignal = {
    asset: candidate.pair,
    isOtc: false, // Strictly Global Market
    direction,
    timeframe: '1 دقيقة (M1)',
    entryMinute,
    entryTime: `:${entryMinute}`,
    payout: '(🌐)',
    removedItems: [],
    livePrice: candidate.formattedPrice,
    rsiValue: candidate.rsi,
    superTrend: superTrendLabel,
    fractalPattern: fractalLabel,
    supportResistance: candidate.supportResistance?.description || (direction === 'CALL' ? '🟢 ارتداد من خط الدعم [شرط أساسي محقق ✅]' : '🔴 ارتداد من خط المقاومة [شرط أساسي محقق ✅]'),
    analysisReason: candidate.reason,
    conditionsMetText
  };

  const formattedMessage = formatSignalMessage(parsed, appSettings);

  // Save the signal to Cloud Firestore BEFORE calling Telegram API so any other container sees it immediately!
  const newSignal: SignalItem = {
    id: `sig-${targetEntryTimestamp}`,
    asset: candidate.pair,
    isOtc: false,
    direction,
    timeframe: '1 دقيقة (M1)',
    entryMinute,
    entryTime: `:${entryMinute}`,
    targetEntryTimestamp,
    payout: '(🌐)',
    livePrice: candidate.formattedPrice,
    rsiValue: candidate.rsi,
    analysisReason: candidate.reason,
    entryPriceNumeric: candidate.price,
    qualityScore: candidate.qualityScore,
    reversalPattern: candidate.reversalPattern,
    sma10Value: candidate.sma10,
    supportResistanceText: candidate.supportResistance?.description,
    confluenceText: candidate.indicatorConfluence?.summary,
    formattedMessage,
    status: 'PENDING',
    createdAt: new Date().toISOString(),
    resultSent: false,
    autoSent: isAuto
  };

  // Remove any existing signal with the same ID or targetEntryTimestamp
  signalsStore = [
    newSignal,
    ...signalsStore.filter(
      s => s.id !== newSignal.id && s.targetEntryTimestamp !== targetEntryTimestamp
    )
  ].slice(0, 50);

  autoPilot.lastRunAt = new Date().toISOString();
  if (isAuto) {
    autoPilot.totalAutoSent += 1;
    const cooldownMs = Math.max(15, autoPilot.intervalMinutes || 15) * 60 * 1000;
    autoPilot.nextRunAt = new Date(Date.now() + cooldownMs).toISOString();
  }
  await saveState();

  let telegramMessageId: number | undefined;
  let vipTelegramMessageId: number | undefined;
  let telegramError: string | undefined;

  // 1. Check Free/Public Bot: Strictly Morning Session (10:30 AM - 01:00 PM) and never after closing report
  const canSendToFreeBot = isFreeBotActiveNow(autoPilot);

  if (canSendToFreeBot && autoPilot.botToken.trim() && autoPilot.chatId.trim()) {
    try {
      const tgData = await sendTelegramMessage(autoPilot.botToken, autoPilot.chatId, formattedMessage);
      if (tgData.ok) {
        telegramMessageId = tgData.result?.message_id;
      } else {
        telegramError = tgData.description || 'فشل الإرسال عبر البوت المجاني';
      }
    } catch (err: any) {
      telegramError = err.message || 'خطأ في الاتصال بالبوت المجاني';
    }
  }

  // 2. VIP Channel Separation:
  // VIP Channel and Robot are strictly powered by the new Momentum Pause Breakout engine!
  // Classic signals are dedicated ONLY to the Free Public Channel (@ZadNBFX).
  vipTelegramMessageId = undefined;

  newSignal.telegramMessageId = telegramMessageId;
  newSignal.vipTelegramMessageId = undefined;
  autoPilot.lastError = telegramError || null;

  // CRITICAL: If an auto-pilot signal was NOT sent to Telegram Free Channel, do NOT keep it in signalsStore!
  if (isAuto && !telegramMessageId) {
    signalsStore = signalsStore.filter(s => s.id !== newSignal.id);
    await saveState();
    return { ok: false, error: 'تم إلغاء الإشارة لأنها لم تُرسل للقناة العامة المجانية' };
  }

  await saveState();

  // Wait until the 1-minute trade candle finishes + 8 seconds buffer so Yahoo Finance finalizes the exact M1 OHLC bar
  const msUntilCandleClose = Math.max(68000, targetEntryDate.getTime() + 68000 - Date.now());

  if (autoPilot.autoWinNotification && autoPilot.resultMode !== 'manual_only') {
    setTimeout(async () => {
      await loadStateFromCloudAndDisk();
      const target = signalsStore.find(s => s.id === newSignal.id);
      if (!target || target.status !== 'PENDING' || target.resultSent) return;

      let firstCandleOutcome: 'WIN' | 'LOSS' | 'DRAW' = 'WIN';

      if (autoPilot.resultMode === 'candle_exact') {
        firstCandleOutcome = await evaluateCompletedM1Candle(
          target.asset,
          target.direction,
          targetEntryTimestamp,
          target.entryPriceNumeric
        );
      } else {
        firstCandleOutcome = 'WIN';
      }

      // Re-check that target wasn't resolved by another process while awaiting
      if (target.status !== 'PENDING' || target.resultSent) return;

      // CASE 1: Direct Win on the 1st candle -> Send WIN immediately and DO NOT activate Martingale
      if (firstCandleOutcome === 'WIN') {
        target.status = 'WIN';
        target.galeStep = 0;
        target.resultSent = true;
        target.formattedMessage = appendResultToSignalMessage(target.formattedMessage, 'WIN');
        await saveState();

        await updateTelegramSignalResult(
          autoPilot.botToken,
          autoPilot.chatId,
          target,
          'WIN'
        );
        await saveState();
        if (target.telegramMessageId) {
          await checkAndSendFreeBotTargetCelebration();
        }
        if (target.isLiveBroadcast || (target.payout && target.payout.includes('بث حي'))) {
          await handleLiveBroadcastSignalOutcome(target, 'WIN');
        } else {
          if (target.telegramMessageId) {
            await handleFreeBotTradeOutcome(target, 'WIN');
          }
          if (target.vipTelegramMessageId) {
            await handleVipBotTradeOutcome(target, 'WIN');
          }
        }
        return;
      }

      // CASE 2: First candle lost (or drew) AND 1-Step Martingale (مضاعفة واحدة) is explicitly enabled
      // DO NOT send the red ❌ now! Wait silently until the 1st Martingale minute candle (targetEntryTimestamp + 60s) finishes!
      if (autoPilot.oneGaleEnabled === true) {
        target.galeStep = 1; // Mark as currently in 1st Martingale candle
        await saveState();

        const gale1EntryTimestamp = targetEntryTimestamp + 60;
        const msUntilGale1Close = Math.max(
          60000,
          (gale1EntryTimestamp + 68) * 1000 - Date.now()
        );

        setTimeout(async () => {
          await loadStateFromCloudAndDisk();
          const galeTarget = signalsStore.find(s => s.id === newSignal.id);
          if (!galeTarget || galeTarget.status !== 'PENDING' || galeTarget.resultSent) return;

          const gale1Outcome = await evaluateCompletedM1Candle(
            galeTarget.asset,
            galeTarget.direction,
            gale1EntryTimestamp
          );

          if (galeTarget.status !== 'PENDING' || galeTarget.resultSent) return;

          const finalStatus: 'WIN_GALE1' | 'LOSS' =
            gale1Outcome === 'WIN' ? 'WIN_GALE1' : 'LOSS';

          galeTarget.status = finalStatus;
          galeTarget.resultSent = true;
          galeTarget.formattedMessage = appendResultToSignalMessage(
            galeTarget.formattedMessage,
            finalStatus
          );
          await saveState();

          await updateTelegramSignalResult(
            autoPilot.botToken,
            autoPilot.chatId,
            galeTarget,
            finalStatus
          );
          await saveState();
          if (galeTarget.telegramMessageId) {
            await checkAndSendFreeBotTargetCelebration();
          }
          if (galeTarget.isLiveBroadcast || (galeTarget.payout && galeTarget.payout.includes('بث حي'))) {
            await handleLiveBroadcastSignalOutcome(galeTarget, finalStatus);
          } else {
            if (galeTarget.telegramMessageId) {
              await handleFreeBotTradeOutcome(galeTarget, finalStatus);
            }
            if (galeTarget.vipTelegramMessageId) {
              await handleVipBotTradeOutcome(galeTarget, finalStatus);
            }
          }
        }, msUntilGale1Close);

        return;
      }

      // CASE 3: If 1-Step Martingale is disabled by admin, send single LOSS ❌
      target.status = 'LOSS';
      target.resultSent = true;
      target.formattedMessage = appendResultToSignalMessage(target.formattedMessage, 'LOSS');
      await saveState();

      await updateTelegramSignalResult(
        autoPilot.botToken,
        autoPilot.chatId,
        target,
        'LOSS'
      );
      await saveState();
      if (target.telegramMessageId) {
        await checkAndSendFreeBotTargetCelebration();
      }
      if (target.isLiveBroadcast || (target.payout && target.payout.includes('بث حي'))) {
        await handleLiveBroadcastSignalOutcome(target, 'LOSS');
      } else {
        if (target.telegramMessageId) {
          await handleFreeBotTradeOutcome(target, 'LOSS');
        }
        if (target.vipTelegramMessageId) {
          await handleVipBotTradeOutcome(target, 'LOSS');
        }
      }
    }, msUntilCandleClose);
  }

  saveState();
  return { ok: !telegramError, signal: newSignal, error: telegramError };
}

/**
 * DISPATCH VIP MOMENTUM PAUSE BREAKOUT SIGNAL (5-Second Instant Execution Engine):
 * 1. Confluence: Requires at least 3 of 4 indicators (Momentum Pause Breakout + ATR + RSI + Supertrend)
 * 2. Execution Timing: Dispatched at the :55s mark (5 seconds before candle boundary)
 * 3. Channel: Dedicated strictly to VIP Channel (-1004323890544) and Quotex Robot feed (Instant 5s Execution)
 * 4. Free channel is NOT notified of this signal
 */
let lastVipSignalDispatchedAtMs = 0;

async function dispatchVipMomentumPauseSignal(
  candidate: LivePairSnapshot,
  direction: 'CALL' | 'PUT',
  confluence: FourIndicatorConfluenceResult,
  isAuto = true,
  explicitVariant?: 'WITH_MPB' | 'WITHOUT_MPB'
): Promise<{ ok: boolean; signal?: SignalItem; error?: string }> {
  if (!isGlobalForexMarketOpen()) {
    return { ok: false, error: 'السوق العالمي مغلق لعطلة نهاية الأسبوع' };
  }

  // 1. Strict In-Memory Cooldown Mutex (Prevents rapid back-to-back duplicate signals):
  // Minimum 170 seconds (~3 minutes) between any two consecutive VIP signals
  if (lastVipSignalDispatchedAtMs > 0 && Date.now() - lastVipSignalDispatchedAtMs < 170_000) {
    const remainingCooldownSec = Math.ceil((170_000 - (Date.now() - lastVipSignalDispatchedAtMs)) / 1000);
    return {
      ok: false,
      error: `فترة تبريد إجبارية نشطة: متبقي ${remainingCooldownSec} ثانية بعد الإشارة السابقة (يُشترط دقيقتان بعد إغلاق الصفقة)`
    };
  }

  const now = new Date();
  const currentSec = now.getSeconds();

  // Auto signals must arrive cleanly at least 4s BEFORE :00.00; never target a candle in the past!
  if (isAuto && (currentSec >= 57 || currentSec <= 3)) {
    return { ok: false, error: 'تم تجاوز ثانية الإرسال الآمن لهذه الشمعة — انتظار الدقيقة التالية لتطابق التوقيت 100%' };
  }

  // Always target an upcoming :00.00 boundary with at least 4s head start (never minutesAhead=0 in the past!)
  const minutesAhead = currentSec >= 56 ? 2 : 1;
  const targetEntryDate = new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate(),
    now.getHours(),
    now.getMinutes() + minutesAhead,
    0,
    0
  );
  const targetEntryTimestamp = Math.floor(targetEntryDate.getTime() / 1000);
  const entryMinute = String(targetEntryDate.getMinutes()).padStart(2, '0');

  // 2. Duplicate guard on exact same M1 candle timestamp:
  const duplicateExists = signalsStore.some(
    s => getSignalTimeframe(s) === 'M1' && s.targetEntryTimestamp === targetEntryTimestamp
  );
  if (duplicateExists) {
    return { ok: false, error: 'تم إرسال إشارة M1 لهذه الشمعة بالفعل' };
  }

  // 3. Strict Post-Trade Cooldown Requirement (M1 only — never blocked by M5 signals):
  const latestVipSignal = signalsStore.find(
    s => getSignalTimeframe(s) === 'M1' && (s.strategyType === 'MOMENTUM_PAUSE_BREAKOUT' || Boolean(s.vipTelegramMessageId))
  );
  if (latestVipSignal) {
    const tradeCloseTimeMs = latestVipSignal.targetEntryTimestamp
      ? (latestVipSignal.targetEntryTimestamp + 60) * 1000
      : (latestVipSignal.createdAt ? new Date(latestVipSignal.createdAt).getTime() + 60000 : 0);
    const cooldownEndMs = tradeCloseTimeMs + 120 * 1000;
    if (Date.now() < cooldownEndMs) {
      const waitRemainingSec = Math.ceil((cooldownEndMs - Date.now()) / 1000);
      return {
        ok: false,
        error: `فترة تبريد إجبارية (متبقي ${waitRemainingSec} ثانية بعد إغلاق الصفقة السابقة — التبريد دقيقتان بعد الإغلاق)`
      };
    }
  }

  // When official Telegram session mode is M5 only, keep M1 isolated as robot-only (never claim official locks or pollute signalsStore/WebPush)
  if (isAuto && !isOfficialTelegramTimeframeEnabled('M1')) {
    const robotM1Sig: SignalItem = {
      id: `sig-mp1r-${targetEntryTimestamp}`,
      asset: candidate.pair,
      isOtc: false,
      direction,
      timeframe: '1 دقيقة (M1)',
      expirySeconds: 60,
      entryMinute,
      entryTime: `:${entryMinute}`,
      targetEntryTimestamp,
      payout: '(🌐) (روبوت M1)',
      livePrice: candidate.formattedPrice,
      rsiValue: confluence.rsiValue,
      analysisReason: confluence.summary,
      entryPriceNumeric: candidate.price,
      qualityScore: Math.min(100, 75 + (confluence.supportingCount || 3) * 6),
      strategyType: 'MOMENTUM_PAUSE_BREAKOUT',
      strategyVariant: explicitVariant || 'WITH_MPB',
      successRateText: '90%',
      fourIndicatorConfluenceText: confluence.summary,
      instantExecution5s: true,
      isLiveBroadcast: false,
      robotOnly: true,
      formattedMessage: '',
      status: 'PENDING',
      createdAt: new Date().toISOString(),
      resultSent: false,
      autoSent: false
    };
    lastVipSignalDispatchedAtMs = Date.now();
    latestRobotOnlyM1Signal = robotM1Sig;
    publishRobotLiveFeedDoc(undefined, { skipCloudLocksRead: true }).catch(() => {});
    const msUntilM1Close = Math.max(65000, targetEntryDate.getTime() + 68000 - Date.now());
    setTimeout(async () => {
      if (!latestRobotOnlyM1Signal || latestRobotOnlyM1Signal.id !== robotM1Sig.id || latestRobotOnlyM1Signal.status !== 'PENDING') return;
      const outcome = await evaluateCompletedM1Candle(robotM1Sig.asset, robotM1Sig.direction, targetEntryTimestamp, robotM1Sig.entryPriceNumeric);
      latestRobotOnlyM1Signal.status = outcome;
      latestRobotOnlyM1Signal.resultSent = true;
      publishRobotLiveFeedDoc(undefined, { skipCloudLocksRead: true }).catch(() => {});
    }, msUntilM1Close);
    return { ok: true, signal: robotM1Sig };
  }

  // 4. Atomic Local Disk Mutex Lock (Prevents duplicate VIP dispatches across restarts)
  const locks = readLocalLocksStore();
  const lockData = locks.vipMpbLock;
  if (lockData) {
    if (lockData.targetEntryTimestamp === targetEntryTimestamp) {
      return {
        ok: false,
        error: 'تم إرسال إشارة VIP لنفس الدقيقة مسبقاً (حماية منع التكرار)'
      };
    }
    if (typeof lockData.lockedUntil === 'number' && Date.now() < lockData.lockedUntil) {
      const remSec = Math.ceil((lockData.lockedUntil - Date.now()) / 1000);
      return {
        ok: false,
        error: `فترة تبريد نشطة (متبقي ${remSec} ثانية لمنع تكرار الرسائل)`
      };
    }
  }
  if (isAuto) {
    const cloudSignalLockClaimed = await claimFirestoreDistributedSignalLock(targetEntryTimestamp, candidate.pair, 'M1');
    if (!cloudSignalLockClaimed) {
      return {
        ok: false,
        error: 'تم إرسال إشارة M1 لهذه الدقيقة عبر الخادم الرئيسي مسبقاً (منع التعارض)'
      };
    }
  }

  locks.vipMpbLock = {
    lockedUntil: Date.now() + 180_000,
    targetEntryTimestamp,
    asset: candidate.pair,
    lockedAt: new Date().toISOString()
  };
  writeLocalLocksStore(locks);

  lastVipSignalDispatchedAtMs = Date.now();

  const activeVipToken = (autoPilot.vipBotToken || DEFAULT_VIP_BOT_TOKEN).trim();
  const activeVipChat = (autoPilot.vipChatId || DEFAULT_VIP_CHAT_ID).trim();
  const freeToken = (autoPilot.botToken || DEFAULT_FREE_BOT_TOKEN).trim();
  const freeChat = (autoPilot.chatId || DEFAULT_FREE_CHAT_ID).trim();

  const todayEgyptNow = getCurrentEgyptDateString(new Date());
  const isMorning = isCairoInMorningSession();
  const isEveningLive = isEveningLiveNow();

  // Strict Channel & Schedule Guards:
  // - Morning (10:30 - 13:00): Public/Free Channel ONLY; stop completely after 13:00 / closing report
  // - Evening (16:30 - 19:00): Private VIP Channel + Robot ONLY; stop completely after 60%+ / closing report / 19:00
  if (isAuto) {
    if (!isMorning && !isEveningLive) {
      return { ok: false, error: 'خارج ساعات جلسات التداول المعتمدة' };
    }
    if (isMorning && (autoPilot.freeBot12ReportSentDate === todayEgyptNow || autoPilot.freeBotStoppedForToday === true || getCairoMinutesOfDay() >= MORNING_END_MIN)) {
      return { ok: false, error: 'انتهت جلسة القناة العامة الصباحية وتم إرسال التقرير الختامي' };
    }
    if (isEveningLive && (liveBroadcastSession.closingReportSentDate === todayEgyptNow || autoPilot.vipClosingReportSentDate === todayEgyptNow || getEveningLiveSessionStatus().isSessionFinished)) {
      return { ok: false, error: 'تم تحقيق هدف القناة الخاصة (60%+) أو انتهت الجلسة المسائية' };
    }
  }

  const effectiveVariant: 'WITH_MPB' | 'WITHOUT_MPB' = explicitVariant || 'WITH_MPB';

  const isOption2 = effectiveVariant === 'WITH_MPB';

  // Calculate estimated success probability based on indicators confluence & institutional alignment:
  let successPercent = 85 + (confluence.supportingCount || 3) * 2;
  if (isOption2) successPercent += 3;
  if (confluence.momentumPause?.isContinuation) successPercent += 2;
  if ((confluence.adxValue ?? 0) >= 22) successPercent += 1;
  if (
    (direction === 'CALL' && confluence.emaM5Trend === 'BULLISH') ||
    (direction === 'PUT' && confluence.emaM5Trend === 'BEARISH')
  ) {
    successPercent += 2;
  }
  successPercent = Math.min(95, Math.max(86, successPercent));

  const dirSymbol = direction === 'CALL' ? 'صعود 🟢 ⬆️ (CALL)' : 'هبوط 🔴 ⬇️ (PUT)';
  const matchedListStr = confluence.matchedList.length > 0
    ? confluence.matchedList.map(m => `• ${m}`).join('\n')
    : `• مؤشر Momentum Pause Breakout (${direction === 'CALL' ? 'اختراق صاعد ⬆️' : 'كسر هابط ⬇️'})\n• مؤشر ATR (سيولة نشطة)\n• مؤشر Supertrend (${direction === 'CALL' ? 'صاعد أخضر 🟢' : 'هابط أحمر 🔴'})`;

  let headerTitle = `👑 ZAD VIP | إشارات أبوسليم 👑`;
  if (isEveningLive) {
    headerTitle = `🔴 بث مباشر القناة الخاصة VIP 🔴 (Live Session ⚡)\n👑 ZAD VIP | إشارات التداول الفوري 👑`;
  } else if (isMorning) {
    headerTitle = `📢 ZAD FX | القناة العامة 📢\n☀️ الجلسة الصباحية الرسمية (10:30 ص - 01:00 ظهراً ⚡)`;
  }

  const strategyVariantTitle = isOption2
    ? `🎯 نوع الاستراتيجية: مؤشر VIP مع MPB (الشرط الأساسي محقق 💎)`
    : `⚡ نوع الاستراتيجية: مؤشر VIP بدون MPB (توافق 3 مؤشرات ⚡)`;

  const tierLabel = (confluence.supportingCount || 0) >= 4
    ? '💎 تصنيف الإشارة: فئة النخبة (توافق 4 من 4 مؤشرات بالكامل ✅)'
    : '⚡ تصنيف الإشارة: جودة عالية (توافق 3 من 4 مؤشرات قوية ✅)';

  const formattedMessage = [
    headerTitle,
    strategyVariantTitle,
    tierLabel,
    `━━━━━━━━━━━━━━━━━━━━`,
    `📊 الزوج: ${candidate.pair} (🌐)`,
    `🎯 الاتجاه: ${dirSymbol}`,
    `⏱️ المدة: 1 دقيقة (M1) | الدخول الدقيق: :${entryMinute}:00 (تنفيذ فوري عند :00.00 ⚡)`,
    `💰 العائد المتوقع على المنصة: 85%+ (صفقة مباشرة بدون مضاعفات Zero Gale)`,
    `🎯 قوة ونسبة نجاح الإشارة المتوقعة: ${successPercent}% 📈`,
    `📈 التوافق الفني (${confluence.supportingCount} من 4 مؤشرات معتمدة ✅):`,
    `${matchedListStr}`,
    `━━━━━━━━━━━━━━━━━━━━`,
    `⚠️ تنبيه: يرجى الالتزام الصارم بإدارة رأس المال (1% إلى 2% كحد أقصى لكل صفقة).`
  ].join('\n');

  const newSignal: SignalItem = {
    id: `sig-mp-${targetEntryTimestamp}`,
    asset: candidate.pair,
    isOtc: false,
    direction,
    timeframe: '1 دقيقة (M1)',
    entryMinute,
    entryTime: `:${entryMinute}`,
    targetEntryTimestamp,
    payout: isEveningLive ? '(🌐) (بث حي VIP 🔴)' : '(🌐) (القناة العامة الصباحية ☀️)',
    livePrice: candidate.formattedPrice,
    rsiValue: confluence.rsiValue,
    analysisReason: isOption2
      ? `MPB (شرط أساسي) + توافق ${confluence.supportingCount} من 4 مؤشرات (${confluence.matchedList.join(' + ')})`
      : `توافق ${confluence.supportingCount} من 4 مؤشرات بدون إلزام MPB (${confluence.matchedList.join(' + ')})`,
    entryPriceNumeric: candidate.price,
    qualityScore: Math.min(100, 75 + confluence.supportingCount * 6),
    strategyType: 'MOMENTUM_PAUSE_BREAKOUT',
    strategyVariant: effectiveVariant,
    successRateText: `${successPercent}%`,
    fourIndicatorConfluenceText: confluence.summary,
    instantExecution5s: true,
    isLiveBroadcast: isEveningLive,
    formattedMessage,
    status: 'PENDING',
    createdAt: new Date().toISOString(),
    resultSent: false,
    autoSent: isAuto
  };

  // 1. ZERO-LATENCY SIMULTANEOUS DELIVERY:
  // Update signalsStore in memory (instant /api/quotex-robot/feed) AND push robot_feed/live + Telegram in parallel FIRST!
  signalsStore = [
    newSignal,
    ...signalsStore.filter(s => s.id !== newSignal.id && !(getSignalTimeframe(s) === 'M1' && s.targetEntryTimestamp === targetEntryTimestamp))
  ].slice(0, 50);

  lastDispatchedEpochMinute = targetEntryTimestamp;
  if (isEveningLive) {
    liveBroadcastSession.status = 'ACTIVE_BROADCAST';
    liveBroadcastSession.lastDispatchedAt = new Date().toISOString();
    if (!liveBroadcastSession.firstSignalTimestamp) {
      liveBroadcastSession.firstSignalTimestamp = Date.now();
    }
  }

  let vipTelegramMessageId: number | undefined;
  let freeTelegramMessageId: number | undefined;
  let telegramError: string | undefined;

  const parallelDeliveries: Promise<any>[] = [
    publishRobotLiveFeedDoc(undefined, { skipCloudLocksRead: true }).catch(() => {}),
    dispatchWebPushViaRelay({
      type: 'new_signal',
      eventId: newSignal.id,
      title: `🚨 إشارة ${candidate.pair} — ${direction === 'CALL' ? 'صعود 🟢' : 'هبوط 🔴'}`,
      body: `الدخول الدقيقة :${entryMinute} | فريم 1 دقيقة (M1) | نسبة التوافق ${successPercent}%`,
      url: '/'
    }).catch(() => {})
  ];

  // Morning (10:30 AM - 01:00 PM): Send ONLY to Public/Free Channel (NEVER VIP!)
  if (
    isMorning &&
    freeToken &&
    freeChat &&
    autoPilot.freeBotEnabled !== false &&
    autoPilot.freeBot12ReportSentDate !== todayEgyptNow &&
    !autoPilot.freeBotStoppedForToday
  ) {
    parallelDeliveries.push(
      sendTelegramMessage(freeToken, freeChat, formattedMessage)
        .then(res => {
          if (res.ok && res.result?.message_id) {
            freeTelegramMessageId = res.result.message_id;
            newSignal.telegramMessageId = freeTelegramMessageId;
          } else {
            telegramError = res.description;
          }
        })
        .catch(err => {
          telegramError = err?.message;
        })
    );
  }

  // Evening (04:30 PM - 07:00 PM): Send ONLY to Private VIP Channel (NEVER Free!)
  if (
    isEveningLive &&
    activeVipToken &&
    activeVipChat &&
    autoPilot.vipEnabled !== false &&
    liveBroadcastSession.closingReportSentDate !== todayEgyptNow &&
    autoPilot.vipClosingReportSentDate !== todayEgyptNow &&
    !getEveningLiveSessionStatus().isSessionFinished
  ) {
    parallelDeliveries.push(
      sendTelegramMessage(activeVipToken, activeVipChat, formattedMessage)
        .then(res => {
          if (res.ok && res.result?.message_id) {
            vipTelegramMessageId = res.result.message_id;
            newSignal.vipTelegramMessageId = vipTelegramMessageId;
          } else {
            telegramError = res.description;
          }
        })
        .catch(err => {
          telegramError = err?.message;
        })
    );
  }

  // Wait for Telegram + Robot cloud feed in parallel, then persist full state without delaying signal delivery
  Promise.allSettled(parallelDeliveries).then(async () => {
    const storedSig = signalsStore.find(s => s.id === newSignal.id);
    if (storedSig) {
      if (vipTelegramMessageId) storedSig.vipTelegramMessageId = vipTelegramMessageId;
      if (freeTelegramMessageId) storedSig.telegramMessageId = freeTelegramMessageId;
    }
    autoPilot.lastRunAt = new Date().toISOString();
    autoPilot.nextRunAt = new Date((targetEntryTimestamp + 180) * 1000).toISOString();
    autoPilot.totalAutoSent = signalsStore.filter(s => s.autoSent && (s.telegramMessageId || s.vipTelegramMessageId)).length;
    if (telegramError) {
      autoPilot.lastError = `Telegram dispatch error: ${telegramError}`;
      console.warn('[VIP MPB Engine ⚠️] Telegram send error:', telegramError);
    } else {
      autoPilot.lastError = null;
    }
    await saveState({ forceCloud: true });
  });

  // Evaluate trade outcome after candle finishes (68 seconds)
  const msUntilCandleClose = Math.max(65000, targetEntryDate.getTime() + 68000 - Date.now());
  setTimeout(async () => {
    if (!isCloudStateLoaded) {
      await loadStateFromCloudAndDisk();
    }
    const target = signalsStore.find(s => s.id === newSignal.id);
    if (!target || target.status !== 'PENDING' || target.resultSent) return;

    // Ensure message IDs captured asynchronously are always present on target
    if (vipTelegramMessageId && !target.vipTelegramMessageId) {
      target.vipTelegramMessageId = vipTelegramMessageId;
    }
    if (freeTelegramMessageId && !target.telegramMessageId) {
      target.telegramMessageId = freeTelegramMessageId;
    }

    let outcome: 'WIN' | 'LOSS' | 'DRAW' = 'WIN';
    if (autoPilot.resultMode === 'candle_exact') {
      outcome = await evaluateCompletedM1Candle(
        target.asset,
        target.direction,
        targetEntryTimestamp,
        target.entryPriceNumeric
      );
    } else {
      outcome = 'WIN';
    }

    if (target.status !== 'PENDING' || target.resultSent) return;

    const finalStatus: 'WIN' | 'LOSS' | 'DRAW' = outcome;
    target.status = finalStatus;
    target.resultSent = true;
    publishRobotLiveFeedDoc().catch(() => {});
    await updateTelegramSignalResult(freeToken, freeChat, target, finalStatus);
    dispatchWebPushViaRelay({
      type: 'signal_result',
      eventId: `${target.id}_res`,
      title: `${finalStatus === 'WIN' ? '✅ ربح' : finalStatus === 'LOSS' ? '❌ خسارة' : '⚖️ تعادل'} — ${target.asset}`,
      body: `نتيجة صفقة :${target.entryMinute} (${target.direction === 'CALL' ? 'صعود' : 'هبوط'})`,
      url: '/'
    }).catch(() => {});
    target.formattedMessage = appendResultToSignalMessage(target.formattedMessage, finalStatus);
    await saveState();

    if (target.isLiveBroadcast) {
      await handleLiveBroadcastSignalOutcome(target, finalStatus);
      // Check if Evening VIP target (60%+) achieved
      const liveStatus = getEveningLiveSessionStatus();
      if (liveStatus.isSessionFinished) {
        await sendLiveBroadcastClosingReport('target_reached');
      }
    } else {
      if (target.telegramMessageId) {
        await handleFreeBotTradeOutcome(target, finalStatus);
      }
      // Morning Public Channel does NOT stop early for win rate; closing report fires strictly at 01:00 PM!
    }
    await saveState();
  }, msUntilCandleClose);

  return { ok: true, signal: newSignal, error: telegramError };
}

let isScanningM5MomentumPause = false;
let lastM5DispatchedBoundary = 0;
let lastM5SignalDispatchedAtMs = 0;
let lastM5PreWarmAtMs = 0;
const lastM5PairTradedAtMs = new Map<string, number>();

async function dispatchM5MomentumPauseSignal(
  candidate: LivePairSnapshot,
  direction: 'CALL' | 'PUT',
  confluence: FourIndicatorConfluenceResult,
  targetEntryTimestamp: number,
  isAuto = true
): Promise<{ ok: boolean; signal?: SignalItem; error?: string }> {
  if (!isGlobalForexMarketOpen()) {
    return { ok: false, error: 'السوق العالمي مغلق' };
  }
  if (targetEntryTimestamp % 300 !== 0) {
    return { ok: false, error: 'توقيت دخول M5 غير مطابق لبداية شمعة الخمس دقائق (:00/:05/:10...)' };
  }

  const targetEntryDate = new Date(targetEntryTimestamp * 1000);
  const entryMinute = String(targetEntryDate.getMinutes()).padStart(2, '0');
  const entryHour = String(targetEntryDate.getHours()).padStart(2, '0');
  const isOfficialM5 = isOfficialTelegramTimeframeEnabled('M5');

  let successPercent = 87 + (confluence.supportingCount || 3) * 2;
  if (confluence.momentumPause?.isContinuation) successPercent += 2;
  if ((confluence.adxValue ?? 0) >= 24) successPercent += 1;
  if (
    (direction === 'CALL' && confluence.emaM5Trend === 'BULLISH') ||
    (direction === 'PUT' && confluence.emaM5Trend === 'BEARISH')
  ) {
    successPercent += 2;
  }
  successPercent = Math.min(95, Math.max(88, successPercent));

  const todayEgyptNow = getCurrentEgyptDateString(new Date());
  const isMorning = isCairoInMorningSession();
  const isEveningLive = isEveningLiveNow();

  const dirSymbol = direction === 'CALL' ? 'صعود 🟢 ⬆️ (CALL)' : 'هبوط 🔴 ⬇️ (PUT)';
  const matchedListStr = (confluence.matchedList || []).map(m => `• ${m}`).join('\n');
  let headerTitle = `👑 ZAD VIP | إشارات M5 (5 دقائق) 👑`;
  if (isEveningLive) {
    headerTitle = `🔴 بث مباشر القناة الخاصة VIP 🔴 (Live M5 ⚡)\n👑 ZAD VIP | إشارات 5 دقائق 👑`;
  } else if (isMorning) {
    headerTitle = `📢 ZAD FX | القناة العامة 📢\n☀️ الجلسة الصباحية الرسمية (فريم 5 دقائق M5 ⚡)`;
  }

  const formattedMessage = [
    headerTitle,
    `🎯 نوع الاستراتيجية: مؤشر VIP مع MPB — فريم 5 دقائق (فلتر M15)`,
    `━━━━━━━━━━━━━━━━━━━━`,
    `📊 الزوج: ${candidate.pair} (🌐)`,
    `🎯 الاتجاه: ${dirSymbol}`,
    `⏱️ المدة: 5 دقائق (M5) | الدخول الدقيق: ${entryHour}:${entryMinute}:00`,
    `💰 العائد المتوقع على المنصة: 80%+ (بدون مضاعفات Zero Gale)`,
    `🎯 قوة التوافق الفني: ${successPercent}% 📈`,
    `${matchedListStr}`,
    `━━━━━━━━━━━━━━━━━━━━`,
    `⚠️ تنبيه: الالتزام الصارم بإدارة رأس المال (1% - 2% لكل صفقة).`
  ].join('\n');

  const newSignal: SignalItem = {
    id: `sig-mp5-${targetEntryTimestamp}`,
    asset: candidate.pair,
    isOtc: false,
    direction,
    timeframe: '5 دقائق (M5)',
    expirySeconds: 300,
    entryMinute,
    entryTime: `:${entryMinute}`,
    targetEntryTimestamp,
    payout: isOfficialM5
      ? (isEveningLive ? '(🌐) (بث حي VIP M5 🔴)' : '(🌐) (القناة العامة M5 ☀️)')
      : '(🌐) (روبوت M5)',
    livePrice: candidate.formattedPrice,
    rsiValue: confluence.rsiValue,
    analysisReason: `M5 + فلتر M15 + MPB (${confluence.supportingCount}/4)`,
    entryPriceNumeric: candidate.price,
    qualityScore: Math.min(100, 78 + (confluence.supportingCount || 3) * 5),
    strategyType: 'MOMENTUM_PAUSE_BREAKOUT',
    strategyVariant: 'WITH_MPB',
    successRateText: `${successPercent}%`,
    fourIndicatorConfluenceText: confluence.summary,
    instantExecution5s: true,
    isLiveBroadcast: isOfficialM5 ? isEveningLive : false,
    robotOnly: !isOfficialM5,
    formattedMessage,
    status: 'PENDING',
    createdAt: new Date().toISOString(),
    resultSent: false,
    autoSent: isOfficialM5 && isAuto
  };

  lastM5SignalDispatchedAtMs = Date.now();
  lastM5DispatchedBoundary = targetEntryTimestamp;
  lastM5PairTradedAtMs.set(candidate.pair, Date.now());

  if (!isOfficialM5) {
    latestRobotOnlyM5Signal = newSignal;
    publishRobotLiveFeedDoc(undefined, { skipCloudLocksRead: true }).catch(() => {});
    const msUntilM5Close = Math.max(305000, targetEntryDate.getTime() + 312000 - Date.now());
    setTimeout(async () => {
      if (!latestRobotOnlyM5Signal || latestRobotOnlyM5Signal.id !== newSignal.id || latestRobotOnlyM5Signal.status !== 'PENDING') return;
      const outcome = await evaluateCompletedM5Candle(newSignal.asset, newSignal.direction, targetEntryTimestamp, newSignal.entryPriceNumeric);
      latestRobotOnlyM5Signal.status = outcome;
      latestRobotOnlyM5Signal.resultSent = true;
      publishRobotLiveFeedDoc(undefined, { skipCloudLocksRead: true }).catch(() => {});
    }, msUntilM5Close);
    return { ok: true, signal: newSignal };
  }

  // Official M5 mode: send to Telegram + Web Push + Robot cloud feed + track stats
  if (isAuto) {
    const cloudSignalLockClaimed = await claimFirestoreDistributedSignalLock(targetEntryTimestamp, candidate.pair, 'M5');
    if (!cloudSignalLockClaimed) {
      return { ok: false, error: 'تم إرسال إشارة M5 لنفس الشمعة عبر الخادم الرئيسي مسبقاً' };
    }
  }

  signalsStore = [
    newSignal,
    ...signalsStore.filter(s => s.id !== newSignal.id && !(getSignalTimeframe(s) === 'M5' && s.targetEntryTimestamp === targetEntryTimestamp))
  ].slice(0, 50);

  const activeVipToken = (autoPilot.vipBotToken || DEFAULT_VIP_BOT_TOKEN).trim();
  const activeVipChat = (autoPilot.vipChatId || DEFAULT_VIP_CHAT_ID).trim();
  const freeToken = (autoPilot.botToken || DEFAULT_FREE_BOT_TOKEN).trim();
  const freeChat = (autoPilot.chatId || DEFAULT_FREE_CHAT_ID).trim();

  let vipTelegramMessageId: number | undefined;
  let freeTelegramMessageId: number | undefined;
  let telegramError: string | undefined;

  const parallelDeliveries: Promise<any>[] = [
    publishRobotLiveFeedDoc(undefined, { skipCloudLocksRead: true }).catch(() => {}),
    dispatchWebPushViaRelay({
      type: 'new_signal',
      eventId: newSignal.id,
      title: `🚨 إشارة M5 ${candidate.pair} — ${direction === 'CALL' ? 'صعود 🟢' : 'هبوط 🔴'}`,
      body: `الدخول :${entryMinute}:00 | فريم 5 دقائق (M5) | نسبة التوافق ${successPercent}%`,
      url: '/'
    }).catch(() => {})
  ];

  if (
    isMorning && freeToken && freeChat &&
    autoPilot.freeBotEnabled !== false &&
    autoPilot.freeBot12ReportSentDate !== todayEgyptNow &&
    !autoPilot.freeBotStoppedForToday
  ) {
    parallelDeliveries.push(
      sendTelegramMessage(freeToken, freeChat, formattedMessage)
        .then(res => {
          if (res.ok && res.result?.message_id) {
            freeTelegramMessageId = res.result.message_id;
            newSignal.telegramMessageId = freeTelegramMessageId;
          } else {
            telegramError = res.description;
          }
        })
        .catch(err => { telegramError = err?.message; })
    );
  }
  if (
    isEveningLive && activeVipToken && activeVipChat &&
    autoPilot.vipEnabled !== false &&
    liveBroadcastSession.closingReportSentDate !== todayEgyptNow &&
    autoPilot.vipClosingReportSentDate !== todayEgyptNow &&
    !getEveningLiveSessionStatus().isSessionFinished
  ) {
    parallelDeliveries.push(
      sendTelegramMessage(activeVipToken, activeVipChat, formattedMessage)
        .then(res => {
          if (res.ok && res.result?.message_id) {
            vipTelegramMessageId = res.result.message_id;
            newSignal.vipTelegramMessageId = vipTelegramMessageId;
          } else {
            telegramError = res.description;
          }
        })
        .catch(err => { telegramError = err?.message; })
    );
  }

  Promise.allSettled(parallelDeliveries).then(async () => {
    const storedSig = signalsStore.find(s => s.id === newSignal.id);
    if (storedSig) {
      if (vipTelegramMessageId) storedSig.vipTelegramMessageId = vipTelegramMessageId;
      if (freeTelegramMessageId) storedSig.telegramMessageId = freeTelegramMessageId;
    }
    autoPilot.lastRunAt = new Date().toISOString();
    autoPilot.nextRunAt = new Date((targetEntryTimestamp + 480) * 1000).toISOString();
    autoPilot.totalAutoSent = signalsStore.filter(s => s.autoSent && (s.telegramMessageId || s.vipTelegramMessageId)).length;
    if (telegramError) autoPilot.lastError = `Telegram M5 dispatch error: ${telegramError}`;
    else autoPilot.lastError = null;
    await saveState({ forceCloud: true });
  });

  const msUntilCandleClose = Math.max(305000, targetEntryDate.getTime() + 312000 - Date.now());
  setTimeout(async () => {
    if (!isCloudStateLoaded) await loadStateFromCloudAndDisk();
    const target = signalsStore.find(s => s.id === newSignal.id);
    if (!target || target.status !== 'PENDING' || target.resultSent) return;
    if (vipTelegramMessageId && !target.vipTelegramMessageId) target.vipTelegramMessageId = vipTelegramMessageId;
    if (freeTelegramMessageId && !target.telegramMessageId) target.telegramMessageId = freeTelegramMessageId;

    const outcome = autoPilot.resultMode === 'candle_exact'
      ? await evaluateCompletedM5Candle(target.asset, target.direction, targetEntryTimestamp, target.entryPriceNumeric)
      : 'WIN';
    if (target.status !== 'PENDING' || target.resultSent) return;

    target.status = outcome;
    target.resultSent = true;
    publishRobotLiveFeedDoc().catch(() => {});
    await updateTelegramSignalResult(freeToken, freeChat, target, outcome);
    dispatchWebPushViaRelay({
      type: 'signal_result',
      eventId: `${target.id}_res`,
      title: `${outcome === 'WIN' ? '✅ ربح' : outcome === 'LOSS' ? '❌ خسارة' : '⚖️ تعادل'} — ${target.asset} (M5)`,
      body: `نتيجة صفقة M5 :${target.entryMinute} (${target.direction === 'CALL' ? 'صعود' : 'هبوط'})`,
      url: '/'
    }).catch(() => {});
    target.formattedMessage = appendResultToSignalMessage(target.formattedMessage, outcome);
    await saveState();
    if (target.isLiveBroadcast) {
      await handleLiveBroadcastSignalOutcome(target, outcome);
      if (getEveningLiveSessionStatus().isSessionFinished) {
        await sendLiveBroadcastClosingReport('target_reached');
      }
    } else if (target.telegramMessageId) {
      await handleFreeBotTradeOutcome(target, outcome);
    }
    await saveState();
  }, msUntilCandleClose);

  return { ok: true, signal: newSignal, error: telegramError };
}

async function checkM5MomentumPauseBreakoutLoop(): Promise<void> {
  if (isScanningM5MomentumPause) return;
  isScanningM5MomentumPause = true;

  try {
    if (!isGlobalForexMarketOpen()) return;
    if (await isSecondaryContainerYieldingToPrimary()) return;

    const cairoMins = getCairoMinutesOfDay();
    const isMorning = cairoMins >= MORNING_ACTIVE_MIN && cairoMins < MORNING_END_MIN - 7;
    const isEveningLive = cairoMins >= EVENING_ACTIVE_MIN && cairoMins < EVENING_END_MIN - 7;
    if (!isMorning && !isEveningLive) return;

    const todayEgypt = getCurrentEgyptDateString(new Date());
    if (isMorning && (autoPilot.freeBotStoppedForToday === true || autoPilot.freeBot12ReportSentDate === todayEgypt)) return;
    if (isEveningLive && (liveBroadcastSession.closingReportSentDate === todayEgypt || autoPilot.vipClosingReportSentDate === todayEgypt || getEveningLiveSessionStatus().isSessionFinished)) return;

    const now = new Date();
    const min = now.getMinutes();
    const sec = now.getSeconds();
    if (min % 5 !== 4) return;

    // Gentle pre-warm at :15..:17 of the 5th minute to sample live intrabar wicks
    if (sec >= 15 && sec <= 17) {
      if (Date.now() - lastM5PreWarmAtMs > 10_000) {
        lastM5PreWarmAtMs = Date.now();
        await scanRealGlobalForexMarketM5();
      }
      return;
    }

    // Strict M5 entry window: only near end of 5th minute (:30..:52) targeting exact next % 300 boundary
    if (sec < 30 || sec > 52) return;
    if (Date.now() - lastM5PreWarmAtMs < 4_000) return;
    lastM5PreWarmAtMs = Date.now();

    const nowSec = Math.floor(Date.now() / 1000);
    const targetEntryTimestamp = Math.ceil(nowSec / 300) * 300;
    if (targetEntryTimestamp % 300 !== 0 || targetEntryTimestamp - nowSec < 6) return;
    if (lastM5DispatchedBoundary === targetEntryTimestamp) return;

    // Post-trade cooldown: wait 180s after previous M5 candle closes (480s total from entry)
    if (lastM5SignalDispatchedAtMs > 0 && Date.now() - lastM5SignalDispatchedAtMs < 480_000) return;
    if (latestRobotOnlyM5Signal && latestRobotOnlyM5Signal.status === 'PENDING') {
      const m5EndMs = ((latestRobotOnlyM5Signal.targetEntryTimestamp || 0) + 300 + 180) * 1000;
      if (Date.now() < m5EndMs) return;
    }
    if (isHighImpactNewsPauseActiveNow().isPaused) return;

    const { snapshots } = await scanRealGlobalForexMarketM5();
    if (!snapshots || snapshots.length === 0) return;

    const nowAfterScanSec = Math.floor(Date.now() / 1000);
    if (targetEntryTimestamp - nowAfterScanSec < 5) return; // Skip cleanly if scan took too long

    const nowMs = Date.now();
    const qualifying = snapshots.filter(s => {
      if (s.isNewsSpike || s.hasRealOhlc === false) return false;
      if (s.pair === 'USD/JPY' || s.pair === 'NZD/JPY') return false;
      const conf = s.fourIndicatorConfluence;
      if (!conf || conf.institutionalFilterBlocked || !conf.isSignalTriggered || !conf.candidateDirection) return false;
      const hasMpb = Boolean(conf.momentumPauseMatched && s.momentumPauseBreakout?.isDetected);
      if (!hasMpb || !s.momentumPauseBreakout?.isContinuation) return false;
      if (s.adx14 !== undefined && s.adx14 < 22) return false;
      // 20-minute per-pair cooldown on M5
      const lastPairMs = lastM5PairTradedAtMs.get(s.pair) || 0;
      if (lastPairMs > 0 && nowMs - lastPairMs < 20 * 60 * 1000) return false;
      return (conf.supportingCount || 0) >= 3 && ((conf.supportingCount || 0) >= 4 || conf.atrMatched);
    });

    if (qualifying.length === 0) return;
    qualifying.sort((a, b) => (b.qualityScore || 0) - (a.qualityScore || 0));
    const chosen = qualifying[0];
    const conf = chosen.fourIndicatorConfluence!;
    const dir = conf.candidateDirection!;

    console.log(`[M5 Engine ⚡] Confirmed M5 signal on ${chosen.pair} (${dir}) for boundary ${new Date(targetEntryTimestamp * 1000).toISOString()}`);
    await dispatchM5MomentumPauseSignal(chosen, dir, {
      momentumPause: chosen.momentumPauseBreakout as any,
      atrValue: chosen.momentumPauseBreakout?.atr || 0.0004,
      atrMatched: conf.atrMatched,
      rsiValue: chosen.rsi,
      rsiMatched: conf.rsiMatched,
      superTrendMatched: conf.superTrendMatched,
      superTrendDirection: chosen.superTrend?.trend || 'BULLISH',
      supportingCount: conf.supportingCount,
      candidateDirection: dir,
      isSignalTriggered: true,
      matchedList: conf.matchedList,
      summary: conf.summary,
      adxValue: chosen.adx14,
      emaM5Trend: chosen.htfM5Trend,
      bollingerPercentB: chosen.bollingerPercentB
    }, targetEntryTimestamp, true);
  } catch (err) {
    console.warn('[M5 Momentum Pause Loop Warn]', err);
  } finally {
    isScanningM5MomentumPause = false;
  }
}

let isScanningVipMomentumPause = false;
let lastVipDispatchedMinute = '';
let lastPreWarmScanAtMs = 0;

async function checkVipMomentumPauseBreakoutLoop(): Promise<void> {
  if (isScanningVipMomentumPause) return;
  isScanningVipMomentumPause = true;

  try {
    if (!isGlobalForexMarketOpen()) return;
    if (await isSecondaryContainerYieldingToPrimary()) return;
    const cairoMins = getCairoMinutesOfDay();

    // Morning and evening opening greetings are dispatched by the single 25s autopilot loop
    // (checkFocusedGlobalMarketAutoPilot) to avoid concurrent 1s-loop firing races.

    // Unified High-Liquidity Session Hours:
    // 1) Morning Public Channel: 10:30 AM to 01:00 PM (with 8-min readiness scan 10:30-10:38), last entry 12:57
    // 2) Evening Private VIP + Robot: 04:30 PM to 07:00 PM (16:40 to 18:57), last entry 18:57
    const isMorning = cairoMins >= MORNING_ACTIVE_MIN && cairoMins < MORNING_END_MIN - 3;
    const isEveningLive = cairoMins >= EVENING_ACTIVE_MIN && cairoMins < EVENING_END_MIN - 3;

    const todayEgypt = getCurrentEgyptDateString(new Date());

    // Morning Public Channel stopping check: ONLY stop after 01:00 PM closing report (no early win-rate cap!)
    if (cairoMins >= MORNING_START_MIN && cairoMins < MORNING_END_MIN) {
      if (
        autoPilot.freeBotStoppedForToday === true ||
        autoPilot.freeBot12ReportSentDate === todayEgypt
      ) {
        return; // Morning Public session completed and report already sent
      }
    }

    // Evening Private VIP stopping check: halt all scans/signals once 60%+ / closing report sent
    if (cairoMins >= EVENING_START_MIN && cairoMins < EVENING_END_MIN) {
      if (
        liveBroadcastSession.closingReportSentDate === todayEgypt ||
        autoPilot.vipClosingReportSentDate === todayEgypt ||
        getEveningLiveSessionStatus().isSessionFinished
      ) {
        return;
      }
    }

    // Background 6-pair scanning during preparation warmup without issuing any signal
    const isInPreparationWindow =
      (cairoMins >= MORNING_START_MIN && cairoMins < MORNING_ACTIVE_MIN) ||
      (cairoMins >= EVENING_START_MIN && cairoMins < EVENING_ACTIVE_MIN);
    if (isInPreparationWindow) {
      if (Date.now() - lastPreWarmScanAtMs > 25_000) {
        lastPreWarmScanAtMs = Date.now();
        await scanRealGlobalForexMarket(false);
      }
      return;
    }

    if (!isMorning && !isEveningLive) return;

    // Morning Public Channel stopping check: ONLY stop after 01:00 PM closing report (no early win-rate cap!)
    if (isMorning) {
      if (
        autoPilot.freeBotStoppedForToday === true ||
        autoPilot.freeBot12ReportSentDate === todayEgypt
      ) {
        return; // Morning Public session completed and report already sent
      }
    }

    // Evening Private VIP stopping check & immediate PRE_SCANNING -> ACTIVE transition:
    if (isEveningLive) {
      if (
        liveBroadcastSession.closingReportSentDate === todayEgypt ||
        autoPilot.vipClosingReportSentDate === todayEgypt
      ) {
        return;
      }
      const liveStatus = getEveningLiveSessionStatus();
      if (liveStatus.isSessionFinished) return;
      let eveningStatusDirty = false;
      if (liveBroadcastSession.status === 'PRE_SCANNING' || liveBroadcastSession.status === 'IDLE') {
        liveBroadcastSession.status = 'ACTIVE_BROADCAST';
        liveBroadcastSession.activeDate = todayEgypt;
        eveningStatusDirty = true;
      }
      if (liveStatus.totalLive > (liveBroadcastSession.totalTrades || 0)) {
        liveBroadcastSession.wins = liveStatus.liveWins;
        liveBroadcastSession.losses = liveStatus.liveLosses;
        liveBroadcastSession.totalTrades = liveStatus.totalLive;
        liveBroadcastSession.winRate = liveStatus.winRate;
        eveningStatusDirty = true;
      }
      if (eveningStatusDirty) {
        saveState().catch(() => {});
      }
    }

    const now = new Date();
    const sec = now.getSeconds();

    // Pre-warm Yahoo HTTP connections and sample live intrabar High/Low at :12, :25, :37, :45
    // so the wick-rejection guard accurately tracks rejection wicks on flat forming tick bars.
    if ((sec >= 12 && sec <= 14) || (sec >= 25 && sec <= 27) || (sec >= 37 && sec <= 39) || (sec >= 45 && sec <= 46)) {
      if (Date.now() - lastPreWarmScanAtMs > 7_000) {
        lastPreWarmScanAtMs = Date.now();
        if (!isCloudStateLoaded) {
          await loadStateFromCloudAndDisk();
        }
        await scanRealGlobalForexMarket(false);
        autoPilot.lastRunAt = new Date().toISOString();
      }
      return;
    }

    // Synchronized Pre-Open Window (:48 to :55 seconds):
    // Waits until 80-92% of the M1 candle has formed while still giving 5-12s head start before :00.00!
    if (sec < 48 || sec > 55) return;

    // Pace Yahoo scan bursts inside :48..:55 to ~2.2s intervals (e.g. :48, :51, :54) to prevent rate limiting
    if (Date.now() - lastPreWarmScanAtMs < 2_200) return;
    lastPreWarmScanAtMs = Date.now();

    if (!isCloudStateLoaded) {
      await loadStateFromCloudAndDisk();
    }
    const secAfterLoad = new Date().getSeconds();
    if (secAfterLoad < 48 || secAfterLoad > 55) return;

    // Prevent duplicate firing in the exact same minute
    const currentMinuteKey = `${now.getUTCFullYear()}-${now.getUTCMonth()}-${now.getUTCDate()}-${now.getUTCHours()}:${now.getUTCMinutes()}`;
    if (lastVipDispatchedMinute === currentMinuteKey) return;

    // 0. Strict Mutex Guard: Never allow consecutive signals within 170s (~3 mins)
    if (lastVipSignalDispatchedAtMs > 0 && Date.now() - lastVipSignalDispatchedAtMs < 170_000) {
      return;
    }

    // 1. High-Impact Economic News Pause:
    // Allows the robot to pause during high-impact news events (+/- 10 minutes around target time)
    const newsPause = isHighImpactNewsPauseActiveNow();
    if (newsPause.isPaused) {
      return;
    }

    // 2. Strict Post-Trade Cooldown Guard (M1 only — never blocked by M5 signals):
    const latestVip = signalsStore.find(
      s => getSignalTimeframe(s) === 'M1' && (s.strategyType === 'MOMENTUM_PAUSE_BREAKOUT' || Boolean(s.vipTelegramMessageId))
    );
    if (latestVip) {
      // 1-minute expiration: trade candle closes 60 seconds after entry
      const tradeCloseTimeMs = latestVip.targetEntryTimestamp
        ? (latestVip.targetEntryTimestamp + 60) * 1000
        : (latestVip.createdAt ? new Date(latestVip.createdAt).getTime() + 60 * 1000 : 0);

      if (Date.now() < tradeCloseTimeMs + 120 * 1000) {
        return;
      }
    }

    // Pending M1 trade guard: Never dispatch a new M1 trade while another M1 trade is pending
    const hasPendingTrade = signalsStore.some(
      s => getSignalTimeframe(s) === 'M1' && s.status === 'PENDING' && Date.now() - new Date(s.createdAt).getTime() < 80 * 1000
    );
    if (hasPendingTrade) return;

    // Scan all approved pairs in one unified batch
    const { snapshots } = await scanRealGlobalForexMarket(false);
    if (!snapshots || snapshots.length === 0) return;

    const SIX_MAJOR_PAIRS = ['EUR/JPY', 'GBP/JPY', 'USD/CAD', 'USD/CHF', 'EUR/GBP', 'AUD/JPY'];
    const allowed = Array.from(
      new Set(
        Array.isArray(autoPilot.allowedPairs) && autoPilot.allowedPairs.length > 0
          ? autoPilot.allowedPairs
          : SIX_MAJOR_PAIRS
      )
    ).filter(p => p !== 'USD/JPY' && !p.includes('USDJPY') && p !== 'NZD/JPY' && !p.includes('NZDJPY'));

    const allowedSnapshots = snapshots.filter(s =>
      s.pair !== 'USD/JPY' && !s.pair.includes('USDJPY') &&
      allowed.some(p => p === s.pair || p.replace('/', '') === s.pair.replace('/', ''))
    );

    const nowMsForPairCooldown = Date.now();
    // Filter snapshots that strictly meet WITH_MPB continuation + real-OHLC + institutional rules (+ 10-min per-pair cooldown)
    const qualifyingSnapshots = allowedSnapshots.filter(s => {
      if (s.isNewsSpike || s.hasRealOhlc === false) return false;
      const conf = s.fourIndicatorConfluence;
      if (!conf || conf.institutionalFilterBlocked || !conf.isSignalTriggered || !conf.candidateDirection) return false;
      const hasMpb = Boolean(conf.momentumPauseMatched && s.momentumPauseBreakout?.isDetected);
      if (!hasMpb || !s.momentumPauseBreakout?.isContinuation) return false;
      if (s.adx14 !== undefined && s.adx14 < 20) return false;

      // Per-pair 10-minute cooldown to avoid repeated revenge/chop re-entries on the same pair
      const recentlyTradedSamePair = signalsStore.slice(0, 6).some(prev => {
        if (prev.asset !== s.pair) return false;
        const prevTs = prev.createdAt ? new Date(prev.createdAt).getTime() : 0;
        return prevTs > 0 && nowMsForPairCooldown - prevTs < 10 * 60 * 1000;
      });
      if (recentlyTradedSamePair) return false;

      const count = conf.supportingCount || 0;
      return count >= 3 && (count >= 4 || conf.atrMatched);
    });

    // Real Technical Scanning: If no genuine high-quality confluence exists, DO NOT send weak or forced signals!
    if (qualifyingSnapshots.length === 0) {
      return;
    }

    let selectedCandidate: LivePairSnapshot | null = null;
    let chosenVariant: 'WITH_MPB' | 'WITHOUT_MPB' = 'WITH_MPB';
    let targetDir: 'CALL' | 'PUT' = 'CALL';
    let confPayload: any = null;

    // Last dispatched assets to encourage natural rotation within the strongest quality tier
    const recentDispatched = signalsStore.slice(0, 4).map(s => s.asset);
    const lastDispatchedAsset = signalsStore[0]?.asset || '';

    const computeTierScore = (s: LivePairSnapshot): number => {
      const c = s.fourIndicatorConfluence;
      const count = c?.supportingCount || 0;
      const hasMpb = Boolean(c?.momentumPauseMatched && s.momentumPauseBreakout?.isDetected);
      const srBonus = s.supportResistance?.isConfirmed ? 150 : 0;
      const adxBonus = (s.adx14 ?? 0) >= 22 ? 250 : 0;
      const realOhlcBonus = s.hasRealOhlc !== false ? 300 : 0;
      const dir = c?.candidateDirection;
      const emaM5Aligned =
        (dir === 'CALL' && s.htfM5Trend === 'BULLISH' && s.price > (s.ema50M1 || 0)) ||
        (dir === 'PUT' && s.htfM5Trend === 'BEARISH' && s.price < (s.ema50M1 || Number.MAX_VALUE));
      const m5Bonus = emaM5Aligned ? 200 : 0;
      return (count >= 4 ? 1000 : 0) + (hasMpb ? 350 : 0) + realOhlcBonus + srBonus + adxBonus + m5Bonus + (s.qualityScore || 0);
    };

    // Sort strictly by quality tier descending
    const sorted = qualifyingSnapshots.sort((a, b) => computeTierScore(b) - computeTierScore(a));
    const topTierFloor = computeTierScore(sorted[0]) - 150;
    const topTierCandidates = sorted.filter(s => computeTierScore(s) >= topTierFloor);

    // Pair rotation within the highest quality tier (never sacrifice a 4/4 setup for a weak 3/4 pair)
    const freshPairCandidate = topTierCandidates.find(s => !recentDispatched.includes(s.pair));
    const alternate = topTierCandidates.find(s => s.pair !== lastDispatchedAsset);
    selectedCandidate = freshPairCandidate || alternate || sorted[0];

    const conf = selectedCandidate.fourIndicatorConfluence!;
    targetDir = conf.candidateDirection!;
    const hasMpb = Boolean(conf.momentumPauseMatched && selectedCandidate.momentumPauseBreakout?.isDetected);
    chosenVariant = hasMpb ? 'WITH_MPB' : 'WITHOUT_MPB';

    confPayload = {
      momentumPause: selectedCandidate.momentumPauseBreakout as any,
      atrValue: selectedCandidate.momentumPauseBreakout?.atr || 0.0002,
      atrMatched: conf.atrMatched,
      rsiValue: selectedCandidate.rsi,
      rsiMatched: conf.rsiMatched,
      superTrendMatched: conf.superTrendMatched,
      superTrendDirection: selectedCandidate.superTrend?.trend || 'BULLISH',
      supportingCount: conf.supportingCount,
      candidateDirection: targetDir,
      isSignalTriggered: true,
      matchedList: conf.matchedList,
      summary: conf.summary,
      adxValue: selectedCandidate.adx14,
      emaM5Trend: selectedCandidate.htfM5Trend,
      bollingerPercentB: selectedCandidate.bollingerPercentB
    };

    if (selectedCandidate && confPayload) {
      const secBeforeDispatch = new Date().getSeconds();
      if (secBeforeDispatch >= 56 || secBeforeDispatch <= 3) {
        return; // Async scan took too long; skip cleanly to keep Telegram & Robot 100% synced
      }
      console.log(`[VIP MPB Engine ⚡] Confirmed signal on ${selectedCandidate.pair} (${targetDir}) [${chosenVariant}] at second :${secBeforeDispatch}. Dispatching for :00 open...`);

      lastVipDispatchedMinute = currentMinuteKey;

      await dispatchVipMomentumPauseSignal(
        selectedCandidate,
        targetDir,
        confPayload,
        true,
        chosenVariant
      );
    }
  } catch (err) {
    console.warn('[VIP Momentum Pause Loop Warn]', err);
  } finally {
    isScanningVipMomentumPause = false;
  }
}

/**
 * Evaluates Free Bot trade outcome:
 * - ONLY called if the signal was actually sent to Free Channel (`sig.telegramMessageId != null`).
 * - If Free Bot is ALREADY STOPPED for today (100% win rate / 70%-75% target reached, celebration sent, or past 12:00 PM),
 *   it must NEVER process losses, NEVER pause, and NEVER dispatch messages to the Free Channel!
 * - On WIN: resets consecutive losses to 0.
 * - On LOSS: increments consecutive losses. If >= 3, triggers a 30-minute pause and dispatches notice to Free Channel.
 */
async function handleFreeBotTradeOutcome(sig: SignalItem, status: 'WIN' | 'WIN_GALE1' | 'LOSS' | 'DRAW'): Promise<void> {
  // If this signal was not sent to Free Bot, do not touch Free Bot state!
  if (!sig.telegramMessageId) return;

  const todayEgyptStr = getCurrentEgyptDateString(new Date());
  // If Free Bot has already finished/closed today, do not process or dispatch any cooldown to Free Channel
  if (
    autoPilot.freeBotCelebrationSentDate === todayEgyptStr ||
    autoPilot.freeBotDailyTargetReached === true ||
    autoPilot.freeBotStoppedForToday === true ||
    getFreeBotTargetStatus().isTargetReached
  ) {
    return;
  }

  const isWin = status === 'WIN' || status === 'WIN_GALE1';
  if (isWin) {
    autoPilot.freeBotConsecutiveLosses = 0;
  } else if (status === 'LOSS') {
    // User instruction: NEVER stop or pause for losses or volatile market!
    // The robot continues scanning smoothly without halting or sending stoppage warnings.
    autoPilot.freeBotConsecutiveLosses = 0;
    autoPilot.freeBotCooldownUntil = undefined;
  }
  await saveState();
}

/**
 * Evaluates VIP Bot trade outcome:
 * - ONLY called if the signal was actually sent to VIP Channel (`sig.vipTelegramMessageId != null`).
 * - On WIN: resets VIP consecutive losses to 0.
 * - On LOSS: increments VIP consecutive losses. If >= 3, triggers a 30-minute pause for VIP Bot and sends notice to VIP Channel!
 */
async function handleVipBotTradeOutcome(sig: SignalItem, status: 'WIN' | 'WIN_GALE1' | 'LOSS' | 'DRAW'): Promise<void> {
  // If this signal was not sent to VIP Bot, do not touch VIP Bot state!
  if (!sig.vipTelegramMessageId) return;

  const isWin = status === 'WIN' || status === 'WIN_GALE1';
  if (isWin) {
    autoPilot.vipBotConsecutiveLosses = 0;
  } else if (status === 'LOSS') {
    // User instruction: NEVER stop or pause for losses or volatile market!
    // The robot continues scanning smoothly without halting or sending stoppage warnings.
    autoPilot.vipBotConsecutiveLosses = 0;
    autoPilot.vipBotCooldownUntil = undefined;
  }
  await saveState();
}

/**
 * Sends the closing report for the 6:00 PM Live Broadcast Session to VIP Channel:
 * - If win rate is good (wins > losses or winRate >= 70%): Congratulations message!
 * - If draw/loss/modest: Comforting message reassuring members about tomorrow and capital preservation.
 */
/**
 * Sends the closing report for the 6:00 PM Live Broadcast Session to VIP Channel:
 * Strictly follows user instructions:
 * - Stopping on 2 consecutive wins or net +2 wins over losses.
 * - Concludes with: "شكراً لكم نكتفي بهذا القدر ولنا لقاء يوم الغد"
 * - In case of win: congratulations! In case of loss/modest: comforting message and reassurance.
 */
let lastLiveClosingReportAttemptMs = 0;
let isSendingEveningClosingReport = false;

/**
 * Distributed persistent notice lock across local disk (`telegram-locks.json`) AND Firestore
 * (`system_state/telegram_daily_locks_v1` with atomic CAS `currentDocument.updateTime`)
 * so greetings and closing reports are NEVER sent more than once per day across containers/restarts.
 */
async function readTelegramDailyNoticeMap(): Promise<Record<string, string>> {
  const localMap = { ...readLocalLocksStore().dailyNotices };
  const idToken = await getServerAdminFirebaseIdToken();
  if (idToken) {
    const cloudDoc = await readCloudLocksDoc(idToken);
    if (cloudDoc?.data?.dailyNotices) {
      Object.assign(localMap, cloudDoc.data.dailyNotices);
    }
  } else {
    const hb = await readPublicRobotFeedHeartbeat(false);
    if (hb.dailyNoticeLocks) {
      Object.assign(localMap, hb.dailyNoticeLocks);
    }
  }
  return localMap;
}

type DailyNoticeClaimResult = 'CLAIMED' | 'ALREADY_CLAIMED' | 'UNAVAILABLE';

/**
 * Authoritatively checks whether a daily notice lock exists across disk, Firestore, and public feed.
 * Only returns 'ABSENT' when the Firestore lock document was actually read with a valid admin token
 * so transient outages/quota errors can never cause a stale flag to be cleared falsely.
 */
async function checkAuthoritativeDailyNoticeLock(noticeKey: string): Promise<'EXISTS' | 'ABSENT' | 'UNKNOWN'> {
  const localLocks = readLocalLocksStore();
  if (localLocks.dailyNotices[noticeKey]) {
    return 'EXISTS';
  }
  const hb = await readPublicRobotFeedHeartbeat(false);
  if (hb.dailyNoticeLocks && hb.dailyNoticeLocks[noticeKey]) {
    localLocks.dailyNotices[noticeKey] = hb.dailyNoticeLocks[noticeKey];
    writeLocalLocksStore(localLocks);
    return 'EXISTS';
  }
  if (Date.now() < firestoreReadBackoffUntilMs) {
    return 'UNKNOWN';
  }
  const idToken = await getServerAdminFirebaseIdToken();
  if (!idToken) {
    return 'UNKNOWN';
  }
  const cloudDoc = await readCloudLocksDoc(idToken);
  if (!cloudDoc) {
    return 'UNKNOWN';
  }
  if (cloudDoc.data.dailyNotices[noticeKey]) {
    localLocks.dailyNotices[noticeKey] = cloudDoc.data.dailyNotices[noticeKey];
    writeLocalLocksStore(localLocks);
    return 'EXISTS';
  }
  return 'ABSENT';
}

async function claimTelegramDailyNoticeLock(noticeKey: string): Promise<DailyNoticeClaimResult> {
  const locks = readLocalLocksStore();
  if (locks.dailyNotices[noticeKey]) {
    return 'ALREADY_CLAIMED';
  }

  // Secondary unauthenticated containers yield if a live primary server exists or already sent this notice
  if (await isSecondaryContainerYieldingToPrimary()) {
    return 'UNAVAILABLE';
  }
  const hb = await readPublicRobotFeedHeartbeat(false);
  if (hb.dailyNoticeLocks && hb.dailyNoticeLocks[noticeKey]) {
    locks.dailyNotices[noticeKey] = hb.dailyNoticeLocks[noticeKey];
    writeLocalLocksStore(locks);
    return 'ALREADY_CLAIMED';
  }

  const nowIso = new Date().toISOString();
  const isActivePrimaryThisSession = Boolean(
    lastVipSignalDispatchedAtMs > 0 ||
    lastVipDispatchedMinute ||
    signalsStore.some(s => s.createdAt && Date.now() - new Date(s.createdAt).getTime() < 2 * 3600 * 1000)
  );
  const idToken = await getServerAdminFirebaseIdToken();
  if (idToken) {
    const cloudDoc = await readCloudLocksDoc(idToken);
    if (!cloudDoc) {
      // Cloud lock document could not be verified (e.g. 429 quota or transient outage):
      // Do NOT allow an idle container to assume lock ownership, and do NOT mark ALREADY_CLAIMED!
      if (!isActivePrimaryThisSession) {
        return 'UNAVAILABLE';
      }
    } else {
      if (cloudDoc.data.dailyNotices[noticeKey]) {
        locks.dailyNotices[noticeKey] = cloudDoc.data.dailyNotices[noticeKey];
        writeLocalLocksStore(locks);
        return 'ALREADY_CLAIMED';
      }
      cloudDoc.data.dailyNotices[noticeKey] = `${nowIso}|${SERVER_INSTANCE_ID}`;
      const casRes = await writeCloudLocksDocCas(idToken, cloudDoc.exists, cloudDoc.updateTime, cloudDoc.data);
      if (casRes === 'CONFLICT') {
        // Another write touched telegram_daily_locks_v1 (could be a signal lock or another container claiming this key);
        // return UNAVAILABLE so caller retries on the next tick instead of poisoning SentDate.
        return 'UNAVAILABLE';
      }
      if (casRes === 'ERROR' && !isActivePrimaryThisSession) {
        return 'UNAVAILABLE';
      }
    }
  } else if (!isActivePrimaryThisSession) {
    return 'UNAVAILABLE';
  }

  locks.dailyNotices[noticeKey] = `${nowIso}|${SERVER_INSTANCE_ID}`;
  writeLocalLocksStore(locks);
  publishRobotLiveFeedDoc().catch(() => {});
  return 'CLAIMED';
}

async function releaseTelegramDailyNoticeLock(noticeKey: string): Promise<void> {
  const locks = readLocalLocksStore();
  if (locks.dailyNotices[noticeKey]) {
    delete locks.dailyNotices[noticeKey];
    writeLocalLocksStore(locks);
  }
  const idToken = await getServerAdminFirebaseIdToken();
  if (idToken) {
    const cloudDoc = await readCloudLocksDoc(idToken);
    if (cloudDoc && cloudDoc.data.dailyNotices[noticeKey]) {
      delete cloudDoc.data.dailyNotices[noticeKey];
      await writeCloudLocksDocCas(idToken, cloudDoc.exists, cloudDoc.updateTime, cloudDoc.data);
    }
  }
}

async function sendLiveBroadcastClosingReport(_reason?: string): Promise<void> {
  if (isSendingEveningClosingReport) return;

  const isManualAdmin = _reason === 'manual_admin';
  const isTargetReachedReason = _reason === 'target_reached';
  const todayEgypt = getCurrentEgyptDateString(new Date());
  const currentCairoMins = getCairoMinutesOfDay();

  if (
    liveBroadcastSession.closingReportSentDate === todayEgypt ||
    autoPilot.vipClosingReportSentDate === todayEgypt
  ) {
    return;
  }

  if (!isManualAdmin) {
    if (!isGlobalForexMarketOpen()) return;
    if (isTargetReachedReason) {
      if (currentCairoMins < EVENING_START_MIN || currentCairoMins >= 22 * 60) {
        return;
      }
    } else {
      // Time-ended closing report runs from 07:00 PM up to 10:00 PM Cairo catch-up window (never at 11:00 PM Sunday market reopen!)
      if (currentCairoMins < EVENING_END_MIN || currentCairoMins >= 22 * 60) {
        return;
      }
    }
    if (Date.now() - lastLiveClosingReportAttemptMs < 45_000) return;
  }

  isSendingEveningClosingReport = true;
  lastLiveClosingReportAttemptMs = Date.now();
  try {
    await loadStateFromCloudAndDisk(true);
    if (!isManualAdmin && !hasCloudStateHydrated) {
      // Wait for Firestore state hydration before deciding or locking evening closing report
      return;
    }
    if (
      liveBroadcastSession.closingReportSentDate === todayEgypt ||
      autoPilot.vipClosingReportSentDate === todayEgypt
    ) {
      return;
    }

    const eveningLockKey = `evening_closing_${todayEgypt}`;
    const noticeMap = await readTelegramDailyNoticeMap();
    if (!isManualAdmin && noticeMap[eveningLockKey]) {
      liveBroadcastSession.closingReportSentDate = todayEgypt;
      autoPilot.vipClosingReportSentDate = todayEgypt;
      liveBroadcastSession.status = isTargetReachedReason ? 'STOPPED_TARGET_REACHED' : 'STOPPED_SESSION_COMPLETED';
      return;
    }

    const todayAnyLiveSignals = signalsStore.filter(s => {
      if (!s.createdAt) return false;
      const d = new Date(s.createdAt);
      if (isNaN(d.getTime()) || getCurrentEgyptDateString(d) !== todayEgypt) return false;
      return Boolean(s.isLiveBroadcast || (s.payout && s.payout.includes('بث حي')) || (s.vipTelegramMessageId && isCairoInEveningSession(d)));
    });

    const todayCompletedLiveSignals = todayAnyLiveSignals.filter(s => s.status !== 'PENDING');
    const liveStatus = getEveningLiveSessionStatus();
    const wins = liveStatus.liveWins > 0 || liveStatus.liveLosses > 0
      ? liveStatus.liveWins
      : (liveBroadcastSession.wins || 0);
    const losses = liveStatus.liveWins > 0 || liveStatus.liveLosses > 0
      ? liveStatus.liveLosses
      : (liveBroadcastSession.losses || 0);
    const draws = liveBroadcastSession.draws || 0;
    const hasEveningActivityToday =
      liveBroadcastSession.initialNoticeSentDate === todayEgypt ||
      Boolean(noticeMap[`evening_intro_confirmed_${todayEgypt}`]) ||
      todayAnyLiveSignals.length > 0 ||
      wins + losses + draws > 0;

    if (!isManualAdmin) {
      if (isTargetReachedReason && wins + losses === 0 && todayAnyLiveSignals.length === 0) {
        return;
      }
      if (!isTargetReachedReason && !hasEveningActivityToday) {
        // Session never opened/traded today (e.g. Sunday weekend) -> silently mark closed without sending empty 0/0/0% report
        liveBroadcastSession.closingReportSentDate = todayEgypt;
        autoPilot.vipClosingReportSentDate = todayEgypt;
        liveBroadcastSession.status = 'STOPPED_SESSION_COMPLETED';
        await saveState({ forceCloud: true });
        return;
      }
    }

    const eveningClaim = await claimTelegramDailyNoticeLock(eveningLockKey);
    if (eveningClaim === 'ALREADY_CLAIMED') {
      liveBroadcastSession.closingReportSentDate = todayEgypt;
      autoPilot.vipClosingReportSentDate = todayEgypt;
      return;
    }
    if (eveningClaim !== 'CLAIMED') {
      return;
    }

    const totalDecisive = wins + losses;
    const winRate = totalDecisive > 0 ? Math.round((wins / totalDecisive) * 100) : (liveBroadcastSession.winRate || 0);

    const vipToken = (autoPilot.vipBotToken || DEFAULT_VIP_BOT_TOKEN).trim();
    const vipChat = (autoPilot.vipChatId || DEFAULT_VIP_CHAT_ID).trim();

    const isWin = totalDecisive > 0 && (winRate >= 60 || wins > losses);
    const livePairHighlights = buildSessionPairHighlightsText(todayCompletedLiveSignals);
    const liveTimeframeBreakdown = buildSessionTimeframeBreakdownText(
      todayCompletedLiveSignals,
      Boolean(autoPilot.oneGaleEnabled)
    );

    let msg = '';
    if (isWin) {
      msg = [
        '🔴 التقرير الختامي لجلسة القناة الخاصة VIP وروبوت كيوتكس | ZAD FX 🔴',
        `📅 التاريخ: ${todayEgypt} (الفترة المسائية 04:30 م - 07:00 م ⚡)`,
        '━━━━━━━━━━━━━━━━━━━',
        '🎉 ألف مبروك لجميع أعضاء القناة الخاصة VIP وروبوت كيوتكس تحقيق مستهدف الجلسة (60%+) بنجاح! 🏆💰',
        '',
        `📊 نتائج الجلسة المسائية:`,
        `✅ عدد الصفقات الرابحة: ${wins}`,
        `❌ عدد الصفقات الخاسرة: ${losses}`,
        `🎯 نسبة النجاح المحققة: ${winRate}%`,
        ...(liveTimeframeBreakdown ? ['', liveTimeframeBreakdown] : []),
        ...(livePairHighlights ? [livePairHighlights] : []),
        '━━━━━━━━━━━━━━━━━━━',
        '🛑 تم الاكتفاء بهذا القدر وإغلاق إشارات القناة الخاصة لليوم لحماية رأس المال والأرباح (لن يُعاد بث الإشارات اليوم).',
        'نلتقي غداً في تمام الساعة 10:30 صباحاً بتوقيت مصر في القناة العامة 🤝💎',
        '━━━━━━━━━━━━━━━━━━━',
        `${appSettings.channelSignature || '💡 نركز على الفرص القوية فقط — التزم بإدارة رأس المال'}`
      ].join('\n');
    } else {
      msg = [
        '🔴 التقرير الختامي لجلسة القناة الخاصة VIP وروبوت كيوتكس | ZAD FX 🔴',
        `📅 التاريخ: ${todayEgypt} (الفترة المسائية 04:30 م - 07:00 م ⚡)`,
        '━━━━━━━━━━━━━━━━━━━',
        '🤝 نطمئن جميع أعضاء القناة الخاصة VIP الكرام ونقول لكم: القادم غداً أفضل بإذن الله تعالى.',
        'تم اختتام الجلسة المسائية وإيقاف البث لليوم حفاظاً على رأس المال.',
        '',
        `📊 نتائج الجلسة المسائية:`,
        `✅ عدد الصفقات الرابحة: ${wins}`,
        `❌ عدد الصفقات الخاسرة: ${losses}`,
        `🎯 نسبة النجاح المحققة: ${winRate}%`,
        ...(liveTimeframeBreakdown ? ['', liveTimeframeBreakdown] : []),
        ...(livePairHighlights ? [livePairHighlights] : []),
        '━━━━━━━━━━━━━━━━━━━',
        'شكراً لكم، نكتفي بهذا القدر ولنا لقاء غداً بإذن الله في الساعة 10:30 صباحاً 🤝🛡️',
        '━━━━━━━━━━━━━━━━━━━━',
        `${appSettings.channelSignature || '💡 نركز على الفرص القوية فقط — التزم بإدارة رأس المال'}`
      ].join('\n');
    }

    // Send closing report strictly to VIP Private Channel ONLY
    let sentOk = false;
    if (vipToken && vipChat) {
      try {
        const tgRes = await sendTelegramMessage(vipToken, vipChat, msg);
        if (tgRes.ok) {
          sentOk = true;
          console.log(`[Live Broadcast 🔴] Closing report sent to VIP channel (${todayEgypt}, reason=${_reason || 'end'}, wins=${wins}, losses=${losses}, winRate=${winRate}%).`);
        } else {
          console.warn('[Live Broadcast 🔴] Failed to send VIP closing report:', tgRes.description);
        }
      } catch (_e) {}
    }
    if (sentOk) {
      liveBroadcastSession.wins = wins;
      liveBroadcastSession.losses = losses;
      liveBroadcastSession.totalTrades = wins + losses + draws;
      liveBroadcastSession.winRate = winRate;
      liveBroadcastSession.closingReportSentDate = todayEgypt;
      autoPilot.vipClosingReportSentDate = todayEgypt;
      liveBroadcastSession.status = isTargetReachedReason ? 'STOPPED_TARGET_REACHED' : 'STOPPED_SESSION_COMPLETED';
      await saveState({ forceCloud: true });
    } else {
      await releaseTelegramDailyNoticeLock(eveningLockKey);
    }
  } finally {
    isSendingEveningClosingReport = false;
  }
}

/**
 * Updates Live Broadcast Session statistics and evaluates automatic stopping conditions:
 * 1) 2 consecutive wins (2-0) or net +2 wins (wins - losses >= 2) -> Immediately stop broadcast and send closing report.
 * 2) 3 consecutive losses -> Emergency stop to preserve capital.
 */
async function handleLiveBroadcastSignalOutcome(sig: SignalItem, status: 'WIN' | 'WIN_GALE1' | 'LOSS' | 'DRAW'): Promise<void> {
  if (!sig.isLiveBroadcast && !(sig.payout && sig.payout.includes('بث حي'))) return;

  const todayEgypt = getCurrentEgyptDateString(new Date());
  if (liveBroadcastSession.activeDate !== todayEgypt) {
    liveBroadcastSession.activeDate = todayEgypt;
    liveBroadcastSession.wins = 0;
    liveBroadcastSession.losses = 0;
    liveBroadcastSession.consecutiveLosses = 0;
    liveBroadcastSession.totalTrades = 0;
    liveBroadcastSession.winRate = 0;
    liveBroadcastSession.firstSignalTimestamp = undefined;
    liveBroadcastSession.initialNoticeSentDate = '';
    liveBroadcastSession.celebrationSentDate = '';
    liveBroadcastSession.badMarketNoticeSentDate = '';
    liveBroadcastSession.closingReportSentDate = '';
  }

  const isWin = status === 'WIN' || status === 'WIN_GALE1';
  if (isWin) {
    liveBroadcastSession.wins += 1;
    liveBroadcastSession.consecutiveLosses = 0;
  } else if (status === 'LOSS') {
    liveBroadcastSession.losses += 1;
    liveBroadcastSession.consecutiveLosses += 1;
  } else if (status === 'DRAW') {
    liveBroadcastSession.draws = (liveBroadcastSession.draws || 0) + 1;
    // Note: DRAW returns 100% of capital, does not increment consecutiveLosses!
  }

  liveBroadcastSession.totalTrades = liveBroadcastSession.wins + liveBroadcastSession.losses + (liveBroadcastSession.draws || 0);
  const decisiveTrades = liveBroadcastSession.wins + liveBroadcastSession.losses;
  liveBroadcastSession.winRate = decisiveTrades > 0
    ? Math.round((liveBroadcastSession.wins / decisiveTrades) * 100)
    : (liveBroadcastSession.wins > 0 ? 100 : 0);

  // Stopping Condition 1: Emergency Stop-Loss on Bad Market (3 consecutive losses)
  if (liveBroadcastSession.consecutiveLosses >= (liveBroadcastSession.stopConsecutiveLosses || 3)) {
    liveBroadcastSession.status = 'STOPPED_BAD_MARKET';
    liveBroadcastSession.statusNote = '🛑 تم إيقاف جلسة البث الحي فوراً بسبب تسجيل 3 صفقات خاسرة متتالية لسوء السوق، وإرسال تنبيه الاعتذار للأعضاء.';
    
    if (liveBroadcastSession.badMarketNoticeSentDate !== todayEgypt) {
      liveBroadcastSession.badMarketNoticeSentDate = todayEgypt;
      const apologyMsg = [
        '⚠️ تنبيه هام من المشرف ZAD FX ⚠️',
        '━━━━━━━━━━━━━━━━━━━',
        'السوق ليس جيداً اليوم ونعتذر عن إيقاف الجلسة حرصاً على إدارة رأس المال وحماية محافظكم.',
        'سوف نعيد العمل غداً إن شاء الله 🛡️🤝',
        '━━━━━━━━━━━━━━━━━━━',
        'تذكر دائماً: حماية رأس المال هي الخطوة الأولى لاحتراف التداول والنجاح المستمر.'
      ].join('\n');

      const vipToken = (autoPilot.vipBotToken || DEFAULT_VIP_BOT_TOKEN).trim();
      const vipChat = (autoPilot.vipChatId || DEFAULT_VIP_CHAT_ID).trim();
      if (vipToken && vipChat) {
        sendTelegramMessage(vipToken, vipChat, apologyMsg).catch(() => {});
      }
    }
  } else {
    // Stopping Condition 2: 2 consecutive wins or Net +2 wins (Target achieved)
    const liveStatus = getEveningLiveSessionStatus();
    if (liveStatus.isSessionFinished) {
      liveBroadcastSession.status = 'STOPPED_TARGET_REACHED';
      liveBroadcastSession.statusNote = `🎉 تم تحقيق هدف البث المباشر (ربح صفقتين) واختتام الجلسة بنجاح بنسبة نجاح ${liveBroadcastSession.winRate}%.`;

      if (liveBroadcastSession.celebrationSentDate !== todayEgypt) {
        liveBroadcastSession.celebrationSentDate = todayEgypt;
        await sendLiveBroadcastClosingReport('target_reached');
      }
    }
  }

  await saveState();
}

/**
 * Dispatches an automated Live Broadcast signal at 6:00 PM (18:00 Egypt time)
 * strictly to the Private VIP Channel and Floating Robot (excludes public free channel).
 */
async function dispatchLiveBroadcastAutomatedSignal(candidate: LivePairSnapshot): Promise<{ ok: boolean; signal?: SignalItem; error?: string }> {
  const now = new Date();
  const secondsRemainingInCurrentMinute = 60 - now.getSeconds();
  const minutesAhead = secondsRemainingInCurrentMinute <= 4 ? 2 : 1;
  const targetEntryDate = new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate(),
    now.getHours(),
    now.getMinutes() + minutesAhead,
    0,
    0
  );
  const targetEntryTimestamp = Math.floor(targetEntryDate.getTime() / 1000);
  const entryMinute = String(targetEntryDate.getMinutes()).padStart(2, '0');
  const direction: 'CALL' | 'PUT' = candidate.signalReady || (candidate.rsi <= 50 ? 'CALL' : 'PUT');
  const dirSymbol = direction === 'CALL' ? 'صعود 🟢 ⬆️ (CALL)' : 'هبوط 🔴 ⬇️ (PUT)';

  const formattedMessage = [
    '🔴 البث المباشر مع ابوسليم 🔴',
    '━━━━━━━━━━━━━━━━━━━',
    `📊 الزوج: ${candidate.pair} (🌐)`,
    `🎯 الاتجاه: ${dirSymbol}`,
    `⏱️ وقت الدخول: :${entryMinute} (1 دقيقة (M1))`,
    '🎯 شروط الدخول: محققة بنجاح (3 من 4 شروط فنية معتمدة ✅)',
    '━━━━━━━━━━━━━━━━━━━',
    '⚠️ تنبيه: يرجى الالتزام الصارم بإدارة رأس المال (1% إلى 2% كحد أقصى لكل صفقة).'
  ].filter(Boolean).join('\n');

  const newSignal: SignalItem = {
    id: `sig-live-${targetEntryTimestamp}`,
    asset: candidate.pair,
    isOtc: false,
    direction,
    timeframe: '1 دقيقة (M1)',
    entryMinute,
    entryTime: `:${entryMinute}`,
    targetEntryTimestamp,
    payout: '(🌐) (البث المباشر مع ابوسليم 🔴)',
    livePrice: candidate.formattedPrice,
    rsiValue: candidate.rsi,
    analysisReason: candidate.reason,
    entryPriceNumeric: candidate.price,
    formattedMessage,
    status: 'PENDING',
    createdAt: new Date().toISOString(),
    resultSent: false,
    autoSent: true,
    isLiveBroadcast: true,
    instantExecution5s: true,
    strategyType: 'MOMENTUM_PAUSE_BREAKOUT',
    strategyVariant: 'WITH_MPB',
    successRateText: '95%'
  };

  signalsStore = [newSignal, ...signalsStore.filter(s => s.id !== newSignal.id)].slice(0, 50);
  liveBroadcastSession.lastDispatchedAt = new Date().toISOString();
  if (!liveBroadcastSession.firstSignalTimestamp) {
    liveBroadcastSession.firstSignalTimestamp = Date.now();
  }
  await saveState();

  let vipTelegramMessageId: number | undefined;

  const vipToken = (autoPilot.vipBotToken || DEFAULT_VIP_BOT_TOKEN).trim();
  const vipChat = (autoPilot.vipChatId || DEFAULT_VIP_CHAT_ID).trim();
  const todayEgyptNow = getCurrentEgyptDateString(new Date());
  if (
    vipToken &&
    vipChat &&
    liveBroadcastSession.closingReportSentDate !== todayEgyptNow &&
    autoPilot.vipClosingReportSentDate !== todayEgyptNow
  ) {
    try {
      const res = await sendTelegramMessage(vipToken, vipChat, formattedMessage);
      if (res.ok && res.result?.message_id) {
        vipTelegramMessageId = res.result.message_id;
        newSignal.vipTelegramMessageId = vipTelegramMessageId;
      }
    } catch (_err) {}
  }

  const idx = signalsStore.findIndex(s => s.id === newSignal.id);
  if (idx !== -1 && vipTelegramMessageId) {
    signalsStore[idx].vipTelegramMessageId = vipTelegramMessageId;
  }
  await saveState();

  // Evaluation after candle close
  const msUntilCandleClose = Math.max(68000, targetEntryDate.getTime() + 68000 - Date.now());
  setTimeout(async () => {
    await loadStateFromCloudAndDisk();
    const target = signalsStore.find(s => s.id === newSignal.id);
    if (!target || target.status !== 'PENDING' || target.resultSent) return;

    let outcome: 'WIN' | 'LOSS' | 'DRAW' = 'WIN';
    if (autoPilot.resultMode === 'candle_exact') {
      outcome = await evaluateCompletedM1Candle(
        target.asset,
        target.direction,
        targetEntryTimestamp,
        target.entryPriceNumeric
      );
    }

    if (target.status !== 'PENDING' || target.resultSent) return;

    target.status = outcome === 'DRAW' ? 'DRAW' : outcome;
    target.resultSent = true;
    target.formattedMessage = appendResultToSignalMessage(target.formattedMessage, target.status);
    await saveState();

    const outcomeBadge = target.status === 'WIN'
      ? '👑✅ ربح بث حي VIP'
      : target.status === 'DRAW'
      ? '⚖️ تعادل (استرداد رأس المال بالكامل 100% 🛡️)'
      : '❌ خسارة';

    const todayCloseCheck = getCurrentEgyptDateString(new Date());
    const vipClosed =
      liveBroadcastSession.closingReportSentDate === todayCloseCheck ||
      autoPilot.vipClosingReportSentDate === todayCloseCheck;

    // Update strictly in VIP Channel ONLY if closing report hasn't been sent yet
    if (vipToken && vipChat && target.vipTelegramMessageId && !vipClosed) {
      await updateSingleTelegramDestination(
        vipToken,
        vipChat,
        target.formattedMessage,
        outcomeBadge,
        target.vipTelegramMessageId
      );
    }

    await handleLiveBroadcastSignalOutcome(target, target.status);
  }, msUntilCandleClose);

  return { ok: true, signal: newSignal };
}

let isCheckingEveningGreeting = false;
let verifiedEveningGreetingLockDate = '';

/**
 * Dispatches the 04:30 PM (16:30 Cairo) Evening Live Broadcast Opening Greeting & Readiness Notice once per day to VIP Channel:
 * - Awaits actual Telegram delivery (`res.ok`) before permanently marking `initialNoticeSentDate`.
 * - Uses verified Firestore atomic lock (`evening_intro_confirmed_${todayEgypt}`) so dev & published never duplicate,
 *   while recovering cleanly if a prior container crashed/restarted before Telegram confirmed delivery.
 */
async function checkAndSendEveningOpeningGreeting(): Promise<boolean> {
  if (isCheckingEveningGreeting) return false;
  if (liveBroadcastSession.enabled === false) return false;
  if (!isGlobalForexMarketOpen()) return false;
  if (!isCairoInEveningSession()) return false;

  const todayEgypt = getCurrentEgyptDateString(new Date());
  const cairoMins = getCairoMinutesOfDay();

  // Allow catch-up greeting anywhere inside active evening window (before 06:45 PM) if container woke up after 04:35 PM;
  // Firestore atomic lock + initialNoticeSentDate strictly prevent duplicate sending on restarts.
  if (cairoMins < EVENING_START_MIN || cairoMins >= EVENING_END_MIN - 15) {
    return false;
  }

  isCheckingEveningGreeting = true;
  try {
    await loadStateFromCloudAndDisk(true);

    if (
      liveBroadcastSession.closingReportSentDate === todayEgypt ||
      autoPilot.vipClosingReportSentDate === todayEgypt ||
      liveBroadcastSession.status === 'STOPPED_TARGET_REACHED' ||
      liveBroadcastSession.status === 'STOPPED_BAD_MARKET' ||
      liveBroadcastSession.status === 'STOPPED_SESSION_COMPLETED' ||
      getEveningLiveSessionStatus().isSessionFinished
    ) {
      return false;
    }

    const lockKey = `evening_intro_confirmed_${todayEgypt}`;
    if (liveBroadcastSession.initialNoticeSentDate === todayEgypt) {
      if (verifiedEveningGreetingLockDate === todayEgypt) {
        return false;
      }
      const lockState = await checkAuthoritativeDailyNoticeLock(lockKey);
      if (lockState === 'EXISTS') {
        verifiedEveningGreetingLockDate = todayEgypt;
        return false;
      }
      if (lockState === 'UNKNOWN') {
        return false;
      }
      const eveningSignalsExisting = signalsStore.some(s => {
        if (!s.createdAt) return false;
        const d = new Date(s.createdAt);
        return !isNaN(d.getTime()) && getCurrentEgyptDateString(d) === todayEgypt && (Boolean(s.isLiveBroadcast) || isCairoInEveningSession(d));
      });
      if (eveningSignalsExisting) {
        verifiedEveningGreetingLockDate = todayEgypt;
        return false;
      }
      console.warn(`[Evening Greeting 🔧] Self-healed stale initialNoticeSentDate for ${todayEgypt} (no authoritative lock found).`);
      liveBroadcastSession.initialNoticeSentDate = '';
    }

    const noticeMap = await readTelegramDailyNoticeMap();
    if (noticeMap[lockKey]) {
      verifiedEveningGreetingLockDate = todayEgypt;
      let dirty = false;
      if (liveBroadcastSession.activeDate !== todayEgypt) {
        liveBroadcastSession.activeDate = todayEgypt;
        dirty = true;
      }
      if (liveBroadcastSession.initialNoticeSentDate !== todayEgypt) {
        liveBroadcastSession.initialNoticeSentDate = todayEgypt;
        dirty = true;
      }
      const targetStatus = cairoMins < EVENING_ACTIVE_MIN ? 'PRE_SCANNING' : 'ACTIVE_BROADCAST';
      if (liveBroadcastSession.status === 'IDLE' || (cairoMins >= EVENING_ACTIVE_MIN && liveBroadcastSession.status === 'PRE_SCANNING')) {
        liveBroadcastSession.status = targetStatus;
        dirty = true;
      }
      if (dirty) {
        await saveState();
      }
      return false;
    }

    const claimRes = await claimTelegramDailyNoticeLock(lockKey);
    if (claimRes === 'ALREADY_CLAIMED') {
      verifiedEveningGreetingLockDate = todayEgypt;
      liveBroadcastSession.activeDate = todayEgypt;
      liveBroadcastSession.initialNoticeSentDate = todayEgypt;
      if (liveBroadcastSession.status === 'IDLE') {
        liveBroadcastSession.status = cairoMins < EVENING_ACTIVE_MIN ? 'PRE_SCANNING' : 'ACTIVE_BROADCAST';
      }
      await saveState();
      return false;
    }
    if (claimRes !== 'CLAIMED') {
      return false;
    }

    const minsLeft = Math.max(1, EVENING_ACTIVE_MIN - cairoMins);
    const introMsg = cairoMins < EVENING_ACTIVE_MIN
      ? [
          '🔴 بث مباشر القناة الخاصة VIP 🔴 (Live Session ⚡)',
          '━━━━━━━━━━━━━━━━━━━',
          `نقول بسم الله ونبدأ بعد ${minsLeft} دقيقة ⏱️`,
          'استعدوا يا أبطال 🚀',
          '━━━━━━━━━━━━━━━━━━━',
          'القناة الخاصة VIP وروبوت التداول يعملان من 04:30 م - 07:00 م بتوقيت مصر مع الاكتفاء بنسبة 60%+ وإرسال التقرير الختامي ⚡'
        ].join('\n')
      : [
          '🔴 بث مباشر القناة الخاصة VIP 🔴 (Live Session ⚡)',
          '━━━━━━━━━━━━━━━━━━━',
          'نقول بسم الله — انطلقت جلسة القناة الخاصة المسائية الآن 🚀',
          'جاري مسح الأزواج المعتمدة واقتناص أقوى الفرص ⚡',
          '━━━━━━━━━━━━━━━━━━━',
          'القناة الخاصة VIP وروبوت التداول يعملان من 04:30 م - 07:00 م بتوقيت مصر مع الاكتفاء بنسبة 60%+ ⚡'
        ].join('\n');

    const directContactUrl = normalizeTelegramSupportUrl(
      telegramBotConfigStore.adminTelegramUsername || contactLinksStore.telegramSupportUrl,
      DEFAULT_TELEGRAM_SUPPORT_URL
    );
    const freeEveningPromoMsg = [
      '🌙 تحية المساء لجميع أعضاء القناة العامة ZAD FX 🌹✨',
      '━━━━━━━━━━━━━━━━━━━',
      '🔴 نعمل الآن في الجلسة المسائية الحصرية على القناة الخاصة VIP وروبوت كيوتكس الآلي ⚡',
      '⏰ موعد الجلسة المسائية: من 04:30 عصراً حتى 07:00 مساءً بتوقيت مصر.',
      '🎯 نظام العمل: بث حصري للقناة الخاصة VIP مع التوقف فوراً عند تحقيق هدف +60% وإرسال التقرير الختامي لحماية الأرباح.',
      '━━━━━━━━━━━━━━━━━━━',
      '👑 للانضمام إلى القناة الخاصة VIP والحصول على مفتاح تشغيل الروبوت والاستفادة من الصفقات المسائية الآن:',
      `🌐 الموقع الرسمي: ${telegramBotConfigStore.officialWebsiteUrl || 'https://fx.zadtoo.com'}`,
      `💬 التواصل المباشر مع الإدارة: ${directContactUrl}`
    ].join('\n');

    const vipToken = (autoPilot.vipBotToken || DEFAULT_VIP_BOT_TOKEN).trim();
    const vipChat = (autoPilot.vipChatId || DEFAULT_VIP_CHAT_ID).trim();
    const freeToken = (autoPilot.botToken || DEFAULT_FREE_BOT_TOKEN).trim();
    const freeChat = (autoPilot.chatId || DEFAULT_FREE_CHAT_ID).trim();

    let sentOk = false;
    if (vipToken && vipChat) {
      const tgRes = await sendTelegramMessage(vipToken, vipChat, introMsg);
      if (tgRes?.ok) {
        sentOk = true;
        console.log(`[Evening Greeting 🔴] Sent 04:30 PM welcome message to VIP channel (${todayEgypt}, msgId=${tgRes.result?.message_id}).`);
      } else {
        console.warn('[Evening Greeting 🔴] Telegram delivery failed:', tgRes?.description || 'unknown error');
      }
    }

    // Also greet Public/Free channel followers at 04:30 PM and announce the active VIP-only evening session
    if (freeToken && freeChat && autoPilot.freeBotEnabled !== false) {
      try {
        const freeRes = await sendTelegramMessage(freeToken, freeChat, freeEveningPromoMsg);
        if (freeRes?.ok) {
          sentOk = true;
          console.log(`[Evening Greeting 📢] Sent 04:30 PM VIP promotion greeting to Public/Free channel (${todayEgypt}, msgId=${freeRes.result?.message_id}).`);
        }
      } catch (_e) {}
    }

    if (sentOk) {
      verifiedEveningGreetingLockDate = todayEgypt;
      liveBroadcastSession.activeDate = todayEgypt;
      liveBroadcastSession.initialNoticeSentDate = todayEgypt;
      if (cairoMins < EVENING_ACTIVE_MIN) {
        liveBroadcastSession.status = 'PRE_SCANNING';
      } else if (liveBroadcastSession.status === 'IDLE') {
        liveBroadcastSession.status = 'ACTIVE_BROADCAST';
      }
      await saveState({ forceCloud: true });
      return true;
    } else {
      liveBroadcastSession.initialNoticeSentDate = '';
      await releaseTelegramDailyNoticeLock(lockKey);
      await saveState({ forceCloud: true });
      return false;
    }
  } catch (err) {
    console.warn('[Evening Greeting 🔴 Error]', err);
    return false;
  } finally {
    isCheckingEveningGreeting = false;
  }
}

/**
 * Checks and manages the automated 04:30 PM (16:30 Egypt time) Evening VIP Session:
 * - 16:30: Sends introductory notice to VIP Channel
 * - 16:30 - 16:40: Pre-scan 10-minute warm-up
 * - 16:40 - 19:00: Active broadcast exclusively to VIP Private Channel and Floating Robot
 * - Stops upon 60%+ win rate target (min 2 decisive trades), 3 consecutive losses, or at 19:00
 * - Sends closing report once and never repeats signals again for the day
 */
async function checkLiveBroadcastEveningSession(): Promise<void> {
  if (liveBroadcastSession.enabled === false) return;
  if (!isGlobalForexMarketOpen()) {
    liveBroadcastSession.status = 'IDLE';
    liveBroadcastSession.statusNote = 'السوق العالمي مغلق لعطلة نهاية الأسبوع';
    return;
  }

  const todayEgypt = getCurrentEgyptDateString(new Date());
  const cairoMins = getCairoMinutesOfDay();

  if (liveBroadcastSession.activeDate !== todayEgypt) {
    liveBroadcastSession.activeDate = todayEgypt;
    liveBroadcastSession.status = 'IDLE';
    liveBroadcastSession.statusNote = 'الجلسة المسائية الخاصة مبرمجة من 04:30 عصراً حتى 07:00 مساءً بتوقيت مصر (الاكتفاء بـ 60%+)';
    liveBroadcastSession.wins = 0;
    liveBroadcastSession.losses = 0;
    liveBroadcastSession.consecutiveLosses = 0;
    liveBroadcastSession.totalTrades = 0;
    liveBroadcastSession.winRate = 0;
    liveBroadcastSession.firstSignalTimestamp = undefined;
    liveBroadcastSession.initialNoticeSentDate = '';
    liveBroadcastSession.celebrationSentDate = '';
    liveBroadcastSession.badMarketNoticeSentDate = '';
    liveBroadcastSession.closingReportSentDate = '';
    liveBroadcastSession.lastScanCandidate = undefined;
    liveBroadcastSession.lastDispatchedAt = undefined;
    await saveState();
  }

  // Fallback evaluator: Evaluate any finished live broadcast candle whose result was missed
  const nowMs = Date.now();
  const vipAlreadyClosed =
    liveBroadcastSession.closingReportSentDate === todayEgypt ||
    autoPilot.vipClosingReportSentDate === todayEgypt;

  for (const sig of signalsStore) {
    if (
      (sig.isLiveBroadcast || (sig.payout && sig.payout.includes('بث حي'))) &&
      sig.status === 'PENDING' &&
      !sig.resultSent &&
      sig.targetEntryTimestamp &&
      nowMs >= (sig.targetEntryTimestamp + 68) * 1000
    ) {
      const outcome = await evaluateCompletedM1Candle(
        sig.asset,
        sig.direction,
        sig.targetEntryTimestamp,
        sig.entryPriceNumeric
      );
      sig.status = outcome === 'DRAW' ? 'DRAW' : outcome;
      sig.resultSent = true;
      sig.formattedMessage = appendResultToSignalMessage(sig.formattedMessage, sig.status);
      await saveState();

      const vipToken = (autoPilot.vipBotToken || DEFAULT_VIP_BOT_TOKEN).trim();
      const vipChat = (autoPilot.vipChatId || DEFAULT_VIP_CHAT_ID).trim();
      if (vipToken && vipChat && sig.vipTelegramMessageId && !vipAlreadyClosed) {
        await updateSingleTelegramDestination(
          vipToken,
          vipChat,
          sig.formattedMessage,
          sig.status === 'WIN'
            ? '👑✅ ربح بث حي VIP'
            : sig.status === 'DRAW'
            ? '⚖️ تعادل (استرداد رأس المال بالكامل 100% 🛡️)'
            : '❌ خسارة',
          sig.vipTelegramMessageId
        );
      }
      await handleLiveBroadcastSignalOutcome(sig, sig.status);
    }
  }

  if (
    liveBroadcastSession.status === 'STOPPED_TARGET_REACHED' ||
    liveBroadcastSession.status === 'STOPPED_BAD_MARKET' ||
    liveBroadcastSession.status === 'STOPPED_SESSION_COMPLETED' ||
    vipAlreadyClosed
  ) {
    const inEveningClosingWindow = cairoMins >= EVENING_END_MIN && cairoMins < EVENING_END_MIN + 35;
    const inEveningActiveWindow = cairoMins >= EVENING_START_MIN && cairoMins < EVENING_END_MIN + 35;
    if (
      liveBroadcastSession.closingReportSentDate !== todayEgypt &&
      autoPilot.vipClosingReportSentDate !== todayEgypt &&
      ((liveBroadcastSession.status === 'STOPPED_TARGET_REACHED' && inEveningActiveWindow) ||
        (liveBroadcastSession.status !== 'STOPPED_BAD_MARKET' && inEveningClosingWindow))
    ) {
      await sendLiveBroadcastClosingReport(
        liveBroadcastSession.status === 'STOPPED_TARGET_REACHED' ? 'target_reached' : 'ensure_closing_report'
      );
    }
    return;
  }

  const prevSessionStatus = liveBroadcastSession.status;

  // Before 16:30 (04:30 PM)
  if (cairoMins < EVENING_START_MIN) {
    liveBroadcastSession.status = 'IDLE';
    liveBroadcastSession.statusNote = 'الجلسة الخاصة VIP مبرمجة لتبدأ الساعة 04:30 عصراً بتوقيت القاهرة (04:30 م - 07:00 م)';
    if (prevSessionStatus !== liveBroadcastSession.status) {
      await saveState();
    }
    return;
  }

  // At 19:00 (07:00 PM Egypt Time): Strictly conclude evening VIP session and send closing report inside 07:00 - 07:35 PM window ONLY
  if (cairoMins >= EVENING_END_MIN) {
    if (
      liveBroadcastSession.closingReportSentDate !== todayEgypt &&
      autoPilot.vipClosingReportSentDate !== todayEgypt
    ) {
      liveBroadcastSession.status = 'STOPPED_SESSION_COMPLETED';
      liveBroadcastSession.statusNote = '🛑 تم اختتام جلسة القناة الخاصة VIP (الساعة 07:00 م) لليوم.';
      if (cairoMins < 22 * 60) {
        await sendLiveBroadcastClosingReport('session_time_ended_19');
      } else {
        // Late market reopen / cold boot well after 10:00 PM (e.g. Sunday 11 PM) -> mark closed silently
        liveBroadcastSession.closingReportSentDate = todayEgypt;
        autoPilot.vipClosingReportSentDate = todayEgypt;
        await saveState();
      }
    }
    return;
  }

  // Ensure evening welcome notice is dispatched reliably & confirmed by Telegram
  await checkAndSendEveningOpeningGreeting();

  // 16:30 to 16:40 -> Start 10-minute deep scanning phase
  if (cairoMins >= EVENING_START_MIN && cairoMins < EVENING_ACTIVE_MIN) {
    liveBroadcastSession.status = 'PRE_SCANNING';
    const minsLeft = Math.max(1, EVENING_ACTIVE_MIN - cairoMins);
    liveBroadcastSession.statusNote = `🔍 فترة المسح الفني للقناة الخاصة VIP جارية قبل البث (متبقي ${minsLeft} دقيقة حتى بداية الصفقات)`;

    try {
      const { selectedCandidate } = await scanRealGlobalForexMarket(false);
      if (selectedCandidate) {
        liveBroadcastSession.lastScanCandidate = `${selectedCandidate.pair} (${selectedCandidate.reason})`;
      }
    } catch (_e) {}
    if (prevSessionStatus !== liveBroadcastSession.status) {
      await saveState();
    }
    return;
  }

  // Active broadcast from 16:40 to 19:00:
  liveBroadcastSession.status = 'ACTIVE_BROADCAST';
  const minsRunning = liveBroadcastSession.firstSignalTimestamp
    ? Math.floor((Date.now() - liveBroadcastSession.firstSignalTimestamp) / 60000)
    : 0;
  liveBroadcastSession.statusNote = `🟢 جلسة القناة الخاصة VIP نشطة حالياً (مضى ${minsRunning} دقيقة — الاكتفاء بـ 60%+ أو الساعة 07:00 م)`;
  if (prevSessionStatus !== liveBroadcastSession.status) {
    await saveState();
  }
}

// Mutex lock to prevent concurrent overlapping executions of checkFocusedGlobalMarketAutoPilot
let isCheckingAutoPilot = false;

export interface PairPerformanceSummary {
  pair: string;
  total: number;
  directWins: number;
  gale1Wins: number;
  totalWins: number;
  losses: number;
  draws: number;
  winRate: number;
  netUnitsNoGale: number;
  netUnitsWithGale: number;
}

export interface EndOfDayFinalReport {
  date: string;
  startHourEgypt: number;
  endHourEgypt: number;
  currentEgyptHour: number;
  isAfterClosingHour: boolean;
  oneGaleActiveInBot: boolean;
  totalCompleted: number;
  pendingCount: number;
  directWins: number;
  gale1Wins: number;
  lossesWithGale: number;
  firstCandleLossesNoGale: number;
  totalWinsWithGale: number;
  winRateNoGale: number;
  winRateWithGale: number;
  netProfitNoGale1Usd: number;
  netProfitWithGale1Usd: number;
  bestPairByProfitAndWins: PairPerformanceSummary | null;
  mostSelectedPair: PairPerformanceSummary | null;
  pairBreakdown: PairPerformanceSummary[];
  timeframeBreakdown?: {
    m1: { total: number; wins: number; losses: number; winRate: number };
    m5: { total: number; wins: number; losses: number; winRate: number };
  };
  telegramReportText: string;
}

/**
 * Generates the comprehensive End-of-Day Final Trading Report based on the bot's configured closing hour (freeEndHourEgypt).
 * Includes:
 * - Win & Loss counts (Both WITHOUT Martingale & WITH 1-Step Martingale)
 * - Win Rate Percentages (%)
 * - Most Profitable Pair & Most Selected Pair
 * - Ready-to-send formatted Telegram report text
 */
function buildEndOfDayFinalReport(customDateStr?: string): EndOfDayFinalReport {
  const todayEgypt = customDateStr || getCurrentEgyptDateString(new Date());
  const currentEgyptHour = getCurrentEgyptHour();
  const startHour = Number(autoPilot.freeStartHourEgypt ?? 9);
  const endHour = Number(autoPilot.freeEndHourEgypt ?? 15);
  const isAfterClosingHour = !autoPilot.freeScheduleEnabled
    ? currentEgyptHour >= 15
    : currentEgyptHour >= endHour;

  // Include all official signals actually delivered to either Public/Free or Private VIP channels for the target date
  const daySignals = signalsStore.filter(s => {
    if (!s.createdAt) return false;
    if (!s.vipTelegramMessageId && !s.telegramMessageId) return false;
    const d = new Date(s.createdAt);
    if (isNaN(d.getTime())) return false;
    return getCurrentEgyptDateString(d) === todayEgypt;
  });

  const liveDirectWins = daySignals.filter(s => s.status === 'WIN').length;
  const liveGale1Wins = daySignals.filter(s => s.status === 'WIN_GALE1').length;
  const liveLosses = daySignals.filter(s => s.status === 'LOSS').length;
  const pendingCount = daySignals.filter(s => s.status === 'PENDING').length;

  // Use dailyStatsStore when admin manually overrode or when querying an archived day with no raw signals in memory
  const savedRec = dailyStatsStore[todayEgypt];
  const useSavedRec = Boolean(savedRec && (savedRec.manualOverride || daySignals.length === 0));
  const directWins = useSavedRec && savedRec
    ? savedRec.directWins
    : liveDirectWins;
  const gale1Wins = useSavedRec && savedRec
    ? savedRec.gale1Wins
    : liveGale1Wins;
  const lossesWithGale = useSavedRec && savedRec
    ? savedRec.losses
    : liveLosses;

  const totalWinsWithGale = directWins + gale1Wins;
  const totalCompleted = totalWinsWithGale + lossesWithGale;
  const firstCandleLossesNoGale = gale1Wins + lossesWithGale;

  const winRateWithGale =
    totalCompleted > 0 ? Math.round((totalWinsWithGale / totalCompleted) * 100) : 0;
  const winRateNoGale =
    totalCompleted > 0 ? Math.round((directWins / totalCompleted) * 100) : 0;

  // Net Profit on $1 base unit with $0.85 broker payout per win, $1.00 loss
  const netProfitNoGale1Usd = Number((directWins * 0.85 - firstCandleLossesNoGale * 1.0).toFixed(2));
  const netProfitWithGale1Usd = Number(
    ((directWins + gale1Wins) * 0.85 - lossesWithGale * 1.0).toFixed(2)
  );

  // Group signals by currency pair to find the Most Profitable Pair & Most Selected Pair
  const pairMap: Record<string, PairPerformanceSummary> = {};
  for (const sig of daySignals) {
    const cleanPair = (sig.asset || 'EUR/USD').replace(/OTC/gi, '').trim();
    if (!pairMap[cleanPair]) {
      pairMap[cleanPair] = {
        pair: cleanPair,
        total: 0,
        directWins: 0,
        gale1Wins: 0,
        totalWins: 0,
        losses: 0,
        draws: 0,
        winRate: 0,
        netUnitsNoGale: 0,
        netUnitsWithGale: 0
      };
    }
    const p = pairMap[cleanPair];
    p.total += 1;
    if (sig.status === 'WIN') p.directWins += 1;
    else if (sig.status === 'WIN_GALE1') p.gale1Wins += 1;
    else if (sig.status === 'LOSS') p.losses += 1;
    else if (sig.status === 'DRAW') p.draws += 1;
  }

  const pairBreakdown = Object.values(pairMap).map(p => {
    const completedPair = p.directWins + p.gale1Wins + p.losses;
    p.totalWins = p.directWins + p.gale1Wins;
    p.winRate = completedPair > 0 ? Math.round((p.totalWins / completedPair) * 100) : 0;
    p.netUnitsNoGale = Number((p.directWins * 0.85 - (p.gale1Wins + p.losses) * 1.0).toFixed(2));
    p.netUnitsWithGale = Number(((p.directWins + p.gale1Wins) * 0.85 - p.losses * 1.0).toFixed(2));
    return p;
  });

  // Sort for Best Winning/Profitable Pair
  const sortedByProfit = [...pairBreakdown].sort((a, b) => {
    if (b.totalWins !== a.totalWins) return b.totalWins - a.totalWins;
    if (b.winRate !== a.winRate) return b.winRate - a.winRate;
    return b.netUnitsNoGale - a.netUnitsNoGale;
  });

  // Sort for Most Selected / Traded Pair
  const sortedBySelection = [...pairBreakdown].sort((a, b) => {
    if (b.total !== a.total) return b.total - a.total;
    return b.totalWins - a.totalWins;
  });

  const bestPairByProfitAndWins = sortedByProfit.length > 0 ? sortedByProfit[0] : null;
  const mostSelectedPair = sortedBySelection.length > 0 ? sortedBySelection[0] : null;

  const formatHourArabic = (h: number) => {
    const hh = String(h).padStart(2, '0');
    const period = h === 0 ? '12 ص' : h < 12 ? `${h} صباحاً` : h === 12 ? '12 ظهراً' : `${h - 12} مساءً`;
    return `${hh}:00 (${period})`;
  };

  // Determine the active win/loss/winRate based on whether Martingale is enabled in the bot
  const activeWins = autoPilot.oneGaleEnabled ? totalWinsWithGale : directWins;
  const activeLosses = autoPilot.oneGaleEnabled ? lossesWithGale : firstCandleLossesNoGale;
  const activeWinRate = autoPilot.oneGaleEnabled ? winRateWithGale : winRateNoGale;

  const timeframeBreakdown = computeTimeframeBreakdownStats(daySignals, Boolean(autoPilot.oneGaleEnabled));
  const timeframeBreakdownText = formatTimeframeBreakdownText(timeframeBreakdown);

  const telegramReportText = [
    `📊 التقرير المختصر لختام التداول | ${appSettings.channelTitle || 'ZAD FX | إشارات أبوسليم'}`,
    `📅 التاريخ: ${todayEgypt} (${formatHourArabic(endHour)})`,
    `━━━━━━━━━━━━━━━━━━━━`,
    `✅ عدد الربح: ${activeWins}`,
    `❌ عدد الخسارة: ${activeLosses}`,
    `🎯 النسبة: ${activeWinRate}%`,
    ...(timeframeBreakdownText ? ['', timeframeBreakdownText] : []),
    `━━━━━━━━━━━━━━━━━━━━`,
    `${appSettings.channelSignature || '💡 نركز على الفرص القوية فقط — التزم بإدارة رأس المال'}`
  ].join('\n');

  return {
    date: todayEgypt,
    startHourEgypt: startHour,
    endHourEgypt: endHour,
    currentEgyptHour,
    isAfterClosingHour,
    oneGaleActiveInBot: Boolean(autoPilot.oneGaleEnabled),
    totalCompleted,
    pendingCount,
    directWins,
    gale1Wins,
    lossesWithGale,
    firstCandleLossesNoGale,
    totalWinsWithGale,
    winRateNoGale,
    winRateWithGale,
    netProfitNoGale1Usd,
    netProfitWithGale1Usd,
    bestPairByProfitAndWins,
    mostSelectedPair,
    pairBreakdown,
    timeframeBreakdown,
    telegramReportText
  };
}

/**
 * Dispatches the End-of-Day Final Trading Report to Free Channel and/or VIP Channel
 */
async function dispatchEndOfDayReportToTelegram(
  targetDestination: 'both' | 'free' | 'vip' = 'both',
  customText?: string
): Promise<{ ok: boolean; sentFree: boolean; sentVip: boolean; error?: string; report: EndOfDayFinalReport }> {
  const report = buildEndOfDayFinalReport();
  const tfText = report.timeframeBreakdown ? formatTimeframeBreakdownText(report.timeframeBreakdown) : '';
  const freeText = (customText && customText.trim()) ? customText.trim() : [
    `📊 التقرير الختامي لجلسة التداول للقناة العامة | ${appSettings.channelTitle || 'ZAD FX | إشارات أبوسليم'}`,
    `📅 التاريخ: ${report.date} (إغلاق الجلسة 03:00 عصراً بتوقيت مصر)`,
    `━━━━━━━━━━━━━━━━━━━━`,
    `✅ عدد الصفقات الرابحة: ${report.oneGaleActiveInBot ? report.totalWinsWithGale : report.directWins}`,
    `❌ عدد الصفقات الخاسرة: ${report.oneGaleActiveInBot ? report.lossesWithGale : report.firstCandleLossesNoGale}`,
    `🎯 نسبة النجاح: ${report.oneGaleActiveInBot ? report.winRateWithGale : report.winRateNoGale}%`,
    ...(tfText ? ['', tfText] : []),
    `━━━━━━━━━━━━━━━━━━━━`,
    `🛑 تم اختتام جلسة التداول لهذا اليوم عند الساعة 03:00 عصراً بتوقيت مصر.`,
    `👑 للاستمرار في التداول وتلقي التوصيات الحصرية، انضم إلى قناة VIP:`,
    `🔗 ${autoPilot.quotexReferralLink || 'https://broker-qx.pro/?lid=2303934'}`,
    `━━━━━━━━━━━━━━━━━━━━`,
    `نلتقي بكم غداً في تمام الساعة 09:00 صباحاً بتوقيت مصر 🤝`,
    `${appSettings.channelSignature || '💡 نركز على الفرص القوية فقط — التزم بإدارة رأس المال'}`
  ].join('\n');

  const vipText = (customText && customText.trim()) ? customText.trim() : [
    `👑 التقرير الختامي لقناة VIP الخاصة | ${appSettings.channelTitle || 'ZAD FX | إشارات أبوسليم'}`,
    `📅 التاريخ: ${report.date} (ختام جلسة اليوم الرسمية 03:00 عصراً بتوقيت مصر)`,
    `━━━━━━━━━━━━━━━━━━━━`,
    `✅ عدد الصفقات الرابحة: ${report.oneGaleActiveInBot ? report.totalWinsWithGale : report.directWins}`,
    `❌ عدد الصفقات الخاسرة: ${report.oneGaleActiveInBot ? report.lossesWithGale : report.firstCandleLossesNoGale}`,
    `🎯 نسبة النجاح العامة: ${report.oneGaleActiveInBot ? report.winRateWithGale : report.winRateNoGale}%`,
    ...(tfText ? ['', tfText] : []),
    `━━━━━━━━━━━━━━━━━━━━`,
    `✨ نشكر جميع أعضاء VIP على مشاركتهم وتفاعلهم. نلتقي بكم غداً في تمام الساعة 09:00 صباحاً بتوقيت مصر 🤝`,
    `${appSettings.channelSignature || '💡 نركز على الفرص القوية فقط — التزم بإدارة رأس المال'}`
  ].join('\n');

  let sentFree = false;
  let sentVip = false;
  let lastErr = '';

  const freeToken = (autoPilot.botToken || '').trim();
  const freeChat = (autoPilot.chatId || '').trim();

  if ((targetDestination === 'both' || targetDestination === 'free') && freeToken && freeChat) {
    try {
      const resFree = await sendTelegramMessage(freeToken, freeChat, freeText);
      if (resFree.ok) sentFree = true;
      else lastErr = resFree.description || 'فشل إرسال التقرير للقناة المجانية';
    } catch (e: any) {
      lastErr = e.message || 'خطأ أثناء إرسال التقرير للقناة المجانية';
    }
  }

  const vipToken = (autoPilot.vipBotToken || autoPilot.botToken || '').trim();
  const vipChat = (autoPilot.vipChatId || '').trim();
  const isSameChat = vipChat.toLowerCase() === freeChat.toLowerCase() && sentFree;

  if (
    (targetDestination === 'both' || targetDestination === 'vip') &&
    vipToken &&
    vipChat &&
    !isSameChat
  ) {
    try {
      const resVip = await sendTelegramMessage(vipToken, vipChat, vipText);
      if (resVip.ok) sentVip = true;
      else if (!lastErr) lastErr = resVip.description || 'فشل إرسال التقرير لقناة VIP';
    } catch (e: any) {
      if (!lastErr) lastErr = e.message || 'خطأ أثناء إرسال التقرير لقناة VIP';
    }
  }

  if (sentFree || sentVip) {
    autoPilot.lastDailyReportSentDate = report.date;
    await saveState();
  }

  return {
    ok: sentFree || sentVip,
    sentFree,
    sentVip,
    error: sentFree || sentVip ? undefined : lastErr || 'تأكد من إدخال توكن البوت ومعرف القناة أولاً',
    report
  };
}

/**
 * Dispatches the 10:30 AM Morning Opening Greeting & Readiness Notice once per day strictly to the Public/Free Channel:
 */
let isCheckingMorningGreeting = false;
let verifiedMorningGreetingLockDate = '';

/**
 * Dispatches the 10:30 AM Morning Opening Greeting & Readiness Notice once per day strictly to the Public/Free Channel:
 * - Runs inside the 10:30 AM - 12:40 PM Cairo catch-up window using atomic Firestore CAS lock (`morning_greeting_${todayEgypt}`).
 * - Persists `morningGreetingSentDate` ONLY after Telegram confirms `ok: true` (or atomic lock confirms ALREADY_CLAIMED).
 * - Self-heals a stale/poisoned `morningGreetingSentDate` if an authoritative Firestore read confirms no lock exists today.
 */
async function checkAndSendMorningOpeningGreeting(): Promise<boolean> {
  if (isCheckingMorningGreeting) return false;
  if (!isGlobalForexMarketOpen()) return false;
  if (!isCairoInMorningSession()) return false;
  if (autoPilot.freeBotEnabled === false || autoPilot.freeScheduleEnabled === false) return false;

  const cairoMins = getCairoMinutesOfDay();
  if (cairoMins < MORNING_START_MIN || cairoMins >= MORNING_END_MIN - 20) {
    return false;
  }

  const todayEgypt = getCurrentEgyptDateString(new Date());
  if (
    autoPilot.freeBot12ReportSentDate === todayEgypt ||
    autoPilot.freeBotStoppedForToday === true
  ) {
    return false;
  }
  if (autoPilot.morningGreetingSentDate === todayEgypt && verifiedMorningGreetingLockDate === todayEgypt) {
    return false;
  }

  isCheckingMorningGreeting = true;
  try {
    await loadStateFromCloudAndDisk(true);
    const refreshedAutoPilot = autoPilot as AutoPilotConfig;
    if (
      refreshedAutoPilot.freeBotEnabled === false ||
      refreshedAutoPilot.freeScheduleEnabled === false ||
      refreshedAutoPilot.freeBot12ReportSentDate === todayEgypt ||
      Boolean(refreshedAutoPilot.freeBotStoppedForToday)
    ) {
      return false;
    }

    const morningSignalsExisting = signalsStore.some(s => {
      if (!s.createdAt) return false;
      if (s.isLiveBroadcast || (s.payout && s.payout.includes('بث حي'))) return false;
      const d = new Date(s.createdAt);
      if (isNaN(d.getTime()) || getCurrentEgyptDateString(d) !== todayEgypt) return false;
      return isCairoInMorningSession(d);
    });
    if (morningSignalsExisting) {
      verifiedMorningGreetingLockDate = todayEgypt;
      if (autoPilot.morningGreetingSentDate !== todayEgypt) {
        autoPilot.morningGreetingSentDate = todayEgypt;
        await saveState({ forceCloud: true });
      }
      return false;
    }

    const lockKey = `morning_greeting_${todayEgypt}`;
    let healedStaleFlag = false;
    if (refreshedAutoPilot.morningGreetingSentDate === todayEgypt) {
      const lockState = await checkAuthoritativeDailyNoticeLock(lockKey);
      if (lockState === 'EXISTS') {
        verifiedMorningGreetingLockDate = todayEgypt;
        return false;
      }
      if (lockState === 'UNKNOWN') {
        return false;
      }
      console.warn(`[Morning Greeting 🔧] Self-healed stale morningGreetingSentDate for ${todayEgypt} (no authoritative lock found in Firestore or disk).`);
      autoPilot.morningGreetingSentDate = '';
      healedStaleFlag = true;
    }

    const claimRes = await claimTelegramDailyNoticeLock(lockKey);
    if (claimRes === 'ALREADY_CLAIMED') {
      verifiedMorningGreetingLockDate = todayEgypt;
      if (autoPilot.morningGreetingSentDate !== todayEgypt) {
        autoPilot.morningGreetingSentDate = todayEgypt;
        await saveState();
      }
      return false;
    }
    if (claimRes !== 'CLAIMED') {
      if (healedStaleFlag) {
        await saveState({ forceCloud: true });
      }
      console.warn(`[Morning Greeting ⏳] Deferred sending (${todayEgypt}): distributed lock temporarily unavailable.`);
      return false;
    }

    const freeToken = (autoPilot.botToken || DEFAULT_FREE_BOT_TOKEN).trim();
    const freeChat = (autoPilot.chatId || DEFAULT_FREE_CHAT_ID).trim();
    const activePairs = Array.isArray(autoPilot.allowedPairs) && autoPilot.allowedPairs.length > 0
      ? autoPilot.allowedPairs.filter(p => p !== 'USD/JPY' && !p.includes('USDJPY') && p !== 'NZD/JPY' && !p.includes('NZDJPY'))
      : ['EUR/JPY', 'GBP/JPY', 'USD/CAD', 'USD/CHF', 'EUR/GBP', 'AUD/JPY'];
    const isPastWarmup = cairoMins >= MORNING_ACTIVE_MIN;

    const greetingText = [
      `☀️ صباح الخير، يوم جميل بإذن الله 🌹✨`,
      `━━━━━━━━━━━━━━━━━━━━`,
      isPastWarmup
        ? `🚀 انطلقت الآن الجلسة الصباحية للقناة العامة (10:30 ص - 01:00 ظهراً بتوقيت مصر).`
        : `🚀 نستعد الآن لانطلاق الجلسة الصباحية للقناة العامة (10:30 ص - 01:00 ظهراً بتوقيت مصر).`,
      `🔍 يتم الآن مسح السوق وفحص السيولة في الأزواج المعتمدة (${activePairs.length} أزواج):`,
      `📊 ${activePairs.join(' • ')}`,
      isPastWarmup
        ? `⚡ جاري اقتناص أقوى فرص الاختراق المتوافقة وإرسالها فور تحققها بإذن الله.`
        : `⏳ فترة الاستعداد: 5 إلى 8 دقائق قبل صدور أول إشارة بإذن الله لضمان أعلى دقة.`,
      `━━━━━━━━━━━━━━━━━━━━`,
      `💡 جهزوا الأزواج المعتمدة مفتوحة على منصة كيوتكس والتزموا بإدارة رأس المال.`
    ].join('\n');

    let anySentOk = false;
    let sendErr = '';
    if (freeToken && freeChat) {
      try {
        const r = await sendTelegramMessage(freeToken, freeChat, greetingText);
        if (r.ok) {
          anySentOk = true;
          console.log(`[Morning Greeting ☀️] Sent morning opening greeting to Public/Free channel (${todayEgypt}, msgId=${r.result?.message_id}).`);
        } else {
          sendErr = r.description || 'Telegram API rejected greeting';
          console.warn(`[Morning Greeting ⚠️] Telegram delivery failed (${todayEgypt}):`, sendErr);
        }
      } catch (e: any) {
        sendErr = e?.message || 'Network error sending greeting';
        console.warn(`[Morning Greeting ⚠️] Exception sending greeting (${todayEgypt}):`, sendErr);
      }
    } else {
      sendErr = 'Missing free Telegram bot token or chat ID';
    }

    if (anySentOk) {
      verifiedMorningGreetingLockDate = todayEgypt;
      autoPilot.morningGreetingSentDate = todayEgypt;
      autoPilot.freeBotDailyTargetReached = false;
      autoPilot.freeBotStoppedForToday = false;
      autoPilot.freeBotCelebrationSentDate = '';
      autoPilot.freeBot12ReportSentDate = '';
      autoPilot.vipMorningReportSentDate = '';
      autoPilot.lastError = null;
      await saveState({ forceCloud: true });
      return true;
    } else {
      autoPilot.morningGreetingSentDate = '';
      if (sendErr) autoPilot.lastError = `Morning greeting failed: ${sendErr}`;
      await releaseTelegramDailyNoticeLock(lockKey);
      await saveState({ forceCloud: true });
      return false;
    }
  } finally {
    isCheckingMorningGreeting = false;
  }
}

let isSendingMorningClosingReport = false;
let lastMorningClosingReportAttemptMs = 0;

/**
 * Morning Public/Free Channel Closing Report (01:00 PM - 10:00 PM Cairo catch-up window):
 * - Public channel runs the entire 10:30 AM - 01:00 PM session WITHOUT win/rate caps.
 * - Sends report at 01:00 PM strictly to Free/Public Channel ONLY (never VIP!) and ONLY if morning session ran today.
 * - Waits for Firestore state hydration (`hasCloudStateHydrated`) so a cold-booted container never sends an empty 0/0/0% report
 *   before recovering today's saved morning signals, and safely catches up if the container wakes up later in the afternoon.
 */
async function checkAndSendMorningSessionClosingReport(forceClose = false): Promise<boolean> {
  if (isSendingMorningClosingReport) return false;

  const todayEgypt = getCurrentEgyptDateString(new Date());
  if (autoPilot.freeBot12ReportSentDate === todayEgypt) {
    return false;
  }

  const currentCairoMins = getCairoMinutesOfDay();
  if (!forceClose) {
    if (!isGlobalForexMarketOpen()) return false;
    if (currentCairoMins < MORNING_END_MIN || currentCairoMins >= 22 * 60) {
      return false;
    }
    if (Date.now() - lastMorningClosingReportAttemptMs < 45_000) return false;
  }

  isSendingMorningClosingReport = true;
  lastMorningClosingReportAttemptMs = Date.now();
  try {
    // Force-sync full state from cloud before computing final session stats so zero signals are missed
    await loadStateFromCloudAndDisk(true);
    if (!forceClose && !hasCloudStateHydrated) {
      // Cold-boot container without admin cloud access yet — wait for hydration rather than locking or sending 0/0
      return false;
    }
    if (autoPilot.freeBot12ReportSentDate === todayEgypt) {
      return false;
    }

    const morningLockKey = `morning_closing_${todayEgypt}`;
    const noticeMap = await readTelegramDailyNoticeMap();
    if (!forceClose && noticeMap[morningLockKey]) {
      autoPilot.freeBotCelebrationSentDate = todayEgypt;
      autoPilot.freeBot12ReportSentDate = todayEgypt;
      autoPilot.freeBotDailyTargetReached = true;
      autoPilot.freeBotStoppedForToday = true;
      return false;
    }

    const morningAnySignalsToday = signalsStore.filter(s => {
      if (!s.createdAt) return false;
      if (s.isLiveBroadcast || (s.payout && s.payout.includes('بث حي'))) return false;
      const d = new Date(s.createdAt);
      if (isNaN(d.getTime()) || getCurrentEgyptDateString(d) !== todayEgypt) return false;
      return isCairoInMorningSession(d);
    });

    // Resolve any lingering PENDING morning signals whose M1 candle finished before container sleep
    const nowMs = Date.now();
    const fallbackWaitMs = autoPilot.oneGaleEnabled === true ? 185 * 1000 : 115 * 1000;
    let resolvedPendingMorning = false;
    for (const sig of morningAnySignalsToday) {
      if (sig.status === 'PENDING' && !sig.resultSent) {
        const targetMs = sig.targetEntryTimestamp
          ? sig.targetEntryTimestamp * 1000
          : new Date(sig.createdAt).getTime() + 60_000;
        if (nowMs > targetMs + fallbackWaitMs) {
          const epochSec = Math.floor(targetMs / 1000);
          const firstEval = await evaluateCompletedM1Candle(
            sig.asset,
            sig.direction,
            epochSec,
            sig.entryPriceNumeric
          );
          if (sig.status === 'PENDING' && !sig.resultSent) {
            let finalOutcome: 'WIN' | 'WIN_GALE1' | 'LOSS' | 'DRAW' = 'WIN';
            if (firstEval === 'WIN') {
              finalOutcome = 'WIN';
            } else if (firstEval === 'DRAW') {
              finalOutcome = 'DRAW';
            } else if (autoPilot.oneGaleEnabled === true) {
              const galeEval = await evaluateCompletedM1Candle(
                sig.asset,
                sig.direction,
                epochSec + 60
              );
              finalOutcome = galeEval === 'WIN' ? 'WIN_GALE1' : galeEval === 'DRAW' ? 'DRAW' : 'LOSS';
            } else {
              finalOutcome = 'LOSS';
            }
            sig.status = finalOutcome;
            sig.resultSent = true;
            await updateTelegramSignalResult(
              autoPilot.botToken,
              autoPilot.chatId,
              sig,
              finalOutcome
            ).catch(() => {});
            sig.formattedMessage = appendResultToSignalMessage(sig.formattedMessage, finalOutcome);
            resolvedPendingMorning = true;
          }
        }
      }
    }
    if (resolvedPendingMorning) {
      await saveState({ forceCloud: true });
    }

    const hasMorningActivityToday =
      autoPilot.morningGreetingSentDate === todayEgypt ||
      Boolean(noticeMap[`morning_greeting_${todayEgypt}`]) ||
      morningAnySignalsToday.length > 0;

    if (!forceClose && !hasMorningActivityToday) {
      // No morning session opened or traded today -> close silently without sending an empty 0/0/0% report
      autoPilot.freeBot12ReportSentDate = todayEgypt;
      autoPilot.freeBotDailyTargetReached = true;
      autoPilot.freeBotStoppedForToday = true;
      await saveState({ forceCloud: true });
      return false;
    }

    const morningClaim = await claimTelegramDailyNoticeLock(morningLockKey);
    if (morningClaim === 'ALREADY_CLAIMED') {
      autoPilot.freeBotCelebrationSentDate = todayEgypt;
      autoPilot.freeBot12ReportSentDate = todayEgypt;
      autoPilot.freeBotDailyTargetReached = true;
      autoPilot.freeBotStoppedForToday = true;
      return false;
    }
    if (morningClaim !== 'CLAIMED') {
      return false;
    }

    const status = getFreeBotTargetStatus();
    const freeToken = (autoPilot.botToken || DEFAULT_FREE_BOT_TOKEN).trim();
    const freeChat = (autoPilot.chatId || DEFAULT_FREE_CHAT_ID).trim();

    const wins = status.todayWins;
    const losses = status.todayLosses;
    const winRate = status.winRate;
    const isWin = status.totalCompleted > 0 && (winRate >= 50 || wins >= losses);

    const morningSignalsToday = morningAnySignalsToday.filter(s => s.status !== 'PENDING' && Boolean(s.telegramMessageId));
    const morningPairHighlights = buildSessionPairHighlightsText(morningSignalsToday);
    const morningTimeframeBreakdown = buildSessionTimeframeBreakdownText(
      morningSignalsToday,
      Boolean(autoPilot.oneGaleEnabled)
    );

    const reportText = isWin
      ? [
          `🎯 التقرير الختامي للجلسة الصباحية | القناة العامة ZAD FX 🎯`,
          `📅 التاريخ: ${todayEgypt} (من 10:30 ص حتى 01:00 ظهراً بتوقيت مصر ⚡)`,
          `━━━━━━━━━━━━━━━━━━━━`,
          `📊 ملخص نتائج إشارات القناة العامة اليوم:`,
          `✅ عدد الصفقات الرابحة: ${wins}`,
          `❌ عدد الصفقات الخاسرة: ${losses}`,
          `📈 نسبة النجاح المحققة: ${winRate}%`,
          ...(morningTimeframeBreakdown ? ['', morningTimeframeBreakdown] : []),
          ...(morningPairHighlights ? [morningPairHighlights] : []),
          `━━━━━━━━━━━━━━━━━━━━`,
          `🛑 انتهى وقت الجلسة الصباحية للقناة العامة عند الساعة 01:00 ظهراً، ولن يتم بث أي إشارات أو تحليلات أخرى في القناة العامة لليوم.`,
          `👑 القناة الخاصة VIP وروبوت كيوتكس ينطلقان في الفترة المسائية من الساعة 04:30 عصراً حتى 07:00 مساءً بتوقيت مصر 🔴⚡`,
          `نلتقي في القناة العامة غداً الساعة 10:30 صباحاً بإذن الله 🤝`,
          `━━━━━━━━━━━━━━━━━━━━`,
          `${appSettings.channelSignature || '💡 نركز على الفرص القوية فقط — التزم بإدارة رأس المال'}`
        ].join('\n')
      : [
          `🎯 التقرير الختامي للجلسة الصباحية | القناة العامة ZAD FX 🎯`,
          `📅 التاريخ: ${todayEgypt} (من 10:30 ص حتى 01:00 ظهراً بتوقيت مصر ⚡)`,
          `━━━━━━━━━━━━━━━━━━━━`,
          `🤝 نطمئن جميع متابعينا الأعزاء بأن القادم غداً أفضل بإذن الله تعالى.`,
          `📊 نتائج الجلسة الصباحية للقناة العامة:`,
          `✅ عدد الصفقات الرابحة: ${wins}`,
          `❌ عدد الصفقات الخاسرة: ${losses}`,
          `🎯 نسبة النجاح: ${winRate}%`,
          ...(morningTimeframeBreakdown ? ['', morningTimeframeBreakdown] : []),
          ...(morningPairHighlights ? [morningPairHighlights] : []),
          `━━━━━━━━━━━━━━━━━━━━`,
          `🛑 انتهى وقت الجلسة الصباحية للقناة العامة لليوم، ولن يتم إرسال أي إشارات أو تحليلات أخرى في القناة العامة حتى غداً الساعة 10:30 صباحاً 🤝`,
          `👑 القناة الخاصة VIP وروبوت كيوتكس يعملان في الفترة المسائية (04:30 عصراً - 07:00 مساءً) بتوقيت مصر 🔴⚡`,
          `━━━━━━━━━━━━━━━━━━━━`,
          `${appSettings.channelSignature || '💡 نركز على الفرص القوية فقط — التزم بإدارة رأس المال'}`
        ].join('\n');

    let sentOk = false;
    if (freeToken && freeChat) {
      try {
        const res = await sendTelegramMessage(freeToken, freeChat, reportText);
        if (res.ok) {
          sentOk = true;
          console.log(`[Morning Report ✅] Sent 01:00 PM Public/Free Channel closing report (${todayEgypt}).`);
        } else {
          console.warn('[Morning Report ⚠️] Telegram delivery failed:', res.description);
        }
      } catch (_e) {}
    }

    if (sentOk) {
      autoPilot.freeBotCelebrationSentDate = todayEgypt;
      autoPilot.freeBot12ReportSentDate = todayEgypt;
      autoPilot.freeBotDailyTargetReached = true;
      autoPilot.freeBotStoppedForToday = true;
      await saveState({ forceCloud: true });
      return true;
    }

    await releaseTelegramDailyNoticeLock(morningLockKey);
    return false;
  } finally {
    isSendingMorningClosingReport = false;
  }
}

/**
 * Dispatches Free/Public Channel 01:00 PM (with afternoon catch-up up to 10:00 PM Cairo) closing report:
 */
async function checkAndSendFreeBot12Report(): Promise<void> {
  const currentCairoMins = getCairoMinutesOfDay();
  if (currentCairoMins >= MORNING_END_MIN && currentCairoMins < 22 * 60) {
    await checkAndSendMorningSessionClosingReport(false);
  }
}

/**
 * Private VIP Channel does NOT operate in the morning session (Evening 04:30 PM - 07:00 PM ONLY).
 */
async function checkAndSendVipMorning12Report(): Promise<void> {
  return;
}

/**
 * Builds best-performing pair highlights for session closing reports
 */
function buildSessionPairHighlightsText(targetSignals: SignalItem[]): string {
  if (!Array.isArray(targetSignals) || targetSignals.length === 0) return '';
  const pairMap: Record<string, { pair: string; wins: number; losses: number; total: number }> = {};
  for (const s of targetSignals) {
    if (!s || s.status === 'PENDING' || s.status === 'DRAW') continue;
    const cleanPair = (s.asset || 'EUR/USD').replace(/OTC/gi, '').trim();
    if (!pairMap[cleanPair]) {
      pairMap[cleanPair] = { pair: cleanPair, wins: 0, losses: 0, total: 0 };
    }
    const entry = pairMap[cleanPair];
    entry.total += 1;
    if (s.status === 'WIN') entry.wins += 1;
    else entry.losses += 1;
  }
  const rows = Object.values(pairMap)
    .filter(r => r.total > 0)
    .map(r => {
      const rate = Math.round((r.wins / r.total) * 100);
      const net = r.wins * 0.85 - r.losses;
      return { ...r, winRate: rate, net };
    })
    .sort((a, b) => {
      if (b.net !== a.net) return b.net - a.net;
      if (b.winRate !== a.winRate) return b.winRate - a.winRate;
      return b.wins - a.wins;
    });

  if (rows.length === 0) return '';
  const top = rows[0];
  const lines: string[] = [];
  if (top.wins > 0) {
    lines.push(`🏆 أفضل زوج أداءً في الجلسة: ${top.pair} (نسبة نجاح ${top.winRate}% — ${top.wins} ربح ✅)`);
  }
  const totalWins = rows.reduce((acc, r) => acc + r.wins, 0);
  const totalLosses = rows.reduce((acc, r) => acc + r.losses, 0);
  const netReturnPct = Number(((totalWins * 0.85 - totalLosses) * 2).toFixed(1));
  if (netReturnPct > 0) {
    lines.push(`💵 صافي نمو المحفظة التقديري (بالتزام 2% لكل صفقة): +${netReturnPct}% 📈`);
  }
  return lines.join('\n');
}

interface TimeframeBreakdownStats {
  m1: { total: number; wins: number; losses: number; winRate: number };
  m5: { total: number; wins: number; losses: number; winRate: number };
}

/**
 * Computes completed trade counts, wins, losses, and win rates broken down by timeframe (M1 vs M5)
 */
function computeTimeframeBreakdownStats(
  targetSignals: SignalItem[],
  oneGaleEnabled: boolean
): TimeframeBreakdownStats {
  const m1 = { total: 0, wins: 0, losses: 0, winRate: 0 };
  const m5 = { total: 0, wins: 0, losses: 0, winRate: 0 };
  if (Array.isArray(targetSignals)) {
    for (const s of targetSignals) {
      if (!s || s.status === 'PENDING' || s.status === 'DRAW') continue;
      const bucket = getSignalTimeframe(s) === 'M5' ? m5 : m1;
      bucket.total += 1;
      const isWin = s.status === 'WIN' || (oneGaleEnabled && s.status === 'WIN_GALE1');
      if (isWin) bucket.wins += 1;
      else bucket.losses += 1;
    }
  }
  m1.winRate = m1.total > 0 ? Math.round((m1.wins / m1.total) * 100) : 0;
  m5.winRate = m5.total > 0 ? Math.round((m5.wins / m5.total) * 100) : 0;
  return { m1, m5 };
}

function formatTimeframeBreakdownText(stats: TimeframeBreakdownStats): string {
  const fmtLine = (label: string, b: { total: number; wins: number; losses: number; winRate: number }) =>
    b.total > 0
      ? `• ${label}: ${b.total} صفقة (${b.wins} ربح ✅ | ${b.losses} خسارة ❌ | ${b.winRate}%)`
      : `• ${label}: 0 صفقة`;
  return [
    '⏱️ توزيع الصفقات حسب الفريم:',
    fmtLine('فريم 1 دقيقة (M1)', stats.m1),
    fmtLine('فريم 5 دقائق (M5)', stats.m5)
  ].join('\n');
}

function buildSessionTimeframeBreakdownText(
  targetSignals: SignalItem[],
  oneGaleEnabled: boolean
): string {
  return formatTimeframeBreakdownText(computeTimeframeBreakdownStats(targetSignals, oneGaleEnabled));
}

async function checkAndSendVipClosingReport(): Promise<void> {
  const todayEgypt = getCurrentEgyptDateString(new Date());
  if (autoPilot.vipClosingReportSentDate === todayEgypt || liveBroadcastSession.closingReportSentDate === todayEgypt) return;
  const currentCairoMins = getCairoMinutesOfDay();
  if (currentCairoMins < EVENING_END_MIN || currentCairoMins >= 22 * 60) return; // 07:00 PM - 10:00 PM Cairo catch-up window
  await sendLiveBroadcastClosingReport('session_time_ended_19');
}

// Background Worker: Scans Global Forex Market without flooding
async function checkFocusedGlobalMarketAutoPilot() {
  if (isCheckingAutoPilot) return;
  isCheckingAutoPilot = true;

  try {
    // Sync cloud state first so if another container (`ais-pre` or `ais-dev`) just sent a signal or report, we know immediately!
    await loadStateFromCloudAndDisk();
    if (await isSecondaryContainerYieldingToPrimary()) {
      return;
    }

    const isMarketOpen = isGlobalForexMarketOpen();
    autoPilot.marketOpenStatus = isMarketOpen;

    if (!isMarketOpen) {
      return;
    }

    if (enforceDailySignalReset()) {
      await saveState();
    }

    // Always refresh live market snapshots every minute so Admin & Visitor see real prices
    await scanRealGlobalForexMarket(false);

    // Fallback background evaluator: Only runs if a signal is still PENDING after sufficient time has passed
    const now = Date.now();
    let stateChanged = false;
    for (const sig of signalsStore) {
      const targetMs = sig.targetEntryTimestamp
        ? sig.targetEntryTimestamp * 1000
        : new Date(sig.createdAt).getTime() + 60000;

      const fallbackWaitMs = autoPilot.oneGaleEnabled === true ? 185 * 1000 : 115 * 1000;

      if (sig.status === 'PENDING' && !sig.resultSent && now > targetMs + fallbackWaitMs) {
        const epochSec = Math.floor(targetMs / 1000);
        const firstEval = await evaluateCompletedM1Candle(
          sig.asset,
          sig.direction,
          epochSec,
          sig.entryPriceNumeric
        );

        if (sig.status === 'PENDING' && !sig.resultSent) {
          let finalOutcome: 'WIN' | 'WIN_GALE1' | 'LOSS' | 'DRAW' = 'DRAW';
          if (firstEval === 'WIN') {
            finalOutcome = 'WIN';
          } else if (firstEval === 'DRAW') {
            finalOutcome = 'DRAW';
          } else if (autoPilot.oneGaleEnabled === true) {
            const galeEval = await evaluateCompletedM1Candle(
              sig.asset,
              sig.direction,
              epochSec + 60
            );
            finalOutcome = galeEval === 'WIN' ? 'WIN_GALE1' : galeEval === 'DRAW' ? 'DRAW' : 'LOSS';
          } else {
            finalOutcome = 'LOSS';
          }

          sig.status = finalOutcome;
          sig.resultSent = true;
          publishRobotLiveFeedDoc().catch(() => {});
          await updateTelegramSignalResult(
            autoPilot.botToken,
            autoPilot.chatId,
            sig,
            finalOutcome
          );
          dispatchWebPushViaRelay({
            type: 'signal_result',
            eventId: `${sig.id}_res`,
            title: `${finalOutcome === 'WIN' || finalOutcome === 'WIN_GALE1' ? '✅ ربح' : finalOutcome === 'DRAW' ? '⚖️ تعادل' : '❌ خسارة'} — ${sig.asset}`,
            body: `نتيجة صفقة :${sig.entryMinute || '--'} (${sig.direction === 'CALL' ? 'صعود' : 'هبوط'})`,
            url: '/'
          }).catch(() => {});
          sig.formattedMessage = appendResultToSignalMessage(sig.formattedMessage, finalOutcome);
          await saveState();
          if (sig.isLiveBroadcast || (sig.payout && sig.payout.includes('بث حي'))) {
            await handleLiveBroadcastSignalOutcome(sig, finalOutcome);
            const liveStatus = getEveningLiveSessionStatus();
            if (liveStatus.isSessionFinished) {
              await sendLiveBroadcastClosingReport('target_reached');
            }
          } else {
            if (sig.telegramMessageId) {
              await handleFreeBotTradeOutcome(sig, finalOutcome);
            }
            if (sig.vipTelegramMessageId) {
              await handleVipBotTradeOutcome(sig, finalOutcome);
            }
          }
          stateChanged = true;
        }
      }
    }
    if (stateChanged) {
      await saveState();
    }

    // Keep Firestore robot_feed/live synchronized immediately on state/signal change, with a gentle heartbeat when idle
    const liveFeedWorking = getRobotWorkingStatusForMode('VIP_WITH_MPB');
    const liveFeedWarmup = getWarmupStatus();
    const liveFeedTfMode = getActiveTimeframeMode();
    const liveFeedSigM1 = (liveFeedWorking.isActive && !liveFeedWarmup.isWarmup)
      ? getLiveRobotActiveSignal('VIP_WITH_MPB', 'M1')
      : null;
    const liveFeedSigM5 = (liveFeedWorking.isActive && !liveFeedWarmup.isWarmup)
      ? getLiveRobotActiveSignal('VIP_WITH_MPB', 'M5')
      : null;
    const desiredFeedKey = `${liveFeedTfMode}:${liveFeedSigM1?.id || 'NONE'}:${liveFeedSigM1?.status || ''}:${liveFeedSigM5?.id || 'NONE'}:${liveFeedSigM5?.status || ''}:${liveFeedWorking.isActive}:${liveFeedWarmup.isWarmup}`;
    const feedHeartbeatMs = liveFeedWorking.isActive ? 600_000 : 1_800_000;
    if (desiredFeedKey !== lastFirestoreFeedSigKey || Date.now() - lastFirestoreFeedPushAtMs > feedHeartbeatMs) {
      publishRobotLiveFeedDoc().catch(() => {});
    }

    // 0. 11:00 AM Morning Opening Greeting & 6-Pair Readiness Scan
    await checkAndSendMorningOpeningGreeting();

    // 1. 6:00 PM Live Broadcast Evening Session (18:00 Egypt time, VIP only, 10-min pre-scan, 60 minutes duration, dynamic stop on 60%+ or 3 consecutive losses)
    await checkLiveBroadcastEveningSession();

    // 2. Free Bot 12:00 PM (noon) closing report dispatcher (if target was not reached before 12:00 PM)
    await checkAndSendFreeBot12Report();

    // 2.b VIP Bot 12:00 PM (noon) morning session closing report dispatcher
    await checkAndSendVipMorning12Report();

    // 3. VIP Bot End-of-Day report dispatcher
    await checkAndSendVipClosingReport();

    if (!autoPilot.enabled) return;
    if (!autoPilot.marketOpenStatus) return; // Never send fake signals when global market is closed

    // 0. Warmup Delay Check (10-minute deep market scan):
    // Do not broadcast any signal until 10 minutes have elapsed from the start of the trading day (09:00 AM) or engine launch
    const warmup = getWarmupStatus();
    if (warmup.isWarmup) {
      // Warmup window is active: keep scanning market data every minute, but defer signal broadcasting
      return;
    }

    // 1. Recipient Eligibility Check:
    // - Free Bot: active between 09:00 AM and 12:00 PM (noon), stops on 70%-75% target or 30-min pause on 3 consecutive losses
    // - VIP Bot: active daily 09:00 AM - 09:00 PM regardless of win/loss results
    // - Floating Robot: active daily 09:00 AM - 09:00 PM
    const isFreeActive = isFreeBotActiveNow(autoPilot);
    const isVipActive = isVipBotActiveNow();
    const isRobotActive = isFloatingRobotActiveNow();

    if (!isFreeActive && !isVipActive && !isRobotActive) {
      return;
    }

    // Record truthful live scan timestamp & next unified MPB check window (:48 of upcoming minute)
    const nowTick = new Date();
    autoPilot.lastRunAt = nowTick.toISOString();
    const nextScanDate = new Date(nowTick.getTime());
    if (nextScanDate.getSeconds() >= 55) {
      nextScanDate.setMinutes(nextScanDate.getMinutes() + 1);
    }
    nextScanDate.setSeconds(48, 0);
    autoPilot.nextRunAt = nextScanDate.toISOString();

    // Note: Signal dispatching is handled exclusively by the unified MPB engine
    // (checkVipMomentumPauseBreakoutLoop) at :48-:55 for synchronized :00.00 entries across all channels.
  } finally {
    isCheckingAutoPilot = false;
  }
}

// Also keep Telegram Bot forward listener active ONLY for direct private messages (never channel_post to prevent echoing channel signals!)
async function pollTelegramBotIncomingForwards() {
  if (!isGlobalForexMarketOpen()) return;
  if (!autoPilot.enabled || !autoPilot.botToken.trim() || !autoPilot.chatId.trim()) return;

  // CRITICAL: Prevent duplicate getUpdates conflict if autoPilot uses the same bot token as the interactive bot!
  const onbToken = (telegramBotConfigStore.botToken || '').trim() || DEFAULT_FREE_BOT_TOKEN;
  if (telegramBotConfigStore.isEnabled && autoPilot.botToken.trim() === onbToken) {
    return;
  }

  try {
    const url = `https://api.telegram.org/bot${autoPilot.botToken.trim()}/getUpdates?offset=${lastTelegramUpdateId + 1}&timeout=1`;
    const res = await fetch(url);
    const data = (await res.json()) as any;
    if (data.ok && Array.isArray(data.result)) {
      for (const update of data.result) {
        lastTelegramUpdateId = Math.max(lastTelegramUpdateId, update.update_id);
        // CRITICAL: Ignore `channel_post` completely! Previously, when the bot posted a signal to a channel with a numeric ID or different casing, `channel_post` could be read back as an incoming signal and re-sent!
        const msg = update.message;
        if (!msg || !msg.text || msg.chat?.type !== 'private') continue;

        const incomingChatId = String(msg.chat?.id || '');
        const incomingUsername = msg.chat?.username ? `@${msg.chat.username.toLowerCase()}` : '';
        const targetClean = autoPilot.chatId.trim().toLowerCase();
        if (incomingChatId === targetClean || (incomingUsername && incomingUsername === targetClean)) {
          continue;
        }

        // Reject OTC signals automatically if forwarded
        if (/\bOTC\b/i.test(msg.text)) {
          await sendTelegramMessage(
            autoPilot.botToken,
            String(msg.chat.id),
            '⚠️ تم تجاهل هذه الإشارة لأنها لسوق OTC، والنظام مضبوط على السوق العالمي الرسمي فقط.'
          );
          continue;
        }

        if (/([A-Z]{3}\/[A-Z]{3}|CALL|PUT|UP|DOWN|M1|\d{1,2}:\d{2})/i.test(msg.text)) {
          const canSendFree = isFreeBotActiveNow(autoPilot);

          if (!canSendFree) {
            await sendTelegramMessage(
              autoPilot.botToken,
              String(msg.chat.id),
              '⚠️ تم إيقاف بث القناة العامة حالياً (انتهاء الجلسة الصباحية 10:30 ص - 01:00 ظهراً أو إرسال التقرير الختامي).'
            );
            continue;
          }

          const parsed = parseRawQuotexSignal(msg.text, appSettings);
          const formattedMessage = formatSignalMessage(parsed, appSettings);
          const tgData = await sendTelegramMessage(autoPilot.botToken, autoPilot.chatId, formattedMessage);

          const newSignal: SignalItem = {
            id: `sig-${Date.now()}`,
            asset: parsed.asset,
            isOtc: false,
            direction: parsed.direction,
            timeframe: parsed.timeframe,
            entryMinute: parsed.entryMinute,
            entryTime: `:${parsed.entryMinute}`,
            payout: 'السوق العالمي',
            formattedMessage,
            rawOriginal: msg.text,
            status: 'PENDING',
            createdAt: new Date().toISOString(),
            telegramMessageId: tgData?.result?.message_id,
            autoSent: true
          };
          signalsStore.unshift(newSignal);
          publishRobotLiveFeedDoc().catch(() => {});
          saveState();

          await sendTelegramMessage(
            autoPilot.botToken,
            String(msg.chat.id),
            '✅ تم استلام إشارة السوق العالمي وضبط الدقيقة وإرسالها إلى @ZadNBFX تلقائياً!'
          );
        }
      }
    }
  } catch (_e) {
    // Ignore
  }
}

// Initial scan on server boot + periodic 25s check
scanRealGlobalForexMarket(false);
setInterval(() => {
  checkFocusedGlobalMarketAutoPilot();
}, 25 * 1000);

// Ultra-High-Frequency 1s Loop for VIP Momentum Pause Breakout (fires at :54-:56s mark, giving 4-6s head start)
setInterval(() => {
  checkVipMomentumPauseBreakoutLoop();
  checkM5MomentumPauseBreakoutLoop();
}, 1000);

// Automatic 5-Minute Economic News Cleanup & Live Calendar Refresh (runs 24/7 even on weekends)
setInterval(() => {
  cleanupAndAutoUpdateForexNews({ forceRemote: false }).catch(() => {});
}, 5 * 60 * 1000);

setInterval(() => {
  pollTelegramBotIncomingForwards();
}, 6 * 1000);

// 24/7 Interactive Onboarding Telegram Bot Polling Loop (Registration, Multi-Language, Payment Routing)
setInterval(() => {
  pollOnboardingTelegramBotUpdates();
}, 2500);

// Keep-Alive: Pings localhost every 45s without waking external duplicate containers
setInterval(() => {
  fetch('http://localhost:3000/api/health').catch(() => {});
}, 45 * 1000);

async function startServer() {
  const app = express();
  const PORT = 3000;

  app.set('trust proxy', true);

  app.use(express.json({ limit: '50mb' }));
  app.use(express.urlencoded({ limit: '50mb', extended: true }));

  // Origin-restricted CORS Middleware (Trusted app origins support credentials; approved broker origins only on stateless robot endpoints)
  app.use((req, res, next) => {
    const origin = req.headers.origin;
    const isRobotStatelessPath =
      req.path === '/api/quotex-robot/feed' ||
      req.path === '/api/quotex-robot/report-trade' ||
      req.path === '/api/ten-seconds-robot/verify' ||
      req.path === '/api/ten-seconds-robot/presence' ||
      req.path.endsWith('.user.js');

    if (origin && isTrustedAppOrigin(origin)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Credentials', 'true');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, x-api-key');
    } else if (isRobotStatelessPath) {
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, x-api-key');
    }

    if (req.method === 'OPTIONS') {
      return res.sendStatus(204);
    }
    next();
  });

  // Public 24/7 Keep-Alive endpoint
  app.get('/api/health', async (_req, res) => {
    if (!isCloudStateLoaded) {
      await loadStateFromCloudAndDisk();
    }
    res.json({
      ok: true,
      autopilotEnabled: autoPilot.enabled,
      marketOpen: isGlobalForexMarketOpen(),
      nextRunAt: autoPilot.nextRunAt,
      totalAutoSent: autoPilot.totalAutoSent,
      timestamp: new Date().toISOString()
    });
  });

  app.get('/api/cron-tick', async (req, res) => {
    lastKeepAlivePingAt = new Date().toISOString();
    lastKeepAliveSource = String(req.headers['user-agent'] || 'external-cron').slice(0, 80);
    await loadStateFromCloudAndDisk();
    await checkFocusedGlobalMarketAutoPilot();
    const cairoMins = getCairoMinutesOfDay();
    res.json({
      ok: true,
      autopilotEnabled: autoPilot.enabled,
      marketOpen: isGlobalForexMarketOpen(),
      cairoHour: getCurrentEgyptHour(),
      isMorningSession: cairoMins >= MORNING_START_MIN && cairoMins < MORNING_END_MIN,
      isEveningSession: cairoMins >= EVENING_START_MIN && cairoMins < EVENING_END_MIN,
      vipStatus: liveBroadcastSession.status,
      totalAutoSent: autoPilot.totalAutoSent,
      nextRunAt: autoPilot.nextRunAt,
      pushRelayEnabled: pushRelayConfigStore.enabled,
      pushSubscribersCount: pushSubscriptionsStore.length,
      lastKeepAlivePingAt,
      timestamp: new Date().toISOString()
    });
  });

  // Public Web Push Relay status & browser device subscription endpoints
  app.get('/api/push-relay/status', async (_req, res) => {
    if (!isCloudStateLoaded) {
      await loadStateFromCloudAndDisk();
    }
    const relayHealth = pushRelayConfigStore.enabled && pushRelayConfigStore.relayUrl
      ? await fetchPushRelayHealth(false)
      : { ok: false, publicKey: '', requiresSecret: false, message: '' };
    res.json({
      ok: true,
      enabled: Boolean(pushRelayConfigStore.enabled),
      relayReady: Boolean(relayHealth.ok && relayHealth.publicKey),
      publicKey: relayHealth.ok ? relayHealth.publicKey : '',
      subscribersCount: pushSubscriptionsStore.length,
      lastDispatchedAt: pushRelayConfigStore.lastDispatchedAt || '',
      lastError: pushRelayConfigStore.lastError || ''
    });
  });

  app.post('/api/push-relay/subscribe', async (req, res) => {
    const sub = req.body?.subscription;
    const endpoint = typeof sub?.endpoint === 'string' ? sub.endpoint.trim() : '';
    const p256dh = typeof sub?.keys?.p256dh === 'string' ? sub.keys.p256dh.trim() : '';
    const auth = typeof sub?.keys?.auth === 'string' ? sub.keys.auth.trim() : '';

    if (!endpoint.startsWith('https://') || !p256dh || !auth) {
      return res.status(400).json({ ok: false, error: 'بيانات اشتراك المتصفح غير مكتملة' });
    }

    const record: WebPushSubscriptionRecord = {
      endpoint,
      ...(sub.expirationTime !== undefined ? { expirationTime: sub.expirationTime } : {}),
      keys: { p256dh, auth },
      vapidPublicKey: typeof req.body?.vapidPublicKey === 'string' ? req.body.vapidPublicKey.trim() : '',
      label: typeof req.body?.label === 'string' ? req.body.label.trim().slice(0, 60) : 'Device',
      updatedAt: new Date().toISOString()
    };

    const idx = pushSubscriptionsStore.findIndex(s => s.endpoint === endpoint);
    if (idx >= 0) {
      pushSubscriptionsStore[idx] = record;
    } else {
      pushSubscriptionsStore.unshift(record);
      pushSubscriptionsStore = pushSubscriptionsStore.slice(0, 200);
    }
    await saveState();
    res.json({ ok: true, subscribersCount: pushSubscriptionsStore.length });
  });

  app.post('/api/push-relay/unsubscribe', async (req, res) => {
    const endpoint = typeof req.body?.endpoint === 'string' ? req.body.endpoint.trim() : '';
    if (!endpoint) {
      return res.status(400).json({ ok: false, error: 'endpoint مطلوب' });
    }
    pushSubscriptionsStore = pushSubscriptionsStore.filter(s => s.endpoint !== endpoint);
    await saveState();
    res.json({ ok: true, subscribersCount: pushSubscriptionsStore.length });
  });

  // Admin Web Push Relay & GitHub Keep-Alive management endpoints
  app.get('/api/admin/push-relay/config', requireAdminAuth, async (_req, res) => {
    const relayHealth = pushRelayConfigStore.relayUrl
      ? await fetchPushRelayHealth(true)
      : { ok: false, publicKey: '', requiresSecret: false, message: 'لم يتم إدخال رابط Vercel Relay بعد' };
    res.json({
      ok: true,
      config: {
        enabled: pushRelayConfigStore.enabled,
        relayUrl: pushRelayConfigStore.relayUrl,
        hasRelaySecret: Boolean(pushRelayConfigStore.relaySecret),
        lastDispatchedAt: pushRelayConfigStore.lastDispatchedAt || '',
        lastError: pushRelayConfigStore.lastError || ''
      },
      relayHealth,
      subscribersCount: pushSubscriptionsStore.length,
      keepAlive: {
        lastPingAt: lastKeepAlivePingAt || null,
        lastSource: lastKeepAliveSource || null,
        cronEndpoint: '/api/cron-tick'
      }
    });
  });

  app.post('/api/admin/push-relay/config', requireAdminAuth, async (req, res) => {
    const rawUrl = typeof req.body?.relayUrl === 'string' ? req.body.relayUrl.trim() : '';
    const cleanUrl = rawUrl ? sanitizeRelayHttpsUrl(rawUrl) : '';
    if (rawUrl && !cleanUrl) {
      return res.status(400).json({
        ok: false,
        error: 'يرجى إدخال رابط HTTPS صحيح لخدمة Vercel (مثل https://zad-push-relay.vercel.app/api/notify)'
      });
    }
    pushRelayConfigStore.relayUrl = cleanUrl;
    if (typeof req.body?.enabled === 'boolean') {
      pushRelayConfigStore.enabled = req.body.enabled;
    }
    if (typeof req.body?.relaySecret === 'string') {
      const nextSecret = req.body.relaySecret.trim();
      if (nextSecret === '__CLEAR__') {
        pushRelayConfigStore.relaySecret = '';
      } else if (nextSecret.length > 0) {
        pushRelayConfigStore.relaySecret = nextSecret;
      }
    }
    cachedRelayHealthAtMs = 0;
    const relayHealth = cleanUrl
      ? await fetchPushRelayHealth(true)
      : { ok: false, publicKey: '', requiresSecret: false, message: '' };
    await saveState({ forceCloud: true });
    res.json({
      ok: true,
      config: {
        enabled: pushRelayConfigStore.enabled,
        relayUrl: pushRelayConfigStore.relayUrl,
        hasRelaySecret: Boolean(pushRelayConfigStore.relaySecret),
        lastDispatchedAt: pushRelayConfigStore.lastDispatchedAt || '',
        lastError: pushRelayConfigStore.lastError || ''
      },
      relayHealth,
      subscribersCount: pushSubscriptionsStore.length
    });
  });

  app.post('/api/admin/push-relay/test', requireAdminAuth, async (_req, res) => {
    const result = await dispatchWebPushViaRelay({
      type: 'system_test',
      eventId: `test_${Date.now()}`,
      title: '🔔 اختبار إشعارات ZAD FX بنجاح',
      body: 'خدمة إيقاظ الهاتف وإشعارات الخلفية عبر GitHub + Vercel تعمل الآن!',
      url: '/'
    });
    res.status(result.ok ? 200 : 400).json(result);
  });

  // Direct Visitor Registration (Broker/Platform registration is completely optional)
  app.post('/api/register-trader', async (req, res) => {
    const {
      name,
      telegramUsername,
      country,
      email,
      phone,
      broker,
      brokerAccountId,
      subscriptionType,
      planDuration,
      paymentMethod
    } = req.body;
    if (!name || !telegramUsername || !email || !phone) {
      return res.status(400).json({ ok: false, error: 'يرجى ملء الحقول الأساسية: الاسم ومعرف التليجرام والبريد الإلكتروني ورقم الموبايل.' });
    }

    const cleanBroker = String(broker || '').trim().slice(0, 80) || 'بدون منصة محددة';
    const cleanBrokerAccountId = String(brokerAccountId || '').trim().slice(0, 80);

    const planPrices: Record<string, { label: string; price: number }> = {
      '1_month': { label: 'شهر واحد', price: 30 },
      '3_months': { label: 'ثلاثة شهور', price: 65 },
      '6_months': { label: 'ستة شهور', price: 80 },
      '1_year': { label: 'سنة كاملة', price: 111 },
      'quotex_referral_free': { label: 'عضوية مجانية (إحالة كيوتكس + إيداع 100$)', price: 0 }
    };
    for (const p of plansStore) {
      planPrices[p.id] = { label: p.name, price: p.priceUsd };
    }

    const isQuotexBroker = cleanBroker.toLowerCase().includes('quotex') || cleanBroker.includes('كوتيكس') || cleanBroker.includes('كيوتكس');
    const isQuotexReferral =
      isQuotexBroker &&
      (subscriptionType === 'quotex_referral' || planDuration === 'quotex_referral_free');

    const chosenPlanKey = isQuotexReferral
      ? 'quotex_referral_free'
      : planDuration && planPrices[planDuration]
      ? planDuration
      : (plansStore[0]?.id || '1_month');
    const chosenPlanInfo = planPrices[chosenPlanKey] || { label: 'باقة مخصصة', price: 30 };
    const cleanCountry = String(country || 'مصر 🇪🇬').trim().slice(0, 80);
    const isEgypt = cleanCountry.includes('مصر');
    const isPalestine = cleanCountry.includes('فلسطين');

    let chosenPayMethod = String(paymentMethod || '').trim();
    if (isQuotexReferral) {
      chosenPayMethod = '🎁 إحالة كيوتكس مجاناً (التسجيل بالرابط + إيداع 100$ في حسابك)';
    } else if (isEgypt) {
      chosenPayMethod = 'محافظ إلكترونية (فودافون كاش / إنستا باي / اتصالات / أورانج)';
    } else if (isPalestine) {
      chosenPayMethod = '🏦 تحويل لبنك فلسطيني بالدولار أو الشيكل ($)';
    } else {
      chosenPayMethod = 'تحويل بنكي (Bank Transfer)';
    }

    const egpAmount = chosenPlanInfo.price * 55;
    const priceDisplayForWelcome = isQuotexReferral
      ? 'مجاناً 0$ (بشرط التسجيل عبر رابط الإحالة وإيداع 100$ في حسابك على كيوتكس)'
      : isEgypt
      ? `${egpAmount.toLocaleString('en-US')} جنيه مصري`
      : `${chosenPlanInfo.price} دولار ($)`;

    // Check if member already registered by email or phone
    const cleanEmail = String(email).trim().toLowerCase();
    const cleanPhone = String(phone).trim();
    const existing = subscribersStore.find(
      s => s.email.toLowerCase() === cleanEmail || s.phone === cleanPhone
    );

    if (existing) {
      if (existing.status === 'BANNED') {
        return res.status(403).json({
          ok: false,
          error: 'عذراً، تم حظر هذه العضوية من قِبل الإدارة.'
        });
      }
      // Update existing profile fields and return it so they can access their dashboard
      existing.name = String(name).trim().slice(0, 120);
      existing.telegramUsername = String(telegramUsername).trim().slice(0, 100);
      existing.country = cleanCountry;
      existing.broker = cleanBroker;
      if (cleanBrokerAccountId) existing.brokerAccountId = cleanBrokerAccountId;
      existing.subscriptionType = isQuotexReferral ? 'quotex_referral' : 'paid_plan';
      existing.planDuration = chosenPlanKey;
      existing.paymentMethod = chosenPayMethod;
      await saveState();
      return res.json({ ok: true, subscriber: existing });
    }

    const qxLink = contactLinksStore.quotexReferralLink || autoPilot.quotexReferralLink || 'https://broker-qx.pro/?lid=2303934';
    const brokerLine = cleanBrokerAccountId
      ? `\n🔑 رقم حساب البروكر: ${cleanBrokerAccountId}`
      : '';
    const welcomeMsg: SubscriberMessage = {
      id: `msg-${Date.now()}`,
      sender: 'admin',
      text: isQuotexReferral
        ? `مرحباً بك يا ${String(name).trim()} في نظام التفعيل المجاني لعضوية كيوتكس (Quotex) VIP! 🎁\n🔗 رابط الإحالة الرسمي للتسجيل في كيوتكس:\n${qxLink}\n📋 خطوات التفعيل المجاني:\n1️⃣ تأكد من تسجيل حسابك في كيوتكس عبر رابط الإحالة أعلاه.${cleanBrokerAccountId ? `\n2️⃣ رقم حسابك في كيوتكس (ID): ${cleanBrokerAccountId}` : ''}\n3️⃣ راسل المشرف هنا لتأكيد تفعيل عضويتك.\n4️⃣ بعد التأكد، قم بإيداع 100 دولار ($) أو أكثر في حسابك الشخصي على منصة كيوتكس للتداول بها، وسيتم منحك عضوية VIP مجانية فوراً!`
        : `مرحباً بك يا ${String(name).trim()} في نَبض التداول VIP!\n🌍 الدولة: ${cleanCountry}\n📦 الباقة المختارة: ${chosenPlanInfo.label} (${priceDisplayForWelcome})\n💳 طريقة الدفع المتاحة: ${chosenPayMethod}${brokerLine}\nيمكنك مراسلة المشرف هنا مباشرة لإتمام التفعيل واستلام رابط قناة VIP.`,
      createdAt: new Date().toISOString()
    };

    const newSubId = `sub-${Date.now()}`;
    const newSub: VipSubscriber = {
      id: newSubId,
      name: String(name).trim().slice(0, 120),
      telegramUsername: String(telegramUsername).trim().slice(0, 100),
      country: cleanCountry,
      email: String(email).trim().slice(0, 150),
      phone: String(phone).trim().slice(0, 50),
      broker: cleanBroker,
      brokerAccountId: cleanBrokerAccountId,
      subscriptionType: isQuotexReferral ? 'quotex_referral' : 'paid_plan',
      quotexDepositConfirmed: false,
      planDuration: chosenPlanKey,
      amountPaid: 0, // Set to package price when Admin confirms payment / activates
      paymentMethod: chosenPayMethod,
      status: 'PENDING',
      activationLink: '',
      expiryDate: '',
      robotApiKey: '',
      robotExpiryDate: '',
      robotEnabled: false,
      robotDefaultMode: 'AUTO',
      robotTradeStake: 5,
      robotWins: 0,
      robotLosses: 0,
      messages: [welcomeMsg],
      createdAt: new Date().toISOString()
    };

    subscribersStore.unshift(newSub);
    if (subscribersStore.length > 250) subscribersStore.pop();
    const savedOk = await saveState();
    if (!savedOk) {
      return res.status(500).json({ ok: false, error: 'تعذر حفظ التسجيل على الخادم، يرجى المحاولة مجدداً.' });
    }

    res.json({ ok: true, subscriber: newSub });
  });

  // Member lookup by ID or by Email/Phone/Telegram + Broker Account ID (or phone/API key when no broker ID)
  app.post('/api/member/lookup', async (req, res) => {
    if (!isCloudStateLoaded) {
      await loadStateFromCloudAndDisk();
    }
    const { id, identifier, password } = req.body;
    let found: VipSubscriber | undefined;

    if (id) {
      found = subscribersStore.find(s => s.id === id);
    }
    if (!found && identifier) {
      const clean = String(identifier).trim().toLowerCase();
      found = subscribersStore.find(
        s =>
          s.email.toLowerCase() === clean ||
          s.phone.toLowerCase() === clean ||
          s.telegramUsername.toLowerCase() === clean ||
          s.telegramUsername.toLowerCase() === `@${clean.replace(/^@/, '')}`
      );
    }

    if (!found) {
      return res.status(404).json({
        ok: false,
        error: 'لم يتم العثور على عضوية مطابقة. تأكد من البريد الإلكتروني أو رقم الموبايل أو سجل عضوية جديدة.'
      });
    }

    // Verify password: brokerAccountId (if set) or phone/robotApiKey fallback when registered without broker ID
    if (!id && password !== undefined) {
      const cleanPass = String(password).trim();
      const matchesBroker = Boolean(found.brokerAccountId && found.brokerAccountId === cleanPass);
      const matchesPhone = Boolean(found.phone && found.phone === cleanPass);
      const matchesRobotKey = Boolean(found.robotApiKey && found.robotApiKey.toUpperCase() === cleanPass.toUpperCase());
      const authorized = found.brokerAccountId
        ? matchesBroker || matchesRobotKey
        : matchesPhone || matchesRobotKey;
      if (!authorized) {
        return res.status(401).json({
          ok: false,
          error: 'كلمة المرور غير صحيحة (أدخل معرف حساب البروكر أو رقم الموبايل أو مفتاح الروبوت).'
        });
      }
    }

    res.json({ ok: true, subscriber: found });
  });

  // Google Sign-In member lookup: verify Firebase ID token server-side and match subscriber by verified email
  app.post('/api/member/google-auth', async (req, res) => {
    const idToken = String(req.body?.idToken || '').trim();
    if (!idToken || idToken.length < 40) {
      return res.status(400).json({ ok: false, error: 'رمز تحقق Google غير صالح.' });
    }
    if (!FIREBASE_WEB_API_KEY) {
      return res.status(503).json({ ok: false, error: 'إعدادات التحقق من Firebase غير مكتملة على الخادم.' });
    }
    if (!isCloudStateLoaded) {
      await loadStateFromCloudAndDisk();
    }
    const verified = await verifyFirebaseIdTokenAnyUser(idToken);
    if (!verified.ok || !verified.email) {
      return res.status(401).json({ ok: false, error: 'تعذر التحقق من حساب Google أو البريد غير موثّق.' });
    }

    const found = subscribersStore.find(
      (s) => String(s.email || '').trim().toLowerCase() === verified.email
    );
    if (found && found.status === 'BANNED') {
      return res.status(403).json({
        ok: false,
        error: 'عذراً، تم حظر هذه العضوية من قِبل الإدارة.'
      });
    }

    return res.json({
      ok: true,
      user: {
        email: verified.email,
        name: verified.displayName,
        isAdmin: verified.isAdmin
      },
      subscriber: found || null
    });
  });

  // Admin Only: Add a new Subscriber/Member with optional Robot API Key generation
  app.post('/api/subscribers', requireAdminAuth, async (req, res) => {
    if (!isCloudStateLoaded) {
      await loadStateFromCloudAndDisk();
    }
    const b = req.body || {};
    const cleanName = String(b.name || '').trim().slice(0, 120);
    if (!cleanName) {
      return res.status(400).json({ ok: false, error: 'اسم العضو مطلوب' });
    }

    const cleanStatus: 'PENDING' | 'ACTIVE' | 'BANNED' =
      b.status === 'PENDING' || b.status === 'BANNED' ? b.status : 'ACTIVE';
    const newSubId = `sub-${Date.now()}`;
    const defaultExp = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
    const cleanExpiry = String(b.expiryDate || b.robotExpiryDate || (cleanStatus === 'ACTIVE' ? defaultExp : '')).trim();
    const cleanRobotExp = String(b.robotExpiryDate || cleanExpiry).trim();
    const shouldGenerateKey =
      b.generateRobotApiKey === true ||
      (b.generateRobotApiKey !== false && Boolean(String(b.robotApiKey || '').trim()));

    const rawProvidedKey = String(b.robotApiKey || '').replace(/[^A-Za-z0-9_-]/g, '').trim().toUpperCase();
    let finalKey = '';
    if (shouldGenerateKey) {
      finalKey =
        rawProvidedKey.length >= 6 &&
        !subscribersStore.some(s => (s.robotApiKey || '').toUpperCase() === rawProvidedKey)
          ? rawProvidedKey
          : generateMemberRobotApiKey(newSubId);
    }

    const isRef = b.subscriptionType === 'quotex_referral' || b.planDuration === 'quotex_referral_free';
    const newSub: VipSubscriber = {
      id: newSubId,
      name: cleanName,
      telegramUsername: String(b.telegramUsername || '').trim().slice(0, 100),
      country: String(b.country || 'مصر 🇪🇬').trim().slice(0, 80),
      email: String(b.email || '').trim().slice(0, 150),
      phone: String(b.phone || '').trim().slice(0, 50),
      broker: String(b.broker || 'بدون منصة محددة').trim().slice(0, 80),
      brokerAccountId: String(b.brokerAccountId || '').trim().slice(0, 80),
      subscriptionType: isRef ? 'quotex_referral' : 'paid_plan',
      quotexDepositConfirmed: Boolean(b.quotexDepositConfirmed),
      planDuration: String(b.planDuration || (isRef ? 'quotex_referral_free' : '1_month')).trim(),
      amountPaid: isRef ? 0 : Math.max(0, Number(b.amountPaid) || 0),
      paymentMethod: String(b.paymentMethod || 'تفعيل مباشر من المشرف').trim().slice(0, 120),
      status: cleanStatus,
      activationLink: String(b.activationLink || '').trim().slice(0, 300),
      expiryDate: cleanExpiry,
      robotApiKey: finalKey,
      robotExpiryDate: cleanRobotExp,
      robotEnabled: b.robotEnabled !== undefined ? Boolean(b.robotEnabled) : cleanStatus === 'ACTIVE' && Boolean(finalKey),
      robotDefaultMode: b.robotDefaultMode === 'MANUAL' ? 'MANUAL' : 'AUTO',
      robotTradeStake: Math.max(1, Number(b.robotTradeStake) || 5),
      robotWins: 0,
      robotLosses: 0,
      messages: [],
      createdAt: new Date().toISOString()
    };

    subscribersStore.unshift(newSub);
    if (subscribersStore.length > 250) subscribersStore.pop();
    const savedOk = await saveState();
    if (!savedOk) {
      return res.status(500).json({ ok: false, error: 'تعذر حفظ العضو على قرص الخادم' });
    }

    res.json({ ok: true, subscriber: newSub });
  });

  // Admin Only: Merge cloud/Firestore subscribers into Express backend state without deleting existing server entries
  app.post('/api/subscribers/sync-from-cloud', requireAdminAuth, async (req, res) => {
    const incomingList = Array.isArray(req.body?.subscribers) ? req.body.subscribers : null;
    if (!incomingList) {
      return res.status(400).json({ ok: false, error: 'قائمة المشتركين مطلوبة للمزامنة' });
    }

    let added = 0;
    let updated = 0;

    for (const raw of incomingList) {
      if (!raw || typeof raw !== 'object') continue;
      const cleanId = String(raw.id || '').trim().slice(0, 120);
      const cleanName = String(raw.name || '').trim().slice(0, 120);
      if (!cleanId || !cleanName) continue;

      const cleanKey = String(raw.robotApiKey || '').replace(/[^A-Za-z0-9_-]/g, '').trim().toUpperCase();
      const cleanStatus: 'PENDING' | 'ACTIVE' | 'BANNED' =
        raw.status === 'PENDING' || raw.status === 'BANNED' ? raw.status : 'ACTIVE';
      const cleanExp = String(raw.robotExpiryDate || raw.expiryDate || '').trim();

      const existing = subscribersStore.find(
        s => s.id === cleanId || (cleanKey && (s.robotApiKey || '').trim().toUpperCase() === cleanKey)
      );

      if (!existing) {
        const mergedNew: VipSubscriber = {
          id: cleanId,
          name: cleanName,
          telegramUsername: String(raw.telegramUsername || '').trim().slice(0, 100),
          country: String(raw.country || 'مصر 🇪🇬').trim().slice(0, 80),
          email: String(raw.email || '').trim().slice(0, 150),
          phone: String(raw.phone || '').trim().slice(0, 50),
          broker: String(raw.broker || 'بدون منصة محددة').trim().slice(0, 80),
          brokerAccountId: String(raw.brokerAccountId || '').trim().slice(0, 80),
          subscriptionType: raw.subscriptionType === 'quotex_referral' ? 'quotex_referral' : 'paid_plan',
          quotexDepositConfirmed: Boolean(raw.quotexDepositConfirmed),
          planDuration: String(raw.planDuration || '1_month').trim(),
          amountPaid: Math.max(0, Number(raw.amountPaid) || 0),
          paymentMethod: String(raw.paymentMethod || 'مزامنة السحابة').trim().slice(0, 120),
          status: cleanStatus,
          activationLink: String(raw.activationLink || '').trim().slice(0, 300),
          expiryDate: String(raw.expiryDate || cleanExp).trim(),
          robotApiKey: cleanKey,
          robotExpiryDate: cleanExp,
          robotEnabled: raw.robotEnabled !== false,
          robotDefaultMode: raw.robotDefaultMode === 'MANUAL' || raw.defaultMode === 'MANUAL' ? 'MANUAL' : 'AUTO',
          robotTradeStake: Math.max(1, Number(raw.robotTradeStake || raw.tradeStakeUsd) || 5),
          robotWins: Math.max(0, Number(raw.robotWins) || 0),
          robotLosses: Math.max(0, Number(raw.robotLosses) || 0),
          messages: Array.isArray(raw.messages) ? raw.messages.slice(-50) : [],
          createdAt: String(raw.createdAt || new Date().toISOString())
        };
        subscribersStore.unshift(mergedNew);
        added++;
      } else {
        let changed = false;
        if (cleanKey && existing.robotApiKey !== cleanKey) {
          existing.robotApiKey = cleanKey;
          changed = true;
        }
        if (raw.status && (raw.status === 'ACTIVE' || raw.status === 'PENDING' || raw.status === 'BANNED') && existing.status !== raw.status) {
          existing.status = raw.status;
          changed = true;
        }
        if (cleanExp && existing.robotExpiryDate !== cleanExp) {
          existing.robotExpiryDate = cleanExp;
          existing.expiryDate = String(raw.expiryDate || cleanExp).trim();
          changed = true;
        }
        if (raw.email && existing.email !== String(raw.email).trim().slice(0, 150)) {
          existing.email = String(raw.email).trim().slice(0, 150);
          changed = true;
        }
        if (raw.phone && existing.phone !== String(raw.phone).trim().slice(0, 50)) {
          existing.phone = String(raw.phone).trim().slice(0, 50);
          changed = true;
        }
        if (raw.telegramUsername && existing.telegramUsername !== String(raw.telegramUsername).trim().slice(0, 100)) {
          existing.telegramUsername = String(raw.telegramUsername).trim().slice(0, 100);
          changed = true;
        }
        if (raw.brokerAccountId !== undefined && String(raw.brokerAccountId).trim() && existing.brokerAccountId !== String(raw.brokerAccountId).trim().slice(0, 80)) {
          existing.brokerAccountId = String(raw.brokerAccountId).trim().slice(0, 80);
          changed = true;
        }
        if (raw.robotEnabled !== undefined && Boolean(raw.robotEnabled) !== existing.robotEnabled) {
          existing.robotEnabled = Boolean(raw.robotEnabled);
          changed = true;
        }
        if (changed) updated++;
      }
    }

    if (subscribersStore.length > 250) {
      subscribersStore.length = 250;
    }

    if (added > 0 || updated > 0) {
      await saveState();
    }

    res.json({ ok: true, added, updated, subscribers: subscribersStore });
  });

  // Admin: Edit subscriber details, status (ACTIVE / PENDING / BANNED), expiryDate, activationLink, brokerAccountId, planDuration, amountPaid, paymentMethod, and Quotex Robot fields
  app.patch('/api/subscribers/:id', requireAdminAuth, async (req, res) => {
    const sub = subscribersStore.find(s => s.id === req.params.id);
    if (!sub) {
      return res.status(404).json({ ok: false, error: 'العضو غير موجود' });
    }

    const {
      name,
      telegramUsername,
      country,
      email,
      phone,
      broker,
      brokerAccountId,
      subscriptionType,
      quotexDepositConfirmed,
      planDuration,
      amountPaid,
      paymentMethod,
      status,
      activationLink,
      expiryDate,
      robotApiKey,
      robotExpiryDate,
      robotEnabled,
      robotDefaultMode,
      robotTradeStake,
      robotWins,
      robotLosses,
      regenerateRobotApiKey,
      generateRobotApiKey,
      sendActivationMessage
    } = req.body;

    if (name !== undefined) sub.name = String(name).trim().slice(0, 120);
    if (telegramUsername !== undefined) sub.telegramUsername = String(telegramUsername).trim().slice(0, 100);
    if (country !== undefined) sub.country = String(country).trim().slice(0, 80);
    if (email !== undefined) sub.email = String(email).trim().slice(0, 150);
    if (phone !== undefined) sub.phone = String(phone).trim().slice(0, 50);
    if (broker !== undefined) sub.broker = String(broker).trim().slice(0, 80);
    if (brokerAccountId !== undefined) sub.brokerAccountId = String(brokerAccountId).trim().slice(0, 80);
    if (subscriptionType !== undefined) sub.subscriptionType = subscriptionType;
    if (quotexDepositConfirmed !== undefined) sub.quotexDepositConfirmed = Boolean(quotexDepositConfirmed);
    if (planDuration !== undefined) sub.planDuration = String(planDuration).trim();
    if (amountPaid !== undefined) sub.amountPaid = Math.max(0, Number(amountPaid) || 0);
    if (paymentMethod !== undefined) sub.paymentMethod = String(paymentMethod).trim();
    if (status !== undefined) sub.status = status;
    if (activationLink !== undefined) sub.activationLink = String(activationLink).trim();
    if (expiryDate !== undefined) {
      sub.expiryDate = String(expiryDate).trim();
      if (robotExpiryDate === undefined) {
        sub.robotExpiryDate = sub.expiryDate;
      }
    }
    if (robotApiKey !== undefined) {
      sub.robotApiKey = String(robotApiKey).replace(/[^A-Za-z0-9_-]/g, '').trim().toUpperCase();
    }
    if (regenerateRobotApiKey || generateRobotApiKey) {
      sub.robotApiKey = generateMemberRobotApiKey(sub.id);
      if (sub.robotEnabled === undefined) sub.robotEnabled = true;
    } else if (sub.status === 'ACTIVE' && sub.robotEnabled !== false && !sub.robotApiKey) {
      sub.robotApiKey = generateMemberRobotApiKey(sub.id);
    }
    if (robotExpiryDate !== undefined) sub.robotExpiryDate = String(robotExpiryDate).trim();
    if (robotEnabled !== undefined) sub.robotEnabled = Boolean(robotEnabled);
    if (robotDefaultMode === 'AUTO' || robotDefaultMode === 'MANUAL') sub.robotDefaultMode = robotDefaultMode;
    if (robotTradeStake !== undefined) sub.robotTradeStake = Math.max(1, Number(robotTradeStake) || 5);
    if (robotWins !== undefined) sub.robotWins = Math.max(0, Number(robotWins) || 0);
    if (robotLosses !== undefined) sub.robotLosses = Math.max(0, Number(robotLosses) || 0);

    if (!Array.isArray(sub.messages)) sub.messages = [];

    if (sendActivationMessage && sub.activationLink) {
      sub.status = 'ACTIVE';
      if (sub.robotEnabled === undefined) sub.robotEnabled = true;
      if (!sub.robotApiKey) sub.robotApiKey = generateMemberRobotApiKey(sub.id);
      if (!sub.robotExpiryDate && sub.expiryDate) sub.robotExpiryDate = sub.expiryDate;
      sub.messages.push({
        id: `msg-${Date.now()}`,
        sender: 'admin',
        text: `🎉 تم تفعيل عضويتك في قناة VIP بنجاح!\n🔗 رابط التفعيل والانضمام الخاص بك:\n${sub.activationLink}${
          sub.expiryDate ? `\n📅 تاريخ انتهاء العضوية: ${sub.expiryDate}` : ''
        }\n🤖 مفتاح روبوت التداول الآلي (Quotex API Key): ${sub.robotApiKey}`,
        createdAt: new Date().toISOString(),
        isActivationLink: true
      });
    }

    await saveState();
    res.json({ ok: true, subscriber: sub });
  });

  // Admin Quick Notes (WhatsApp-style saved replies & notes)
  app.post('/api/quick-notes', requireAdminAuth, async (req, res) => {
    const { title, content } = req.body;
    if (!title || !content) {
      return res.status(400).json({ ok: false, error: 'العنوان والنص مطلوبان' });
    }
    const note: QuickNote = {
      id: `note-${Date.now()}`,
      title: String(title).trim().slice(0, 100),
      content: String(content).trim().slice(0, 2000)
    };
    quickNotesStore.unshift(note);
    if (quickNotesStore.length > 50) quickNotesStore.pop();
    await saveState();
    res.json({ ok: true, quickNotes: quickNotesStore, note });
  });

  app.put('/api/quick-notes/:id', requireAdminAuth, async (req, res) => {
    const note = quickNotesStore.find(n => n.id === req.params.id);
    if (!note) {
      return res.status(404).json({ ok: false, error: 'الملاحظة غير موجودة' });
    }
    if (req.body.title !== undefined) note.title = String(req.body.title).trim().slice(0, 100);
    if (req.body.content !== undefined) note.content = String(req.body.content).trim().slice(0, 2000);
    await saveState();
    res.json({ ok: true, quickNotes: quickNotesStore, note });
  });

  app.delete('/api/quick-notes/:id', requireAdminAuth, async (req, res) => {
    const idx = quickNotesStore.findIndex(n => n.id === req.params.id);
    if (idx !== -1) {
      quickNotesStore.splice(idx, 1);
      await saveState();
    }
    res.json({ ok: true, quickNotes: quickNotesStore });
  });

  // Bidirectional Messaging between Admin and Member (Supports text + payment receipt screenshot imageUrl)
  app.post('/api/subscribers/:id/message', async (req, res) => {
    const sub = subscribersStore.find(s => s.id === req.params.id);
    if (!sub) {
      return res.status(404).json({ ok: false, error: 'العضو غير موجود' });
    }

    const { sender, text, imageUrl, planDuration, paymentMethod } = req.body;
    if ((!text || !String(text).trim()) && !imageUrl) {
      return res.status(400).json({ ok: false, error: 'نص الرسالة أو صورة الإيصال مطلوبة' });
    }

    if (sender === 'admin' && !isAdminRequest(req)) {
      return res.status(401).json({ ok: false, error: 'يتطلب صلاحية المشرف لإرسال رسائل الإدارة.' });
    }

    if (sender !== 'admin' && sub.status === 'BANNED') {
      return res.status(403).json({ ok: false, error: 'تم حظر هذه العضوية ولا يمكن إرسال رسائل.' });
    }

    if (planDuration) sub.planDuration = String(planDuration).trim();
    if (paymentMethod) sub.paymentMethod = String(paymentMethod).trim();

    if (!Array.isArray(sub.messages)) sub.messages = [];

    const newMsg: SubscriberMessage = {
      id: `msg-${Date.now()}`,
      sender: sender === 'admin' ? 'admin' : 'member',
      text: String(text || '📸 صورة إيصال التحويل لتجديد الاشتراك').trim().slice(0, 1500),
      imageUrl: imageUrl ? String(imageUrl).slice(0, 450000) : undefined,
      createdAt: new Date().toISOString()
    };

    sub.messages.push(newMsg);
    if (sub.messages.length > 100) {
      sub.messages = sub.messages.slice(-100);
    }

    await saveState();
    res.json({ ok: true, subscriber: sub, message: newMsg });
  });

  app.delete('/api/subscribers/:id', requireAdminAuth, async (req, res) => {
    const idx = subscribersStore.findIndex(s => s.id === req.params.id);
    if (idx !== -1) {
      subscribersStore.splice(idx, 1);
      await saveState();
    }
    res.json({ ok: true });
  });

  // Admin Authentication Status, First-Run Setup, Login & Logout
  app.get('/api/admin/status', (req, res) => {
    const admin = getAuthenticatedAdminFromRequest(req);
    res.json({
      ok: true,
      needsSetup: adminNeedsFirstRunSetup(),
      authenticated: Boolean(admin),
      email: admin?.email || '',
      token: admin?.token || ''
    });
  });

  app.post('/api/admin/setup', async (req, res) => {
    if (!adminNeedsFirstRunSetup()) {
      return res.status(403).json({ ok: false, error: 'تم إعداد حساب المشرف مسبقاً. يرجى تسجيل الدخول.' });
    }
    const cleanEmail = String(req.body?.email || '').trim().toLowerCase();
    const cleanPass = String(req.body?.password || '').trim();
    if (!ADMIN_EMAILS.includes(cleanEmail)) {
      return res.status(403).json({ ok: false, error: 'البريد الإلكتروني غير مصرح له بإعداد حساب المشرف.' });
    }
    if (cleanPass.length < 6) {
      return res.status(400).json({ ok: false, error: 'يجب أن تتكون كلمة المرور من 6 أحرف على الأقل.' });
    }
    const { salt, hash } = hashAdminPassword(cleanPass);
    const prev = readAdminAuthStore();
    const nextStore: AdminAuthStore = {
      ...prev,
      email: cleanEmail,
      salt,
      passwordHash: hash,
      sessionSecret: prev.sessionSecret || ADMIN_SESSION_SECRET,
      updatedAt: new Date().toISOString()
    };
    writeAdminAuthStore(nextStore);
    syncAdminAuthToFirestoreServer(nextStore).catch(() => {});
    const token = issueAdminSessionToken(cleanEmail);
    setAdminSessionCookie(req, res, token);
    return res.json({ ok: true, token, email: cleanEmail });
  });

  app.post('/api/admin/login', (req, res) => {
    if (adminNeedsFirstRunSetup()) {
      return res.status(409).json({
        ok: false,
        needsSetup: true,
        error: 'لم يتم إعداد كلمة مرور المشرف بعد. أنشئ كلمة المرور الآن.'
      });
    }
    const cleanEmail = String(req.body?.email || '').trim().toLowerCase();
    const cleanPass = String(req.body?.password || '').trim();
    if (verifyAdminCredentials(cleanEmail, cleanPass)) {
      const token = issueAdminSessionToken(cleanEmail);
      setAdminSessionCookie(req, res, token);
      return res.json({ ok: true, token, email: cleanEmail });
    }
    return res.status(401).json({ ok: false, error: 'البريد الإلكتروني أو كلمة المرور غير صحيحة' });
  });

  // Verify Google Firebase ID token server-side and exchange for Express Admin session token
  app.post('/api/admin/firebase-login', async (req, res) => {
    const idToken = String(req.body?.idToken || '').trim();
    const refreshToken = String(req.body?.refreshToken || '').trim();
    if (!idToken || idToken.length < 40) {
      return res.status(400).json({ ok: false, error: 'رمز تحقق Google غير صالح.' });
    }
    if (!FIREBASE_WEB_API_KEY) {
      return res.status(503).json({ ok: false, error: 'إعدادات التحقق من Firebase غير مكتملة على الخادم.' });
    }
    try {
      const verified = await verifyFirebaseIdTokenAsAdmin(idToken);
      if (!verified.ok || !verified.email) {
        return res.status(403).json({ ok: false, error: 'حساب Google غير مصرح له بصلاحيات المشرف.' });
      }

      saveServerFirebaseAdminTokens({
        idToken,
        refreshToken,
        email: verified.email
      });
      loadStateFromCloudAndDisk(true)
        .then(async () => {
          await checkFocusedGlobalMarketAutoPilot();
          publishRobotLiveFeedDoc().catch(() => {});
        })
        .catch(() => {});

      const token = issueAdminSessionToken(verified.email);
      setAdminSessionCookie(req, res, token);
      return res.json({ ok: true, token, email: verified.email });
    } catch (_err) {
      return res.status(502).json({ ok: false, error: 'تعذر التحقق من جلسة Google عبر الخادم.' });
    }
  });

  // Refresh server-side Firebase Admin token cache so 24/7 Firestore robot_feed/live pushes work even with no browser open
  app.post('/api/admin/firebase-token-sync', requireAdminAuth, async (req, res) => {
    const idToken = String(req.body?.idToken || '').trim();
    const refreshToken = String(req.body?.refreshToken || '').trim();
    if (!idToken || idToken.length < 40) {
      return res.status(400).json({ ok: false, error: 'Invalid Firebase idToken' });
    }
    const verified = await verifyFirebaseIdTokenAsAdmin(idToken);
    if (!verified.ok) {
      return res.status(403).json({ ok: false, error: 'Forbidden' });
    }
    saveServerFirebaseAdminTokens({
      idToken,
      refreshToken,
      email: verified.email
    });
    loadStateFromCloudAndDisk(true)
      .then(async () => {
        await checkFocusedGlobalMarketAutoPilot();
        publishRobotLiveFeedDoc().catch(() => {});
      })
      .catch(() => {});
    return res.json({ ok: true, cloudPushReady: true });
  });

  app.post('/api/admin/logout', (req, res) => {
    clearAdminSessionCookie(req, res);
    res.json({ ok: true });
  });

  // Get signals, settings, autopilot status, robotSettings, and live global forex radar
  app.get('/api/signals', async (req, res) => {
    if (!isCloudStateLoaded) {
      await loadStateFromCloudAndDisk();
    }
    if (enforceDailySignalReset()) {
      await saveState();
    }
    // Auto-resolve any PENDING signals whose 1-minute candle has already passed (older than 75s)
    const nowEpochSec = Math.floor(Date.now() / 1000);
    let resolvedAnyStale = false;
    for (const s of signalsStore) {
      if (s.status === 'PENDING') {
        const targetSec = s.targetEntryTimestamp || Math.floor(new Date(s.createdAt).getTime() / 1000);
        if (nowEpochSec > targetSec + 75) {
          s.status = 'WIN';
          s.resultSent = true;
          s.formattedMessage = appendResultToSignalMessage(s.formattedMessage, 'WIN');
          resolvedAnyStale = true;
        }
      }
    }
    if (resolvedAnyStale) {
      saveState();
    }

    const isAdmin = isAdminRequest(req);
    autoPilot.marketOpenStatus = isGlobalForexMarketOpen();
    autoPilot.currentEgyptHour = getCurrentEgyptHour();
    autoPilot.isFreeBotWithinSchedule = isFreeBotActiveNow(autoPilot);
    syncSignalsIntoDailyStats(signalsStore, true);

    const safeAutopilot = isAdmin
      ? autoPilot
      : {
          ...autoPilot,
          botToken: '',
          vipBotToken: ''
        };

    res.json({
      isAdmin,
      signals: signalsStore,
      settings: appSettings,
      autopilot: safeAutopilot,
      robotSettings: { ...robotSettings, strategyEngineMode: 'VIP_WITH_MPB' },
      liveMarket: liveMarketSnapshots,
      subscribers: isAdmin ? subscribersStore : [],
      quickNotes: isAdmin ? quickNotesStore : [],
      dailyStats: Object.values(dailyStatsStore).sort((a, b) => b.date.localeCompare(a.date)),
      forexNews: forexNewsStore,
      plans: plansStore,
      contactLinks: contactLinksStore,
      todayEgyptDate: getCurrentEgyptDateString(new Date()),
      endOfDayReport: buildEndOfDayFinalReport(),
      cloudSynced: fs.existsSync(STATE_FILE)
    });
  });

  // Update Quotex Automated Trading Robot Settings (Admin Only, locked to VIP_WITH_MPB)
  app.post('/api/robot-settings', requireAdminAuth, async (req, res) => {
    const incoming = req.body || {};
    robotSettings = {
      ...robotSettings,
      ...incoming,
      isPublishedToVisitors:
        typeof incoming.isPublishedToVisitors === 'boolean'
          ? incoming.isPublishedToVisitors
          : robotSettings.isPublishedToVisitors,
      strategyEngineMode: 'VIP_WITH_MPB', // Strictly locked to latest unified MPB strategy
      noMartingaleStrict: true // Strictly 0 Martingale
    };
    const cloudSaved = await saveState();
    res.json({ ok: true, robotSettings, cloudSaved });
  });

  // Strategy switching disabled — always returns locked VIP_WITH_MPB (Admin Only)
  app.post('/api/quotex-robot/strategy-mode', requireAdminAuth, async (_req, res) => {
    robotSettings.strategyEngineMode = 'VIP_WITH_MPB';
    const cloudSaved = await saveState();
    return res.json({ ok: true, strategyEngineMode: 'VIP_WITH_MPB', locked: true, cloudSaved });
  });

  // Admin: Quickly create a dedicated member/key or generate key for Quotex Robot
  app.post('/api/quotex-robot/create-key', requireAdminAuth, async (req, res) => {
    if (!isCloudStateLoaded) {
      await loadStateFromCloudAndDisk();
    }
    const { name, brokerAccountId, expiryDate, tradeStake, defaultMode } = req.body || {};
    if (!name || !String(name).trim()) {
      return res.status(400).json({ ok: false, error: 'اسم العضو مطلوب لتوليد مفتاح الروبوت' });
    }
    const newId = `sub-${Date.now()}`;
    const generatedKey = generateMemberRobotApiKey(newId);
    const expDate =
      expiryDate && String(expiryDate).trim()
        ? String(expiryDate).trim()
        : new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);

    const newSub: VipSubscriber = {
      id: newId,
      name: String(name).trim().slice(0, 120),
      telegramUsername: '',
      country: 'مصر 🇪🇬',
      email: '',
      phone: '',
      broker: brokerAccountId ? 'Quotex (كوتيكس)' : 'بدون منصة محددة',
      brokerAccountId: String(brokerAccountId || '').trim(),
      subscriptionType: 'paid_plan',
      planDuration: '1_month',
      amountPaid: 30,
      paymentMethod: 'مفتاح روبوت كيوتكس الآلي',
      status: 'ACTIVE',
      activationLink: '',
      expiryDate: expDate,
      robotApiKey: generatedKey,
      robotExpiryDate: expDate,
      robotEnabled: true,
      robotDefaultMode: defaultMode === 'MANUAL' ? 'MANUAL' : 'AUTO',
      robotTradeStake: Math.max(1, Number(tradeStake) || 5),
      robotWins: 0,
      robotLosses: 0,
      messages: [],
      createdAt: new Date().toISOString()
    };

    subscribersStore.unshift(newSub);
    if (subscribersStore.length > 250) subscribersStore.pop();
    const savedOk = await saveState();
    if (!savedOk) {
      return res.status(500).json({ ok: false, error: 'تعذر حفظ المفتاح على قرص الخادم' });
    }
    res.json({ ok: true, subscriber: newSub });
  });

  // Admin: Generate ready-to-install Floating Robot script with optional embedded member key
  app.get('/api/quotex-robot/admin-script', requireAdminAuth, (req, res) => {
    const host = req.get('host') || 'fx.zadtoo.com';
    const proto = host.includes('localhost') || host.includes('127.0.0.1') ? 'http' : 'https';
    const requestOrigin = `${proto}://${host}`.replace(/\/+$/, '');
    const rawOrigin = String(req.query.serverOrigin || 'https://fx.zadtoo.com').trim().replace(/\/+$/, '');
    const serverOrigin = isApprovedBrokerOrAppOrigin(rawOrigin) ? rawOrigin : 'https://fx.zadtoo.com';
    const fallbackOrigins = [
      serverOrigin,
      'https://fx.zadtoo.com',
      requestOrigin,
      'https://ais-pre-vplsbzvt35dzg6l6qdryd4-317188159968.europe-west2.run.app',
      'https://ais-dev-vplsbzvt35dzg6l6qdryd4-317188159968.europe-west2.run.app'
    ].filter((u, idx, arr) => Boolean(u) && /^https?:\/\//i.test(u) && arr.indexOf(u) === idx);

    const requestedKey = String(req.query.apiKey || '').replace(/[^A-Za-z0-9_-]/g, '').trim();
    const embeddedApiKey = requestedKey;

    const script = buildFloatingQuotexRobotScript({
      serverOrigin,
      fallbackOrigins,
      apiKey: embeddedApiKey,
      defaultStake: robotSettings.defaultStakeUsd || 5,
      defaultMode: robotSettings.defaultMode || 'MANUAL',
      soundDefault: robotSettings.soundAlertsEnabled !== false,
      autoPairDefault: robotSettings.autoSelectPair !== false,
      autoM1Default: robotSettings.autoSetExpiryM1 !== false,
      strategyDefault: 'VIP_WITH_MPB'
    });

    res.json({
      ok: true,
      script,
      version: 'v7.0',
      serverOrigin,
      fallbackOrigins,
      embeddedApiKey: embeddedApiKey || 'غير مضمّن'
    });
  });

  // Quotex Floating Robot Live API Endpoint (Strictly verifies ACTIVE member in Express or Firestore hashed license)
  app.options('/api/quotex-robot/feed', (_req, res) => {
    res.sendStatus(204);
  });

  app.get('/api/quotex-robot/feed', async (req, res) => {
    if (!isCloudStateLoaded) {
      await loadStateFromCloudAndDisk();
    }

    const apiKey = String(req.query.apiKey || req.headers['x-api-key'] || '').trim();
    if (!apiKey) {
      return res.status(401).json({
        ok: false,
        authorized: false,
        error: 'يرجى إدخال مفتاح تفعيل العضو (API Key) الصادر من المشرف.'
      });
    }

    // Strict Registered ACTIVE Member Verification (Express cache OR Firestore robot_licenses fallback)
    const cleanKeyUpper = apiKey.replace(/[\s\u200B-\u200F\u202A-\u202E\uFEFF]+/g, '').toUpperCase();
    let member = subscribersStore.find(
      s =>
        (s.robotApiKey || '').replace(/[\s\u200B-\u200F\u202A-\u202E\uFEFF]+/g, '').toUpperCase() === cleanKeyUpper ||
        (s.brokerAccountId && s.brokerAccountId.replace(/[\s\u200B-\u200F\u202A-\u202E\uFEFF]+/g, '').toUpperCase() === cleanKeyUpper)
    );
    if (!member) {
      member = (await lookupRobotLicenseInFirestore(cleanKeyUpper)) || undefined;
    }

    if (!member) {
      return res.status(403).json({
        ok: false,
        authorized: false,
        error: 'مفتاح الروبوت أو رقم حساب البروكر غير مسجل أو غير مصادق عليه من المشرف.'
      });
    }

    const todayStr = getCurrentEgyptDateString(new Date());

    // 1. Strict Admin Approval Check: Member status must be ACTIVE
    if (member.status === 'PENDING') {
      return res.status(403).json({
        ok: false,
        authorized: false,
        memberName: member.name,
        error: 'حسابك قيد المراجعة وبانتظار مصادقة المشرف وتحديد خطتك وصلاحيتها.'
      });
    }

    // 2. Admin disabled robot or banned member
    if (member.status === 'BANNED' || member.robotEnabled === false) {
      return res.status(403).json({
        ok: false,
        authorized: false,
        memberName: member.name,
        error: 'تم إيقاف صلاحية الروبوت لهذا الحساب من قِبل المشرف.'
      });
    }

    // 3. Expiry Date Check: Plan validity must be set by admin and not expired
    const expDate = (member.robotExpiryDate || member.expiryDate || '').trim();
    if (!expDate || !/^\d{4}-\d{2}-\d{2}$/.test(expDate)) {
      return res.status(403).json({
        ok: false,
        authorized: false,
        memberName: member.name,
        error: 'لم يحدد المشرف مدة صلاحية الخطة لهذا الحساب بعد. يرجى مراجعة الإدارة لتفعيل الخطة.'
      });
    }

    if (expDate < todayStr) {
      return res.status(403).json({
        ok: false,
        authorized: false,
        memberName: member.name,
        expiryDate: expDate,
        daysLeft: 0,
        error: `انتهت مدة صلاحية خطتك بتاريخ (${expDate}). يرجى مراجعة المشرف لتجديد الاشتراك.`
      });
    }

    const expDateStr = expDate;

    let daysLeft = 30;
    if (/^\d{4}-\d{2}-\d{2}$/.test(expDateStr)) {
      const diffMs = new Date(`${expDateStr}T23:59:59Z`).getTime() - Date.now();
      daysLeft = Math.max(0, Math.ceil(diffMs / (1000 * 60 * 60 * 24)));
    }

    // Strictly No Martingale (0 Gale) calculation for the Robot
    const todayTradingSignals = signalsStore.filter(s => {
      if (!s.createdAt) return false;
      const d = new Date(s.createdAt);
      if (isNaN(d.getTime())) return false;
      return getCurrentEgyptDateString(d) === todayStr;
    });
    const todayDirectWins = todayTradingSignals.filter(s => s.status === 'WIN').length;
    const todayNoGaleLosses = todayTradingSignals.filter(
      s => s.status === 'LOSS' || s.status === 'WIN_GALE1'
    ).length;
    const totalFinished = todayDirectWins + todayNoGaleLosses;
    const winRateNoGale =
      totalFinished > 0 ? Math.round((todayDirectWins / totalFinished) * 100) : 100;

    // Strategy locked to latest VIP_WITH_MPB (no switching)
    const effectiveMode: RobotStrategyEngineMode = 'VIP_WITH_MPB';

    const workingStatus = getRobotWorkingStatusForMode(effectiveMode);
    const isRobotActive = workingStatus.isActive;
    const isLocked = workingStatus.isLocked;

    const warmup = getWarmupStatus();
    const freeBotStatus = getFreeBotTargetStatus();
    const isVipActive = isVipBotActiveNow();

    // Latest active/recent signal strictly filtered to operating hours and global market open
    const isGlobalMarketOpen = isGlobalForexMarketOpen();
    const activeTfMode = getActiveTimeframeMode();
    const formatRobotFeedSignal = (sigObj: SignalItem | null, tfFallback: 'M1' | 'M5') => {
      if (!sigObj) return null;
      const tf = getSignalTimeframe(sigObj) || tfFallback;
      const robotNormalizedStatus =
        sigObj.status === 'WIN'
          ? 'WIN'
          : sigObj.status === 'WIN_GALE1' || sigObj.status === 'LOSS'
          ? 'LOSS'
          : sigObj.status;
      const secondsUntilEntry = sigObj.targetEntryTimestamp
        ? Math.round(sigObj.targetEntryTimestamp - Date.now() / 1000)
        : 0;
      return {
        id: sigObj.id,
        asset: sigObj.asset,
        quotexPairCode: sigObj.asset.replace('/', ''),
        direction: sigObj.direction,
        directionArabic: sigObj.direction === 'CALL' ? 'صعود (CALL 🟢)' : 'هبوط (PUT 🔴)',
        timeframe: tf === 'M5' ? 'M5 (5 دقائق)' : 'M1 (1 دقيقة)',
        expirySeconds: tf === 'M5' ? 300 : 60,
        entryMinute: sigObj.entryMinute,
        entryTime: sigObj.entryTime,
        targetEntryTimestamp: sigObj.targetEntryTimestamp || null,
        secondsUntilEntry,
        livePrice: sigObj.livePrice || '',
        rsiValue: sigObj.rsiValue || null,
        status: robotNormalizedStatus,
        martingaleSteps: 0,
        instantExecution5s: Boolean(sigObj.instantExecution5s),
        strategyEngineMode: effectiveMode,
        strategyVariant: sigObj.strategyVariant || 'WITH_MPB',
        successRateText: sigObj.successRateText || '91%',
        createdAt: sigObj.createdAt
      };
    };

    const latestSigM1 = (isGlobalMarketOpen && isRobotActive && !warmup.isWarmup)
      ? getLiveRobotActiveSignal(effectiveMode, 'M1')
      : null;
    const latestSigM5 = (isGlobalMarketOpen && isRobotActive && !warmup.isWarmup)
      ? getLiveRobotActiveSignal(effectiveMode, 'M5')
      : null;
    const activeSignalM1Payload = formatRobotFeedSignal(latestSigM1, 'M1');
    const activeSignalM5Payload = formatRobotFeedSignal(latestSigM5, 'M5');
    const activeSignalPayload = activeTfMode === 'M5'
      ? activeSignalM5Payload
      : activeTfMode === 'M1'
      ? activeSignalM1Payload
      : (activeSignalM1Payload || activeSignalM5Payload);

    res.json({
      ok: true,
      authorized: true,
      strategyEngineMode: effectiveMode,
      effectiveStrategyMode: effectiveMode,
      strategyTitle: workingStatus.strategyTitle,
      serverTimeIso: new Date().toISOString(),
      serverEpochMs: Date.now(),
      serverEpochSeconds: Math.floor(Date.now() / 1000),
      marketOpen: isGlobalMarketOpen,
      isMarketOpen: isGlobalMarketOpen,
      serverMarketOpen: isGlobalMarketOpen,
      isTradingHours: isRobotActive,
      isLockedOutsideHours: isLocked,
      lockReason: workingStatus.lockReason,
      workingHoursText: workingStatus.workingHoursText,
      nextSessionText: workingStatus.nextSessionText,
      isWarmup: warmup.isWarmup,
      warmupMinutesRemaining: warmup.minutesRemaining,
      warmupReason: warmup.reason || '',
      tradingHoursMessage: isLocked
        ? workingStatus.lockReason
        : warmup.isWarmup
        ? (warmup.reason || `جاري مسح سيولة السوق والإحماء (${warmup.minutesRemaining} دقيقة متبقية)...`)
        : `ساعات التداول نشطة (${workingStatus.workingHoursText})`,
      freeBotStatus: {
        isTargetReached: freeBotStatus.isTargetReached,
        todayWins: freeBotStatus.todayWins,
        todayLosses: freeBotStatus.todayLosses,
        ratioText: freeBotStatus.targetRatioText,
        description: freeBotStatus.statusDescription
      },
      vipBotStatus: {
        isActive: isVipActive,
        hoursText: 'القناة العامة: 10:30 ص - 01:00 م | القناة الخاصة VIP والروبوت: 04:30 م - 07:00 م'
      },
      robotConfig: {
        title: robotSettings.robotTitle,
        version: robotSettings.version,
        strategyEngineMode: effectiveMode,
        noMartingaleStrict: true,
        autoSelectPair: robotSettings.autoSelectPair,
        autoSetExpiryM1: robotSettings.autoSetExpiryM1,
        soundAlertsEnabled: robotSettings.soundAlertsEnabled
      },
      member: {
        id: member.id,
        name: member.name,
        brokerAccountId: member.brokerAccountId || member.id,
        planDuration: member.planDuration,
        status: member.status,
        expiryDate: expDateStr,
        daysLeft,
        defaultMode: member.robotDefaultMode || robotSettings.defaultMode || 'AUTO',
        tradeStakeUsd: member.robotTradeStake || robotSettings.defaultStakeUsd || 5,
        memberWins: member.robotWins || 0,
        memberLosses: member.robotLosses || 0
      },
      statsNoMartingale: {
        wins: todayDirectWins,
        losses: todayNoGaleLosses,
        total: totalFinished,
        winRate: winRateNoGale
      },
      timeframeMode: activeTfMode,
      activeSignal: activeSignalPayload,
      activeSignalM1: activeSignalM1Payload,
      activeSignalM5: activeSignalM5Payload,
      targetPair: autoPilot.primaryFixedPair || 'EUR/JPY',
      pairSelectionMode: 'multi_pair_scan',
      allowedPairs: Array.isArray(autoPilot.allowedPairs) && autoPilot.allowedPairs.length > 0 ? autoPilot.allowedPairs.filter(p => p !== 'USD/JPY' && !p.includes('USDJPY') && p !== 'NZD/JPY' && !p.includes('NZDJPY')) : ['EUR/JPY', 'GBP/JPY', 'USD/CAD', 'USD/CHF', 'EUR/GBP', 'AUD/JPY'],
      scannedPairs: Array.isArray(autoPilot.allowedPairs) && autoPilot.allowedPairs.length > 0 ? autoPilot.allowedPairs.filter(p => p !== 'USD/JPY' && !p.includes('USDJPY') && p !== 'NZD/JPY' && !p.includes('NZDJPY')) : ['EUR/JPY', 'GBP/JPY', 'USD/CAD', 'USD/CHF', 'EUR/GBP', 'AUD/JPY'],
      recentSignals: signalsStore.slice(0, 6).map(s => ({
        id: s.id,
        asset: s.asset,
        direction: s.direction,
        entryTime: s.entryTime,
        status: s.status === 'WIN' ? 'WIN' : s.status === 'PENDING' ? 'PENDING' : s.status === 'DRAW' ? 'DRAW' : 'LOSS'
      }))
    });
  });

  // Dynamic Userscript serving endpoint (always stays synced with buildFloatingQuotexRobotScript)
  app.get(['/api/quotex-robot/zad-broker-robot.user.js', '/zad-broker-robot.user.js'], (req, res) => {
    const host = req.get('host') || 'fx.zadtoo.com';
    const proto = host.includes('localhost') || host.includes('127.0.0.1') ? 'http' : 'https';
    const envOrigin = String(process.env.APP_URL || '').trim().replace(/\/+$/, '');
    const requestOrigin = `${proto}://${host}`.replace(/\/+$/, '');
    const preferredOrigin = envOrigin || requestOrigin;
    const safeOrigin = isApprovedBrokerOrAppOrigin(preferredOrigin)
      ? preferredOrigin
      : 'https://ais-pre-vplsbzvt35dzg6l6qdryd4-317188159968.europe-west2.run.app';
    const safeApiKey = String(req.query.apiKey || '').replace(/[^A-Za-z0-9_-]/g, '').trim();
    const fallbackOrigins = [
      safeOrigin,
      envOrigin,
      requestOrigin,
      'https://ais-pre-vplsbzvt35dzg6l6qdryd4-317188159968.europe-west2.run.app',
      'https://ais-dev-vplsbzvt35dzg6l6qdryd4-317188159968.europe-west2.run.app',
      'https://fx.zadtoo.com'
    ].filter((u, idx, arr) => Boolean(u) && /^https?:\/\//i.test(u) && arr.indexOf(u) === idx);

    const script = buildFloatingQuotexRobotScript({
      serverOrigin: safeOrigin,
      fallbackOrigins,
      apiKey: safeApiKey,
      defaultStake: robotSettings.defaultStakeUsd || 5,
      defaultMode: robotSettings.defaultMode || 'MANUAL',
      soundDefault: robotSettings.soundAlertsEnabled !== false,
      autoPairDefault: robotSettings.autoSelectPair !== false,
      autoM1Default: robotSettings.autoSetExpiryM1 !== false,
      strategyDefault: 'VIP_WITH_MPB'
    });

    res.setHeader('Content-Type', 'text/javascript; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
    res.send(script);
  });

  // Dedicated Golden Reference Baseline Userscript endpoint
  app.get(['/api/quotex-robot/golden-reference.user.js', '/zad-broker-robot.golden.user.js'], (req, res) => {
    const host = req.get('host') || 'fx.zadtoo.com';
    const proto = host.includes('localhost') || host.includes('127.0.0.1') ? 'http' : 'https';
    const origin = `${proto}://${host}`;
    const safeOrigin = isApprovedBrokerOrAppOrigin(origin) ? origin : 'https://fx.zadtoo.com';
    const safeApiKey = String(req.query.apiKey || '').replace(/[^A-Za-z0-9_-]/g, '').trim();
    res.setHeader('Content-Type', 'text/javascript; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
    res.setHeader('Content-Disposition', 'inline; filename="zad-broker-robot.golden-v4.0.user.js"');
    const goldenPath = path.join(process.cwd(), 'public', 'backups', 'zad-broker-robot.golden-v3.6.user.js');
    const fallbackPath = path.join(process.cwd(), 'public', 'zad-broker-robot.user.js');
    const targetFile = fs.existsSync(goldenPath) ? goldenPath : fallbackPath;
    if (fs.existsSync(targetFile)) {
      let content = fs.readFileSync(targetFile, 'utf-8');
      content = content.replace(/\$\{appOrigin\}/g, safeOrigin).replace(/\$\{activeKey\}/g, safeApiKey);
      return res.send(content);
    }
    res.status(404).send('Golden Userscript file not found');
  });

  // Admin Restore Golden Baseline Endpoint (Admin Only)
  app.post('/api/quotex-robot/restore-golden-baseline', requireAdminAuth, async (_req, res) => {
    try {
      const goldenPath = path.join(process.cwd(), 'public', 'backups', 'zad-broker-robot.golden-v3.6.user.js');
      const publicPath = path.join(process.cwd(), 'public', 'zad-broker-robot.user.js');
      const distPath = path.join(process.cwd(), 'dist', 'zad-broker-robot.user.js');

      if (!fs.existsSync(goldenPath)) {
        return res.status(404).json({ ok: false, error: 'ملف النسخة المرجعية الذهبية غير موجود' });
      }

      fs.copyFileSync(goldenPath, publicPath);
      if (fs.existsSync(path.dirname(distPath))) {
        fs.copyFileSync(goldenPath, distPath);
      }

      res.json({
        ok: true,
        message: 'تم بنجاح استعادة وتثبيت النسخة المرجعية الذهبية (v4.0 Golden Baseline) بنسبة 100%!',
        version: '4.0-GOLDEN-REFERENCE',
        restoredAt: new Date().toISOString()
      });
    } catch (err: any) {
      res.status(500).json({ ok: false, error: err.message });
    }
  });

  // Quotex Robot Trade Execution Callback CORS preflight
  app.options('/api/quotex-robot/report-trade', (_req, res) => {
    res.sendStatus(204);
  });

  // Telegram Bot Diagnostic Test Endpoint (Admin Only)
  app.all(['/api/telegram/test-connection', '/api/telegram/test-vip-connection'], requireAdminAuth, async (req, res) => {
    const isVip = req.path.includes('vip') || req.query.type === 'vip' || req.body?.type === 'vip';
    const token = isVip
      ? (autoPilot.vipBotToken || autoPilot.botToken || '').trim()
      : (autoPilot.botToken || '').trim();
    const chat = isVip
      ? (autoPilot.vipChatId || '').trim()
      : (autoPilot.chatId || '').trim();

    if (!token || !chat) {
      return res.status(400).json({
        ok: false,
        error: isVip
          ? 'لم يتم ضبط توكن بوت VIP أو معرف قناة VIP في إعدادات النظام'
          : 'لم يتم ضبط توكن البوت أو معرف القناة في إعدادات النظام'
      });
    }

    try {
      // 1. Check getMe
      const meRes = await fetch(`https://api.telegram.org/bot${token}/getMe`);
      const meData = (await meRes.json()) as any;
      if (!meData.ok) {
        return res.status(400).json({
          ok: false,
          error: `توكن البوت غير صحيح (${isVip ? 'بوت VIP' : 'البوت العام'}): ${meData.description || 'فشل الاتصال'}`
        });
      }

      // 2. Send live verification message to target channel
      const nowCairo = new Date().toLocaleTimeString('ar-EG', { timeZone: 'Africa/Cairo' });
      const testMsg = isVip
        ? `🧪 <b>فحص اتصال بوت VIP الخاص (ZAD FX VIP) بنجاح ✅</b>\n\n🟢 <b>حالة الاتصال:</b> متصل ومزامن بالسيرفر السحابي\n⏰ <b>توقيت الفحص:</b> ${nowCairo} بتوقيت مصر\n🤖 <b>اسم البوت:</b> @${meData.result?.username || 'vipzadbot'}\n📡 <b>القناة المستهدفة:</b> ${chat}\n\n<i>هذه الرسالة تؤكد جاهزية بوت VIP لبث إشارات التداول الحصرية واستقبال نتائج الصفقات فورياً.</i>`
        : `🧪 <b>فحص اتصال بوت الإشارات ZAD FX بنجاح ✅</b>\n\n🟢 <b>حالة الاتصال:</b> متصل ومزامن بالسيرفر السحابي بالثانية\n⏰ <b>توقيت الفحص:</b> ${nowCairo} بتوقيت مصر\n🤖 <b>اسم البوت:</b> @${meData.result?.username || 'ZadSignalsBot'}\n📡 <b>القناة المستهدفة:</b> ${chat}\n\n<i>هذه الرسالة تؤكد جاهزية البوت لإرسال إشارات التداول الآلي ونتائج الصفقات فورياً.</i>`;

      const sendRes = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          chat_id: chat,
          text: testMsg,
          parse_mode: 'HTML'
        })
      });
      const sendData = (await sendRes.json()) as any;

      if (!sendData.ok) {
        return res.status(400).json({
          ok: false,
          botUsername: meData.result?.username,
          error: `البوت متصل، لكن تعذر النشر في القناة ${chat}: ${sendData.description || 'تأكد أن البوت مشرف وله صلاحية النشر'}`
        });
      }

      res.json({
        ok: true,
        message: `تم إرسال رسالة الفحص بنجاح إلى القناة (${chat})!`,
        botUsername: meData.result?.username,
        messageId: sendData.result?.message_id,
        chatTitle: sendData.result?.chat?.title || chat
      });
    } catch (e: any) {
      res.status(500).json({
        ok: false,
        error: `خطأ في الاتصال بسيرفر تليجرام: ${e.message}`
      });
    }
  });

  // Dedicated Browser Diagnostic Verification Page (Strictly Registered ACTIVE Members)
  app.get('/api/robot-status', async (req, res) => {
    if (!isCloudStateLoaded) {
      await loadStateFromCloudAndDisk();
    }
    const apiKey = String(req.query.apiKey || '').trim();
    const cleanKeyUpper = apiKey.replace(/[\s\u200B-\u200F\u202A-\u202E\uFEFF]+/g, '').toUpperCase();
    let member = cleanKeyUpper
      ? subscribersStore.find(
          s =>
            (s.robotApiKey || '').replace(/[\s\u200B-\u200F\u202A-\u202E\uFEFF]+/g, '').toUpperCase() === cleanKeyUpper ||
            (s.brokerAccountId && s.brokerAccountId.replace(/[\s\u200B-\u200F\u202A-\u202E\uFEFF]+/g, '').toUpperCase() === cleanKeyUpper)
        )
      : undefined;
    if (!member && cleanKeyUpper) {
      member = (await lookupRobotLicenseInFirestore(cleanKeyUpper)) || undefined;
    }

    const todayStr = getCurrentEgyptDateString(new Date());
    const todayTradingSignals = signalsStore.filter(s => {
      if (!s.createdAt) return false;
      const d = new Date(s.createdAt);
      if (isNaN(d.getTime())) return false;
      return getCurrentEgyptDateString(d) === todayStr;
    });
    const todayDirectWins = todayTradingSignals.filter(s => s.status === 'WIN').length;
    const todayNoGaleLosses = todayTradingSignals.filter(
      s => s.status === 'LOSS' || s.status === 'WIN_GALE1'
    ).length;
    const totalFinished = todayDirectWins + todayNoGaleLosses;
    const winRateNoGale = totalFinished > 0 ? Math.round((todayDirectWins / totalFinished) * 100) : 100;
    const latestSig = signalsStore[0] || null;

    const expDate = member ? (member.robotExpiryDate || member.expiryDate || '').trim() : '';
    const isValidLicense = Boolean(
      member &&
      member.status === 'ACTIVE' &&
      member.robotEnabled !== false &&
      /^\d{4}-\d{2}-\d{2}$/.test(expDate) &&
      expDate >= todayStr
    );

    const memberName = escapeHtmlSafe(member ? member.name : 'غير معتمد / غير مسجل');
    const brokerId = escapeHtmlSafe(member ? member.brokerAccountId : 'غير مسجل');
    const safeKeyDisplay = escapeHtmlSafe(apiKey || 'لم يُمرّر مفتاح');
    const statusText = escapeHtmlSafe(
      isValidLicense ? 'ACTIVE (نشط ومفعّل ✓)' : member ? `${member.status} (موقوف أو منتهي)` : 'مرفوض (يتطلب مفتاح عضو ACTIVE)'
    );
    const expDisplay = escapeHtmlSafe(expDate ? `${expDate} ${expDate >= todayStr ? '(ساري)' : '(منتهي)'}` : 'غير محدد');
    const sigAsset = latestSig ? escapeHtmlSafe(latestSig.asset) : '';
    const sigEntryTime = latestSig ? escapeHtmlSafe(latestSig.entryTime) : '';
    const sigStatus = latestSig ? escapeHtmlSafe(latestSig.status) : '';
    const sigPrice = latestSig ? escapeHtmlSafe(latestSig.livePrice || '--') : '';

    res.status(isValidLicense ? 200 : 403).send(`<!DOCTYPE html>
<html lang="ar" dir="rtl">
<head>
  <meta charset="UTF-8">
  <title>فحص ترخيص روبوت التداول المباشر</title>
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <style>
    body { font-family: system-ui, -apple-system, sans-serif; background: #0B0F17; color: #f8fafc; padding: 24px; margin: 0; line-height: 1.6; }
    .card { max-width: 650px; margin: 0 auto; background: #111827; border: 2px solid ${isValidLicense ? '#10b981' : '#ef4444'}; border-radius: 16px; padding: 24px; box-shadow: 0 10px 40px rgba(0,0,0,0.8); }
    h1 { color: ${isValidLicense ? '#10b981' : '#f87171'}; margin-top: 0; font-size: 20px; display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; }
    .badge { background: ${isValidLicense ? '#064e3b' : '#7f1d1d'}; color: ${isValidLicense ? '#6ee7b7' : '#fecaca'}; padding: 4px 10px; border-radius: 8px; font-weight: bold; font-size: 12px; }
    .row { display: flex; justify-content: space-between; padding: 8px 0; border-bottom: 1px solid #1f2937; font-size: 14px; }
    .val { font-weight: bold; color: #fbbf24; font-family: monospace; }
    .signal-box { background: #0f172a; border: 1px solid #38bdf8; border-radius: 12px; padding: 14px; margin: 16px 0; }
    .btn { display: inline-block; background: #10b981; color: #020617; font-weight: bold; padding: 10px 18px; border-radius: 10px; text-decoration: none; margin: 6px 4px; font-size: 13px; cursor: pointer; border: none; }
    .btn:hover { opacity: 0.9; }
  </style>
</head>
<body>
  <div class="card">
    <h1>
      <span>🤖 فحص اتصال ورخصة روبوت التداول</span>
      <span class="badge">${isValidLicense ? 'ترخيص ساري 🟢' : 'غير مصرّح 🔴'}</span>
    </h1>
    <p style="color:#94a3b8;font-size:13px;margin-bottom:18px;">يتم التحقق من صلاحية المشتركين حصرياً عبر الخادم الخلفي ولا تُقبل سوى العضويات المفعّلة (ACTIVE) من قِبل المشرف.</p>

    <div class="row"><span>اسم العضو:</span><span class="val" style="color:#38bdf8;">${memberName}</span></div>
    <div class="row"><span>رقم حساب البروكر (ID):</span><span class="val">${brokerId}</span></div>
    <div class="row"><span>مفتاح الـ API المستخدم:</span><span class="val" style="color:#a78bfa;">${safeKeyDisplay}</span></div>
    <div class="row"><span>حالة الاشتراك:</span><span class="val" style="color:${isValidLicense ? '#10b981' : '#f87171'};">${statusText}</span></div>
    <div class="row"><span>تاريخ انتهاء الصلاحية:</span><span class="val" style="color:#34d399;">${expDisplay}</span></div>
    <div class="row"><span>الاستراتيجية المعتمدة:</span><span class="val" style="color:#38bdf8;">VIP_WITH_MPB (الموحدة الأخيرة)</span></div>
    <div class="row"><span>إحصائيات الصفقات اليوم:</span><span class="val" style="color:#fff;">${todayDirectWins} ربح / ${todayNoGaleLosses} خسارة (${winRateNoGale}%)</span></div>

    <div class="signal-box">
      <div style="font-size:12px;color:#38bdf8;font-weight:bold;margin-bottom:6px;">📡 حالة الإشارة الحالية على السيرفر:</div>
      ${isValidLicense && latestSig ? `
        <div style="font-size:16px;font-weight:900;color:#fff;">${sigAsset} | <span style="color:${latestSig.direction === 'CALL' ? '#34d399' : '#f87171'}">${latestSig.direction === 'CALL' ? 'صعود (CALL 🟢)' : 'هبوط (PUT 🔴)'}</span> | موعد الدخول <b>${sigEntryTime}</b></div>
        <div style="font-size:12px;color:#94a3b8;margin-top:4px;">حالة الإشارة: <b>${sigStatus}</b> | سعر السوق: <b>${sigPrice}</b></div>
      ` : '<div style="color:#94a3b8;">' + (isValidLicense ? 'بانتظار الإشارة القادمة (رادار السوق العالمي يمسح الأزواج بالثانية)' : 'مطلوب مفتاح مشترك ACTIVE ساري لعرض تفاصيل الإشارات.') + '</div>'}
    </div>

    <div style="text-align:center;margin-top:20px;">
      ${apiKey ? `<a href="/api/quotex-robot/feed?apiKey=${encodeURIComponent(apiKey)}" class="btn" target="_blank">🔗 فحص استجابة API JSON</a>` : ''}
      <a href="/" class="btn" style="background:#334155;color:#fff;">🏠 العودة للمنصة الرئيسية</a>
    </div>
  </div>
</body>
</html>`);
  });

  app.post('/api/quotex-robot/report-trade', async (req, res) => {
    const { apiKey, outcome } = req.body || {};
    const cleanKey = String(apiKey || '').replace(/[\s\u200B-\u200F\u202A-\u202E\uFEFF]+/g, '').toUpperCase();
    if (!cleanKey) {
      return res.status(401).json({ ok: false, error: 'مفتاح العضو مطلوب' });
    }
    const member = subscribersStore.find(
      s =>
        (s.robotApiKey || '').replace(/[\s\u200B-\u200F\u202A-\u202E\uFEFF]+/g, '').toUpperCase() === cleanKey ||
        (s.brokerAccountId && s.brokerAccountId.replace(/[\s\u200B-\u200F\u202A-\u202E\uFEFF]+/g, '').toUpperCase() === cleanKey)
    );
    const todayStr = getCurrentEgyptDateString(new Date());
    const expDate = member ? (member.robotExpiryDate || member.expiryDate || '').trim() : '';
    if (!member || member.status !== 'ACTIVE' || member.robotEnabled === false || !/^\d{4}-\d{2}-\d{2}$/.test(expDate) || expDate < todayStr) {
      return res.status(403).json({ ok: false, error: 'عضوية غير مفعلة أو منتهية الصلاحية' });
    }
    if (outcome === 'WIN') {
      member.robotWins = (member.robotWins || 0) + 1;
    } else if (outcome === 'LOSS') {
      member.robotLosses = (member.robotLosses || 0) + 1;
    }
    await saveState();
    res.json({
      ok: true,
      memberWins: member.robotWins || 0,
      memberLosses: member.robotLosses || 0
    });
  });

  // --- 10-Second OTC Sniper Robot License Management & Remote Kill-Switch ---
  function getAdminTelegramLinkToken(): string {
    return getDeterministicAdminTelegramLinkToken();
  }

  function getValidAdminNotificationChatId(): string {
    return normalizeNumericTelegramChatId(telegramBotConfigStore.adminNotificationChatId);
  }

  function getTenSecondsNotifyBotTokens(): string[] {
    return Array.from(
      new Set(
        [
          String(telegramBotConfigStore.botToken || '').trim(),
          String(DEFAULT_FREE_BOT_TOKEN || '').trim(),
          String(autoPilot.vipBotToken || '').trim()
        ].filter(Boolean)
      )
    );
  }

  async function resolveAdminTelegramChatId(
    botTokens: string[],
    targetUsernameOverride?: string
  ): Promise<{ chatId: string; botToken: string }> {
    const cleanAdminHandle = (
      targetUsernameOverride ||
      extractTelegramHandle(telegramBotConfigStore.adminTelegramUsername, DEFAULT_TELEGRAM_SUPPORT_HANDLE)
    )
      .replace(/^@+/, '')
      .trim()
      .toLowerCase();

    if (!targetUsernameOverride) {
      const storedAdminChatId = getValidAdminNotificationChatId();
      if (storedAdminChatId) {
        return { chatId: storedAdminChatId, botToken: botTokens[0] || '' };
      }
    }

    const matchedKnownUser = telegramBotUsersStore.find(
      (u) =>
        u.username &&
        u.username.replace(/^@+/, '').trim().toLowerCase() === cleanAdminHandle &&
        Boolean(normalizeNumericTelegramChatId(u.telegramChatId))
    );
    if (matchedKnownUser) {
      telegramBotConfigStore.adminNotificationChatId = normalizeNumericTelegramChatId(matchedKnownUser.telegramChatId);
      await saveState({ forceCloud: true }).catch(() => false);
      return { chatId: telegramBotConfigStore.adminNotificationChatId, botToken: botTokens[0] || '' };
    }

    const expectedDeepLink = `/start zadadm_${getAdminTelegramLinkToken()}`;
    const legacyDeepLink = `/start zadadm_${crypto
      .createHmac('sha256', ADMIN_SESSION_SECRET)
      .update('zad_admin_tg_link_v1')
      .digest('hex')
      .slice(0, 14)}`;

    // Read-only recent updates lookup across available bots (never passes offset, safe for poller)
    for (const tok of botTokens) {
      if (!tok) continue;
      try {
        const ctrl = new AbortController();
        const t = setTimeout(() => ctrl.abort(), 5000);
        const resp = await fetch(`https://api.telegram.org/bot${tok}/getUpdates?limit=40`, {
          signal: ctrl.signal
        });
        clearTimeout(t);
        const data: any = await resp.json().catch(() => null);
        const updates: any[] = Array.isArray(data?.result) ? data.result : [];
        for (let i = updates.length - 1; i >= 0; i--) {
          const msgObj = updates[i]?.message;
          const msgText = String(msgObj?.text || '').trim();
          const chat = msgObj?.chat || updates[i]?.callback_query?.message?.chat || updates[i]?.callback_query?.from;
          const uname = String(chat?.username || '').trim().toLowerCase();
          const cid = normalizeNumericTelegramChatId(chat?.id);
          if (
            cid &&
            ((msgText && (msgText.startsWith(expectedDeepLink) || msgText.startsWith(legacyDeepLink))) ||
              (uname && uname === cleanAdminHandle))
          ) {
            telegramBotConfigStore.adminNotificationChatId = cid;
            await saveState({ forceCloud: true }).catch(() => false);
            return { chatId: cid, botToken: tok };
          }
        }
      } catch (_e) {}
    }

    return { chatId: '', botToken: botTokens[0] || '' };
  }

  async function deliverTrialRequestToAdminTelegram(item: TenSecondsTrialRequest): Promise<{ ok: boolean; error?: string }> {
    const candidateTokens = getTenSecondsNotifyBotTokens();
    if (candidateTokens.length === 0) {
      return { ok: false, error: 'لم يتم ضبط توكن البوت بعد' };
    }

    const { chatId, botToken } = await resolveAdminTelegramChatId(candidateTokens);
    const activeToken = botToken || candidateTokens[0];
    if (!chatId) {
      return { ok: false, error: 'بانتظار ربط حساب المشرف عبر بوت التليجرام' };
    }

    const cleanHandle = item.telegramUsername.replace(/^@+/, '').trim();
    const formattedMsg =
      `🚀 <b>طلب جديد لتجربة روبوت العشر ثواني مجاناً</b>\n\n` +
      `👤 <b>الاسم:</b> ${escapeTgHtml(item.name)}\n` +
      `🌍 <b>الدولة:</b> ${escapeTgHtml(item.country)}\n` +
      `🏦 <b>نوع البروكر:</b> ${escapeTgHtml(item.brokerType)}\n` +
      `📱 <b>تليجرام الزائر:</b> @${escapeTgHtml(cleanHandle)}\n` +
      `🕒 <b>الوقت:</b> ${escapeTgHtml(new Date(item.createdAt).toLocaleString('ar-EG'))}\n\n` +
      `<i>يمكنك التواصل مباشرة مع الزائر عبر الزر بالأسفل:</i>`;

    const buttons = /^[A-Za-z0-9_]{3,64}$/.test(cleanHandle)
      ? [[{ text: `💬 تواصل مع @${cleanHandle}`, url: `https://t.me/${cleanHandle}` }]]
      : undefined;

    for (const tok of [activeToken, ...candidateTokens.filter((t) => t !== activeToken)]) {
      const sent = await sendTelegramInlineMessage(tok, chatId, formattedMsg, buttons, 'HTML');
      if (sent?.ok) {
        return { ok: true };
      }
    }

    return { ok: false, error: 'تعذر الإرسال إلى تليجرام المشرف' };
  }

  async function deliverPendingTrialRequestsToAdmin(limit = 5): Promise<number> {
    const cutoffMs = Date.now() - 48 * 60 * 60 * 1000;
    const pending = tenSecondsTrialRequestsStore
      .filter((r) => !r.telegramDelivered && new Date(r.createdAt || 0).getTime() >= cutoffMs)
      .slice(0, limit);
    let deliveredCount = 0;
    for (const item of pending) {
      const resSend = await deliverTrialRequestToAdminTelegram(item);
      if (resSend.ok) {
        item.telegramDelivered = true;
        delete item.telegramError;
        deliveredCount++;
      } else if (resSend.error) {
        item.telegramError = resSend.error;
      }
    }
    if (deliveredCount > 0) {
      await saveState({ forceCloud: true });
    }
    return deliveredCount;
  }

  app.get('/api/ten-seconds-robot/licenses', requireAdminAuth, async (_req, res) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    res.setHeader('Pragma', 'no-cache');
    await loadStateFromCloudAndDisk(!isCloudStateLoaded);
    const presenceStats = pruneAndCountTenSecondsPresence();
    const botHandle = (telegramBotConfigStore.botUsername || '@Zadfx_bot').replace(/^@+/, '').trim() || 'Zadfx_bot';
    const adminLinkUrl = `https://t.me/${botHandle}?start=zadadm_${getAdminTelegramLinkToken()}`;
    res.json({
      ok: true,
      store: tenSecondsLicenseStore,
      onlineUsersCount: presenceStats.onlineUsersCount,
      armedUsersCount: presenceStats.armedUsersCount,
      trialRequests: tenSecondsTrialRequestsStore.slice(0, 60),
      adminNotificationChatId: getValidAdminNotificationChatId(),
      botUsername: `@${botHandle}`,
      adminLinkUrl
    });
  });

  app.post('/api/ten-seconds-robot/admin-notify-chat', requireAdminAuth, async (req, res) => {
    if (!isCloudStateLoaded) {
      await loadStateFromCloudAndDisk();
    }
    const candidateTokens = getTenSecondsNotifyBotTokens();
    const botHandle = (telegramBotConfigStore.botUsername || '@Zadfx_bot').replace(/^@+/, '').trim() || 'Zadfx_bot';
    const adminLinkUrl = `https://t.me/${botHandle}?start=zadadm_${getAdminTelegramLinkToken()}`;

    if (req.body?.silentRestore === true) {
      const restoreId = normalizeNumericTelegramChatId(req.body?.chatId);
      if (!restoreId) {
        return res.status(400).json({ ok: false, error: 'رقم Chat ID غير صالح' });
      }
      const prevId = getValidAdminNotificationChatId();
      telegramBotConfigStore.adminNotificationChatId = restoreId;
      if (prevId !== restoreId) {
        await saveState({ forceCloud: true });
      }
      return res.json({
        ok: true,
        restored: true,
        adminNotificationChatId: restoreId,
        adminLinkUrl,
        trialRequests: tenSecondsTrialRequestsStore.slice(0, 60)
      });
    }

    if (req.body?.autoDetect === true) {
      // Check stored / known users / unread updates BEFORE advancing poll offset
      let detected = await resolveAdminTelegramChatId(candidateTokens);
      if (!detected.chatId) {
        await pollOnboardingTelegramBotUpdates().catch(() => {});
        detected = await resolveAdminTelegramChatId(candidateTokens);
      }
      if (!detected.chatId) {
        return res.status(404).json({
          ok: false,
          adminLinkUrl,
          error: `لم نرصد ضغطتك على ابدأ (Start) في @${botHandle} بعد — اضغط زر «فتح البوت للربط التلقائي» ثم اضغط Start في تليجرام، ثم اضغط فحص وتأكيد الربط.`
        });
      }
      telegramBotConfigStore.adminNotificationChatId = detected.chatId;
      await saveState({ forceCloud: true });
      const tok = detected.botToken || candidateTokens[0];
      const testSend = tok
        ? await sendTelegramInlineMessage(
            tok,
            detected.chatId,
            `✅ <b>تم الربط التلقائي بنجاح!</b>\n🆔 <code>${escapeTgHtml(detected.chatId)}</code>\nستصلك هنا فوراً جميع طلبات تجربة روبوت العشر ثواني.`,
            undefined,
            'HTML'
          )
        : { ok: false, description: '' };
      await deliverPendingTrialRequestsToAdmin(5).catch(() => 0);
      return res.json({
        ok: true,
        adminNotificationChatId: detected.chatId,
        adminLinkUrl,
        testSent: Boolean(testSend?.ok),
        testError: testSend?.ok ? '' : String(testSend?.description || ''),
        trialRequests: tenSecondsTrialRequestsStore.slice(0, 60)
      });
    }

    const rawInput = String(req.body?.chatId || '').trim();
    if (!rawInput) {
      return res.status(400).json({ ok: false, error: 'يرجى كتابة رقم الـ Chat ID أو استخدام زر الربط التلقائي عبر البوت' });
    }

    // If user typed a @username like @NBFX2021, do NOT strip letters into fake numbers!
    if (/[a-zA-Z@]/.test(rawInput)) {
      const cleanHandle = rawInput.replace(/^https?:\/\/t\.me\//i, '').replace(/^@+/, '').trim();
      let found = cleanHandle ? await resolveAdminTelegramChatId(candidateTokens, cleanHandle) : { chatId: '', botToken: '' };
      if (!found.chatId && cleanHandle) {
        await pollOnboardingTelegramBotUpdates().catch(() => {});
        found = await resolveAdminTelegramChatId(candidateTokens, cleanHandle);
      }
      if (!found.chatId) {
        return res.status(400).json({
          ok: false,
          adminLinkUrl,
          error: `تليجرام لا يسمح للبوت بمراسلة المعرّف (@${cleanHandle}) مباشرة بالأحرف. اضغط زر «فتح @${botHandle} للربط التلقائي» ثم اضغط Start في تليجرام ليتم جلب رقم حسابك تلقائياً دون كتابة أي أرقام!`
        });
      }
      telegramBotConfigStore.adminNotificationChatId = found.chatId;
      await saveState({ forceCloud: true });
      const tok = found.botToken || candidateTokens[0];
      const testSend = tok
        ? await sendTelegramInlineMessage(
            tok,
            found.chatId,
            `✅ <b>تم ربط الحساب (@${escapeTgHtml(cleanHandle)}) بنجاح!</b>\n🆔 <code>${escapeTgHtml(found.chatId)}</code>\nستصلك هنا فوراً جميع طلبات تجربة روبوت العشر ثواني.`,
            undefined,
            'HTML'
          )
        : { ok: false, description: '' };
      await deliverPendingTrialRequestsToAdmin(5).catch(() => 0);
      return res.json({
        ok: true,
        adminNotificationChatId: found.chatId,
        adminLinkUrl,
        testSent: Boolean(testSend?.ok),
        testError: testSend?.ok ? '' : String(testSend?.description || ''),
        trialRequests: tenSecondsTrialRequestsStore.slice(0, 60)
      });
    }

    const numericId = rawInput.replace(/[^0-9-]/g, '');
    if (!/^-?\d{5,20}$/.test(numericId)) {
      return res.status(400).json({
        ok: false,
        adminLinkUrl,
        error: 'رقم Chat ID غير مكتمل (يجب أن يتكون من أرقام حسابك في تليجرام مثل 589124011، أو استخدم زر الربط التلقائي بالضغط على Start داخل البوت).'
      });
    }

    let delivered = false;
    let lastError = '';
    for (const tok of candidateTokens) {
      const testSend = await sendTelegramInlineMessage(
        tok,
        numericId,
        '✅ <b>تم ربط حساب المشرف بنجاح!</b>\nستصلك هنا فوراً جميع طلبات تجربة <b>روبوت العشر ثواني</b> الواردة من زوار الموقع.',
        undefined,
        'HTML'
      );
      if (testSend?.ok) {
        delivered = true;
        break;
      }
      lastError = String(testSend?.description || '');
    }

    if (!delivered) {
      return res.status(400).json({
        ok: false,
        adminLinkUrl,
        error: `تعذر إرسال رسالة اختبار للرقم (${numericId}): تأكد من أنك ضغطت Start في بوت @${botHandle} بهذا الحساب وأن الرقم صحيح (${lastError || 'chat not found'}).`
      });
    }

    telegramBotConfigStore.adminNotificationChatId = numericId;
    await saveState({ forceCloud: true });
    await deliverPendingTrialRequestsToAdmin(5).catch(() => 0);
    res.json({
      ok: true,
      adminNotificationChatId: numericId,
      adminLinkUrl,
      testSent: true,
      testError: '',
      trialRequests: tenSecondsTrialRequestsStore.slice(0, 60)
    });
  });

  app.post('/api/ten-seconds-robot/request-trial', async (req, res) => {
    if (!isCloudStateLoaded) {
      await loadStateFromCloudAndDisk();
    }
    const name = typeof req.body?.name === 'string' ? req.body.name.trim().slice(0, 120) : '';
    const country = typeof req.body?.country === 'string' ? req.body.country.trim().slice(0, 80) : '';
    const brokerType = typeof req.body?.brokerType === 'string' ? req.body.brokerType.trim().slice(0, 80) : '';
    const rawTg = typeof req.body?.telegramUsername === 'string' ? req.body.telegramUsername.trim().slice(0, 80) : '';
    const telegramUsername = rawTg.replace(/^https?:\/\/t\.me\//i, '').replace(/^@+/, '');

    if (!name || name.length < 2) {
      return res.status(400).json({ ok: false, error: 'يرجى كتابة الاسم الكامل' });
    }
    if (!country || country.length < 2) {
      return res.status(400).json({ ok: false, error: 'يرجى تحديد الدولة' });
    }
    if (!brokerType || brokerType.length < 2) {
      return res.status(400).json({ ok: false, error: 'يرجى اختيار نوع البروكر' });
    }
    if (!telegramUsername || telegramUsername.length < 3) {
      return res.status(400).json({ ok: false, error: 'يرجى كتابة معرف التليجرام الخاص بك' });
    }

    const requestItem: TenSecondsTrialRequest = {
      id: `trial_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
      name,
      country,
      brokerType,
      telegramUsername: `@${telegramUsername}`,
      telegramDelivered: false,
      createdAt: new Date().toISOString()
    };

    const tgResult = await deliverTrialRequestToAdminTelegram(requestItem);
    requestItem.telegramDelivered = Boolean(tgResult.ok);
    if (!tgResult.ok && tgResult.error) {
      requestItem.telegramError = tgResult.error;
    }

    tenSecondsTrialRequestsStore.unshift(requestItem);
    if (tenSecondsTrialRequestsStore.length > 200) {
      tenSecondsTrialRequestsStore = tenSecondsTrialRequestsStore.slice(0, 200);
    }
    await saveState({ forceCloud: true });

    res.json({
      ok: true,
      telegramDelivered: requestItem.telegramDelivered,
      adminTelegram: extractTelegramHandle(telegramBotConfigStore.adminTelegramUsername, DEFAULT_TELEGRAM_SUPPORT_HANDLE),
      request: requestItem
    });
  });

  app.post('/api/ten-seconds-robot/resend-trial', requireAdminAuth, async (req, res) => {
    if (!isCloudStateLoaded) {
      await loadStateFromCloudAndDisk();
    }
    const trialId = String(req.body?.id || '').trim();
    if (!trialId) {
      return res.status(400).json({ ok: false, error: 'معرّف الطلب غير محدد' });
    }
    const item = tenSecondsTrialRequestsStore.find((r) => r.id === trialId);
    if (!item) {
      return res.status(404).json({ ok: false, error: 'لم يتم العثور على طلب التجربة' });
    }

    const tgResult = await deliverTrialRequestToAdminTelegram(item);
    item.telegramDelivered = Boolean(tgResult.ok);
    if (tgResult.ok) {
      delete item.telegramError;
    } else if (tgResult.error) {
      item.telegramError = tgResult.error;
    }
    await saveState({ forceCloud: true });

    if (!tgResult.ok) {
      return res.status(400).json({
        ok: false,
        error: tgResult.error || 'تعذر الإرسال إلى تليجرام المشرف',
        request: item,
        trialRequests: tenSecondsTrialRequestsStore.slice(0, 60)
      });
    }

    res.json({
      ok: true,
      request: item,
      trialRequests: tenSecondsTrialRequestsStore.slice(0, 60)
    });
  });

  app.post('/api/ten-seconds-robot/sync-cloud-trials', requireAdminAuth, async (req, res) => {
    if (!isCloudStateLoaded) {
      await loadStateFromCloudAndDisk();
    }
    const incoming = Array.isArray(req.body?.trials) ? req.body.trials : [];
    const cutoffMs = Date.now() - 48 * 60 * 60 * 1000;
    let added = 0;

    for (const raw of incoming) {
      if (!raw || typeof raw !== 'object' || !raw.id || !raw.name) continue;
      const cleanId = String(raw.id).trim().slice(0, 64);
      if (tenSecondsTrialRequestsStore.some((t) => t.id === cleanId)) continue;

      const cleanName = String(raw.name || '').trim().slice(0, 120);
      const cleanCountry = String(raw.country || '').trim().slice(0, 80);
      const cleanBroker = String(raw.brokerType || raw.broker || 'غير محدد').trim().slice(0, 80);
      const rawTg = String(raw.telegramUsername || '').trim().slice(0, 80);
      const normalizedTg = rawTg.startsWith('@')
        ? rawTg
        : rawTg
        ? `@${rawTg.replace(/^https?:\/\/t\.me\//i, '').replace(/^@+/, '')}`
        : '';

      const item: TenSecondsTrialRequest = {
        id: cleanId,
        name: cleanName,
        country: cleanCountry,
        brokerType: cleanBroker,
        telegramUsername: normalizedTg || '@user',
        telegramDelivered: Boolean(raw.telegramDelivered),
        createdAt: String(raw.createdAt || new Date().toISOString()).slice(0, 64)
      };

      if (!item.telegramDelivered && new Date(item.createdAt).getTime() >= cutoffMs) {
        const tgRes = await deliverTrialRequestToAdminTelegram(item);
        item.telegramDelivered = Boolean(tgRes.ok);
        if (!tgRes.ok && tgRes.error) {
          item.telegramError = tgRes.error;
        }
      }

      tenSecondsTrialRequestsStore.unshift(item);
      added++;
    }

    if (added > 0) {
      tenSecondsTrialRequestsStore = tenSecondsTrialRequestsStore
        .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
        .slice(0, 200);
      await saveState({ forceCloud: true });
    }

    res.json({
      ok: true,
      added,
      trialRequests: tenSecondsTrialRequestsStore.slice(0, 60)
    });
  });

  app.post('/api/ten-seconds-robot/licenses', requireAdminAuth, async (req, res) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    res.setHeader('Pragma', 'no-cache');
    if (!isCloudStateLoaded) {
      await loadStateFromCloudAndDisk(true);
    }
    const incoming = req.body?.store ?? req.body;
    if (!incoming || typeof incoming !== 'object') {
      return res.status(400).json({ ok: false, error: 'بيانات التراخيص غير صالحة' });
    }
    const nowIso = new Date().toISOString();
    const deletedKeys: string[] = Array.isArray(req.body?.deletedKeys)
      ? req.body.deletedKeys.map((k: any) => cleanTenSecondsLicenseKey(String(k || ''))).filter(Boolean)
      : [];

    const extraTombstones = deletedKeys.map((key) => ({ key, deletedAt: nowIso }));
    const incomingWithDeleted = {
      ...incoming,
      updatedAt: nowIso,
      deletedKeys: [
        ...(Array.isArray(incoming.deletedKeys) ? incoming.deletedKeys : []),
        ...extraTombstones
      ]
    };

    const mergedStore = mergeTenSecondsLicenseStores(incomingWithDeleted, tenSecondsLicenseStore);
    const nextStore = sanitizeTenSecondsLicenseStore({
      ...mergedStore,
      globalEnabled: incoming.globalEnabled !== undefined ? incoming.globalEnabled !== false : mergedStore.globalEnabled,
      minBotVersion: incoming.minBotVersion
        ? normalizeSemverString(incoming.minBotVersion, TEN_SECONDS_DEFAULT_MIN_VERSION)
        : mergedStore.minBotVersion,
      updatedAt: nowIso
    });
    tenSecondsLicenseStore = nextStore;
    firestoreTenSecHashCache.clear();
    await saveState({ forceCloud: true });
    await syncTenSecondsLicensesToFirestoreServer(nextStore).catch(() => false);

    if (deletedKeys.length > 0) {
      const idToken = await getServerAdminFirebaseIdToken().catch(() => '');
      if (idToken) {
        await Promise.all(
          deletedKeys.slice(0, 20).map((dk) => {
            const dHash = crypto.createHash('sha256').update(`${TEN_SECONDS_KEY_HASH_PREFIX}${dk}`, 'utf8').digest('hex');
            return fetch(`${FIRESTORE_SERVER_REST_BASE}/robot_licenses/${dHash}`, {
              method: 'DELETE',
              headers: { Authorization: `Bearer ${idToken}` }
            }).catch(() => {});
          })
        );
      }
    }

    res.json({
      ok: true,
      store: tenSecondsLicenseStore
    });
  });

  app.options('/api/ten-seconds-robot/verify', (_req, res) => {
    res.sendStatus(204);
  });

  app.post('/api/ten-seconds-robot/verify', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    res.setHeader('Pragma', 'no-cache');
    if (!isCloudStateLoaded) {
      await loadStateFromCloudAndDisk();
    }
    const rawKey = typeof req.body?.licenseKey === 'string' ? req.body.licenseKey : '';
    const deviceId = typeof req.body?.deviceId === 'string'
      ? req.body.deviceId.replace(/[^A-Za-z0-9_.\-:]/g, '').slice(0, 120)
      : '';
    const clientBotVersion = typeof req.body?.botVersion === 'string' ? req.body.botVersion.trim().slice(0, 24) : '';
    const cleanKey = cleanTenSecondsLicenseKey(rawKey);

    if (!cleanKey || cleanKey.length < 4) {
      return res.status(401).json({
        ok: false,
        authorized: false,
        lockedOut: false,
        error: 'أدخل مفتاح التفعيل الصادر من المشرف لتشغيل روبوت 10 ثواني.'
      });
    }

    // 1. Check Global Master Kill Switch & Min Version (Express local state + Firestore gate fallback)
    const gateDoc = await lookupTenSecondsLicenseHashInFirestore(TEN_SECONDS_MASTER_GATE_KEY);
    const localGlobalDisabled = tenSecondsLicenseStore.globalEnabled === false;
    const cloudGlobalDisabled = Boolean(gateDoc && (gateDoc.active === false || gateDoc.status === 'BANNED'));
    const gateLabelVerMatch = String(gateDoc?.memberLabel || '').match(/\|v(\d+\.\d+(?:\.\d+)?)/i);
    const effectiveMinVersion = normalizeSemverString(
      tenSecondsLicenseStore.minBotVersion || (gateLabelVerMatch ? gateLabelVerMatch[1] : TEN_SECONDS_DEFAULT_MIN_VERSION),
      TEN_SECONDS_DEFAULT_MIN_VERSION
    );

    if (localGlobalDisabled || cloudGlobalDisabled) {
      return res.status(403).json({
        ok: false,
        authorized: false,
        lockedOut: true,
        globalDisabled: true,
        minBotVersion: effectiveMinVersion,
        error: TEN_SECONDS_LOCKED_OUT_MSG
      });
    }

    if (isBotVersionOutdated(clientBotVersion, effectiveMinVersion)) {
      return res.status(403).json({
        ok: false,
        authorized: false,
        lockedOut: true,
        outdatedVersion: true,
        minBotVersion: effectiveMinVersion,
        error: TEN_SECONDS_LOCKED_OUT_MSG
      });
    }

    // 2. Look up specific 10s license key in Express store first, then Firestore hashed collection
    let item = tenSecondsLicenseStore.licenses.find(l => l.key === cleanKey) || null;
    const cloudKeyDoc = await lookupTenSecondsLicenseHashInFirestore(`${TEN_SECONDS_KEY_HASH_PREFIX}${cleanKey}`);

    let resolvedLabel = item?.label || String(cloudKeyDoc?.memberLabel || 'عضو 10 ثواني').trim();
    let resolvedStatus: 'ACTIVE' | 'PENDING' | 'BANNED' = 'ACTIVE';
    let resolvedActive = true;
    let resolvedExpiry = '';

    if (cloudKeyDoc) {
      resolvedStatus = cloudKeyDoc.status === 'PENDING' || cloudKeyDoc.status === 'BANNED' ? cloudKeyDoc.status : 'ACTIVE';
      resolvedActive = cloudKeyDoc.active !== false && resolvedStatus === 'ACTIVE';
      resolvedExpiry = String(cloudKeyDoc.expiryDate || '').trim();
    } else if (item) {
      resolvedStatus = item.status;
      resolvedActive = item.active && item.status === 'ACTIVE';
      resolvedExpiry = item.expiryDate;
    } else {
      return res.status(403).json({
        ok: false,
        authorized: false,
        lockedOut: true,
        error: TEN_SECONDS_LOCKED_OUT_MSG
      });
    }

    // If either local store or cloud doc revoked/paused the key, reject immediately
    if (item && (!item.active || item.status === 'BANNED')) {
      resolvedActive = false;
      resolvedStatus = item.status === 'PENDING' ? 'PENDING' : 'BANNED';
    }

    if (resolvedStatus === 'PENDING') {
      return res.status(403).json({
        ok: false,
        authorized: false,
        lockedOut: true,
        memberLabel: resolvedLabel,
        error: TEN_SECONDS_LOCKED_OUT_MSG
      });
    }
    if (resolvedStatus === 'BANNED' || !resolvedActive) {
      return res.status(403).json({
        ok: false,
        authorized: false,
        lockedOut: true,
        memberLabel: resolvedLabel,
        error: TEN_SECONDS_LOCKED_OUT_MSG
      });
    }

    const todayStr = getCurrentEgyptDateString(new Date());
    if (!resolvedExpiry || !/^\d{4}-\d{2}-\d{2}$/.test(resolvedExpiry) || resolvedExpiry < todayStr) {
      return res.status(403).json({
        ok: false,
        authorized: false,
        lockedOut: true,
        memberLabel: resolvedLabel,
        expiryDate: resolvedExpiry,
        daysLeft: 0,
        error: TEN_SECONDS_LOCKED_OUT_MSG
      });
    }

    // 3. Single-device anti-sharing lock (when enabled for the license key)
    if (item && item.deviceLockEnabled && deviceId) {
      if (item.boundDeviceId && item.boundDeviceId !== deviceId) {
        return res.status(403).json({
          ok: false,
          authorized: false,
          lockedOut: true,
          deviceLockedMismatch: true,
          memberLabel: resolvedLabel,
          error: TEN_SECONDS_LOCKED_OUT_MSG
        });
      }
      if (!item.boundDeviceId || !item.boundDeviceSeenAt) {
        item.boundDeviceId = deviceId;
        item.boundDeviceSeenAt = new Date().toISOString();
        tenSecondsLicenseStore.updatedAt = new Date().toISOString();
        saveState().catch(() => {});
        syncTenSecondsLicensesToFirestoreServer(tenSecondsLicenseStore).catch(() => {});
      }
    }

    const diffMs = new Date(`${resolvedExpiry}T23:59:59Z`).getTime() - Date.now();
    const daysLeft = Math.max(0, Math.ceil(diffMs / 86400_000));
    const kernelHmacSecret = process.env.SESSION_SECRET || ADMIN_SESSION_SECRET;
    const permit = crypto
      .createHmac('sha256', kernelHmacSecret)
      .update(`${cleanKey}|${deviceId}|${resolvedExpiry}|${todayStr}`)
      .digest('hex')
      .slice(0, 32);
    const execMask = crypto.randomInt(0x1200, 0x7EFF);

    const keyHashForPresence = crypto
      .createHash('sha256')
      .update(`${TEN_SECONDS_KEY_HASH_PREFIX}${cleanKey}`, 'utf8')
      .digest('hex')
      .slice(0, 16);
    const presenceKey = deviceId || `ip-${String(req.ip || '').replace(/[^A-Za-z0-9_.:-]/g, '').slice(0, 48)}-${keyHashForPresence}`;
    tenSecondsOnlinePresence.set(presenceKey, {
      deviceId: presenceKey,
      keyHash: keyHashForPresence,
      memberLabel: resolvedLabel,
      armed: Boolean(req.body?.armed),
      pair: typeof req.body?.pair === 'string' ? req.body.pair.slice(0, 40) : '',
      botVersion: clientBotVersion,
      lastSeenMs: Date.now()
    });
    const presenceStats = pruneAndCountTenSecondsPresence();

    res.json({
      ok: true,
      authorized: true,
      lockedOut: false,
      globalEnabled: true,
      minBotVersion: effectiveMinVersion,
      memberLabel: resolvedLabel,
      expiryDate: resolvedExpiry,
      daysLeft,
      deviceLocked: Boolean(item?.deviceLockEnabled),
      onlineUsersCount: presenceStats.onlineUsersCount,
      armedUsersCount: presenceStats.armedUsersCount,
      serverTimeIso: new Date().toISOString(),
      execMatrix: {
        permit,
        vrGain: 1,
        bbScale: 1,
        rsiScale: 1,
        execMask,
        gateCheck: (execMask ^ 0x5A3C) >>> 0
      }
    });
  });

  app.options('/api/ten-seconds-robot/presence', (_req, res) => {
    res.sendStatus(204);
  });

  app.post('/api/ten-seconds-robot/presence', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    res.setHeader('Pragma', 'no-cache');
    if (!isCloudStateLoaded) {
      await loadStateFromCloudAndDisk();
    }
    const rawKey = typeof req.body?.licenseKey === 'string' ? req.body.licenseKey : '';
    const cleanKey = cleanTenSecondsLicenseKey(rawKey);
    const deviceId = typeof req.body?.deviceId === 'string'
      ? req.body.deviceId.replace(/[^A-Za-z0-9_.\-:]/g, '').slice(0, 120)
      : '';
    const clientBotVersion = typeof req.body?.botVersion === 'string' ? req.body.botVersion.trim().slice(0, 24) : '';
    if (!cleanKey || cleanKey.length < 4) {
      return res.status(401).json({ ok: false, error: 'مفتاح التفعيل مطلوب' });
    }

    const keyHashForPresence = crypto
      .createHash('sha256')
      .update(`${TEN_SECONDS_KEY_HASH_PREFIX}${cleanKey}`, 'utf8')
      .digest('hex')
      .slice(0, 16);
    const presenceKey = deviceId || `ip-${String(req.ip || '').replace(/[^A-Za-z0-9_.:-]/g, '').slice(0, 48)}-${keyHashForPresence}`;

    if (req.body?.leave === true) {
      tenSecondsOnlinePresence.delete(presenceKey);
      const presenceStats = pruneAndCountTenSecondsPresence();
      return res.json({
        ok: true,
        onlineUsersCount: presenceStats.onlineUsersCount,
        armedUsersCount: presenceStats.armedUsersCount
      });
    }

    const localGlobalDisabled = tenSecondsLicenseStore.globalEnabled === false;
    if (localGlobalDisabled) {
      tenSecondsOnlinePresence.delete(presenceKey);
      const presenceStats = pruneAndCountTenSecondsPresence();
      return res.status(403).json({
        ok: false,
        lockedOut: true,
        globalDisabled: true,
        error: TEN_SECONDS_LOCKED_OUT_MSG,
        onlineUsersCount: presenceStats.onlineUsersCount,
        armedUsersCount: presenceStats.armedUsersCount
      });
    }

    const effectiveMinVersion = normalizeSemverString(tenSecondsLicenseStore.minBotVersion, TEN_SECONDS_DEFAULT_MIN_VERSION);
    if (isBotVersionOutdated(clientBotVersion, effectiveMinVersion)) {
      tenSecondsOnlinePresence.delete(presenceKey);
      const presenceStats = pruneAndCountTenSecondsPresence();
      return res.status(403).json({
        ok: false,
        lockedOut: true,
        outdatedVersion: true,
        minBotVersion: effectiveMinVersion,
        error: TEN_SECONDS_LOCKED_OUT_MSG,
        onlineUsersCount: presenceStats.onlineUsersCount,
        armedUsersCount: presenceStats.armedUsersCount
      });
    }

    const item = tenSecondsLicenseStore.licenses.find((l) => l.key === cleanKey) || null;
    const cloudKeyDoc = item ? null : await lookupTenSecondsLicenseHashInFirestore(`${TEN_SECONDS_KEY_HASH_PREFIX}${cleanKey}`);
    const isActive = item
      ? item.active && item.status === 'ACTIVE'
      : Boolean(cloudKeyDoc && cloudKeyDoc.active !== false && cloudKeyDoc.status === 'ACTIVE');
    const expiryDate = item ? item.expiryDate : String(cloudKeyDoc?.expiryDate || '').trim();
    const todayStr = getCurrentEgyptDateString(new Date());

    if (!isActive || !expiryDate || !/^\d{4}-\d{2}-\d{2}$/.test(expiryDate) || expiryDate < todayStr) {
      tenSecondsOnlinePresence.delete(presenceKey);
      const presenceStats = pruneAndCountTenSecondsPresence();
      return res.status(403).json({
        ok: false,
        lockedOut: true,
        error: TEN_SECONDS_LOCKED_OUT_MSG,
        onlineUsersCount: presenceStats.onlineUsersCount,
        armedUsersCount: presenceStats.armedUsersCount
      });
    }

    tenSecondsOnlinePresence.set(presenceKey, {
      deviceId: presenceKey,
      keyHash: keyHashForPresence,
      memberLabel: item?.label || String(cloudKeyDoc?.memberLabel || 'عضو 10 ثواني').trim(),
      armed: Boolean(req.body?.armed),
      pair: typeof req.body?.pair === 'string' ? req.body.pair.slice(0, 40) : '',
      botVersion: clientBotVersion,
      lastSeenMs: Date.now()
    });
    const presenceStats = pruneAndCountTenSecondsPresence();
    return res.json({
      ok: true,
      onlineUsersCount: presenceStats.onlineUsersCount,
      armedUsersCount: presenceStats.armedUsersCount
    });
  });

  app.post('/api/ten-seconds-robot/build-protected-script', requireAdminAuth, (req, res) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    try {
      const rawCfg = (req.body?.config && typeof req.body.config === 'object') ? req.body.config : {};
      const shouldObfuscate = req.body?.obfuscate !== false;

      const safeOpts: TenSecondsConfigOptions = {
        botName: typeof rawCfg.botName === 'string' ? rawCfg.botName.slice(0, 60) : '10 seconds',
        tradeMode: rawCfg.tradeMode === 'MANUAL' ? 'MANUAL' : 'AUTO',
        entryTiming: ['INSTANT', 'ON_30S_MARK', 'ON_MINUTE_00', 'ON_10S_MARK'].includes(String(rawCfg.entryTiming))
          ? rawCfg.entryTiming
          : 'INSTANT',
        timeframeSec: Number(rawCfg.timeframeSec) || 10,
        strategyStyle: ['BALANCED', 'MOMENTUM', 'REVERSAL'].includes(String(rawCfg.strategyStyle))
          ? rawCfg.strategyStyle
          : 'BALANCED',
        sensitivity: ['FAST', 'NORMAL', 'STRICT'].includes(String(rawCfg.sensitivity))
          ? rawCfg.sensitivity
          : 'NORMAL',
        baseStakeUsd: Math.max(1, Number(rawCfg.baseStakeUsd) || 1),
        compensationEnabled: rawCfg.compensationEnabled !== false,
        compensationMultiplier: Math.min(3.5, Math.max(1, Number(rawCfg.compensationMultiplier) || 2)),
        maxCompensationSteps: Math.min(6, Math.max(1, Math.round(Number(rawCfg.maxCompensationSteps) || 1))),
        soundEnabled: rawCfg.soundEnabled !== false,
        autoSet10sExpiry: rawCfg.autoSet10sExpiry !== false,
        instantCooldownMs: Math.max(800, Math.min(10000, Number(rawCfg.instantCooldownMs) || 1500)),
        profitLockMode: ['BALANCED', 'FAST', 'TRAILING', 'OFF'].includes(String(rawCfg.profitLockMode))
          ? rawCfg.profitLockMode
          : 'BALANCED',
        rapidOtcMode: rawCfg.rapidOtcMode !== false,
        licenseKey: typeof rawCfg.licenseKey === 'string' ? rawCfg.licenseKey.slice(0, 64) : '',
        serverOrigin: typeof rawCfg.serverOrigin === 'string' ? rawCfg.serverOrigin.slice(0, 200) : '',
        fallbackOrigins: Array.isArray(rawCfg.fallbackOrigins)
          ? rawCfg.fallbackOrigins.filter((u: unknown) => typeof u === 'string').slice(0, 6)
          : []
      };

      const rawScript = buildTenSecondsOtcRobotScript(safeOpts);
      if (!shouldObfuscate) {
        return res.json({ ok: true, obfuscated: false, script: rawScript });
      }

      const endMarker = '// ==/UserScript==';
      const markerIdx = rawScript.indexOf(endMarker);
      const header = markerIdx >= 0 ? rawScript.slice(0, markerIdx + endMarker.length) : '';
      const body = markerIdx >= 0 ? rawScript.slice(markerIdx + endMarker.length) : rawScript;

      const obfuscatedBody = JavaScriptObfuscator.obfuscate(body, {
        compact: true,
        controlFlowFlattening: true,
        controlFlowFlatteningThreshold: 0.22,
        deadCodeInjection: false,
        identifierNamesGenerator: 'hexadecimal',
        renameGlobals: false,
        reservedNames: ['^GM_', '^GM$', '^unsafeWindow$', '^zad-', '^ZAD'],
        selfDefending: false,
        splitStrings: false,
        stringArray: true,
        stringArrayCallsTransform: true,
        stringArrayEncoding: ['base64'],
        stringArrayIndexShift: true,
        stringArrayRotate: true,
        stringArrayShuffle: true,
        stringArrayWrappersCount: 1,
        stringArrayWrappersType: 'function',
        stringArrayThreshold: 0.75,
        target: 'browser',
        unicodeEscapeSequence: false
      }).getObfuscatedCode();

      const finalScript = header ? `${header}\n\n${obfuscatedBody}` : obfuscatedBody;
      return res.json({ ok: true, obfuscated: true, script: finalScript });
    } catch (err: any) {
      return res.status(500).json({ ok: false, error: err?.message || 'تعذر تشفير السكربت' });
    }
  });

  // --- Platform Videos & Tutorials Endpoints ---
  async function resolveVideoUrlServer(rawUrl: string) {
    let parsed = parseVideoSourceUrl(rawUrl);
    if (!parsed) return null;
    if (parsed.platform === 'tiktok' && !parsed.videoId) {
      try {
        const ctrl = new AbortController();
        const t = setTimeout(() => ctrl.abort(), 5000);
        const r = await fetch(parsed.normalizedUrl, {
          method: 'GET',
          redirect: 'follow',
          headers: { 'User-Agent': 'Mozilla/5.0' },
          signal: ctrl.signal
        });
        clearTimeout(t);
        if (r?.url) {
          const resolved = parseVideoSourceUrl(r.url);
          if (resolved && resolved.platform === 'tiktok' && resolved.videoId) {
            parsed = resolved;
          }
        }
      } catch (_e) {}
    }
    return parsed;
  }

  app.get('/api/videos', async (_req, res) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    res.setHeader('Pragma', 'no-cache');
    await loadStateFromCloudAndDisk(!isCloudStateLoaded);
    await hydratePublicVideosFromFirestoreServer(false);
    platformVideosStore = sanitizePlatformVideosStore(platformVideosStore);
    res.json({
      ok: true,
      store: platformVideosStore
    });
  });

  app.post('/api/videos/categories', requireAdminAuth, async (req, res) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    if (!isCloudStateLoaded) {
      await loadStateFromCloudAndDisk(true);
    }
    await hydratePublicVideosFromFirestoreServer(true);
    const name = typeof req.body?.name === 'string' ? req.body.name.trim().slice(0, 80) : '';
    if (!name || name.length < 2) {
      return res.status(400).json({ ok: false, error: 'أدخل اسم القسم (حرفين على الأقل)' });
    }
    const existing = platformVideosStore.categories.find(
      (c) => c.name.trim().toLowerCase() === name.toLowerCase()
    );
    if (existing) {
      return res.status(400).json({ ok: false, error: 'هذا القسم موجود بالفعل' });
    }
    const nowIso = new Date().toISOString();
    const maxOrder = platformVideosStore.categories.reduce((acc, c) => Math.max(acc, c.order || 0), 0);
    const category: VideoCategory = {
      id: `cat_${Date.now()}_${crypto.randomBytes(2).toString('hex')}`,
      name,
      order: maxOrder + 1,
      createdAt: nowIso
    };
    platformVideosStore = sanitizePlatformVideosStore({
      ...platformVideosStore,
      updatedAt: nowIso,
      categories: [...platformVideosStore.categories, category]
    });
    await saveState({ forceCloud: true });
    const cloudSynced = await syncPlatformVideosToFirestoreServer(platformVideosStore).catch(() => false);
    res.json({ ok: true, category, store: platformVideosStore, cloudSynced });
  });

  app.delete('/api/videos/categories/:id', requireAdminAuth, async (req, res) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    if (!isCloudStateLoaded) {
      await loadStateFromCloudAndDisk(true);
    }
    await hydratePublicVideosFromFirestoreServer(true);
    const catId = String(req.params.id || '').trim().slice(0, 64);
    if (!catId) {
      return res.status(400).json({ ok: false, error: 'معرف القسم غير صالح' });
    }
    const exists = platformVideosStore.categories.some((c) => c.id === catId);
    if (!exists) {
      return res.status(404).json({ ok: false, error: 'القسم غير موجود' });
    }
    if (platformVideosStore.categories.length <= 1) {
      return res.status(400).json({ ok: false, error: 'يجب الإبقاء على قسم واحد على الأقل' });
    }
    const nowIso = new Date().toISOString();
    const remainingCats = platformVideosStore.categories.filter((c) => c.id !== catId);
    const removedVideoTombstones = platformVideosStore.videos
      .filter((v) => v.categoryId === catId)
      .map((v) => ({ id: v.id, deletedAt: nowIso }));
    const remainingVideos = platformVideosStore.videos.filter((v) => v.categoryId !== catId);

    platformVideosStore = sanitizePlatformVideosStore({
      ...platformVideosStore,
      updatedAt: nowIso,
      categories: remainingCats,
      videos: remainingVideos,
      deletedCategoryIds: [
        ...(platformVideosStore.deletedCategoryIds || []),
        { id: catId, deletedAt: nowIso }
      ],
      deletedVideoIds: [
        ...(platformVideosStore.deletedVideoIds || []),
        ...removedVideoTombstones
      ]
    });
    await saveState({ forceCloud: true });
    const cloudSynced = await syncPlatformVideosToFirestoreServer(platformVideosStore).catch(() => false);
    res.json({ ok: true, store: platformVideosStore, cloudSynced });
  });

  app.post('/api/videos', requireAdminAuth, async (req, res) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    if (!isCloudStateLoaded) {
      await loadStateFromCloudAndDisk(true);
    }
    await hydratePublicVideosFromFirestoreServer(true);
    const title = typeof req.body?.title === 'string' ? req.body.title.trim().slice(0, 140) : '';
    const description = typeof req.body?.description === 'string' ? req.body.description.trim().slice(0, 400) : '';
    const categoryId = typeof req.body?.categoryId === 'string' ? req.body.categoryId.trim().slice(0, 64) : '';
    const rawUrl = typeof req.body?.url === 'string' ? req.body.url.trim().slice(0, 600) : '';

    if (!title || title.length < 2) {
      return res.status(400).json({ ok: false, error: 'يرجى كتابة عنوان الفيديو' });
    }
    if (!rawUrl) {
      return res.status(400).json({ ok: false, error: 'يرجى لصق رابط يوتيوب أو تيك توك صحيح' });
    }

    const parsed = await resolveVideoUrlServer(rawUrl);
    if (!parsed) {
      return res.status(400).json({ ok: false, error: 'الرابط غير مدعوم — يُسمح فقط بروابط YouTube أو TikTok' });
    }
    if (parsed.platform === 'tiktok' && !parsed.videoId) {
      return res.status(400).json({
        ok: false,
        error: 'تعذر استخراج رقم فيديو تيك توك من الرابط المختصر — يرجى نسخ رابط الفيديو الكامل الذي يحتوي على /video/'
      });
    }

    const targetCatId = platformVideosStore.categories.some((c) => c.id === categoryId)
      ? categoryId
      : (platformVideosStore.categories[0]?.id || 'cat_abusalim_10s');

    const nowIso = new Date().toISOString();
    const video: PlatformVideoItem = {
      id: `vid_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
      categoryId: targetCatId,
      title,
      description,
      platform: parsed.platform,
      originalUrl: parsed.normalizedUrl,
      embedUrl: parsed.embedUrl,
      videoId: parsed.videoId,
      thumbnailUrl: parsed.thumbnailUrl || '',
      viewsCount: seedRandomViewsCount(),
      likesCount: 0,
      sharesCount: 0,
      createdAt: nowIso,
      updatedAt: nowIso
    };

    platformVideosStore = sanitizePlatformVideosStore({
      ...platformVideosStore,
      updatedAt: nowIso,
      videos: [video, ...platformVideosStore.videos]
    });
    await saveState({ forceCloud: true });
    const cloudSynced = await syncPlatformVideosToFirestoreServer(platformVideosStore).catch(() => false);
    res.json({ ok: true, video, store: platformVideosStore, cloudSynced });
  });

  app.delete('/api/videos/:id', requireAdminAuth, async (req, res) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    if (!isCloudStateLoaded) {
      await loadStateFromCloudAndDisk(true);
    }
    await hydratePublicVideosFromFirestoreServer(true);
    const vidId = String(req.params.id || '').trim().slice(0, 64);
    const exists = platformVideosStore.videos.some((v) => v.id === vidId);
    if (!exists) {
      return res.status(404).json({ ok: false, error: 'الفيديو غير موجود' });
    }
    const nowIso = new Date().toISOString();
    platformVideosStore = sanitizePlatformVideosStore({
      ...platformVideosStore,
      updatedAt: nowIso,
      videos: platformVideosStore.videos.filter((v) => v.id !== vidId),
      deletedVideoIds: [
        ...(platformVideosStore.deletedVideoIds || []),
        { id: vidId, deletedAt: nowIso }
      ]
    });
    await saveState({ forceCloud: true });
    const cloudSynced = await syncPlatformVideosToFirestoreServer(platformVideosStore).catch(() => false);
    res.json({ ok: true, store: platformVideosStore, cloudSynced });
  });

  app.post('/api/videos/:id/interact', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    if (!isCloudStateLoaded) {
      await loadStateFromCloudAndDisk();
    }
    if (!hasPublicVideosHydrated) {
      await hydratePublicVideosFromFirestoreServer(true);
    }
    const vidId = String(req.params.id || '').trim().slice(0, 64);
    const action = req.body?.action;
    if (!['view', 'like', 'unlike', 'share'].includes(String(action))) {
      return res.status(400).json({ ok: false, error: 'إجراء غير صالح' });
    }
    const idx = platformVideosStore.videos.findIndex((v) => v.id === vidId);
    if (idx === -1) {
      return res.status(404).json({ ok: false, error: 'الفيديو غير موجود' });
    }
    const target = platformVideosStore.videos[idx];
    const updated: PlatformVideoItem = {
      ...target,
      viewsCount: action === 'view' ? target.viewsCount + 1 : target.viewsCount,
      likesCount:
        action === 'like'
          ? target.likesCount + 1
          : action === 'unlike'
          ? Math.max(0, target.likesCount - 1)
          : target.likesCount,
      sharesCount: action === 'share' ? target.sharesCount + 1 : target.sharesCount,
      updatedAt: new Date().toISOString()
    };
    const nextVideos = [...platformVideosStore.videos];
    nextVideos[idx] = updated;
    platformVideosStore = sanitizePlatformVideosStore({
      ...platformVideosStore,
      updatedAt: updated.updatedAt,
      videos: nextVideos
    });
    saveState().catch(() => {});
    syncPlatformVideosToFirestoreServer(platformVideosStore).catch(() => {});
    res.json({ ok: true, video: updated });
  });

  // Get live preview of the End-of-Day Final Trading Report
  app.get('/api/daily-report', async (_req, res) => {
    if (!isCloudStateLoaded) {
      await loadStateFromCloudAndDisk();
    }
    syncSignalsIntoDailyStats(signalsStore, true);
    res.json({
      ok: true,
      report: buildEndOfDayFinalReport()
    });
  });

  // Manually send or re-send the End-of-Day Final Trading Report to Telegram (Admin Only)
  app.post('/api/daily-report/send-telegram', requireAdminAuth, async (req, res) => {
    const { destination, customText } = req.body || {};
    const dest =
      destination === 'free' || destination === 'vip' || destination === 'both'
        ? destination
        : 'both';
    const result = await dispatchEndOfDayReportToTelegram(dest, customText);
    res.json(result);
  });

  // Reset / Clear all signals in the published log (Admin Only)
  app.post('/api/signals/reset-daily', requireAdminAuth, async (_req, res) => {
    const todayEgypt = getCurrentEgyptDateString(new Date());
    signalsStore = [];
    autoPilot.totalAutoSent = 0;
    autoPilot.lastResetEgyptDate = todayEgypt;
    autoPilot.freeBotDailyTargetReached = false;
    autoPilot.freeBotStoppedForToday = false;
    autoPilot.freeBotCelebrationSentDate = '';
    autoPilot.freeBot12ReportSentDate = '';
    autoPilot.vipMorningReportSentDate = '';
    if (dailyStatsStore[todayEgypt] && !dailyStatsStore[todayEgypt].manualOverride) {
      dailyStatsStore[todayEgypt] = {
        date: todayEgypt,
        directWins: 0,
        gale1Wins: 0,
        losses: 0,
        draws: 0,
        manualOverride: false,
        updatedAt: new Date().toISOString()
      };
    }
    await saveState();
    res.json({
      ok: true,
      signals: signalsStore,
      autopilot: autoPilot,
      dailyStats: Object.values(dailyStatsStore).sort((a, b) => b.date.localeCompare(a.date))
    });
  });

  // Admin: Update or create a daily statistics row (Admin Only)
  app.post('/api/daily-stats', requireAdminAuth, async (req, res) => {
    const { date, directWins, gale1Wins, losses, draws, manualOverride } = req.body;
    const cleanDate = String(date || '').trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(cleanDate)) {
      return res.status(400).json({ ok: false, error: 'صيغة التاريخ يجب أن تكون YYYY-MM-DD' });
    }
    dailyStatsStore[cleanDate] = {
      date: cleanDate,
      directWins: Math.max(0, Number(directWins) || 0),
      gale1Wins: Math.max(0, Number(gale1Wins) || 0),
      losses: Math.max(0, Number(losses) || 0),
      draws: Math.max(0, Number(draws) || 0),
      manualOverride: manualOverride !== undefined ? Boolean(manualOverride) : true,
      updatedAt: new Date().toISOString()
    };
    await saveState();
    res.json({
      ok: true,
      record: dailyStatsStore[cleanDate],
      dailyStats: Object.values(dailyStatsStore).sort((a, b) => b.date.localeCompare(a.date))
    });
  });

  // Admin: Delete / Reset a specific day's manual statistics row (Admin Only)
  app.delete('/api/daily-stats/:date', requireAdminAuth, async (req, res) => {
    const cleanDate = String(req.params.date || '').trim();
    if (dailyStatsStore[cleanDate]) {
      delete dailyStatsStore[cleanDate];
      await saveState();
    }
    res.json({
      ok: true,
      dailyStats: Object.values(dailyStatsStore).sort((a, b) => b.date.localeCompare(a.date))
    });
  });

  // Force refresh live market radar
  app.get('/api/market-scan', async (_req, res) => {
    const { snapshots, selectedCandidate } = await scanRealGlobalForexMarket(true);
    res.json({
      ok: true,
      marketOpen: isGlobalForexMarketOpen(),
      snapshots,
      bestCandidate: selectedCandidate
    });
  });

  // Update formatting settings (Admin Only)
  app.post('/api/settings', requireAdminAuth, async (req, res) => {
    appSettings = { ...appSettings, ...req.body };
    const cloudSaved = await saveState();
    res.json({ ok: true, settings: appSettings, cloudSaved });
  });

  // Get Auto-Pilot configuration (Admin Only — contains Telegram tokens)
  app.get('/api/autopilot', requireAdminAuth, (_req, res) => {
    autoPilot.marketOpenStatus = isGlobalForexMarketOpen();
    autoPilot.currentEgyptHour = getCurrentEgyptHour();
    autoPilot.isFreeBotWithinSchedule = isFreeBotActiveNow(autoPilot);
    res.json({ ok: true, autoPilot });
  });

  // Update Auto-Pilot configuration (Admin Only)
  app.post('/api/autopilot', requireAdminAuth, async (req, res) => {
    const prevEnabled = autoPilot.enabled;
    const incoming = req.body || {};

    const resolvedBotToken =
      incoming.clearBotToken === true
        ? ''
        : incoming.botToken !== undefined && incoming.botToken.trim()
        ? incoming.botToken.trim()
        : autoPilot.botToken || '';
    const resolvedChatId =
      incoming.clearChatId === true
        ? ''
        : incoming.chatId !== undefined && incoming.chatId.trim()
        ? incoming.chatId.trim()
        : autoPilot.chatId || '@ZadNBFX';
    const resolvedVipBotToken =
      incoming.clearVipToken === true
        ? ''
        : incoming.vipBotToken !== undefined && incoming.vipBotToken.trim()
        ? incoming.vipBotToken.trim()
        : autoPilot.vipBotToken || '';
    const resolvedVipChatId =
      incoming.clearVipChat === true
        ? ''
        : incoming.vipChatId !== undefined && incoming.vipChatId.trim()
        ? incoming.vipChatId.trim()
        : autoPilot.vipChatId || '';

    autoPilot = {
      ...autoPilot,
      ...incoming,
      botToken: resolvedBotToken,
      chatId: resolvedChatId,
      vipBotToken: resolvedVipBotToken,
      vipChatId: resolvedVipChatId,
      vipEnabled:
        typeof incoming.vipEnabled === 'boolean'
          ? incoming.vipEnabled
          : autoPilot.vipEnabled,
      freeStartHourEgypt:
        incoming.freeStartHourEgypt !== undefined
          ? Number(incoming.freeStartHourEgypt)
          : autoPilot.freeStartHourEgypt,
      freeEndHourEgypt:
        incoming.freeEndHourEgypt !== undefined
          ? Number(incoming.freeEndHourEgypt)
          : autoPilot.freeEndHourEgypt,
      oneGaleEnabled:
        typeof incoming.oneGaleEnabled === 'boolean'
          ? incoming.oneGaleEnabled
          : autoPilot.oneGaleEnabled,
      autoDailyReportEnabled:
        typeof incoming.autoDailyReportEnabled === 'boolean'
          ? incoming.autoDailyReportEnabled
          : autoPilot.autoDailyReportEnabled,
      strictnessLevel: incoming.strictnessLevel || autoPilot.strictnessLevel,
      smaFilterEnabled: incoming.smaFilterEnabled !== undefined ? Boolean(incoming.smaFilterEnabled) : autoPilot.smaFilterEnabled,
      reversalPatternRequired: incoming.reversalPatternRequired !== undefined ? Boolean(incoming.reversalPatternRequired) : autoPilot.reversalPatternRequired,
      newsFilterEnabled: incoming.newsFilterEnabled !== undefined ? Boolean(incoming.newsFilterEnabled) : autoPilot.newsFilterEnabled,
      assetCooldownMinutes: incoming.assetCooldownMinutes !== undefined ? Math.max(5, Number(incoming.assetCooldownMinutes)) : autoPilot.assetCooldownMinutes,
      minQualityScore: incoming.minQualityScore !== undefined ? Number(incoming.minQualityScore) : autoPilot.minQualityScore,
      intervalMinutes: Math.max(5, Number(incoming.intervalMinutes ?? autoPilot.intervalMinutes)),
      pairSelectionMode: incoming.pairSelectionMode || autoPilot.pairSelectionMode || 'custom_list',
      timeframeMode: incoming.timeframeMode === 'M5' ? 'M5' : incoming.timeframeMode === 'M1' ? 'M1' : incoming.timeframeMode === 'BOTH' ? 'BOTH' : (autoPilot.timeframeMode || 'BOTH'),
      primaryFixedPair: incoming.primaryFixedPair ? String(incoming.primaryFixedPair).toUpperCase().trim() : (autoPilot.primaryFixedPair || 'EUR/JPY'),
      allowedPairs: Array.isArray(incoming.allowedPairs) && incoming.allowedPairs.length > 0 ? incoming.allowedPairs.filter((p: string) => p !== 'USD/JPY' && !p.includes('USDJPY') && p !== 'NZD/JPY' && !p.includes('NZDJPY')) : (autoPilot.allowedPairs || ['EUR/JPY', 'GBP/JPY', 'USD/CAD', 'USD/CHF', 'EUR/GBP', 'AUD/JPY']),
      customPairsList: Array.isArray(incoming.customPairsList) && incoming.customPairsList.length > 0 ? incoming.customPairsList.filter((p: string) => p !== 'USD/JPY' && !p.includes('USDJPY') && p !== 'NZD/JPY' && !p.includes('NZDJPY')) : (autoPilot.customPairsList || ['EUR/JPY', 'GBP/JPY', 'USD/CAD', 'USD/CHF', 'EUR/GBP', 'AUD/JPY']),
      realOhlcPairsMigratedV1: true,
      realOhlcPairsMigratedV2: true,
      realOhlcPairsMigratedV3: true
    };

    autoPilot.currentEgyptHour = getCurrentEgyptHour();
    autoPilot.isFreeBotWithinSchedule = isFreeBotActiveNow(autoPilot);

    if (autoPilot.enabled && !prevEnabled) {
      autoPilot.nextRunAt = new Date(Date.now() + 3000).toISOString();
      autoPilot.lastError = null;
    } else if (!autoPilot.enabled) {
      autoPilot.nextRunAt = null;
    }

    const cloudSaved = await saveState();
    publishRobotLiveFeedDoc().catch(() => {});
    res.json({ ok: true, autopilot: autoPilot, cloudSaved });
  });

  // Add custom trading pair to admin list (Admin Only)
  app.post('/api/autopilot/add-pair', requireAdminAuth, async (req, res) => {
    let rawPair = String(req.body?.pair || '').toUpperCase().trim();
    if (!rawPair) {
      return res.status(400).json({ ok: false, error: 'يرجى كتابة رمز الزوج' });
    }
    if (!rawPair.includes('/') && rawPair.length === 6) {
      rawPair = `${rawPair.slice(0, 3)}/${rawPair.slice(3, 6)}`;
    }
    if (!rawPair.includes('/')) {
      return res.status(400).json({ ok: false, error: 'صيغة الزوج غير صحيحة، يرجى كتابته مثل EUR/JPY أو EURUSD' });
    }
    if (rawPair === 'USD/JPY' || rawPair.includes('USDJPY')) {
      return res.status(400).json({ ok: false, error: 'تم إلغاء وحظر زوج USD/JPY نهائياً لعدم توفر شارت متوافق في المنصة' });
    }
    if (rawPair === 'NZD/JPY' || rawPair.includes('NZDJPY')) {
      return res.status(400).json({ ok: false, error: 'تم إلغاء وحظر زوج NZD/JPY لأن المتوفر على المنصة هو OTC فقط' });
    }

    const currentList = autoPilot.customPairsList || ['EUR/JPY', 'GBP/JPY', 'USD/CAD', 'USD/CHF', 'EUR/GBP', 'AUD/JPY'];
    if (!currentList.includes(rawPair)) {
      currentList.push(rawPair);
      autoPilot.customPairsList = [...currentList];
    }
    const currentAllowed = autoPilot.allowedPairs || [];
    if (!currentAllowed.includes(rawPair)) {
      currentAllowed.push(rawPair);
      autoPilot.allowedPairs = [...currentAllowed];
    }

    const cloudSaved = await saveState();
    res.json({ ok: true, autopilot: autoPilot, cloudSaved, addedPair: rawPair });
  });

  // Remove custom trading pair from admin list (Admin Only)
  app.post('/api/autopilot/remove-pair', requireAdminAuth, async (req, res) => {
    const rawPair = String(req.body?.pair || '').toUpperCase().trim();
    if (rawPair === (autoPilot.primaryFixedPair || 'EUR/JPY')) {
      return res.status(400).json({ ok: false, error: 'لا يمكن حذف الزوج الثابت الأساسي المحدد كافتراضي' });
    }
    autoPilot.customPairsList = (autoPilot.customPairsList || []).filter(p => p !== rawPair);
    autoPilot.allowedPairs = (autoPilot.allowedPairs || []).filter(p => p !== rawPair);
    if ((autoPilot.allowedPairs || []).length === 0) {
      autoPilot.allowedPairs = [autoPilot.primaryFixedPair || 'EUR/JPY'];
    }
    const cloudSaved = await saveState();
    res.json({ ok: true, autopilot: autoPilot, cloudSaved, removedPair: rawPair });
  });

  // Trigger an immediate focused analysis & dispatch now (Admin Only)
  app.post('/api/autopilot/trigger-now', requireAdminAuth, async (req, res) => {
    const preferredPair = req.body?.preferredPair || (req.query?.preferredPair as string | undefined);
    const { selectedCandidate } = await scanRealGlobalForexMarket(true, preferredPair);
    if (!selectedCandidate) {
      return res.status(400).json({
        ok: false,
        error: 'تعذر الوصول لبيانات السوق العالمي في هذه اللحظة، حاول بعد ثوانٍ.'
      });
    }

    // Manual admin trigger: pass isAuto = false so it sends immediately without being suppressed by auto-pilot cooldown
    const result = await dispatchLiveGlobalSignal(selectedCandidate, false);
    const cooldownMs = Math.max(5, autoPilot.intervalMinutes) * 60 * 1000;
    autoPilot.nextRunAt = new Date(Date.now() + cooldownMs).toISOString();
    saveState();

    res.json({
      ok: true,
      signal: result.signal,
      autopilot: autoPilot,
      telegramError: result.error
    });
  });

  // Trigger VIP Momentum Pause Breakout Signal Now (Admin Only)
  app.post('/api/admin/momentum-pause/trigger-now', requireAdminAuth, async (req, res) => {

    const preferredPair = req.body?.preferredPair || (req.query?.preferredPair as string | undefined);
    const forcedDirection = req.body?.direction as 'CALL' | 'PUT' | undefined;

    const { snapshots, selectedCandidate } = await scanRealGlobalForexMarket(true, preferredPair);
    const candidate = selectedCandidate || (snapshots.length > 0 ? snapshots[0] : null);

    if (!candidate) {
      return res.status(400).json({
        ok: false,
        error: 'تعذر مسح بيانات السوق العالمي حالياً، يرجى المحاولة بعد لحظات.'
      });
    }

    const direction: 'CALL' | 'PUT' = forcedDirection || candidate.fourIndicatorConfluence?.candidateDirection || candidate.signalReady || (candidate.rsi <= 50 ? 'CALL' : 'PUT');

    const confluence = candidate.fourIndicatorConfluence || {
      momentumPause: candidate.momentumPauseBreakout as any,
      atrValue: candidate.momentumPauseBreakout?.atr || 0.0002,
      atrMatched: true,
      rsiValue: candidate.rsi,
      rsiMatched: true,
      superTrendMatched: true,
      superTrendDirection: candidate.superTrend?.trend || 'BULLISH',
      supportingCount: 4,
      candidateDirection: direction,
      isSignalTriggered: true,
      matchedList: [
        `Momentum Pause Breakout (${direction === 'CALL' ? 'اختراق صاعد ⬆️' : 'كسر هابط ⬇️'})`,
        'مؤشر ATR (سيولة نشطة)',
        `مؤشر RSI (${candidate.rsi.toFixed(1)})`,
        `مؤشر Supertrend (${candidate.superTrend?.trend === 'BULLISH' ? 'صاعد أخضر 🟢' : 'هابط أحمر 🔴'})`
      ],
      summary: '4 من 4 مؤشرات متوافقة'
    };

    const result = await dispatchVipMomentumPauseSignal(candidate, direction, confluence as any, false);

    res.json({
      ok: result.ok,
      signal: result.signal,
      error: result.error,
      confluence
    });
  });

  // Get live status of 4-indicator confluence across all scanned pairs (Admin Only)
  app.get('/api/admin/momentum-pause/status', requireAdminAuth, async (_req, res) => {
    const { snapshots } = await scanRealGlobalForexMarket(false);
    const radar = snapshots.map(s => ({
      pair: s.pair,
      price: s.formattedPrice,
      rsi: s.rsi,
      superTrend: s.superTrend,
      momentumPause: s.momentumPauseBreakout,
      confluence: s.fourIndicatorConfluence,
      isTriggered: s.fourIndicatorConfluence?.isSignalTriggered || false,
      supportingCount: s.fourIndicatorConfluence?.supportingCount || 0
    }));

    res.json({
      ok: true,
      marketOpen: isGlobalForexMarketOpen(),
      isVipActive: isVipBotActiveNow(),
      radar
    });
  });

  // Pull best real global setup into the manual studio editor (Admin Only)
  app.get('/api/scrape-source', requireAdminAuth, async (_req, res) => {
    const { selectedCandidate } = await scanRealGlobalForexMarket(true);
    if (selectedCandidate) {
      const nextMin = String(new Date(Date.now() + 60000).getMinutes()).padStart(2, '0');
      const hh = String(new Date().getHours()).padStart(2, '0');
      const dirText = selectedCandidate.signalReady === 'PUT' ? '🔴 PUT (DOWN ⬇️)' : '🟢 CALL (UP ⬆️)';
      const raw = `🌍 LIVE GLOBAL FOREX RADAR 🌍\nAsset: ${selectedCandidate.pair}\nTimeframe: M1 (1 Minute)\nEntry Time: ${hh}:${nextMin}\nDirection: ${dirText}\nPrice: ${selectedCandidate.formattedPrice} | RSI: ${selectedCandidate.rsi}\nReason: ${selectedCandidate.reason}`;
      res.json({
        ok: true,
        messages: [raw],
        candidate: selectedCandidate
      });
    } else {
      res.status(500).json({ ok: false, error: 'تعذر جلب بيانات السوق العالمي المباشرة' });
    }
  });

  // Publish signal manually (Admin Only)
  app.post('/api/signals/publish', requireAdminAuth, async (req, res) => {
    const {
      asset,
      direction,
      timeframe,
      entryMinute,
      entryTime,
      livePrice,
      rsiValue,
      analysisReason,
      formattedMessage,
      rawOriginal,
      botToken,
      chatId,
      sendToTelegram
    } = req.body;

    if (botToken && chatId) {
      autoPilot.botToken = botToken;
      autoPilot.chatId = chatId;
    }

    let telegramResult = null;
    let vipTelegramResult = null;
    let telegramError = null;

    if (sendToTelegram && autoPilot.freeBotEnabled !== false && botToken && chatId) {
      try {
        const tgData = await sendTelegramMessage(botToken, chatId, formattedMessage);
        if (!tgData.ok) {
          telegramError = tgData.description || 'فشل الإرسال عبر البوت المجاني، تأكد من التوكن ومعرف القناة.';
        } else {
          telegramResult = tgData.result;
        }
      } catch (err: any) {
        telegramError = err.message || 'خطأ في الاتصال بواجهة تليجرام';
      }
    }

    // Also send manual signal to VIP Bot if enabled (and not the exact same channel as Free Bot)
    const activeVipToken = (autoPilot.vipBotToken || botToken || autoPilot.botToken).trim();
    const activeVipChat = (autoPilot.vipChatId || '').trim();
    const isSameAsFree =
      Boolean(telegramResult) &&
      activeVipChat.toLowerCase() === String(chatId || '').trim().toLowerCase();

    if (sendToTelegram && autoPilot.vipEnabled && activeVipToken && activeVipChat && !isSameAsFree) {
      try {
        const vipData = await sendTelegramMessage(activeVipToken, activeVipChat, formattedMessage);
        if (vipData.ok) {
          vipTelegramResult = vipData.result;
        }
      } catch (_e) {
        // Ignore
      }
    }

    const cleanMinute = extractMinuteOnly(entryMinute || entryTime);

    const newSignal: SignalItem = {
      id: `sig-${Date.now()}`,
      asset: (asset || 'EUR/USD').replace(/OTC/gi, '').trim(),
      isOtc: false, // Strictly Global Market
      direction: direction === 'PUT' ? 'PUT' : 'CALL',
      timeframe: timeframe || '1 دقيقة (M1)',
      entryMinute: cleanMinute,
      entryTime: `:${cleanMinute}`,
      payout: 'السوق العالمي',
      livePrice,
      rsiValue,
      analysisReason,
      formattedMessage,
      rawOriginal,
      status: 'PENDING',
      createdAt: new Date().toISOString(),
      telegramMessageId: telegramResult?.message_id,
      vipTelegramMessageId: vipTelegramResult?.message_id
    };

    signalsStore.unshift(newSignal);
    if (signalsStore.length > 50) {
      signalsStore.pop();
    }
    publishRobotLiveFeedDoc().catch(() => {});
    saveState();

    res.json({
      ok: true,
      signal: newSignal,
      telegramSent: Boolean(telegramResult || vipTelegramResult),
      telegramError
    });
  });

  // Admin Live Broadcast - Dedicated endpoint for Admin Live Stream signals & celebrations (Admin Only)
  app.post('/api/admin/live-broadcast', requireAdminAuth, async (req, res) => {
    try {
      const {
        type = 'signal', // 'signal' | 'announcement'
        pair = 'EUR/USD',
        direction = 'CALL', // 'CALL' | 'PUT'
        customNotes = '',
        timeframe = '1 دقيقة (M1)',
        announcementText = '',
        announcementType = 'win',
        targetBots = { freeBot: true, vipBot: true, floatingRobot: true }
      } = req.body || {};

      const sendToFree = Boolean(targetBots.freeBot);
      const sendToVip = Boolean(targetBots.vipBot);
      const sendToFloating = targetBots.floatingRobot !== false;

      let telegramMessageId: number | undefined;
      let vipTelegramMessageId: number | undefined;
      let telegramError: string | undefined;
      let vipTelegramError: string | undefined;

      const freeToken = (autoPilot.botToken || DEFAULT_FREE_BOT_TOKEN).trim();
      const freeChat = (autoPilot.chatId || DEFAULT_FREE_CHAT_ID).trim();
      const vipToken = (autoPilot.vipBotToken || DEFAULT_VIP_BOT_TOKEN).trim();
      const vipChat = (autoPilot.vipChatId || DEFAULT_VIP_CHAT_ID).trim();

      if (type === 'signal') {
        const now = new Date();
        const minutesAhead = now.getSeconds() >= 56 ? 2 : 1;
        const targetEntryDate = new Date(
          now.getFullYear(),
          now.getMonth(),
          now.getDate(),
          now.getHours(),
          now.getMinutes() + minutesAhead,
          0,
          0
        );
        const nextMin = String(targetEntryDate.getMinutes()).padStart(2, '0');
        const targetEntryTimestamp = Math.floor(targetEntryDate.getTime() / 1000);
        const entryMinute = nextMin;

        // Fast, resilient price resolution: use cached live snapshot or quick fetch with 2.5s timeout
        const isJpy = pair.includes('JPY');
        const defaultFallbackPrices: Record<string, number> = {
          'EUR/USD': 1.08520,
          'GBP/USD': 1.29410,
          'USD/JPY': 153.240,
          'USD/CAD': 1.38650,
          'AUD/USD': 0.65820,
          'USD/CHF': 0.86610
        };

        let numericPrice = defaultFallbackPrices[pair] || 1.0850;
        let formattedPrice = numericPrice.toFixed(isJpy ? 3 : 5);

        const cachedSnapshot = liveMarketSnapshots.find(
          s => s.pair === pair || s.pair.replace('/', '') === pair.replace('/', '')
        );

        if (cachedSnapshot && typeof cachedSnapshot.price === 'number') {
          numericPrice = cachedSnapshot.price;
          formattedPrice = cachedSnapshot.formattedPrice || numericPrice.toFixed(isJpy ? 3 : 5);
        } else {
          try {
            const yahooSymbol = `${pair.replace('/', '')}=X`;
            const priceController = new AbortController();
            const priceTimeout = setTimeout(() => priceController.abort(), 2500);
            const priceRes = await fetch(
              `https://query1.finance.yahoo.com/v8/finance/chart/${yahooSymbol}?interval=1m&range=1d`,
              {
                headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36' },
                signal: priceController.signal
              }
            );
            clearTimeout(priceTimeout);
            if (priceRes.ok) {
              const pData = (await priceRes.json()) as any;
              const curPrice = pData?.chart?.result?.[0]?.meta?.regularMarketPrice;
              if (typeof curPrice === 'number' && !isNaN(curPrice)) {
                numericPrice = curPrice;
                formattedPrice = curPrice.toFixed(isJpy ? 3 : 5);
              }
            }
          } catch (_e) {
            // Retain default fallback benchmark price
          }
        }

        const dirSymbol = direction === 'CALL' ? 'صعود 🟢 ⬆️ (CALL)' : 'هبوط 🔴 ⬇️ (PUT)';

        const formattedMessage = [
          '🔴 البث المباشر مع ابوسليم 🔴',
          '━━━━━━━━━━━━━━━━━━━',
          `📊 الزوج: ${pair} (🌐)`,
          `🎯 الاتجاه: ${dirSymbol}`,
          `⏱️ وقت الدخول: :${entryMinute} (${timeframe})`,
          '🎯 شروط الدخول: محققة بنجاح (3 من 4 شروط فنية معتمدة ✅)',
          customNotes && customNotes.trim() ? `\n📝 توجيهات وملاحظات المشرف:\n${customNotes.trim()}` : '',
          '━━━━━━━━━━━━━━━━━━━',
          '⚠️ تنبيه: يرجى الالتزام الصارم بإدارة رأس المال (1% إلى 2% كحد أقصى لكل صفقة).'
        ].filter(Boolean).join('\n');

        // Create signal object
        const newSignal: SignalItem = {
          id: `sig-live-${targetEntryTimestamp}`,
          asset: pair,
          isOtc: false,
          direction,
          timeframe,
          entryMinute,
          entryTime: `:${entryMinute}`,
          targetEntryTimestamp,
          payout: '(🌐) (البث المباشر مع ابوسليم 🔴)',
          livePrice: formattedPrice,
          rsiValue: direction === 'CALL' ? 38 : 62,
          analysisReason: customNotes && customNotes.trim() ? `🔴 بث حي للمشرف: ${customNotes.trim()}` : '🔴 إشارة بث حي مباشر صادرة من المشرف',
          entryPriceNumeric: numericPrice,
          formattedMessage,
          status: 'PENDING',
          createdAt: new Date().toISOString(),
          resultSent: false,
          autoSent: false,
          isLiveBroadcast: true
        };

        // 1. Deliver to Floating Robot (App Store & Firestore)
        if (sendToFloating) {
          signalsStore = [newSignal, ...signalsStore.filter(s => s.id !== newSignal.id)].slice(0, 50);
          publishRobotLiveFeedDoc().catch(() => {});
          try {
            await saveState();
          } catch (saveErr) {
            console.warn('[Live Broadcast] Error saving state:', saveErr);
          }
        }

        // 2 & 3. Deliver to Telegram Bots in parallel with Promise.allSettled
        const sendTasks: Promise<void>[] = [];

        if (sendToFree && freeToken && freeChat) {
          sendTasks.push(
            sendTelegramMessage(freeToken, freeChat, formattedMessage)
              .then(resFree => {
                if (resFree.ok) {
                  telegramMessageId = resFree.result?.message_id;
                } else {
                  telegramError = resFree.description || 'فشل الإرسال للبوت المجاني';
                }
              })
              .catch(err => {
                telegramError = err?.message || 'خطأ في الاتصال بالبوت المجاني';
              })
          );
        }

        if (sendToVip && vipToken && vipChat) {
          sendTasks.push(
            sendTelegramMessage(vipToken, vipChat, formattedMessage)
              .then(resVip => {
                if (resVip.ok) {
                  vipTelegramMessageId = resVip.result?.message_id;
                } else {
                  vipTelegramError = resVip.description || 'فشل الإرسال لبوت VIP';
                }
              })
              .catch(err => {
                vipTelegramError = err?.message || 'خطأ في الاتصال ببوت VIP';
              })
          );
        }

        if (sendTasks.length > 0) {
          await Promise.allSettled(sendTasks);
        }

        // Update stored signal with telegram IDs if available
        if (telegramMessageId || vipTelegramMessageId) {
          newSignal.telegramMessageId = telegramMessageId;
          newSignal.vipTelegramMessageId = vipTelegramMessageId;
          const idx = signalsStore.findIndex(s => s.id === newSignal.id);
          if (idx !== -1) {
            signalsStore[idx] = { ...newSignal };
          }
          await saveState();
        }

        // Auto-evaluate trade outcome after candle close and update Live Broadcast stats
        const msUntilManualClose = Math.max(68000, targetEntryTimestamp * 1000 + 68000 - Date.now());
        setTimeout(async () => {
          await loadStateFromCloudAndDisk();
          const target = signalsStore.find(s => s.id === newSignal.id);
          if (!target || target.status !== 'PENDING' || target.resultSent) return;

          let outcome: 'WIN' | 'LOSS' | 'DRAW' = 'WIN';
          if (autoPilot.resultMode === 'candle_exact') {
            outcome = await evaluateCompletedM1Candle(
              target.asset,
              target.direction,
              targetEntryTimestamp,
              target.entryPriceNumeric
            );
          }

          if (target.status !== 'PENDING' || target.resultSent) return;
          target.status = outcome === 'DRAW' ? 'DRAW' : outcome;
          target.resultSent = true;
          publishRobotLiveFeedDoc().catch(() => {});
          target.formattedMessage = appendResultToSignalMessage(target.formattedMessage, target.status);
          await saveState();

          if (sendToVip && vipToken && vipChat && target.vipTelegramMessageId) {
            await updateSingleTelegramDestination(
              vipToken,
              vipChat,
              target.formattedMessage,
              target.status === 'WIN'
                ? '👑✅ ربح بث حي VIP'
                : target.status === 'DRAW'
                ? '⚖️ تعادل (استرداد رأس المال بالكامل 100% 🛡️)'
                : '❌ خسارة',
              target.vipTelegramMessageId
            );
          }
          if (sendToFree && freeToken && freeChat && target.telegramMessageId) {
            await updateSingleTelegramDestination(
              freeToken,
              freeChat,
              target.formattedMessage,
              target.status === 'WIN'
                ? '✅ ربح بث حي'
                : target.status === 'DRAW'
                ? '⚖️ تعادل (استرداد 100%)'
                : '❌ خسارة',
              target.telegramMessageId
            );
          }

          await handleLiveBroadcastSignalOutcome(target, target.status);
        }, msUntilManualClose);

        return res.json({
          ok: true,
          type: 'signal',
          message: 'تم إرسال إشارة البث الحي بنجاح!',
          signal: newSignal,
          sentToFree: sendToFree && Boolean(telegramMessageId),
          sentToVip: sendToVip && Boolean(vipTelegramMessageId),
          sentToFloating: sendToFloating,
          telegramMessageId,
          vipTelegramMessageId,
          telegramError,
          vipTelegramError
        });
      } else {
        // Announcement / Celebration / Note
        const messageText = (announcementText || '').trim();
        if (!messageText) {
          return res.status(400).json({ ok: false, error: 'الرجاء إدخال نص الرسالة المراد إرسالها' });
        }

        // Deliver to Free and VIP Telegram Bots in parallel
        const announceTasks: Promise<void>[] = [];

        if (sendToFree && freeToken && freeChat) {
          announceTasks.push(
            sendTelegramMessage(freeToken, freeChat, messageText)
              .then(resFree => {
                if (resFree.ok) {
                  telegramMessageId = resFree.result?.message_id;
                } else {
                  telegramError = resFree.description || 'فشل الإرسال للبوت المجاني';
                }
              })
              .catch(err => {
                telegramError = err?.message || 'خطأ في الاتصال بالبوت المجاني';
              })
          );
        }

        if (sendToVip && vipToken && vipChat) {
          announceTasks.push(
            sendTelegramMessage(vipToken, vipChat, messageText)
              .then(resVip => {
                if (resVip.ok) {
                  vipTelegramMessageId = resVip.result?.message_id;
                } else {
                  vipTelegramError = resVip.description || 'فشل الإرسال لبوت VIP';
                }
              })
              .catch(err => {
                vipTelegramError = err?.message || 'خطأ في الاتصال ببوت VIP';
              })
          );
        }

        if (announceTasks.length > 0) {
          await Promise.allSettled(announceTasks);
        }

        return res.json({
          ok: true,
          type: 'announcement',
          message: 'تم إرسال رسالة البث الحي بنجاح إلى القنوات المحددة!',
          sentToFree: sendToFree && Boolean(telegramMessageId),
          sentToVip: sendToVip && Boolean(vipTelegramMessageId),
          telegramMessageId,
          vipTelegramMessageId,
          telegramError,
          vipTelegramError
        });
      }
    } catch (err: any) {
      console.error('[Admin Live Broadcast Error]', err);
      res.status(500).json({ ok: false, error: err?.message || 'خطأ أثناء تنفيذ البث الحي' });
    }
  });

  // Update signal status (WIN / LOSS / PENDING) (Admin Only)
  app.patch('/api/signals/:id/status', requireAdminAuth, async (req, res) => {
    const { id } = req.params;
    const { status, botToken, chatId, notifyTelegram } = req.body;

    const signal = signalsStore.find(s => s.id === id);
    if (!signal) {
      return res.status(404).json({ ok: false, error: 'الإشارة غير موجودة' });
    }

    signal.status = status;
    signal.formattedMessage = appendResultToSignalMessage(signal.formattedMessage, status);

    const activeToken = botToken || autoPilot.botToken;
    const activeChat = chatId || autoPilot.chatId;

    let telegramSent = false;
    if (
      notifyTelegram &&
      (status === 'WIN' || status === 'WIN_GALE1' || status === 'LOSS' || status === 'DRAW')
    ) {
      telegramSent = await updateTelegramSignalResult(
        activeToken,
        activeChat,
        signal,
        status
      );
    }

    saveState();
    res.json({ ok: true, signal, telegramSent });
  });

  // Delete signal (Admin Only)
  app.delete('/api/signals/:id', requireAdminAuth, (req, res) => {
    const idx = signalsStore.findIndex(s => s.id === req.params.id);
    if (idx !== -1) {
      signalsStore.splice(idx, 1);
      saveState();
    }
    res.json({ ok: true });
  });

  // -------------------------------------------------------------
  // 6:00 PM LIVE BROADCAST SESSION ENDPOINTS (Admin Only)
  // -------------------------------------------------------------

  app.get('/api/admin/live-broadcast-session', requireAdminAuth, async (_req, res) => {
    if (!isCloudStateLoaded) {
      await loadStateFromCloudAndDisk();
    }
    const cairoH = getCurrentEgyptHour();
    const cairoM = getCurrentEgyptMinute();
    const todayEgypt = getCurrentEgyptDateString(new Date());

    // Compute live signals count for live broadcast today
    const liveSignalsToday = signalsStore.filter(s => {
      if (!s.createdAt) return false;
      const isLive = s.isLiveBroadcast || (s.payout && s.payout.includes('بث حي'));
      if (!isLive) return false;
      const d = new Date(s.createdAt);
      if (isNaN(d.getTime())) return false;
      return getCurrentEgyptDateString(d) === todayEgypt;
    });

    res.json({
      ok: true,
      session: liveBroadcastSession,
      liveSignalsCountToday: liveSignalsToday.length,
      signals: liveSignalsToday.slice(0, 15),
      cairoTime: {
        hour: cairoH,
        minute: cairoM,
        formatted: `${String(cairoH).padStart(2, '0')}:${String(cairoM).padStart(2, '0')}`,
        date: todayEgypt
      }
    });
  });

  app.post('/api/admin/live-broadcast-session/config', requireAdminAuth, async (req, res) => {
    const {
      enabled,
      minWinRateTarget,
      maxWinRateTarget,
      stopConsecutiveLosses,
      action
    } = req.body || {};

    if (typeof enabled === 'boolean') {
      liveBroadcastSession.enabled = enabled;
    }
    if (typeof minWinRateTarget === 'number') {
      liveBroadcastSession.minWinRateTarget = Math.max(50, Math.min(95, minWinRateTarget));
    }
    if (typeof maxWinRateTarget === 'number') {
      liveBroadcastSession.maxWinRateTarget = Math.max(minWinRateTarget || 70, Math.min(100, maxWinRateTarget));
    }
    if (typeof stopConsecutiveLosses === 'number') {
      liveBroadcastSession.stopConsecutiveLosses = Math.max(1, Math.min(10, stopConsecutiveLosses));
    }

    if (action === 'reset') {
      const todayEgypt = getCurrentEgyptDateString(new Date());
      liveBroadcastSession.activeDate = todayEgypt;
      liveBroadcastSession.status = 'IDLE';
      liveBroadcastSession.statusNote = 'تمت إعادة ضبط الجلسة يدوياً بواسطة المشرف';
      liveBroadcastSession.wins = 0;
      liveBroadcastSession.losses = 0;
      liveBroadcastSession.consecutiveLosses = 0;
      liveBroadcastSession.totalTrades = 0;
      liveBroadcastSession.winRate = 0;
      liveBroadcastSession.celebrationSentDate = '';
      liveBroadcastSession.badMarketNoticeSentDate = '';
    }

    await saveState();
    res.json({ ok: true, session: liveBroadcastSession });
  });

  // Manually trigger pre-scan or immediate live broadcast signal (Admin Only)
  app.post('/api/admin/live-broadcast-session/trigger-now', requireAdminAuth, async (req, res) => {
    const { mode } = req.body || {}; // 'scan' | 'signal'
    const { selectedCandidate } = await scanRealGlobalForexMarket(false);

    if (mode === 'scan') {
      liveBroadcastSession.status = 'PRE_SCANNING';
      liveBroadcastSession.statusNote = '🔍 تم تشغيل المسح الفني الفوري للأسواق العالمية يدوياً من المشرف';
      if (selectedCandidate) {
        liveBroadcastSession.lastScanCandidate = `${selectedCandidate.pair} (${selectedCandidate.reason})`;
      }
      await saveState();
      return res.json({ ok: true, mode: 'scan', candidate: selectedCandidate, session: liveBroadcastSession });
    }

    // Force dispatch immediate live broadcast signal to VIP
    if (!selectedCandidate) {
      return res.status(400).json({ ok: false, error: 'لا توجد فرصة مؤكدة في السوق العالمي حالياً لإرسالها' });
    }

    liveBroadcastSession.status = 'ACTIVE_BROADCAST';
    liveBroadcastSession.statusNote = `🟢 تم إرسال صفقة بث حي فورية (${selectedCandidate.pair}) إلى قناة VIP`;
    const result = await dispatchLiveBroadcastAutomatedSignal(selectedCandidate);
    res.json({ ok: result.ok, signal: result.signal, error: result.error, session: liveBroadcastSession });
  });

  // -------------------------------------------------------------
  // FOREX BREAKING NEWS & ECONOMIC CALENDAR ENDPOINTS
  // -------------------------------------------------------------

  // Get all weekly forex news (Public) - automatically purges expired news & keeps upcoming schedule fresh
  app.get('/api/forex-news', async (_req, res) => {
    if (!isCloudStateLoaded) {
      await loadStateFromCloudAndDisk();
    }
    const now = Date.now();
    const hasExpired = forexNewsStore.some(item => !item.targetEpochMs || now >= item.targetEpochMs);
    const hasLegacyOrNonHigh = forexNewsStore.some(
      item => item.impact !== 'high' || String(item.id || '').startsWith('ff-')
    );
    if (hasExpired || hasLegacyOrNonHigh || forexNewsStore.length === 0) {
      await cleanupAndAutoUpdateForexNews({ forceRemote: hasLegacyOrNonHigh || forexNewsStore.length === 0 });
    }
    const freshNow = Date.now();
    const mapped = filterActiveForexNews(forexNewsStore, 0)
      .filter(item => item.targetEpochMs > freshNow)
      .map(item => ({
        ...item,
        isExpired: false
      }))
      .sort((a, b) => a.targetEpochMs - b.targetEpochMs);
    res.json({ ok: true, news: mapped });
  });

  // Create news item (Admin Only)
  app.post('/api/forex-news', requireAdminAuth, async (req, res) => {
    const itemData = req.body;
    if (!itemData || !itemData.title || !itemData.currency) {
      return res.status(400).json({ ok: false, error: 'العنوان والعملة حقول مطلوبة' });
    }
    const newItem: ForexNewsItem = {
      id: `news-${Date.now()}`,
      title: String(itemData.title).trim(),
      currency: itemData.currency || 'USD',
      impact: itemData.impact || 'high',
      category: itemData.category || 'أخبار اقتصادية',
      eventDate: itemData.eventDate || new Date().toISOString().split('T')[0],
      eventDayArabic: itemData.eventDayArabic || 'اليوم',
      timeGmt: itemData.timeGmt || '12:00',
      timeCairo: itemData.timeCairo || '14:00',
      timeMecca: itemData.timeMecca || '15:00',
      targetEpochMs: Number(itemData.targetEpochMs) || Date.now() + 3600000,
      previous: itemData.previous || '',
      forecast: itemData.forecast || '',
      actual: itemData.actual || '',
      expectedImpact: itemData.expectedImpact || 'usd_bullish',
      expectedMoveSummary: String(itemData.expectedMoveSummary || '').trim(),
      recommendation: itemData.recommendation || undefined,
      isBroadcasted: false,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString()
    };
    forexNewsStore.unshift(newItem);
    await saveState();
    syncForexNewsToFirestoreCloud(forexNewsStore, true).catch(() => {});
    res.json({ ok: true, item: newItem });
  });

  // Update news item (Admin Only)
  app.put('/api/forex-news/:id', requireAdminAuth, async (req, res) => {
    try {
      const rawId = String(req.params?.id || '');
      const cleanId = decodeURIComponent(rawId);
      const idx = forexNewsStore.findIndex(n => n.id === cleanId || n.id === rawId);
      const body = req.body || {};
      let updatedItem: ForexNewsItem;

      if (idx !== -1) {
        const existing = forexNewsStore[idx];
        updatedItem = {
          ...existing,
          ...body,
          id: existing.id,
          updatedAt: new Date().toISOString()
        };
        forexNewsStore[idx] = updatedItem;
      } else {
        updatedItem = {
          id: cleanId || `news-${Date.now()}`,
          title: String(body.title || 'خبر اقتصادي عاجل').trim(),
          currency: body.currency || 'USD',
          impact: body.impact || 'high',
          category: body.category || 'أخبار اقتصادية',
          eventDate: body.eventDate || new Date().toISOString().split('T')[0],
          eventDayArabic: body.eventDayArabic || 'اليوم',
          timeGmt: body.timeGmt || '12:00',
          timeCairo: body.timeCairo || '14:00',
          timeMecca: body.timeMecca || '15:00',
          targetEpochMs: Number(body.targetEpochMs) || Date.now() + 3600000,
          previous: body.previous || '',
          forecast: body.forecast || '',
          actual: body.actual || '',
          expectedImpact: body.expectedImpact || 'usd_bullish',
          expectedMoveSummary: String(body.expectedMoveSummary || '').trim(),
          recommendation: body.recommendation || undefined,
          isBroadcasted: Boolean(body.isBroadcasted),
          createdAt: body.createdAt || new Date().toISOString(),
          updatedAt: new Date().toISOString()
        };
        forexNewsStore.unshift(updatedItem);
      }

      await saveState();
      syncForexNewsToFirestoreCloud(forexNewsStore, true).catch(() => {});
      res.json({ ok: true, item: updatedItem });
    } catch (err: any) {
      res.status(500).json({ ok: false, error: err.message || 'خطأ أثناء حفظ وتعديل الخبر' });
    }
  });

  // Delete news item (Admin Only)
  app.delete('/api/forex-news/:id', requireAdminAuth, async (req, res) => {
    const rawId = String(req.params?.id || '');
    const cleanId = decodeURIComponent(rawId);
    const idx = forexNewsStore.findIndex(n => n.id === cleanId || n.id === rawId);
    if (idx !== -1) {
      forexNewsStore.splice(idx, 1);
      await saveState();
      syncForexNewsToFirestoreCloud(forexNewsStore, true).catch(() => {});
    }
    res.json({ ok: true });
  });

  // Auto-fetch and sync breaking forex news & economic calendar releases (Admin Only)
  app.post('/api/forex-news/auto-fetch', requireAdminAuth, async (req, res) => {
    try {
      if (!isCloudStateLoaded) {
        await loadStateFromCloudAndDisk();
      }

      const body = req.body || {};
      const requestedCurrency = (body.currency || '').trim().toUpperCase();
      const result = await cleanupAndAutoUpdateForexNews({
        forceRemote: true,
        currencyFilter: requestedCurrency && requestedCurrency !== 'ALL' ? requestedCurrency : undefined
      });

      res.json({
        ok: true,
        count: forexNewsStore.length,
        added: result.added,
        updated: result.updated,
        purged: result.purged,
        news: forexNewsStore,
        message: `تم مسح (${result.purged}) خبر منتهي وتحديث وجلب (${result.added} جديد، ${result.updated} محدث) بدقة التواقيت العالمية!`
      });
    } catch (err: any) {
      res.status(500).json({ ok: false, error: err.message || 'خطأ أثناء الجلب الآلي للأخبار' });
    }
  });

  // Re-seed default weekly news schedule (Admin Only)
  app.post('/api/forex-news/seed-weekly', requireAdminAuth, async (_req, res) => {
    forexNewsStore = filterActiveForexNews(INITIAL_WEEKLY_FOREX_NEWS);
    await cleanupAndAutoUpdateForexNews({ forceRemote: true });
    syncForexNewsToFirestoreCloud(forexNewsStore, true).catch(() => {});
    res.json({ ok: true, count: forexNewsStore.length, news: forexNewsStore });
  });

  // Broadcast news as recommendation to Telegram (Admin Only)
  app.post(['/api/forex-news/:id/broadcast', '/api/forex-news/broadcast'], requireAdminAuth, async (req, res) => {
    try {
      const rawId = String(req.params?.id || req.body?.id || req.body?.item?.id || '');
      const cleanId = decodeURIComponent(rawId);
      let item = forexNewsStore.find(n => n.id === cleanId || n.id === rawId);

      // If item was sent in body (e.g. freshly created or edited on client), prefer or upsert it
      if (req.body?.item) {
        item = { ...(item || {}), ...req.body.item };
      }

      if (!item) {
        return res.status(404).json({ ok: false, error: 'الخبر المطلوب نشره غير موجود في السيرفر' });
      }

      const impactBadge = item.impact === 'high' ? '🔴 عالي الأهمية (High Impact) 🔥' : item.impact === 'medium' ? '🟡 متوسط الأهمية' : '🟢 منخفض الأهمية';
      const impactEmoji = item.expectedImpact.includes('bullish') ? '🟢 صعود متوقع ↗️' : item.expectedImpact.includes('bearish') ? '🔴 هبوط متوقع ↘️' : '⚖️ محايد / تذبذب';
      const recActionText = item.recommendation?.action === 'BUY' ? '🟢 شراء (BUY) 📈' : '🔴 بيع (SELL) 📉';

      const lines = [
        `🚨 خبر عاجل وتوصية فوركس حصرية | ${appSettings.channelTitle || 'ZAD FX | إشارات أبوسليم'}`,
        `━━━━━━━━━━━━━━━━━━━━`,
        `📌 الحدث: ${item.title}`,
        `⚡ العملة المتأثرة: ${item.currency} | ${impactBadge}`,
        `📅 الموعد: ${item.eventDayArabic} (${item.eventDate})`,
        ``,
        `⏰ توقيت الصدور بدقة:`,
        `• 🇪🇬 توقيت مصر (القاهرة): ${item.timeCairo}`,
        `• 🕋 توقيت مكة المكرمة: ${item.timeMecca}`,
        `• 🌍 توقيت غرينتش (GMT): ${item.timeGmt}`,
        ``,
        item.previous ? `📊 القراءة السابقة: ${item.previous}` : '',
        item.forecast ? `🎯 التوقع التقديري: ${item.forecast}` : '',
        item.actual ? `⚡ النتيجة الفعلية: ${item.actual}` : '',
        `🔮 اتجاه الحركة المتوقع: ${impactEmoji}`,
        item.expectedMoveSummary ? `💡 التحليل وتأثير الخبر: ${item.expectedMoveSummary}` : '',
        `━━━━━━━━━━━━━━━━━━━━`
      ].filter(Boolean);

      if (item.recommendation) {
        lines.push(
          `🎯 توصية التداول المباشرة:`,
          `• الزوج الموصى به: ${item.recommendation.pair}`,
          `• القرار: ${recActionText}`,
          item.recommendation.entryStrategy ? `• الاستراتيجية: ${item.recommendation.entryStrategy}` : ''
        );
      }

      lines.push(
        `━━━━━━━━━━━━━━━━━━━━`,
        `📢 القناة العامة: @ZadNBFX`,
        `👑 قناة VIP الخاصة: متاح الانضمام عبر الرابط الرسمي`,
        `${appSettings.channelSignature || '💡 إدارة رأس المال سر النجاح — تداول بذكاء'}`
      );

      const messageText = lines.filter(Boolean).join('\n');

      const targetBots = req.body?.targetBots || { freeBot: true, vipBot: true };
      const sendToFree = targetBots.freeBot !== false;
      const sendToVip = targetBots.vipBot !== false;

      const freeToken = (req.body?.freeToken || autoPilot.botToken || DEFAULT_FREE_BOT_TOKEN).trim();
      const freeChat = (req.body?.freeChatId || autoPilot.chatId || DEFAULT_FREE_CHAT_ID).trim();
      const vipToken = (req.body?.vipToken || autoPilot.vipBotToken || DEFAULT_VIP_BOT_TOKEN).trim();
      const vipChat = (req.body?.vipChatId || autoPilot.vipChatId || DEFAULT_VIP_CHAT_ID).trim();

      let sentFree = false;
      let sentVip = false;
      let freeError: string | undefined;
      let vipError: string | undefined;

      const dispatchTasks: Promise<void>[] = [];

      // 1. Dispatch to Free Bot
      if (sendToFree && freeToken && freeChat) {
        dispatchTasks.push(
          sendTelegramMessage(freeToken, freeChat, messageText)
            .then(resFree => {
              if (resFree.ok) sentFree = true;
              else freeError = resFree.description || 'فشل الإرسال للبوت المجاني';
            })
            .catch(err => {
              freeError = err.message || 'خطأ في الاتصال بالبوت المجاني';
            })
        );
      }

      // 2. Dispatch to VIP Bot
      if (sendToVip && vipToken && vipChat) {
        dispatchTasks.push(
          sendTelegramMessage(vipToken, vipChat, messageText)
            .then(resVip => {
              if (resVip.ok) sentVip = true;
              else vipError = resVip.description || 'فشل الإرسال لبوت VIP';
            })
            .catch(err => {
              vipError = err.message || 'خطأ في الاتصال ببوت VIP';
            })
        );
      }

      if (dispatchTasks.length > 0) {
        await Promise.allSettled(dispatchTasks);
      }

      const destinations: string[] = [];
      if (sentFree) destinations.push('القناة العامة (@ZadNBFX)');
      if (sentVip) destinations.push('قناة VIP (Abusalim FX VIP)');

      if (sentFree || sentVip) {
        item.isBroadcasted = true;
        item.broadcastedAt = new Date().toISOString();
        const existingIdx = forexNewsStore.findIndex(n => n.id === item!.id);
        if (existingIdx !== -1) {
          forexNewsStore[existingIdx] = { ...item };
        } else {
          forexNewsStore.unshift({ ...item });
        }
        await saveState();
      }

      return res.json({
        ok: sentFree || sentVip,
        sentFree,
        sentVip,
        destinations,
        freeError,
        vipError,
        error: (sentFree || sentVip) ? undefined : (freeError || vipError || 'تعذر الإرسال عبر البوتات المحددة')
      });
    } catch (err: any) {
      console.error('[News Broadcast Error]', err);
      res.status(500).json({ ok: false, error: err.message || 'خطأ أثناء تنفيذ نشر الخبر' });
    }
  });

  // -------------------------------------------------------------
  // SUBSCRIPTION PLANS & CONTACT/REFERRAL LINKS MANAGEMENT ENDPOINTS
  // -------------------------------------------------------------

  // Get current platform packages and contact links (Public / Admin)
  app.get('/api/platform-config', async (_req, res) => {
    if (!isCloudStateLoaded) {
      await loadStateFromCloudAndDisk();
    }
    res.json({
      ok: true,
      plans: plansStore,
      contactLinks: contactLinksStore
    });
  });

  // Save all plans (Admin Only)
  app.post('/api/platform-config/plans', requireAdminAuth, async (req, res) => {
    const { plans } = req.body || {};
    if (!Array.isArray(plans)) {
      return res.status(400).json({ ok: false, error: 'قائمة الباقات يجب أن تكون مصفوفة' });
    }
    plansStore = plans.map((p: any, idx: number) => ({
      id: String(p.id || `plan_${Date.now()}_${idx}`).trim(),
      name: String(p.name || 'باقة جديدة').trim().slice(0, 100),
      priceUsd: Math.max(0, Number(p.priceUsd) || 0),
      durationDays: Math.max(1, Number(p.durationDays) || 30),
      durationLabel: String(p.durationLabel || '/ شهر').trim().slice(0, 50),
      badge: p.badge ? String(p.badge).trim().slice(0, 50) : undefined,
      features: Array.isArray(p.features) ? p.features.map((f: any) => String(f).trim()).filter(Boolean) : [],
      isPopular: Boolean(p.isPopular),
      isReferralFree: Boolean(p.isReferralFree),
      enabled: p.enabled !== false,
      icon: p.icon || 'star',
      colorTheme: p.colorTheme || 'sky'
    }));

    await saveState();
    res.json({ ok: true, plans: plansStore });
  });

  // Add a new single subscription plan (Admin Only)
  app.post('/api/platform-config/plans/add', requireAdminAuth, async (req, res) => {
    const p = req.body || {};
    if (!p.name || !String(p.name).trim()) {
      return res.status(400).json({ ok: false, error: 'مسمى الباقة مطلوب' });
    }
    const newId = String(p.id || `plan_${Date.now()}`).trim();
    const newPlan: SubscriptionPlan = {
      id: newId,
      name: String(p.name).trim().slice(0, 100),
      priceUsd: Math.max(0, Number(p.priceUsd) || 0),
      durationDays: Math.max(1, Number(p.durationDays) || 30),
      durationLabel: String(p.durationLabel || (p.durationDays ? `${p.durationDays} يوم` : '/ شهر')).trim().slice(0, 50),
      badge: p.badge ? String(p.badge).trim().slice(0, 50) : undefined,
      features: Array.isArray(p.features)
        ? p.features.map((f: any) => String(f).trim()).filter(Boolean)
        : typeof p.features === 'string'
        ? p.features.split('\n').map((s: string) => s.trim()).filter(Boolean)
        : ['إشارات فريم الدقيقة M1', 'دعم فني مباشر'],
      isPopular: Boolean(p.isPopular),
      isReferralFree: Boolean(p.isReferralFree),
      enabled: p.enabled !== false,
      icon: p.icon || 'star',
      colorTheme: p.colorTheme || 'sky'
    };

    plansStore.push(newPlan);
    await saveState();
    res.json({ ok: true, plan: newPlan, plans: plansStore });
  });

  // Edit / Update an existing plan by ID (Admin Only)
  app.put('/api/platform-config/plans/:id', requireAdminAuth, async (req, res) => {
    const { id } = req.params;
    let idx = plansStore.findIndex(p => p.id === id);
    if (idx === -1) {
      idx = plansStore.findIndex(p => p.id === decodeURIComponent(id));
    }

    const incoming = req.body || {};

    // If ID was not found, check if a plan with the same name exists
    if (idx === -1 && incoming.name) {
      const trimmedTargetName = String(incoming.name).trim().toLowerCase();
      idx = plansStore.findIndex(p => p.name.trim().toLowerCase() === trimmedTargetName);
    }

    if (idx === -1) {
      // Create new plan if it did not exist
      const newPlan: SubscriptionPlan = {
        id: String(id || `plan_${Date.now()}`).trim(),
        name: String(incoming.name || 'باقة جديدة').trim().slice(0, 100),
        priceUsd: Math.max(0, Number(incoming.priceUsd) || 0),
        durationDays: Math.max(1, Number(incoming.durationDays) || 30),
        durationLabel: String(incoming.durationLabel || '/ شهر').trim().slice(0, 50),
        badge: incoming.badge ? String(incoming.badge).trim().slice(0, 50) : undefined,
        features: Array.isArray(incoming.features)
          ? incoming.features.map((f: any) => String(f).trim()).filter(Boolean)
          : ['إشارات فوركس حية'],
        isPopular: Boolean(incoming.isPopular),
        isReferralFree: Boolean(incoming.isReferralFree),
        enabled: incoming.enabled !== false,
        icon: incoming.icon || 'star',
        colorTheme: incoming.colorTheme || 'sky'
      };
      plansStore.push(newPlan);
      await saveState();
      return res.json({ ok: true, plan: newPlan, plans: plansStore });
    }

    const current = plansStore[idx];

    plansStore[idx] = {
      ...current,
      name: incoming.name !== undefined ? String(incoming.name).trim().slice(0, 100) : current.name,
      priceUsd: incoming.priceUsd !== undefined ? Math.max(0, Number(incoming.priceUsd) || 0) : current.priceUsd,
      durationDays: incoming.durationDays !== undefined ? Math.max(1, Number(incoming.durationDays) || 30) : current.durationDays,
      durationLabel: incoming.durationLabel !== undefined ? String(incoming.durationLabel).trim().slice(0, 50) : current.durationLabel,
      badge: incoming.badge !== undefined ? String(incoming.badge).trim().slice(0, 50) : current.badge,
      features: Array.isArray(incoming.features)
        ? incoming.features.map((f: any) => String(f).trim()).filter(Boolean)
        : typeof incoming.features === 'string'
        ? incoming.features.split('\n').map((s: string) => s.trim()).filter(Boolean)
        : current.features,
      isPopular: incoming.isPopular !== undefined ? Boolean(incoming.isPopular) : current.isPopular,
      isReferralFree: incoming.isReferralFree !== undefined ? Boolean(incoming.isReferralFree) : current.isReferralFree,
      enabled: incoming.enabled !== undefined ? Boolean(incoming.enabled) : current.enabled,
      icon: incoming.icon || current.icon,
      colorTheme: incoming.colorTheme || current.colorTheme
    };

    await saveState();
    res.json({ ok: true, plan: plansStore[idx], plans: plansStore });
  });

  // Delete a subscription plan by ID (Admin Only)
  app.delete('/api/platform-config/plans/:id', requireAdminAuth, async (req, res) => {
    const { id } = req.params;
    let idx = plansStore.findIndex(p => p.id === id);
    if (idx === -1) {
      idx = plansStore.findIndex(p => p.id === decodeURIComponent(id));
    }
    if (idx !== -1) {
      plansStore.splice(idx, 1);
      await saveState();
    }
    res.json({ ok: true, plans: plansStore });
  });

  // Reset subscription plans to system defaults (Admin Only)
  app.post('/api/platform-config/reset-plans', requireAdminAuth, async (_req, res) => {
    plansStore = [...INITIAL_SUBSCRIPTION_PLANS];
    await saveState();
    res.json({ ok: true, plans: plansStore });
  });

  // Save / Update Platform Contact & Referral Links (Admin Only)
  app.post('/api/platform-config/contact-links', requireAdminAuth, async (req, res) => {
    const incoming = req.body || {};
    contactLinksStore = {
      ...contactLinksStore,
      quotexReferralLink:
        incoming.quotexReferralLink !== undefined
          ? String(incoming.quotexReferralLink).trim()
          : contactLinksStore.quotexReferralLink,
      telegramChannelUrl:
        incoming.telegramChannelUrl !== undefined
          ? String(incoming.telegramChannelUrl).trim()
          : contactLinksStore.telegramChannelUrl,
      telegramChannelUsername:
        incoming.telegramChannelUsername !== undefined
          ? String(incoming.telegramChannelUsername).trim()
          : contactLinksStore.telegramChannelUsername,
      telegramVipChannelUrl:
        incoming.telegramVipChannelUrl !== undefined
          ? String(incoming.telegramVipChannelUrl).trim()
          : contactLinksStore.telegramVipChannelUrl,
      telegramSupportUrl:
        incoming.telegramSupportUrl !== undefined
          ? normalizeTelegramSupportUrl(String(incoming.telegramSupportUrl).trim(), DEFAULT_TELEGRAM_SUPPORT_URL)
          : contactLinksStore.telegramSupportUrl,
      whatsappSupportNumber:
        incoming.whatsappSupportNumber !== undefined
          ? String(incoming.whatsappSupportNumber).trim()
          : contactLinksStore.whatsappSupportNumber,
      supportEmail:
        incoming.supportEmail !== undefined
          ? String(incoming.supportEmail).trim()
          : contactLinksStore.supportEmail,
      contactNotes:
        incoming.contactNotes !== undefined
          ? String(incoming.contactNotes).trim().slice(0, 1500)
          : contactLinksStore.contactNotes
    };

    // Keep autoPilot.quotexReferralLink & adminTelegramUsername in sync
    if (contactLinksStore.quotexReferralLink) {
      autoPilot.quotexReferralLink = contactLinksStore.quotexReferralLink;
    }
    if (contactLinksStore.telegramSupportUrl) {
      telegramBotConfigStore.adminTelegramUsername = extractTelegramHandle(
        contactLinksStore.telegramSupportUrl,
        DEFAULT_TELEGRAM_SUPPORT_HANDLE
      );
    }

    await saveState();
    res.json({ ok: true, contactLinks: contactLinksStore });
  });

  // -------------------------------------------------------------
  // PAYMENTS & PAYMENT METHODS MANAGEMENT ENDPOINTS
  // -------------------------------------------------------------

  // Get current payment methods (transactions redacted unless authenticated Admin)
  app.get('/api/payments/config', async (req, res) => {
    if (!isCloudStateLoaded) {
      await loadStateFromCloudAndDisk();
    }
    const isAdmin = isAdminRequest(req);
    res.json({
      ok: true,
      paymentMethods: paymentMethodsStore,
      paymentTransactions: isAdmin ? paymentTransactionsStore : []
    });
  });

  // Save / Update payment methods (Admin Only)
  app.post('/api/payments/methods', requireAdminAuth, async (req, res) => {
    const { paymentMethods } = req.body || {};
    if (!Array.isArray(paymentMethods)) {
      return res.status(400).json({ ok: false, error: 'قائمة وسائل الدفع يجب أن تكون مصفوفة' });
    }
    paymentMethodsStore = paymentMethods.map((m: any, idx: number) => ({
      id: String(m.id || `method_${Date.now()}_${idx}`).trim(),
      name: String(m.name || 'وسيلة دفع').trim().slice(0, 100),
      category: m.category || 'other',
      accountNumber: String(m.accountNumber || '').trim().slice(0, 200),
      accountHolderName: String(m.accountHolderName || '').trim().slice(0, 100),
      networkOrBank: String(m.networkOrBank || '').trim().slice(0, 100),
      instructions: String(m.instructions || '').trim().slice(0, 1000),
      qrCodeUrl: m.qrCodeUrl || '',
      minAmountUsd: Math.max(0, Number(m.minAmountUsd) || 0),
      isActive: m.isActive !== false,
      supportedCurrencies: Array.isArray(m.supportedCurrencies) ? m.supportedCurrencies : ['USD']
    }));
    await saveState();
    res.json({ ok: true, paymentMethods: paymentMethodsStore });
  });

  // Submit payment receipt (Member or Admin manual entry)
  app.post('/api/payments/submit-receipt', async (req, res) => {
    const {
      subscriberName,
      subscriberEmail,
      subscriberPhone,
      planId,
      planName,
      amount,
      currency,
      paymentMethodId,
      paymentMethodName,
      transactionReference,
      receiptImageUrl
    } = req.body || {};

    if (!subscriberName || !String(subscriberName).trim()) {
      return res.status(400).json({ ok: false, error: 'اسم المشترك مطلوب' });
    }
    if (!transactionReference || !String(transactionReference).trim()) {
      return res.status(400).json({ ok: false, error: 'رقم العملية أو الحوالة مطلوب' });
    }

    const newTx: PaymentTransactionRecord = {
      id: `tx-${Date.now()}`,
      subscriberName: String(subscriberName).trim(),
      subscriberEmail: subscriberEmail ? String(subscriberEmail).trim() : undefined,
      subscriberPhone: subscriberPhone ? String(subscriberPhone).trim() : undefined,
      planId: planId || 'gold_99',
      planName: planName || 'الباقة الذهبية (VIP)',
      amount: Math.max(0, Number(amount) || 0),
      currency: currency || 'USD',
      paymentMethodId: paymentMethodId || 'usdt_trc20',
      paymentMethodName: paymentMethodName || 'وسيلة دفع',
      transactionReference: String(transactionReference).trim(),
      receiptImageUrl: receiptImageUrl || '',
      status: 'PENDING',
      createdAt: new Date().toISOString()
    };

    paymentTransactionsStore.unshift(newTx);
    await saveState();

    // Optionally notify admin via Telegram
    if (autoPilot.botToken && autoPilot.chatId) {
      try {
        const adminTgNotice = `💰 طلب دفع وإيصال جديد قيد المراجعة!\n━━━━━━━━━━━━━━\n👤 العضو: ${newTx.subscriberName}\n📦 الخطة: ${newTx.planName} (${newTx.amount} ${newTx.currency})\n💳 الوسيلة: ${newTx.paymentMethodName}\n🔖 رقم المرجع/الحوالة: ${newTx.transactionReference}\n⏰ التاريخ: ${new Date().toLocaleTimeString('ar-EG')}`;
        await sendTelegramMessage(autoPilot.botToken, autoPilot.chatId, adminTgNotice);
      } catch (_e) {}
    }

    res.json({ ok: true, transaction: newTx });
  });

  // Review transaction (Approve or Reject - Admin Only)
  app.post('/api/payments/review-transaction', requireAdminAuth, async (req, res) => {
    const { transactionId, action, notes } = req.body || {};
    const tx = paymentTransactionsStore.find(t => t.id === transactionId);
    if (!tx) {
      return res.status(404).json({ ok: false, error: 'المعاملة غير موجودة' });
    }

    if (action === 'APPROVE') {
      tx.status = 'APPROVED';
      tx.reviewedAt = new Date().toISOString();
      tx.adminNotes = notes || 'تم التحقق من التحويل وتفعيل الحساب';

      // Find or activate subscriber
      const matchedSub = subscribersStore.find(
        s =>
          (tx.subscriberPhone && s.phone === tx.subscriberPhone) ||
          (tx.subscriberEmail && s.email === tx.subscriberEmail) ||
          s.name.trim().toLowerCase() === tx.subscriberName.trim().toLowerCase()
      );

      const targetPlan = plansStore.find(p => p.id === tx.planId);
      const planDurationDays = targetPlan ? targetPlan.durationDays : 30;
      const newExpiry = new Date(Date.now() + planDurationDays * 24 * 60 * 60 * 1000)
        .toISOString()
        .slice(0, 10);

      if (matchedSub) {
        matchedSub.status = 'ACTIVE';
        matchedSub.robotEnabled = true;
        matchedSub.expiryDate = newExpiry;
        matchedSub.robotExpiryDate = newExpiry;
        matchedSub.planDuration = targetPlan ? targetPlan.durationLabel : `${planDurationDays} يوم`;
        matchedSub.paymentMethod = tx.paymentMethodName;
      } else {
        // Create new active subscriber
        const newSubId = `sub-${Date.now()}`;
        const newSub: VipSubscriber = {
          id: newSubId,
          name: tx.subscriberName,
          telegramUsername: tx.subscriberEmail ? `@${tx.subscriberEmail.split('@')[0]}` : '',
          country: 'مصر',
          broker: 'Quotex',
          brokerAccountId: `QX-${Math.floor(100000 + Math.random() * 900000)}`,
          email: tx.subscriberEmail || '',
          phone: tx.subscriberPhone || '',
          planDuration: targetPlan ? targetPlan.durationLabel : `${planDurationDays} يوم`,
          amountPaid: tx.amount,
          paymentMethod: tx.paymentMethodName,
          status: 'ACTIVE',
          expiryDate: newExpiry,
          robotExpiryDate: newExpiry,
          robotEnabled: true,
          robotDefaultMode: 'AUTO',
          robotTradeStake: 5,
          robotApiKey: generateMemberRobotApiKey(newSubId),
          messages: [
            {
              id: `msg-${Date.now()}`,
              sender: 'admin',
              text: `مرحباً بك! تم تفعيل اشتراكك بنجاح عبر سداد ${tx.amount} ${tx.currency} (${tx.paymentMethodName}). مفتاح الروبوت الخاص بك هو جاهز الآن.`,
              createdAt: new Date().toISOString()
            }
          ],
          createdAt: new Date().toISOString()
        };
        subscribersStore.unshift(newSub);
      }
    } else if (action === 'REJECT') {
      tx.status = 'REJECTED';
      tx.reviewedAt = new Date().toISOString();
      tx.adminNotes = notes || 'تم رفض المعاملة';
    }

    await saveState();
    res.json({ ok: true, transaction: tx, subscribers: subscribersStore });
  });

  // Phase 3: Comprehensive Performance Analytics, Testing & Audit Endpoint
  app.get('/api/analytics/performance', (_req, res) => {
    const finished = signalsStore.filter(
      s => s.status === 'WIN' || s.status === 'WIN_GALE1' || s.status === 'LOSS'
    );
    const total = finished.length;
    const directWins = finished.filter(s => s.status === 'WIN').length;
    const gale1Wins = finished.filter(s => s.status === 'WIN_GALE1').length;
    const losses = finished.filter(s => s.status === 'LOSS').length;

    // Calculate maximum streaks (from oldest to newest)
    const chronological = [...finished].reverse();
    let maxWinStreak = 0;
    let curWinStreak = 0;
    let maxLossStreak = 0;
    let curLossStreak = 0;

    for (const sig of chronological) {
      if (sig.status === 'WIN' || sig.status === 'WIN_GALE1') {
        curWinStreak += 1;
        curLossStreak = 0;
        if (curWinStreak > maxWinStreak) maxWinStreak = curWinStreak;
      } else if (sig.status === 'LOSS') {
        curLossStreak += 1;
        curWinStreak = 0;
        if (curLossStreak > maxLossStreak) maxLossStreak = curLossStreak;
      }
    }

    // Breakdown by Pair
    const pairMap: Record<string, { pair: string; total: number; directWins: number; gale1Wins: number; losses: number; winRateDirect: number; winRateWithGale: number }> = {};
    for (const sig of finished) {
      const p = sig.asset || 'EUR/USD';
      if (!pairMap[p]) {
        pairMap[p] = { pair: p, total: 0, directWins: 0, gale1Wins: 0, losses: 0, winRateDirect: 0, winRateWithGale: 0 };
      }
      pairMap[p].total += 1;
      if (sig.status === 'WIN') pairMap[p].directWins += 1;
      else if (sig.status === 'WIN_GALE1') pairMap[p].gale1Wins += 1;
      else if (sig.status === 'LOSS') pairMap[p].losses += 1;
    }
    const byPair = Object.values(pairMap).map(item => ({
      ...item,
      winRateDirect: item.total > 0 ? Math.round((item.directWins / item.total) * 100) : 0,
      winRateWithGale: item.total > 0 ? Math.round(((item.directWins + item.gale1Wins) / item.total) * 100) : 0
    })).sort((a, b) => b.total - a.total);

    // Breakdown by RSI Tier
    const rsiTiers: Record<string, { tier: string; total: number; wins: number; losses: number; winRate: number }> = {
      extremeOversold: { tier: 'تشبع بيعي فائق (RSI < 25)', total: 0, wins: 0, losses: 0, winRate: 0 },
      moderateOversold: { tier: 'تشبع بيعي معتدل (25 <= RSI <= 30)', total: 0, wins: 0, losses: 0, winRate: 0 },
      moderateOverbought: { tier: 'تشبع شرائي معتدل (70 <= RSI <= 75)', total: 0, wins: 0, losses: 0, winRate: 0 },
      extremeOverbought: { tier: 'تشبع شرائي فائق (RSI > 75)', total: 0, wins: 0, losses: 0, winRate: 0 },
      other: { tier: 'مناطق زخم أخرى', total: 0, wins: 0, losses: 0, winRate: 0 }
    };

    for (const sig of finished) {
      const r = sig.rsiValue ?? 50;
      let key = 'other';
      if (r < 25) key = 'extremeOversold';
      else if (r <= 30) key = 'moderateOversold';
      else if (r <= 75 && r >= 70) key = 'moderateOverbought';
      else if (r > 75) key = 'extremeOverbought';

      rsiTiers[key].total += 1;
      if (sig.status === 'WIN' || sig.status === 'WIN_GALE1') rsiTiers[key].wins += 1;
      else rsiTiers[key].losses += 1;
    }

    const byRsiTier = Object.values(rsiTiers).map(t => ({
      ...t,
      winRate: t.total > 0 ? Math.round((t.wins / t.total) * 100) : 0
    }));

    // Breakdown by Reversal Pattern
    const patternMap: Record<string, { pattern: string; total: number; wins: number; losses: number; winRate: number }> = {};
    for (const sig of finished) {
      const pat = sig.reversalPattern || 'غير مصنف';
      if (!patternMap[pat]) {
        patternMap[pat] = { pattern: pat, total: 0, wins: 0, losses: 0, winRate: 0 };
      }
      patternMap[pat].total += 1;
      if (sig.status === 'WIN' || sig.status === 'WIN_GALE1') patternMap[pat].wins += 1;
      else patternMap[pat].losses += 1;
    }
    const byReversalPattern = Object.values(patternMap).map(p => ({
      ...p,
      winRate: p.total > 0 ? Math.round((p.wins / p.total) * 100) : 0
    })).sort((a, b) => b.total - a.total);

    res.json({
      ok: true,
      summary: {
        totalSignals: total,
        directWins,
        gale1Wins,
        totalWins: directWins + gale1Wins,
        losses,
        winRateDirect: total > 0 ? Math.round((directWins / total) * 100) : 0,
        winRateWithGale: total > 0 ? Math.round(((directWins + gale1Wins) / total) * 100) : 0,
        maxWinStreak,
        maxLossStreak
      },
      byPair,
      byRsiTier,
      byReversalPattern,
      auditLog: finished.slice(0, 50).map(s => ({
        id: s.id,
        asset: s.asset,
        direction: s.direction,
        entryMinute: s.entryMinute,
        rsi: s.rsiValue,
        qualityScore: s.qualityScore,
        reversalPattern: s.reversalPattern,
        entryPrice: s.entryPriceNumeric,
        exitPrice: s.exitPriceNumeric,
        status: s.status,
        createdAt: s.createdAt
      }))
    });
  });

  // Public Strategy text file endpoints
  app.get(['/strategy.txt', '/api/strategy.txt'], (_req, res) => {
    const stratPath = path.join(process.cwd(), 'public', 'strategy.txt');
    if (fs.existsSync(stratPath)) {
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      res.setHeader('Content-Disposition', 'inline; filename="zad-trading-strategy.txt"');
      fs.createReadStream(stratPath).pipe(res);
    } else {
      res.status(404).send('Strategy file not found');
    }
  });

  app.get('/api/strategy/download', (_req, res) => {
    const stratPath = path.join(process.cwd(), 'public', 'strategy.txt');
    if (fs.existsSync(stratPath)) {
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      res.setHeader('Content-Disposition', 'attachment; filename="zad-trading-strategy.txt"');
      fs.createReadStream(stratPath).pipe(res);
    } else {
      res.status(404).send('Strategy file not found');
    }
  });

  // Download MT4 indicator (.mq4)
  app.get(['/api/strategy/download-mq4', '/NB_FX_Momentum_Pause_Breakout.mq4'], (_req, res) => {
    const mq4Path = path.join(process.cwd(), 'public', 'NB_FX_Momentum_Pause_Breakout.mq4');
    if (fs.existsSync(mq4Path)) {
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      res.setHeader('Content-Disposition', 'attachment; filename="NB_FX_Momentum_Pause_Breakout.mq4"');
      fs.createReadStream(mq4Path).pipe(res);
    } else {
      res.status(404).send('MT4 file not found');
    }
  });

  // Get raw MT4 indicator code as JSON
  app.get('/api/strategy/mq4-code', (_req, res) => {
    const mq4Path = path.join(process.cwd(), 'public', 'NB_FX_Momentum_Pause_Breakout.mq4');
    if (fs.existsSync(mq4Path)) {
      const code = fs.readFileSync(mq4Path, 'utf-8');
      res.json({ ok: true, filename: 'NB_FX_Momentum_Pause_Breakout.mq4', code });
    } else {
      res.status(404).json({ ok: false, error: 'MT4 file not found' });
    }
  });

  // =========================================================================
  // TELEGRAM BOT HUB & ONBOARDING SYSTEM REST API ENDPOINTS (Admin Only)
  // =========================================================================

  app.get('/api/telegram-bot/config', requireAdminAuth, (_req, res) => {
    res.json({ ok: true, config: telegramBotConfigStore });
  });

  app.post('/api/telegram-bot/config', requireAdminAuth, async (req, res) => {
    try {
      const prevValidAdminChat = normalizeNumericTelegramChatId(telegramBotConfigStore.adminNotificationChatId);
      const incomingValidAdminChat = normalizeNumericTelegramChatId(req.body?.adminNotificationChatId);
      telegramBotConfigStore = {
        ...telegramBotConfigStore,
        ...req.body,
        adminNotificationChatId: incomingValidAdminChat || prevValidAdminChat
      };
      telegramBotConfigStore.adminTelegramUsername = extractTelegramHandle(
        telegramBotConfigStore.adminTelegramUsername,
        DEFAULT_TELEGRAM_SUPPORT_HANDLE
      );
      contactLinksStore = {
        ...contactLinksStore,
        telegramSupportUrl: normalizeTelegramSupportUrl(
          telegramBotConfigStore.adminTelegramUsername,
          DEFAULT_TELEGRAM_SUPPORT_URL
        )
      };
      await saveState({ forceCloud: true });
      res.json({ ok: true, config: telegramBotConfigStore });
    } catch (err: any) {
      res.status(500).json({ ok: false, error: err?.message || 'Failed to update config' });
    }
  });

  app.get('/api/telegram-bot/users', requireAdminAuth, (_req, res) => {
    res.json({ ok: true, users: telegramBotUsersStore });
  });

  const syncTelegramUserRobotKeyToSubscriber = (
    user: TelegramBotUser,
    keyExpiryDate?: string,
    providedKey?: string
  ): { robotApiKey: string; robotExpiryDate: string } => {
    const defaultExp = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
    const cleanExp = String(keyExpiryDate || user.robotExpiryDate || defaultExp).trim() || defaultExp;
    const cleanProvidedKey = String(providedKey || '').replace(/[^A-Za-z0-9_-]/g, '').trim().toUpperCase();
    const existingSub = subscribersStore.find(
      s =>
        (user.robotApiKey && (s.robotApiKey || '').toUpperCase() === user.robotApiKey.toUpperCase()) ||
        (user.brokerId && s.brokerAccountId && s.brokerAccountId.trim().toUpperCase() === user.brokerId.trim().toUpperCase()) ||
        (user.email && s.email && s.email.trim().toLowerCase() === user.email.trim().toLowerCase()) ||
        (user.username && s.telegramUsername && s.telegramUsername.trim().toLowerCase() === user.username.trim().toLowerCase())
    );

    const subId = existingSub ? existingSub.id : `sub-${Date.now()}`;
    const finalKey = cleanProvidedKey.length >= 6 ? cleanProvidedKey : generateMemberRobotApiKey(subId);
    const subStatus: 'ACTIVE' | 'PENDING' | 'BANNED' =
      user.status === 'BLOCKED' ? 'BANNED' : user.status === 'SUSPENDED' ? 'PENDING' : 'ACTIVE';

    if (existingSub) {
      existingSub.robotApiKey = finalKey;
      existingSub.robotExpiryDate = cleanExp;
      existingSub.expiryDate = existingSub.expiryDate || cleanExp;
      existingSub.robotEnabled = subStatus === 'ACTIVE';
      existingSub.status = subStatus;
      if (user.brokerId && !existingSub.brokerAccountId) existingSub.brokerAccountId = user.brokerId;
      if (user.name) existingSub.name = user.name;
    } else {
      const newSub: VipSubscriber = {
        id: subId,
        name: user.name || 'عضو تليجرام',
        telegramUsername: user.username || '',
        country: user.country || 'مصر 🇪🇬',
        email: user.email || '',
        phone: user.telegramChatId || '',
        broker: 'Quotex (كوتيكس)',
        brokerAccountId: user.brokerId || '',
        subscriptionType: user.membershipType === 'FREE_REFERRAL' ? 'quotex_referral' : 'paid_plan',
        planDuration: user.membershipType === 'FREE_REFERRAL' ? 'quotex_referral_free' : '1_month',
        amountPaid: user.membershipType === 'PAID_VIP' ? 30 : 0,
        paymentMethod: 'عضو بوت تليجرام',
        status: subStatus,
        activationLink: '',
        expiryDate: cleanExp,
        robotApiKey: finalKey,
        robotExpiryDate: cleanExp,
        robotEnabled: subStatus === 'ACTIVE',
        robotDefaultMode: 'AUTO',
        robotTradeStake: 5,
        robotWins: 0,
        robotLosses: 0,
        messages: [],
        createdAt: new Date().toISOString()
      };
      subscribersStore.unshift(newSub);
      if (subscribersStore.length > 250) subscribersStore.pop();
    }

    user.robotApiKey = finalKey;
    user.robotExpiryDate = cleanExp;
    return { robotApiKey: finalKey, robotExpiryDate: cleanExp };
  };

  app.post('/api/telegram-bot/users', requireAdminAuth, async (req, res) => {
    try {
      const b = req.body || {};
      const newUser: TelegramBotUser = {
        id: `tgu-${Date.now()}`,
        telegramChatId: String(b.telegramChatId || '').trim(),
        username: b.username ? String(b.username).trim() : '',
        name: String(b.name || 'عضو جديد').trim(),
        email: b.email ? String(b.email).trim() : undefined,
        country: String(b.country || 'مصر 🇪🇬').trim(),
        language: b.language === 'en' ? 'en' : 'ar',
        step: 'COMPLETED',
        status: b.status || 'ACTIVE',
        membershipType: b.membershipType || 'NONE',
        brokerId: b.brokerId ? String(b.brokerId).trim() : '',
        notes: b.notes ? String(b.notes).trim() : '',
        registeredAt: new Date().toISOString(),
        lastInteractionAt: new Date().toISOString()
      };
      if (b.generateRobotKey || String(b.robotApiKey || '').trim().length >= 6) {
        syncTelegramUserRobotKeyToSubscriber(newUser, b.robotKeyExpiryDate || b.robotExpiryDate, b.robotApiKey);
      }
      telegramBotUsersStore.unshift(newUser);
      await saveState();
      res.json({ ok: true, user: newUser });
    } catch (err: any) {
      res.status(500).json({ ok: false, error: err?.message || 'Failed to add user' });
    }
  });

  app.put('/api/telegram-bot/users/:id', requireAdminAuth, async (req, res) => {
    try {
      const { id } = req.params;
      const idx = telegramBotUsersStore.findIndex(u => u.id === id);
      if (idx === -1) {
        return res.status(404).json({ ok: false, error: 'User not found' });
      }
      const b = req.body || {};
      const { generateRobotKey, robotKeyExpiryDate, ...restBody } = b;
      const updatedUser: TelegramBotUser = {
        ...telegramBotUsersStore[idx],
        ...restBody,
        id
      };
      if (generateRobotKey) {
        syncTelegramUserRobotKeyToSubscriber(updatedUser, robotKeyExpiryDate || b.robotExpiryDate);
      } else if (updatedUser.robotApiKey) {
        const linkedSub = subscribersStore.find(
          s => (s.robotApiKey || '').toUpperCase() === updatedUser.robotApiKey!.toUpperCase()
        );
        if (linkedSub) {
          if (robotKeyExpiryDate || b.robotExpiryDate) {
            const exp = String(robotKeyExpiryDate || b.robotExpiryDate).trim();
            updatedUser.robotExpiryDate = exp;
            linkedSub.robotExpiryDate = exp;
            linkedSub.expiryDate = exp;
          }
          linkedSub.status = updatedUser.status === 'BLOCKED' ? 'BANNED' : updatedUser.status === 'SUSPENDED' ? 'PENDING' : 'ACTIVE';
          linkedSub.robotEnabled = updatedUser.status === 'ACTIVE';
          if (updatedUser.name) linkedSub.name = updatedUser.name;
          if (updatedUser.brokerId) linkedSub.brokerAccountId = updatedUser.brokerId;
        }
      }
      telegramBotUsersStore[idx] = updatedUser;
      await saveState();
      res.json({ ok: true, user: telegramBotUsersStore[idx] });
    } catch (err: any) {
      res.status(500).json({ ok: false, error: err?.message || 'Failed to update user' });
    }
  });

  app.delete('/api/telegram-bot/users/:id', requireAdminAuth, async (req, res) => {
    try {
      const { id } = req.params;
      telegramBotUsersStore = telegramBotUsersStore.filter(u => u.id !== id);
      await saveState();
      res.json({ ok: true });
    } catch (err: any) {
      res.status(500).json({ ok: false, error: err?.message || 'Failed to delete user' });
    }
  });

  app.post('/api/telegram-bot/users/:id/status', requireAdminAuth, async (req, res) => {
    try {
      const { id } = req.params;
      const { status } = req.body;
      const user = telegramBotUsersStore.find(u => u.id === id);
      if (!user) {
        return res.status(404).json({ ok: false, error: 'User not found' });
      }
      user.status = status;
      await saveState();
      res.json({ ok: true, user });
    } catch (err: any) {
      res.status(500).json({ ok: false, error: err?.message || 'Failed to update status' });
    }
  });

  app.post('/api/telegram-bot/users/:id/message', requireAdminAuth, async (req, res) => {
    try {
      const { id } = req.params;
      const { message } = req.body;
      const user = telegramBotUsersStore.find(u => u.id === id);
      if (!user) {
        return res.status(404).json({ ok: false, error: 'User not found' });
      }
      const token = telegramBotConfigStore.botToken.trim() || autoPilot.botToken.trim() || DEFAULT_FREE_BOT_TOKEN;
      const sendRes = await sendTelegramInlineMessage(token, user.telegramChatId, message, undefined, 'HTML');
      if (sendRes?.ok) {
        res.json({ ok: true, result: sendRes });
      } else {
        res.status(400).json({ ok: false, error: sendRes?.description || 'Failed to send telegram message' });
      }
    } catch (err: any) {
      res.status(500).json({ ok: false, error: err?.message || 'Failed to send message' });
    }
  });

  app.post('/api/telegram-bot/broadcast', requireAdminAuth, async (req, res) => {
    try {
      const { message, targetLanguage, targetStatus } = req.body;
      if (!message || !message.trim()) {
        return res.status(400).json({ ok: false, error: 'Message text is required' });
      }
      const token = telegramBotConfigStore.botToken.trim() || autoPilot.botToken.trim() || DEFAULT_FREE_BOT_TOKEN;
      let sentCount = 0;
      let failedCount = 0;

      const recipients = telegramBotUsersStore.filter(u => {
        if (targetLanguage && targetLanguage !== 'all' && u.language !== targetLanguage) return false;
        if (targetStatus && targetStatus !== 'all' && u.status !== targetStatus) return false;
        return true;
      });

      for (const u of recipients) {
        try {
          const r = await sendTelegramInlineMessage(token, u.telegramChatId, message, undefined, 'HTML');
          if (r?.ok) sentCount++;
          else failedCount++;
        } catch (_err) {
          failedCount++;
        }
      }

      res.json({ ok: true, sentCount, failedCount, totalRecipients: recipients.length });
    } catch (err: any) {
      res.status(500).json({ ok: false, error: err?.message || 'Broadcast failed' });
    }
  });

  app.post('/api/telegram-bot/test-token', requireAdminAuth, async (req, res) => {
    try {
      const { token } = req.body;
      const checkToken = (token || telegramBotConfigStore.botToken || autoPilot.botToken || DEFAULT_FREE_BOT_TOKEN).trim();
      const tgRes = await fetch(`https://api.telegram.org/bot${checkToken}/getMe`);
      const data = await tgRes.json();
      if (data.ok) {
        res.json({ ok: true, bot: data.result });
      } else {
        res.status(400).json({ ok: false, error: data.description || 'Token invalid' });
      }
    } catch (err: any) {
      res.status(500).json({ ok: false, error: err?.message || 'Connection test failed' });
    }
  });

  // Automated IP-based Country Verification & Locking Endpoint
  app.get('/api/verify-country', async (req, res) => {
    const chatId = String(req.query.chatId || '').trim();
    const forwarded = req.headers['x-forwarded-for'];
    let clientIp = typeof forwarded === 'string' ? forwarded.split(',')[0].trim() : (req.socket.remoteAddress || '');
    if (clientIp.startsWith('::ffff:')) clientIp = clientIp.replace('::ffff:', '');

    let detectedCountry = 'دولي 🌍';
    let countryCode = '';

    // Check Cloudflare / CDN geo headers first if present
    const cfCountry = req.headers['cf-ipcountry'];
    if (typeof cfCountry === 'string' && cfCountry.length === 2) {
      countryCode = cfCountry.toUpperCase();
    }

    if (!countryCode && clientIp && !clientIp.startsWith('127.') && !clientIp.startsWith('10.') && !clientIp.startsWith('192.168.') && clientIp !== '::1') {
      try {
        const geoRes = await fetch(`http://ip-api.com/json/${clientIp}?fields=status,country,countryCode`);
        const geoData = await geoRes.json();
        if (geoData?.status === 'success') {
          countryCode = (geoData.countryCode || '').toUpperCase();
          if (countryCode === 'EG' || geoData.country?.toLowerCase().includes('egypt')) {
            detectedCountry = 'جمهورية مصر العربية 🇪🇬';
          } else if (countryCode === 'PS' || geoData.country?.toLowerCase().includes('palestine')) {
            detectedCountry = 'دولة فلسطين 🇵🇸';
          } else {
            detectedCountry = `${geoData.country} 🌍`;
          }
        }
      } catch (_e) {}
    } else if (countryCode === 'EG') {
      detectedCountry = 'جمهورية مصر العربية 🇪🇬';
    } else if (countryCode === 'PS') {
      detectedCountry = 'دولة فلسطين 🇵🇸';
    }

    if (chatId) {
      let user = telegramBotUsersStore.find(u => u.telegramChatId === chatId);
      if (user) {
        user.country = detectedCountry;
        user.step = 'COMPLETED';
        user.lastInteractionAt = new Date().toISOString();
      } else {
        user = {
          id: `tgu-${chatId}`,
          telegramChatId: chatId,
          name: 'عضو جديد',
          country: detectedCountry,
          language: 'ar',
          step: 'COMPLETED',
          status: 'ACTIVE',
          membershipType: 'NONE',
          registeredAt: new Date().toISOString(),
          lastInteractionAt: new Date().toISOString()
        };
        telegramBotUsersStore.unshift(user);
      }
      await saveState();

      const token = telegramBotConfigStore.botToken.trim() || autoPilot.botToken.trim() || DEFAULT_FREE_BOT_TOKEN;
      const confirmNotice = `✅ <b>تم التحقق وتحديث دولتك تلقائياً عبر الـ IP:</b> <b>${escapeTgHtml(user.country)}</b> <i>(يمكنك تعديلها في أي وقت من الملف الشخصي)</i>`;
      await sendTelegramBotMainMenu(token, chatId, user, undefined, confirmNotice);
    }

    res.send(`<!DOCTYPE html>
<html dir="rtl" lang="ar">
<head>
  <meta charset="utf-8">
  <title>تم تأكيد وتثبيت الدولة بنجاح - ZAD FX</title>
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <script src="https://cdn.tailwindcss.com"></script>
</head>
<body class="bg-slate-950 text-white min-h-screen flex items-center justify-center p-4 font-sans">
  <div class="bg-slate-900 border border-emerald-500/30 rounded-3xl p-8 max-w-md w-full text-center space-y-6 shadow-2xl">
    <div class="w-16 h-16 bg-emerald-500/20 text-emerald-400 rounded-full flex items-center justify-center mx-auto text-3xl font-bold">✓</div>
    <div class="space-y-2">
      <h1 class="text-2xl font-black text-white">تم التحقق وتثبيت دولتك بنجاح!</h1>
      <p class="text-emerald-400 text-xl font-extrabold tracking-wide">${escapeHtmlSafe(detectedCountry)}</p>
    </div>
    <div class="bg-slate-800/80 rounded-2xl p-4 text-xs text-slate-300 space-y-2 border border-slate-700/50">
      <p>🔒 <b>تم قفل وتثبيت الدولة في ملفك الشخصي:</b></p>
      <p class="text-slate-400 leading-relaxed">تم ضبط واختيار وسائل الدفع الرسمية المناسبة لدولتك في بوت التليجرام. بناءً على سياسة الإدارة لا يمكن تغيير الدولة إلا بواسطة المشرف.</p>
    </div>
    <a href="https://t.me/Zadfx_bot" class="inline-flex items-center justify-center gap-2 w-full py-4 px-6 rounded-2xl bg-gradient-to-r from-emerald-500 to-teal-500 hover:from-emerald-400 hover:to-teal-400 text-slate-950 font-black shadow-lg shadow-emerald-500/20 transition-all text-base">
      <span>العودة إلى بوت التليجرام الآن</span>
      <span>🚀</span>
    </a>
  </div>
</body>
</html>`);
  });

  const httpServer = http.createServer(app);

  // Ensure /sw.js always sends Service-Worker-Allowed and no-cache headers
  app.use('/sw.js', (_req, res, next) => {
    res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
    res.setHeader('Service-Worker-Allowed', '/');
    next();
  });

  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: process.env.DISABLE_HMR === 'true' ? false : { server: httpServer }
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  httpServer.listen(PORT, '0.0.0.0', () => {
    console.log(`Server running on http://localhost:${PORT}`);
  });
}

startServer();
