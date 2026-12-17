import { initializeApp } from 'firebase/app';
import {
  browserLocalPersistence,
  getAdditionalUserInfo,
  getAuth,
  getRedirectResult,
  GoogleAuthProvider,
  onAuthStateChanged,
  setPersistence,
  signInWithPopup,
  signInWithRedirect,
  signOut,
  type User
} from 'firebase/auth';
import {
  initializeFirestore,
  collection,
  doc,
  getDoc,
  getDocFromServer,
  getDocs,
  limit,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  deleteDoc,
  where,
  setLogLevel
} from 'firebase/firestore';
import firebaseConfig from '../firebase-applet-config.json';
import {
  TEN_SECONDS_DEFAULT_MIN_VERSION,
  TEN_SECONDS_KEY_HASH_PREFIX,
  TEN_SECONDS_MASTER_GATE_KEY,
  cleanTenSecondsLicenseKey,
  mergeTenSecondsLicenseStores,
  normalizeSemverString,
  type TenSecondsLicenseStorePayload
} from './types/tenSecondsLicense';
import {
  mergePlatformVideosStores,
  sanitizePlatformVideosStore,
  type PlatformVideosStorePayload
} from './types/platformVideos';

// Silence noisy internal WebChannel connection retry warnings in restricted iframe/proxy networks
setLogLevel('silent');

const app = initializeApp(firebaseConfig);

// Use experimentalAutoDetectLongPolling so Firestore prefers fast WebChannel and cleanly falls back in restricted proxies
export const db = initializeFirestore(
  app,
  {
    experimentalAutoDetectLongPolling: true,
  },
  firebaseConfig.firestoreDatabaseId
);

export const auth = getAuth(app);
setPersistence(auth, browserLocalPersistence).catch(() => {});

export const FIRESTORE_REST_BASE = `https://firestore.googleapis.com/v1/projects/${firebaseConfig.projectId}/databases/${firebaseConfig.firestoreDatabaseId || '(default)'}/documents`;
export const FIREBASE_REST_API_KEY = firebaseConfig.apiKey;

const ADMIN_EMAILS = new Set([
  'thrayanabil@gmail.com',
  'thrayanabil2026@gmail.com',
]);

const verifiedAdminUidCache = new Map<string, { email: string; verified: boolean; tokenHasEmailClaim: boolean }>();

function resolveUserAdminIdentity(
  user: User | null,
  additionalProfile?: Record<string, any> | null,
  claims?: Record<string, any> | null
): {
  ok: boolean;
  matchedAdminEmail: string;
  primaryEmail: string;
  isEmailVerified: boolean;
  tokenHasEmailClaim: boolean;
} {
  if (!user) {
    return { ok: false, matchedAdminEmail: '', primaryEmail: '', isEmailVerified: false, tokenHasEmailClaim: false };
  }

  const cached = verifiedAdminUidCache.get(user.uid);
  const identityEmails = Array.isArray(claims?.firebase?.identities?.email)
    ? claims?.firebase?.identities?.email
    : [];
  const googleProviderEmail =
    user.providerData?.find((p) => p?.providerId === 'google.com' && p?.email)?.email || '';
  const anyProviderEmail = user.providerData?.find((p) => p?.email)?.email || '';

  const rawCandidates = [
    user.email,
    typeof claims?.email === 'string' ? claims.email : '',
    typeof identityEmails[0] === 'string' ? identityEmails[0] : '',
    typeof additionalProfile?.email === 'string' ? additionalProfile.email : '',
    googleProviderEmail,
    anyProviderEmail,
    cached?.email || ''
  ];

  const candidates = Array.from(
    new Set(
      rawCandidates
        .map((e) => String(e || '').trim().toLowerCase())
        .filter(Boolean)
    )
  );

  const hasGoogleProvider = Boolean(
    user.providerData?.some((p) => p?.providerId === 'google.com') ||
      claims?.firebase?.sign_in_provider === 'google.com'
  );
  const isEmailVerified = Boolean(
    user.emailVerified ||
      claims?.email_verified === true ||
      additionalProfile?.email_verified === true ||
      (hasGoogleProvider && Boolean(googleProviderEmail || additionalProfile?.email || claims?.email)) ||
      cached?.verified
  );

  const matchedAdminEmail = candidates.find((e) => ADMIN_EMAILS.has(e)) || '';
  const primaryEmail = candidates[0] || '';
  const tokenEmail = typeof claims?.email === 'string' ? claims.email.trim().toLowerCase() : '';
  const tokenHasEmailClaim = Boolean(
    (tokenEmail && ADMIN_EMAILS.has(tokenEmail) && claims?.email_verified === true) ||
      cached?.tokenHasEmailClaim
  );

  const ok = Boolean(matchedAdminEmail && isEmailVerified);
  if (ok) {
    verifiedAdminUidCache.set(user.uid, {
      email: matchedAdminEmail,
      verified: true,
      tokenHasEmailClaim
    });
  }

  return {
    ok,
    matchedAdminEmail,
    primaryEmail,
    isEmailVerified,
    tokenHasEmailClaim
  };
}

async function resolveUserAdminIdentityAsync(
  user: User | null,
  additionalProfile?: Record<string, any> | null,
  forceTokenRefresh = false
) {
  if (!user) {
    return { ok: false, matchedAdminEmail: '', primaryEmail: '', isEmailVerified: false, tokenHasEmailClaim: false };
  }
  if (!user.email) {
    await user.reload().catch(() => {});
  }
  const tokenResult = await user.getIdTokenResult(forceTokenRefresh).catch(() => null);
  return resolveUserAdminIdentity(
    user,
    additionalProfile,
    (tokenResult?.claims as Record<string, any>) || null
  );
}

function isVerifiedAdminUser(user: User | null): boolean {
  return resolveUserAdminIdentity(user).ok;
}

export function isFirebaseAdminSignedIn(): boolean {
  return isVerifiedAdminUser(auth.currentUser);
}

export function canWriteFirestoreAsAdmin(): boolean {
  return isFirebaseAdminSignedIn();
}

export async function getCurrentFirebaseIdToken(): Promise<string | null> {
  if (!auth.currentUser) return null;
  if (!isVerifiedAdminUser(auth.currentUser)) {
    const resolved = await resolveUserAdminIdentityAsync(auth.currentUser, null, false);
    if (!resolved.ok) return null;
  }
  try {
    return await auth.currentUser.getIdToken();
  } catch (_e) {
    return null;
  }
}

export async function getCurrentFirebaseSessionTokens(): Promise<{
  idToken: string;
  refreshToken: string;
} | null> {
  if (!auth.currentUser) return null;
  if (!isVerifiedAdminUser(auth.currentUser)) {
    const resolved = await resolveUserAdminIdentityAsync(auth.currentUser, null, false);
    if (!resolved.ok) return null;
  }
  try {
    const idToken = await auth.currentUser.getIdToken();
    const refreshToken = String(auth.currentUser.refreshToken || '').trim();
    if (!idToken) return null;
    return { idToken, refreshToken };
  } catch (_e) {
    return null;
  }
}

export interface GoogleSiteUser {
  uid: string;
  email: string;
  displayName: string;
  photoURL: string;
  emailVerified: boolean;
  isAdmin: boolean;
  tokenHasEmailClaim: boolean;
}

function buildGoogleSiteUser(
  user: User | null,
  additionalProfile?: Record<string, any> | null,
  claims?: Record<string, any> | null
): GoogleSiteUser | null {
  if (!user) return null;
  const adminRes = resolveUserAdminIdentity(user, additionalProfile, claims);
  const displayName = String(
    user.displayName ||
      additionalProfile?.name ||
      adminRes.primaryEmail?.split('@')[0] ||
      'عضو Google'
  ).trim();
  const photoURL = String(user.photoURL || additionalProfile?.picture || '').trim();
  return {
    uid: user.uid,
    email: adminRes.primaryEmail,
    displayName,
    photoURL,
    emailVerified: adminRes.isEmailVerified,
    isAdmin: adminRes.ok,
    tokenHasEmailClaim: adminRes.tokenHasEmailClaim
  };
}

export function subscribeFirebaseAdminAuth(callback: (isFbAdmin: boolean) => void): () => void {
  getRedirectResult(auth)
    .then(async (res) => {
      if (res?.user) {
        const additionalInfo = getAdditionalUserInfo(res);
        const resolved = await resolveUserAdminIdentityAsync(
          res.user,
          (additionalInfo?.profile as Record<string, any>) || null,
          true
        );
        if (resolved.ok) {
          callback(true);
        } else {
          verifiedAdminUidCache.delete(res.user.uid);
          callback(false);
        }
      }
    })
    .catch(() => {});

  return onAuthStateChanged(auth, async (user) => {
    if (!user) {
      verifiedAdminUidCache.clear();
      callback(false);
      return;
    }
    if (isVerifiedAdminUser(user)) {
      callback(true);
      return;
    }
    const resolved = await resolveUserAdminIdentityAsync(user, null, false);
    callback(resolved.ok);
  });
}

export function subscribeSiteGoogleAuth(callback: (siteUser: GoogleSiteUser | null) => void): () => void {
  getRedirectResult(auth)
    .then(async (res) => {
      if (res?.user) {
        const additionalInfo = getAdditionalUserInfo(res);
        if (!res.user.email) await res.user.reload().catch(() => {});
        const tokenRes = await res.user.getIdTokenResult(false).catch(() => null);
        callback(
          buildGoogleSiteUser(
            res.user,
            (additionalInfo?.profile as Record<string, any>) || null,
            (tokenRes?.claims as Record<string, any>) || null
          )
        );
      }
    })
    .catch(() => {});

  return onAuthStateChanged(auth, async (user) => {
    if (!user) {
      callback(null);
      return;
    }
    if (!user.email) {
      await user.reload().catch(() => {});
    }
    const tokenRes = await user.getIdTokenResult(false).catch(() => null);
    callback(
      buildGoogleSiteUser(
        user,
        null,
        (tokenRes?.claims as Record<string, any>) || null
      )
    );
  });
}

function formatGoogleAuthError(err: any): { error: string; code: string } {
  const code = String(err?.code || '');
  const host = typeof window !== 'undefined' ? window.location.hostname : '';
  const inIframe = typeof window !== 'undefined' && window.self !== window.top;

  if (code === 'auth/unauthorized-domain') {
    return {
      code,
      error: `النطاق (${host}) غير مضاف في قائمة النطاقات المصرح بها في Firebase Auth — قم بالربط من الدومين الرسمي fx.zadtoo.com بعد النشر.`
    };
  }
  if (code === 'auth/popup-blocked') {
    return {
      code,
      error: inIframe
        ? 'المتصفح داخل إطار المعاينة منع نافذة Google المنبثقة — افتح الصفحة مباشرة في متصفح Chrome خارج الإطار ثم اضغط الزر.'
        : 'قام المتصفح بحظر نافذة Google المنبثقة — يرجى السماح بالنوافذ المنبثقة أو إعادة المحاولة.'
    };
  }
  if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') {
    return {
      code,
      error: inIframe
        ? 'أغلق متصفح الهاتف/إطار المعاينة جلسة Google قبل إكمال الربط داخل الإطار — افتح الصفحة في نافذة Chrome مستقلة خارج إطار المعاينة لإتمام الربط فوراً.'
        : 'تم إغلاق نافذة تسجيل الدخول قبل إتمام الربط — يرجى المحاولة مرة أخرى واختيار حساب المشرف.'
    };
  }
  if (code === 'auth/network-request-failed') {
    return { code, error: 'تعذر الاتصال بخوادم Google — تحقق من اتصال الإنترنت وأعد المحاولة.' };
  }
  return {
    code,
    error: `${err?.message || 'تعذر تسجيل الدخول عبر Google.'}${code ? ` (${code})` : ''}`
  };
}

export async function signInAdminWithGoogle(): Promise<{
  ok: boolean;
  error?: string;
  code?: string;
  email?: string;
  tokenHasEmailClaim?: boolean;
}> {
  const provider = new GoogleAuthProvider();
  provider.addScope('email');
  provider.addScope('profile');
  provider.setCustomParameters({ prompt: 'select_account' });
  try {
    await setPersistence(auth, browserLocalPersistence).catch(() => {});
    const cred = await signInWithPopup(auth, provider);
    const additionalInfo = getAdditionalUserInfo(cred);
    const resolved = await resolveUserAdminIdentityAsync(
      cred.user,
      (additionalInfo?.profile as Record<string, any>) || null,
      true
    );

    if (!resolved.ok) {
      const pickedEmail = resolved.primaryEmail;
      if (cred.user?.uid) {
        verifiedAdminUidCache.delete(cred.user.uid);
      }
      await signOut(auth).catch(() => {});
      return {
        ok: false,
        code: 'auth/unauthorized-email',
        error: pickedEmail
          ? (!resolved.isEmailVerified && ADMIN_EMAILS.has(pickedEmail)
              ? `الحساب (${pickedEmail}) غير موثّق بالبريد داخل Firebase Auth — تأكد من توثيق الحساب أو فعّل خيار حساب واحد لكل بريد.`
              : `تم اختيار حساب (${pickedEmail}) وهو غير مصرح له بصلاحيات المشرف — يرجى اختيار بريد المشرف المعتمد (thrayanabil@gmail.com أو thrayanabil2026@gmail.com).`)
          : 'لم يرسل مزود Google البريد الإلكتروني لهذا الحساب — تأكد من تفعيل صلاحية البريد أو جرّب اختيار حساب المشرف المعتمد.'
      };
    }

    return {
      ok: true,
      email: resolved.matchedAdminEmail,
      tokenHasEmailClaim: resolved.tokenHasEmailClaim
    };
  } catch (err: any) {
    const code = String(err?.code || '');
    const inIframe = typeof window !== 'undefined' && window.self !== window.top;
    const host = typeof window !== 'undefined' ? window.location.hostname : '';
    const isPublishedHosting = /(?:zadtoo\.com|\.web\.app|\.firebaseapp\.com)$/i.test(host);

    // On standalone Firebase Hosting (e.g. fx.zadtoo.com on mobile Chrome), redirect fallback works reliably if popup fails
    if (
      !inIframe &&
      isPublishedHosting &&
      (code === 'auth/popup-blocked' || code === 'auth/operation-not-supported-in-this-environment')
    ) {
      try {
        await signInWithRedirect(auth, provider);
        return { ok: false, code: 'auth/redirecting', error: 'جاري التحويل لإتمام تسجيل الدخول عبر Google...' };
      } catch (redirErr: any) {
        const formattedRedir = formatGoogleAuthError(redirErr);
        return { ok: false, ...formattedRedir };
      }
    }

    const formatted = formatGoogleAuthError(err);
    return { ok: false, ...formatted };
  }
}

export async function signInWithGoogleSiteAccount(): Promise<{
  ok: boolean;
  user?: GoogleSiteUser;
  idToken?: string;
  error?: string;
  code?: string;
}> {
  const provider = new GoogleAuthProvider();
  provider.addScope('email');
  provider.addScope('profile');
  provider.setCustomParameters({ prompt: 'select_account' });
  try {
    await setPersistence(auth, browserLocalPersistence).catch(() => {});
    const cred = await signInWithPopup(auth, provider);
    const additionalInfo = getAdditionalUserInfo(cred);
    if (!cred.user.email) {
      await cred.user.reload().catch(() => {});
    }
    const tokenRes = await cred.user.getIdTokenResult(true).catch(() => null);
    const idToken = tokenRes?.token || (await cred.user.getIdToken().catch(() => ''));
    const siteUser = buildGoogleSiteUser(
      cred.user,
      (additionalInfo?.profile as Record<string, any>) || null,
      (tokenRes?.claims as Record<string, any>) || null
    );
    if (!siteUser || !siteUser.email) {
      return {
        ok: false,
        code: 'auth/missing-email',
        error: 'لم يرسل حساب Google البريد الإلكتروني — تأكد من صلاحيات الحساب وأعد المحاولة.'
      };
    }
    return {
      ok: true,
      user: siteUser,
      idToken
    };
  } catch (err: any) {
    const code = String(err?.code || '');
    const inIframe = typeof window !== 'undefined' && window.self !== window.top;
    const host = typeof window !== 'undefined' ? window.location.hostname : '';
    const isPublishedHosting = /(?:zadtoo\.com|\.web\.app|\.firebaseapp\.com)$/i.test(host);

    if (
      !inIframe &&
      isPublishedHosting &&
      (code === 'auth/popup-blocked' || code === 'auth/operation-not-supported-in-this-environment')
    ) {
      try {
        await signInWithRedirect(auth, provider);
        return { ok: false, code: 'auth/redirecting', error: 'جاري التحويل لإتمام تسجيل الدخول عبر Google...' };
      } catch (redirErr: any) {
        const formattedRedir = formatGoogleAuthError(redirErr);
        return { ok: false, ...formattedRedir };
      }
    }

    const formatted = formatGoogleAuthError(err);
    return { ok: false, ...formatted };
  }
}

export async function signOutGoogleSiteAccount(): Promise<void> {
  verifiedAdminUidCache.clear();
  await signOut(auth).catch(() => {});
}

export async function signOutFirebaseAdmin(): Promise<void> {
  verifiedAdminUidCache.clear();
  await signOut(auth).catch(() => {});
}

async function testConnection() {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      // Retry once after brief startup settle in case browser iframe channel was still initializing
      await new Promise((r) => setTimeout(r, 1500));
      try {
        await getDocFromServer(doc(db, 'test', 'connection'));
        return;
      } catch (_retryErr) {
        // Confirm via Firestore REST API whether database/config is actually unreachable
        try {
          const restRes = await fetch(
            `${FIRESTORE_REST_BASE}/test/connection?key=${encodeURIComponent(firebaseConfig.apiKey)}`
          );
          if (restRes.ok || restRes.status === 404 || restRes.status === 403) {
            return;
          }
        } catch (_restErr) {}
      }
      console.error('Please check your Firebase configuration.');
    }
  }
}
testConnection();

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

let clientFirestoreWriteBackoffUntilMs = 0;

function isFirestoreQuotaError(error: unknown): boolean {
  const msg = error instanceof Error ? error.message : String(error || '');
  const code = String((error as any)?.code || '');
  return (
    code === 'resource-exhausted' ||
    msg.includes('resource-exhausted') ||
    msg.includes('RESOURCE_EXHAUSTED') ||
    msg.includes('Quota') ||
    msg.includes('429')
  );
}

export function handleFirestoreError(error: unknown, operationType: OperationType, path: string | null) {
  if (isFirestoreQuotaError(error)) {
    clientFirestoreWriteBackoffUntilMs = Date.now() + 15 * 60_000;
    return;
  }
  const msg = error instanceof Error ? error.message : String(error);
  if (msg.includes('Missing or insufficient permissions') || msg.includes('permission-denied')) {
    const errInfo: FirestoreErrorInfo = {
      error: msg,
      authInfo: {
        userId: auth.currentUser?.uid,
        email: auth.currentUser?.email,
        emailVerified: auth.currentUser?.emailVerified,
        isAnonymous: auth.currentUser?.isAnonymous,
        tenantId: auth.currentUser?.tenantId,
        providerInfo:
          auth.currentUser?.providerData?.map((provider) => ({
            providerId: provider.providerId,
            email: provider.email,
          })) || [],
      },
      operationType,
      path,
    };
    console.error('Firestore Error: ', JSON.stringify(errInfo));
    throw new Error(JSON.stringify(errInfo));
  }
}

export const SYSTEM_STATE_DOC_PATH = 'system_state';
export const SYSTEM_STATE_DOC_ID = 'zad_main_state_v1';
export const PLATFORM_PLANS_DOC_ID = 'platform_plans';
export const PLATFORM_LINKS_DOC_ID = 'platform_contact_links';
export const PLATFORM_FOREX_NEWS_DOC_ID = 'platform_forex_news';
export const PLATFORM_VIDEOS_DOC_ID = 'platform_videos_v1';
export const PLATFORM_SUBSCRIBERS_DOC_ID = 'platform_subscribers';
export const TELEGRAM_BOT_STATE_DOC_ID = 'telegram_bot_state';
export const TEN_SECONDS_LICENSES_DOC_ID = 'ten_seconds_licenses_v1';

let inMemoryCachedPlans: any[] | null = null;
let inMemoryCachedLinks: any | null = null;
let inMemoryCachedForexNews: any[] | null = null;
let inMemoryCachedVideos: PlatformVideosStorePayload | null = null;
let inMemoryCachedSubscribers: any[] | null = null;
let lastSyncedAdminMirrorSig = '';
let lastSyncedPlansSig = '';
let lastSyncedLinksSig = '';
let lastSyncedForexNewsSig = '';
let lastSyncedVideosSig = '';
let lastSyncedSubscribersSig = '';
let lastSyncedRobotFeedSig = '';
let lastSyncedTenSecLicensesSig = '';

async function readMainStateDoc(): Promise<Record<string, any> | null> {
  if (!isFirebaseAdminSignedIn()) return null;
  const fullPath = `${SYSTEM_STATE_DOC_PATH}/${SYSTEM_STATE_DOC_ID}`;
  try {
    const snap = await getDoc(doc(db, SYSTEM_STATE_DOC_PATH, SYSTEM_STATE_DOC_ID));
    if (snap.exists()) {
      const data = snap.data();
      if (data && typeof data.payload === 'string') {
        return JSON.parse(data.payload);
      }
    }
    return {};
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, fullPath);
    return null;
  }
}

async function writeMainStateDoc(mainState: Record<string, any>): Promise<boolean> {
  if (!isFirebaseAdminSignedIn() || Date.now() < clientFirestoreWriteBackoffUntilMs) return false;
  const fullPath = `${SYSTEM_STATE_DOC_PATH}/${SYSTEM_STATE_DOC_ID}`;
  try {
    const nowIso = new Date().toISOString();
    mainState.stateUpdatedAt = nowIso;
    if (mainState.autopilot) {
      mainState.autopilot = {
        ...mainState.autopilot,
        botToken: '',
        vipBotToken: ''
      };
    }
    mainState.quickNotes = [];
    const serialized = JSON.stringify(mainState);
    if (serialized.length > 495000) return false;
    await setDoc(doc(db, SYSTEM_STATE_DOC_PATH, SYSTEM_STATE_DOC_ID), {
      updatedAt: nowIso,
      payload: serialized
    });
    return true;
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, fullPath);
    return false;
  }
}

export async function saveCloudPlans(plans: any[], skipMainMirror = false): Promise<boolean> {
  if (!Array.isArray(plans)) return false;
  inMemoryCachedPlans = plans;
  if (!isFirebaseAdminSignedIn() || Date.now() < clientFirestoreWriteBackoffUntilMs) return false;

  const fullPath = `${SYSTEM_STATE_DOC_PATH}/${PLATFORM_PLANS_DOC_ID}`;
  try {
    const nowIso = new Date().toISOString();
    const serialized = JSON.stringify(plans);
    if (serialized.length > 495000) return false;
    if (serialized === lastSyncedPlansSig) return true;

    await setDoc(doc(db, SYSTEM_STATE_DOC_PATH, PLATFORM_PLANS_DOC_ID), {
      updatedAt: nowIso,
      payload: serialized,
    });
    lastSyncedPlansSig = serialized;

    if (!skipMainMirror) {
      try {
        const mainState = await readMainStateDoc();
        if (mainState) {
          mainState.plans = plans;
          await writeMainStateDoc(mainState);
        }
      } catch (_ignore) {}
    }
    return true;
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, fullPath);
    return false;
  }
}

export async function loadCloudPlans<T = any[]>(): Promise<T | null> {
  const fullPath = `${SYSTEM_STATE_DOC_PATH}/${PLATFORM_PLANS_DOC_ID}`;
  try {
    const snap = await getDoc(doc(db, SYSTEM_STATE_DOC_PATH, PLATFORM_PLANS_DOC_ID));
    if (snap.exists()) {
      const data = snap.data();
      if (data && typeof data.payload === 'string') {
        const parsed = JSON.parse(data.payload);
        if (Array.isArray(parsed) && parsed.length > 0) {
          inMemoryCachedPlans = parsed;
          return parsed as T;
        }
      }
    }
    if (isFirebaseAdminSignedIn()) {
      const parsedMain = await readMainStateDoc();
      if (parsedMain && Array.isArray(parsedMain.plans) && parsedMain.plans.length > 0) {
        inMemoryCachedPlans = parsedMain.plans;
        return parsedMain.plans as T;
      }
    }
    return inMemoryCachedPlans as T | null;
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, fullPath);
    return inMemoryCachedPlans as T | null;
  }
}

export async function saveCloudContactLinks(links: any): Promise<boolean> {
  if (!links || typeof links !== 'object') return false;
  inMemoryCachedLinks = links;
  if (!isFirebaseAdminSignedIn() || Date.now() < clientFirestoreWriteBackoffUntilMs) return false;

  const fullPath = `${SYSTEM_STATE_DOC_PATH}/${PLATFORM_LINKS_DOC_ID}`;
  try {
    const nowIso = new Date().toISOString();
    const serialized = JSON.stringify(links);
    if (serialized.length > 495000) return false;
    if (serialized === lastSyncedLinksSig) return true;
    await setDoc(doc(db, SYSTEM_STATE_DOC_PATH, PLATFORM_LINKS_DOC_ID), {
      updatedAt: nowIso,
      payload: serialized,
    });
    lastSyncedLinksSig = serialized;
    return true;
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, fullPath);
    return false;
  }
}

export async function loadCloudContactLinks<T = any>(): Promise<T | null> {
  const fullPath = `${SYSTEM_STATE_DOC_PATH}/${PLATFORM_LINKS_DOC_ID}`;
  try {
    const snap = await getDoc(doc(db, SYSTEM_STATE_DOC_PATH, PLATFORM_LINKS_DOC_ID));
    if (snap.exists()) {
      const data = snap.data();
      if (data && typeof data.payload === 'string') {
        const parsed = JSON.parse(data.payload);
        if (parsed && typeof parsed === 'object') {
          inMemoryCachedLinks = parsed;
          return parsed as T;
        }
      }
    }
    return inMemoryCachedLinks as T | null;
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, fullPath);
    return inMemoryCachedLinks as T | null;
  }
}

export async function saveCloudForexNews(newsList: any[], skipMainMirror = false): Promise<boolean> {
  if (!Array.isArray(newsList)) return false;
  inMemoryCachedForexNews = newsList;
  if (!isFirebaseAdminSignedIn() || Date.now() < clientFirestoreWriteBackoffUntilMs) return false;

  const fullPath = `${SYSTEM_STATE_DOC_PATH}/${PLATFORM_FOREX_NEWS_DOC_ID}`;
  try {
    const nowIso = new Date().toISOString();
    const serialized = JSON.stringify(newsList.slice(0, 120));
    if (serialized.length > 495000) return false;
    if (serialized !== lastSyncedForexNewsSig) {
      await setDoc(doc(db, SYSTEM_STATE_DOC_PATH, PLATFORM_FOREX_NEWS_DOC_ID), {
        updatedAt: nowIso,
        payload: serialized,
      });
      lastSyncedForexNewsSig = serialized;
    }

    if (!skipMainMirror) {
      try {
        const mainState = await readMainStateDoc();
        if (mainState) {
          mainState.forexNews = newsList.slice(0, 120);
          await writeMainStateDoc(mainState);
        }
      } catch (_ignore) {}
    }
    return true;
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, fullPath);
    return false;
  }
}

export async function loadCloudForexNews<T = any[]>(): Promise<T | null> {
  const fullPath = `${SYSTEM_STATE_DOC_PATH}/${PLATFORM_FOREX_NEWS_DOC_ID}`;
  try {
    const publicDoc = await fetchFirestoreDocRestOrSdk(SYSTEM_STATE_DOC_PATH, PLATFORM_FOREX_NEWS_DOC_ID);
    if (publicDoc && typeof publicDoc.payload === 'string') {
      const parsed = JSON.parse(publicDoc.payload);
      if (Array.isArray(parsed) && parsed.length > 0) {
        inMemoryCachedForexNews = parsed;
        return parsed as T;
      }
    }
    if (isFirebaseAdminSignedIn()) {
      const parsedMain = await readMainStateDoc();
      if (parsedMain && Array.isArray(parsedMain.forexNews) && parsedMain.forexNews.length > 0) {
        inMemoryCachedForexNews = parsedMain.forexNews;
        return parsedMain.forexNews as T;
      }
    }
    return inMemoryCachedForexNews as T | null;
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, fullPath);
    return inMemoryCachedForexNews as T | null;
  }
}

export async function saveCloudPlatformVideos(
  store: PlatformVideosStorePayload
): Promise<boolean> {
  const sanitized = sanitizePlatformVideosStore(store);
  inMemoryCachedVideos = sanitized;
  if (!isFirebaseAdminSignedIn() || Date.now() < clientFirestoreWriteBackoffUntilMs) return false;

  const fullPath = `${SYSTEM_STATE_DOC_PATH}/${PLATFORM_VIDEOS_DOC_ID}`;
  try {
    let existingCloud: PlatformVideosStorePayload | null = null;
    try {
      const snap = await getDocFromServer(doc(db, SYSTEM_STATE_DOC_PATH, PLATFORM_VIDEOS_DOC_ID)).catch(() =>
        getDoc(doc(db, SYSTEM_STATE_DOC_PATH, PLATFORM_VIDEOS_DOC_ID))
      );
      if (snap && snap.exists() && typeof snap.data()?.payload === 'string') {
        existingCloud = sanitizePlatformVideosStore(JSON.parse(snap.data().payload));
      }
    } catch (_e) {}

    const merged = existingCloud
      ? mergePlatformVideosStores(sanitized, existingCloud)
      : sanitized;
    inMemoryCachedVideos = merged;

    const nowIso = new Date().toISOString();
    const serialized = JSON.stringify(merged);
    if (serialized.length > 495000) return false;
    if (serialized !== lastSyncedVideosSig) {
      await setDoc(doc(db, SYSTEM_STATE_DOC_PATH, PLATFORM_VIDEOS_DOC_ID), {
        updatedAt: nowIso,
        payload: serialized,
      });
      lastSyncedVideosSig = serialized;
    }
    return true;
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, fullPath);
    return false;
  }
}

export async function loadCloudPlatformVideos(): Promise<PlatformVideosStorePayload | null> {
  const fullPath = `${SYSTEM_STATE_DOC_PATH}/${PLATFORM_VIDEOS_DOC_ID}`;
  try {
    let publicStore: PlatformVideosStorePayload | null = null;
    const publicDoc = await fetchFirestoreDocRestOrSdk(SYSTEM_STATE_DOC_PATH, PLATFORM_VIDEOS_DOC_ID);
    if (publicDoc && typeof publicDoc.payload === 'string') {
      const parsed = JSON.parse(publicDoc.payload);
      if (parsed && typeof parsed === 'object') {
        publicStore = sanitizePlatformVideosStore(parsed);
      }
    }
    let mainStore: PlatformVideosStorePayload | null = null;
    if (isFirebaseAdminSignedIn()) {
      const parsedMain = await readMainStateDoc();
      if (parsedMain && parsedMain.platformVideosStore && typeof parsedMain.platformVideosStore === 'object') {
        mainStore = sanitizePlatformVideosStore(parsedMain.platformVideosStore);
      }
    }
    const resolved =
      publicStore && mainStore
        ? mergePlatformVideosStores(publicStore, mainStore)
        : publicStore || mainStore;
    if (resolved) {
      inMemoryCachedVideos = resolved;
      return resolved;
    }
    return inMemoryCachedVideos;
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, fullPath);
    return inMemoryCachedVideos;
  }
}

export async function loadCloudRobotSettings<T = any>(): Promise<T | null> {
  if (!isFirebaseAdminSignedIn()) return null;
  const mainState = await readMainStateDoc();
  if (mainState && mainState.robotSettings) {
    return {
      ...mainState.robotSettings,
      strategyEngineMode: 'VIP_WITH_MPB',
      noMartingaleStrict: true
    } as T;
  }
  return null;
}

export async function saveCloudRobotSettings(robotSettings: any): Promise<boolean> {
  if (!isFirebaseAdminSignedIn() || !robotSettings) return false;
  const mainState = (await readMainStateDoc()) || {};
  mainState.robotSettings = {
    ...robotSettings,
    strategyEngineMode: 'VIP_WITH_MPB',
    noMartingaleStrict: true
  };
  return await writeMainStateDoc(mainState);
}

export async function loadCloudPaymentMethods<T = any[]>(): Promise<T | null> {
  if (!isFirebaseAdminSignedIn()) return null;
  const mainState = await readMainStateDoc();
  if (mainState && Array.isArray(mainState.paymentMethods)) {
    return mainState.paymentMethods as T;
  }
  return null;
}

export async function saveCloudPaymentMethods(methods: any[]): Promise<boolean> {
  if (!isFirebaseAdminSignedIn() || !Array.isArray(methods)) return false;
  const mainState = (await readMainStateDoc()) || {};
  mainState.paymentMethods = methods;
  return await writeMainStateDoc(mainState);
}

function normalizeCloudSubscriber(s: any) {
  const safeMessages = Array.isArray(s?.messages)
    ? s.messages.slice(-20).map((m: any) => ({
        id: String(m?.id || ''),
        sender: m?.sender === 'admin' ? 'admin' : 'member',
        text: String(m?.text || '').slice(0, 1200),
        createdAt: String(m?.createdAt || ''),
        ...(m?.isActivationLink ? { isActivationLink: true } : {})
      }))
    : [];
  return {
    id: String(s?.id || ''),
    name: String(s?.name || ''),
    telegramUsername: String(s?.telegramUsername || ''),
    country: String(s?.country || 'مصر 🇪🇬'),
    email: String(s?.email || ''),
    phone: String(s?.phone || ''),
    broker: String(s?.broker || 'بدون منصة محددة'),
    brokerAccountId: String(s?.brokerAccountId || ''),
    subscriptionType: s?.subscriptionType === 'quotex_referral' ? 'quotex_referral' : 'paid_plan',
    quotexDepositConfirmed: Boolean(s?.quotexDepositConfirmed),
    planDuration: String(s?.planDuration || '1_month'),
    amountPaid: typeof s?.amountPaid === 'number' ? s.amountPaid : 0,
    paymentMethod: String(s?.paymentMethod || ''),
    activationLink: String(s?.activationLink || ''),
    robotApiKey: String(s?.robotApiKey || '').trim().toUpperCase(),
    status: s?.status || 'ACTIVE',
    robotExpiryDate: String(s?.robotExpiryDate || s?.expiryDate || ''),
    expiryDate: String(s?.expiryDate || s?.robotExpiryDate || ''),
    robotEnabled: s?.robotEnabled !== false,
    robotDefaultMode: s?.robotDefaultMode || s?.defaultMode || 'AUTO',
    robotTradeStake: Number(s?.robotTradeStake || s?.tradeStakeUsd) || 5,
    robotWins: Number(s?.robotWins) || 0,
    robotLosses: Number(s?.robotLosses) || 0,
    messages: safeMessages,
    createdAt: s?.createdAt || new Date().toISOString()
  };
}

function mergeSubscriberListsById(primary: any[], secondary: any[]): any[] {
  const seen = new Set<string>();
  const out: any[] = [];
  for (const item of [...primary, ...secondary]) {
    if (!item || !item.id || seen.has(item.id)) continue;
    seen.add(item.id);
    out.push(item);
  }
  return out;
}

export const ROBOT_LICENSES_COLLECTION = 'robot_licenses';
const syncedLicenseSignatures = new Map<string, string>();

function cleanLicenseKey(raw: string): string {
  return String(raw || '')
    .replace(/[\s\u200B-\u200F\u202A-\u202E\uFEFF]+/g, '')
    .trim()
    .toUpperCase();
}

export async function sha256Hex(raw: string): Promise<string> {
  const normalized = cleanLicenseKey(raw);
  if (!normalized || typeof crypto === 'undefined' || !crypto.subtle) return '';
  const data = new TextEncoder().encode(normalized);
  const digest = await crypto.subtle.digest('SHA-256', data);
  return Array.from(new Uint8Array(digest))
    .map(b => b.toString(16).padStart(2, '0'))
    .join('');
}

async function syncSubscriberLicenseDocs(sub: any): Promise<void> {
  if (!isFirebaseAdminSignedIn() || !sub) return;
  const candidateKeys = Array.from(
    new Set(
      [cleanLicenseKey(sub.robotApiKey || ''), cleanLicenseKey(sub.brokerAccountId || '')].filter(
        k => k.length >= 3
      )
    )
  );
  if (candidateKeys.length === 0) return;

  const statusVal: 'ACTIVE' | 'PENDING' | 'BANNED' =
    sub.status === 'PENDING' || sub.status === 'BANNED' ? sub.status : 'ACTIVE';
  const rawExp = String(sub.robotExpiryDate || sub.expiryDate || '').trim();
  const expiryDate = /^\d{4}-\d{2}-\d{2}$/.test(rawExp) ? rawExp : '';
  const active = statusVal === 'ACTIVE' && sub.robotEnabled !== false;
  const defaultMode: 'AUTO' | 'MANUAL' =
    sub.robotDefaultMode === 'MANUAL' || sub.defaultMode === 'MANUAL' ? 'MANUAL' : 'AUTO';
  const tradeStake = Math.min(10000, Math.max(1, Number(sub.robotTradeStake || sub.tradeStakeUsd) || 5));
  const memberLabel = String(sub.name || 'عضو ZAD FX').trim().slice(0, 120) || 'عضو ZAD FX';
  const signature = `${active}|${statusVal}|${expiryDate}|${defaultMode}|${tradeStake}|${memberLabel}`;

  for (const keyVal of candidateKeys) {
    const hash = await sha256Hex(keyVal);
    if (!hash) continue;
    if (syncedLicenseSignatures.get(hash) === signature) continue;
    try {
      await setDoc(doc(db, ROBOT_LICENSES_COLLECTION, hash), {
        active,
        status: statusVal,
        expiryDate,
        defaultMode,
        tradeStake,
        memberLabel,
        updatedAt: new Date().toISOString()
      });
      syncedLicenseSignatures.set(hash, signature);
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, `${ROBOT_LICENSES_COLLECTION}/${hash}`);
    }
  }
}

export async function syncSubscribersToRobotLicenses(subscribers: any[]): Promise<void> {
  if (!isFirebaseAdminSignedIn() || !Array.isArray(subscribers)) return;
  for (const sub of subscribers) {
    await syncSubscriberLicenseDocs(sub).catch(() => {});
  }
}

export async function deleteRobotLicenseFromFirestore(robotApiKey?: string, brokerAccountId?: string): Promise<void> {
  if (!isFirebaseAdminSignedIn()) return;
  const keys = Array.from(
    new Set(
      [cleanLicenseKey(robotApiKey || ''), cleanLicenseKey(brokerAccountId || '')].filter(
        k => k.length >= 3
      )
    )
  );
  for (const k of keys) {
    const hash = await sha256Hex(k);
    if (!hash) continue;
    syncedLicenseSignatures.delete(hash);
    try {
      await deleteDoc(doc(db, ROBOT_LICENSES_COLLECTION, hash));
    } catch (_e) {}
  }
}

export async function saveCloudSubscribers(subscribers: any[], skipMainMirror = false): Promise<boolean> {
  if (!Array.isArray(subscribers)) return false;
  const normalized = mergeSubscriberListsById(subscribers.map(normalizeCloudSubscriber), []).slice(0, 250);
  inMemoryCachedSubscribers = normalized;
  if (!isFirebaseAdminSignedIn() || Date.now() < clientFirestoreWriteBackoffUntilMs) return false;

  const fullPath = `${SYSTEM_STATE_DOC_PATH}/${PLATFORM_SUBSCRIBERS_DOC_ID}`;
  try {
    const nowIso = new Date().toISOString();
    let listToSerialize = normalized;
    let serialized = JSON.stringify(listToSerialize);
    if (serialized.length > 480000) {
      listToSerialize = normalized.map(s => ({ ...s, messages: [] }));
      serialized = JSON.stringify(listToSerialize);
    }
    if (serialized.length > 480000) {
      listToSerialize = listToSerialize.slice(0, 150);
      serialized = JSON.stringify(listToSerialize);
    }
    if (serialized.length > 495000) return false;
    if (serialized === lastSyncedSubscribersSig) {
      return true;
    }

    await setDoc(doc(db, SYSTEM_STATE_DOC_PATH, PLATFORM_SUBSCRIBERS_DOC_ID), {
      updatedAt: nowIso,
      payload: serialized
    });
    lastSyncedSubscribersSig = serialized;

    if (!skipMainMirror) {
      try {
        const mainState = await readMainStateDoc();
        if (mainState) {
          mainState.subscribers = listToSerialize.slice(0, 100);
          await writeMainStateDoc(mainState);
        }
      } catch (_ignore) {}
    }

    syncSubscribersToRobotLicenses(normalized).catch(() => {});
    return true;
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, fullPath);
    return false;
  }
}

export async function loadSubscribersFromFirestore<T = any[]>(): Promise<T | null> {
  if (!isFirebaseAdminSignedIn()) return null;
  const fullPath = `${SYSTEM_STATE_DOC_PATH}/${PLATFORM_SUBSCRIBERS_DOC_ID}`;
  let dedicatedSubs: any[] = [];
  let hasDedicatedDoc = false;
  try {
    const snap = await getDoc(doc(db, SYSTEM_STATE_DOC_PATH, PLATFORM_SUBSCRIBERS_DOC_ID));
    if (snap.exists()) {
      hasDedicatedDoc = true;
      const data = snap.data();
      if (data && typeof data.payload === 'string') {
        const parsed = JSON.parse(data.payload);
        if (Array.isArray(parsed)) {
          dedicatedSubs = parsed;
        }
      }
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, fullPath);
  }

  let mainSubs: any[] = [];
  let hasMainSubs = false;
  try {
    const mainState = await readMainStateDoc();
    if (mainState && Array.isArray(mainState.subscribers)) {
      hasMainSubs = true;
      mainSubs = mainState.subscribers;
    }
  } catch (_err) {}

  if (!hasDedicatedDoc && !hasMainSubs) {
    return inMemoryCachedSubscribers as T | null;
  }

  const merged = mergeSubscriberListsById(dedicatedSubs, mainSubs);
  inMemoryCachedSubscribers = merged;
  syncSubscribersToRobotLicenses(merged).catch(() => {});
  return merged as T;
}

export async function saveSubscriberToFirestore(subscriber: any): Promise<boolean> {
  if (!isFirebaseAdminSignedIn() || !subscriber || !subscriber.id) return false;
  await syncSubscriberLicenseDocs(subscriber).catch(() => {});
  const existing = (await loadSubscribersFromFirestore<any[]>()) || [];
  const next = mergeSubscriberListsById([subscriber], existing);
  return await saveCloudSubscribers(next);
}

export async function deleteSubscriberFromFirestore(subscriberId: string, _robotApiKey?: string): Promise<boolean> {
  if (!isFirebaseAdminSignedIn() || !subscriberId) return false;
  const existing = (await loadSubscribersFromFirestore<any[]>()) || [];
  const target = existing.find((s: any) => s.id === subscriberId);
  await deleteRobotLicenseFromFirestore(
    _robotApiKey || target?.robotApiKey,
    target?.brokerAccountId
  ).catch(() => {});

  const filtered = existing.filter((s: any) => s.id !== subscriberId);
  inMemoryCachedSubscribers = filtered;

  let okDedicated = false;
  const fullPath = `${SYSTEM_STATE_DOC_PATH}/${PLATFORM_SUBSCRIBERS_DOC_ID}`;
  try {
    const nowIso = new Date().toISOString();
    const serialized = JSON.stringify(filtered.map(normalizeCloudSubscriber));
    if (serialized.length <= 495000) {
      await setDoc(doc(db, SYSTEM_STATE_DOC_PATH, PLATFORM_SUBSCRIBERS_DOC_ID), {
        updatedAt: nowIso,
        payload: serialized
      });
      okDedicated = true;
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, fullPath);
  }

  let okMain = false;
  try {
    const mainState = (await readMainStateDoc()) || {};
    const list: any[] = Array.isArray(mainState.subscribers) ? mainState.subscribers : [];
    mainState.subscribers = list.filter((s: any) => s.id !== subscriberId);
    okMain = await writeMainStateDoc(mainState);
  } catch (_err) {}

  return okDedicated || okMain;
}

export async function loadSignalsFromFirestore<T = any[]>(): Promise<T | null> {
  if (!isFirebaseAdminSignedIn()) return null;
  const mainState = await readMainStateDoc();
  if (mainState && Array.isArray(mainState.signals)) {
    return mainState.signals as T;
  }
  return null;
}

export async function saveSignalToFirestore(signal: any): Promise<boolean> {
  if (!isFirebaseAdminSignedIn() || !signal || !signal.id) return false;
  const mainState = (await readMainStateDoc()) || {};
  const list: any[] = Array.isArray(mainState.signals) ? mainState.signals : [];
  mainState.signals = [signal, ...list.filter((s: any) => s.id !== signal.id)].slice(0, 50);
  return await writeMainStateDoc(mainState);
}

export async function deleteSignalFromFirestore(signalId: string): Promise<boolean> {
  if (!isFirebaseAdminSignedIn() || !signalId) return false;
  const mainState = (await readMainStateDoc()) || {};
  const list: any[] = Array.isArray(mainState.signals) ? mainState.signals : [];
  mainState.signals = list.filter((s: any) => s.id !== signalId);
  return await writeMainStateDoc(mainState);
}

function decodeFirestoreValue(val: any): any {
  if (!val || typeof val !== 'object') return undefined;
  if ('nullValue' in val) return null;
  if ('booleanValue' in val) return Boolean(val.booleanValue);
  if ('integerValue' in val) return Number(val.integerValue);
  if ('doubleValue' in val) return Number(val.doubleValue);
  if ('stringValue' in val) return String(val.stringValue);
  if ('timestampValue' in val) return String(val.timestampValue);
  if ('arrayValue' in val) {
    const arr = Array.isArray(val.arrayValue?.values) ? val.arrayValue.values : [];
    return arr.map(decodeFirestoreValue);
  }
  if ('mapValue' in val) {
    const fields = val.mapValue?.fields || {};
    const out: Record<string, any> = {};
    for (const [k, v] of Object.entries(fields)) {
      out[k] = decodeFirestoreValue(v);
    }
    return out;
  }
  return undefined;
}

function decodeFirestoreFields(fields: Record<string, any> | undefined): Record<string, any> | null {
  if (!fields || typeof fields !== 'object') return null;
  const out: Record<string, any> = {};
  for (const [k, v] of Object.entries(fields)) {
    out[k] = decodeFirestoreValue(v);
  }
  return out;
}

async function fetchFirestoreDocRestOrSdk(collectionName: string, docId: string): Promise<Record<string, any> | null> {
  try {
    const url = `${FIRESTORE_REST_BASE}/${encodeURIComponent(collectionName)}/${encodeURIComponent(docId)}?key=${encodeURIComponent(FIREBASE_REST_API_KEY)}`;
    const res = await fetch(url, { cache: 'no-store' });
    if (res.status === 404) return null;
    if (res.ok) {
      const json = await res.json().catch(() => null);
      if (json && json.fields) {
        return decodeFirestoreFields(json.fields);
      }
    }
  } catch (_e) {}

  try {
    const snap = await getDocFromServer(doc(db, collectionName, docId));
    return snap.exists() ? (snap.data() as Record<string, any>) : null;
  } catch (_err) {
    return null;
  }
}

function getCairoScheduleSnapshot() {
  const now = new Date();
  const dayUtc = now.getUTCDay();
  const hourUtc = now.getUTCHours();
  const marketOpen = !(dayUtc === 6 || (dayUtc === 5 && hourUtc >= 21) || (dayUtc === 0 && hourUtc < 21));

  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Africa/Cairo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false
  }).formatToParts(now);
  const map: Record<string, string> = {};
  for (const p of parts) {
    if (p.type !== 'literal') map[p.type] = p.value;
  }
  const todayStr = `${map.year}-${map.month}-${map.day}`;
  const cairoHour = Number(map.hour) % 24;
  const cairoMinute = Number(map.minute);
  const totalMins = cairoHour * 60 + cairoMinute;
  // Morning session: 10:30 (630) to 13:00 (780); Evening VIP session: 16:30 (990) to 19:00 (1140)
  const inMorningWindow = totalMins >= 10 * 60 + 30 && totalMins < 13 * 60;
  const inMorningWarmup = totalMins >= 10 * 60 + 30 && totalMins < 10 * 60 + 38;
  const inEveningVipWindow = totalMins >= 16 * 60 + 30 && totalMins < 19 * 60;
  const inTradingWindow = inMorningWindow || inEveningVipWindow;

  let sessionStatusMsg = 'ساعات التداول نشطة';
  let sessionLockReason = '';
  if (!inTradingWindow) {
    if (totalMins < 10 * 60 + 30) {
      sessionLockReason = 'تبدأ الجلسة الصباحية يومياً الساعة 10:30 صباحاً بتوقيت القاهرة.';
      sessionStatusMsg = 'الروبوت بانتظار الجلسة الصباحية 10:30 ص بتوقيت القاهرة';
    } else if (totalMins < 16 * 60 + 30) {
      sessionLockReason = 'انتهت الجلسة الصباحية — تبدأ الجلسة المسائية VIP الساعة 04:30 عصراً بتوقيت القاهرة.';
      sessionStatusMsg = 'الروبوت بانتظار موعد الجلسة المسائية 04:30 م بتوقيت القاهرة';
    } else {
      sessionLockReason = 'انتهت جلسات اليوم — تبدأ الجلسة الصباحية غداً الساعة 10:30 صباحاً بتوقيت القاهرة.';
      sessionStatusMsg = 'انتهت جلسات اليوم — نلتقي غداً الساعة 10:30 ص بتوقيت القاهرة';
    }
  } else if (inMorningWarmup) {
    const rem = Math.max(1, 10 * 60 + 38 - totalMins);
    sessionStatusMsg = `جاري مسح الأزواج الستة (استعداد ${rem} د) — الجلسة الصباحية`;
  } else if (inMorningWindow) {
    sessionStatusMsg = 'الجلسة الصباحية نشطة (10:30 ص - 01:00 م)';
  } else {
    sessionStatusMsg = 'الجلسة المسائية VIP نشطة (04:30 م - 07:00 م)';
  }

  return {
    todayStr,
    marketOpen,
    inMorningWindow,
    inMorningWarmup,
    inEveningVipWindow,
    inTradingWindow,
    sessionStatusMsg,
    sessionLockReason
  };
}

/**
 * Option A security policy:
 * NEVER place member PII, emails, or raw API keys in robot_feed/live.
 * robot_feed/live only mirrors anonymized signal status & session metadata.
 */
export async function syncRobotPublicFeedToFirestore(
  signalsList: any[],
  meta?: {
    marketOpen?: boolean;
    isTradingHours?: boolean;
    isLockedOutsideHours?: boolean;
    lockReason?: string;
    workingHoursText?: string;
    nextSessionText?: string;
    isWarmup?: boolean;
    warmupMinutesRemaining?: number;
    warmupReason?: string;
    tradingHoursMessage?: string;
    forceClear?: boolean;
  }
): Promise<boolean> {
  if (!isFirebaseAdminSignedIn() || Date.now() < clientFirestoreWriteBackoffUntilMs) return false;
  const sched = getCairoScheduleSnapshot();
  const nowSec = Math.floor(Date.now() / 1000);
  const rawList = Array.isArray(signalsList) ? signalsList : [];
  const candidate =
    rawList.find(s => s && s.status === 'PENDING' && s.asset !== 'USD/JPY') ||
    rawList.find(s => {
      if (!s || s.status === 'PENDING' || s.status === 'DRAW' || s.asset === 'USD/JPY') return false;
      const targetSec = Number(s.targetEntryTimestamp || 0);
      return targetSec > 0 && nowSec - (targetSec + 60) >= 0 && nowSec - (targetSec + 60) <= 15;
    }) ||
    null;

  const normalizedStatus = candidate
    ? (candidate.status === 'WIN'
        ? 'WIN'
        : candidate.status === 'WIN_GALE1' || candidate.status === 'LOSS'
        ? 'LOSS'
        : String(candidate.status || 'PENDING'))
    : '';

  let sanitizedSignal = candidate
    ? {
        id: String(candidate.id || ''),
        asset: String(candidate.asset || ''),
        direction: String(candidate.direction || ''),
        status: normalizedStatus,
        timeframe: String(candidate.timeframe || 'M1'),
        entryTime: String(candidate.entryTime || ''),
        entryMinute: String(candidate.entryMinute || ''),
        targetEntryTimestamp: Number(candidate.targetEntryTimestamp || 0),
        livePrice: String(candidate.livePrice || ''),
        createdAt: String(candidate.createdAt || '')
      }
    : null;

  if (!sanitizedSignal && !meta?.forceClear) {
    try {
      const existingSnap = await getDoc(doc(db, 'robot_feed', 'live'));
      if (existingSnap.exists()) {
        const existingData: any = existingSnap.data();
        let existingSig = existingData?.signal || null;
        if (!existingSig && typeof existingData?.payload === 'string') {
          try {
            existingSig = JSON.parse(existingData.payload)?.activeSignal || null;
          } catch (_e) {}
        }
        if (existingSig && existingSig.status === 'PENDING' && existingSig.id) {
          const exTarget = Number(existingSig.targetEntryTimestamp || 0);
          const exAgeSec = existingSig.createdAt
            ? Math.floor((Date.now() - new Date(existingSig.createdAt).getTime()) / 1000)
            : 0;
          if (exAgeSec <= 150 && (!exTarget || (exTarget - nowSec >= -65 && exTarget - nowSec <= 180))) {
            sanitizedSignal = existingSig;
          }
        }
      }
    } catch (readErr) {
      if (isFirestoreQuotaError(readErr)) {
        handleFirestoreError(readErr, OperationType.GET, 'robot_feed/live');
        return false;
      }
    }
  }

  const updatedAt = new Date().toISOString();
  const payloadObj = {
    updatedAt,
    marketOpen: meta?.marketOpen ?? sched.marketOpen,
    isTradingHours: meta?.isTradingHours ?? sched.inTradingWindow,
    isLockedOutsideHours: meta?.isLockedOutsideHours ?? !sched.inTradingWindow,
    lockReason: meta?.lockReason ?? sched.sessionLockReason,
    workingHoursText: meta?.workingHoursText || 'الصباحية: 10:30 ص - 01:00 م | المسائية VIP: 04:30 م - 07:00 م',
    isWarmup: meta?.isWarmup ?? sched.inMorningWarmup,
    tradingHoursMessage: meta?.tradingHoursMessage ?? sched.sessionStatusMsg,
    ...(meta || {}),
    activeSignal: sanitizedSignal
  };
  const payloadStr = JSON.stringify(payloadObj);

  const feedSig = JSON.stringify({
    marketOpen: payloadObj.marketOpen,
    isTradingHours: payloadObj.isTradingHours,
    isLockedOutsideHours: payloadObj.isLockedOutsideHours,
    isWarmup: payloadObj.isWarmup,
    activeSignal: sanitizedSignal ? `${sanitizedSignal.id}:${sanitizedSignal.status}:${sanitizedSignal.targetEntryTimestamp}` : null
  });
  if (feedSig === lastSyncedRobotFeedSig && !meta?.forceClear) {
    return true;
  }

  try {
    await setDoc(
      doc(db, 'robot_feed', 'live'),
      {
        updatedAt,
        signal: sanitizedSignal,
        ...(payloadStr.length <= 490000 ? { payload: payloadStr } : {})
      },
      { merge: true }
    );
    lastSyncedRobotFeedSig = feedSig;
    return true;
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, 'robot_feed/live');
    return false;
  }
}

/**
 * Direct Firestore REST/SDK verification using SHA-256 hashed non-PII license docs (`robot_licenses/{sha256}`)
 * combined with `robot_feed/live` so fx.zadtoo.com and Tampermonkey connect directly without server proxy walls.
 */
export async function fetchRobotFeedFromFirestore(apiKey?: string): Promise<any> {
  const cleanKey = cleanLicenseKey(apiKey || '');
  if (!cleanKey) {
    return {
      ok: false,
      authorized: false,
      error: 'يرجى إدخال مفتاح تفعيل العضو (API Key) الصادر من المشرف.'
    };
  }

  const keyHash = await sha256Hex(cleanKey);
  if (!keyHash) {
    return {
      ok: false,
      authorized: false,
      error: 'تعذر تشفير المفتاح للتحقق السحابي.'
    };
  }

  const [licenseDoc, feedDoc] = await Promise.all([
    fetchFirestoreDocRestOrSdk(ROBOT_LICENSES_COLLECTION, keyHash),
    fetchFirestoreDocRestOrSdk('robot_feed', 'live')
  ]);

  if (!licenseDoc) {
    return {
      ok: false,
      authorized: false,
      error: 'مفتاح الروبوت أو رقم حساب البروكر غير مسجل أو غير مصادق عليه من المشرف.'
    };
  }

  const sched = getCairoScheduleSnapshot();
  if (licenseDoc.status === 'PENDING') {
    return {
      ok: false,
      authorized: false,
      memberName: licenseDoc.memberLabel || 'عضو ZAD FX',
      error: 'حسابك قيد المراجعة وبانتظار مصادقة المشرف وتحديد خطتك وصلاحيتها.'
    };
  }
  if (licenseDoc.status === 'BANNED' || licenseDoc.active === false) {
    return {
      ok: false,
      authorized: false,
      memberName: licenseDoc.memberLabel || 'عضو ZAD FX',
      error: 'تم إيقاف صلاحية الروبوت لهذا الحساب من قِبل المشرف.'
    };
  }

  const expDate = String(licenseDoc.expiryDate || '').trim();
  if (!expDate || !/^\d{4}-\d{2}-\d{2}$/.test(expDate)) {
    return {
      ok: false,
      authorized: false,
      memberName: licenseDoc.memberLabel || 'عضو ZAD FX',
      error: 'لم يحدد المشرف مدة صلاحية الخطة لهذا الحساب بعد.'
    };
  }
  if (expDate < sched.todayStr) {
    return {
      ok: false,
      authorized: false,
      memberName: licenseDoc.memberLabel || 'عضو ZAD FX',
      expiryDate: expDate,
      daysLeft: 0,
      error: `انتهت مدة صلاحية خطتك بتاريخ (${expDate}). يرجى مراجعة المشرف لتجديد الاشتراك.`
    };
  }

  const diffMs = new Date(`${expDate}T23:59:59Z`).getTime() - Date.now();
  const daysLeft = Math.max(0, Math.ceil(diffMs / (1000 * 60 * 60 * 24)));

  let feedMeta: any = {};
  if (feedDoc && typeof feedDoc.payload === 'string') {
    try {
      feedMeta = JSON.parse(feedDoc.payload) || {};
    } catch (_e) {}
  }

  const rawSig = feedMeta.activeSignal || feedDoc?.signal || null;
  let activeSignal = null;
  if (rawSig && rawSig.id && sched.marketOpen) {
    const nowSec = Math.floor(Date.now() / 1000);
    const targetSec = Number(rawSig.targetEntryTimestamp || 0);
    const createdAgeSec = rawSig.createdAt
      ? Math.floor((Date.now() - new Date(rawSig.createdAt).getTime()) / 1000)
      : 0;
    const isFreshPending =
      rawSig.status === 'PENDING' &&
      createdAgeSec <= 180 &&
      (!targetSec || (targetSec - nowSec >= -65 && targetSec - nowSec <= 180));
    const isRecentResult =
      (rawSig.status === 'WIN' || rawSig.status === 'LOSS') &&
      targetSec > 0 &&
      nowSec - (targetSec + 60) >= 0 &&
      nowSec - (targetSec + 60) <= 15;
    if (isFreshPending || isRecentResult) {
      activeSignal = {
        ...rawSig,
        secondsUntilEntry: targetSec ? Math.round(targetSec - nowSec) : 0
      };
    }
  }

  const feedAgeMs = feedDoc?.updatedAt ? Date.now() - new Date(feedDoc.updatedAt).getTime() : Infinity;
  const useFeedSession = feedAgeMs < 120000 && typeof feedMeta.isTradingHours === 'boolean';
  const isTradingHours = useFeedSession ? Boolean(feedMeta.isTradingHours) : sched.inTradingWindow;
  const isLockedOutsideHours = useFeedSession ? Boolean(feedMeta.isLockedOutsideHours) : !sched.inTradingWindow;

  return {
    ok: true,
    authorized: true,
    source: 'cloud_firestore',
    strategyEngineMode: 'VIP_WITH_MPB',
    serverTimeIso: new Date().toISOString(),
    serverEpochMs: Date.now(),
    serverEpochSeconds: Math.floor(Date.now() / 1000),
    marketOpen: sched.marketOpen,
    isMarketOpen: sched.marketOpen,
    isTradingHours,
    isLockedOutsideHours,
    lockReason: useFeedSession ? (feedMeta.lockReason || '') : sched.sessionLockReason,
    workingHoursText: feedMeta.workingHoursText || 'الصباحية: 10:30 ص - 01:00 م | المسائية VIP: 04:30 م - 07:00 م',
    isWarmup: useFeedSession ? Boolean(feedMeta.isWarmup) : sched.inMorningWarmup,
    tradingHoursMessage: useFeedSession ? (feedMeta.tradingHoursMessage || '') : sched.sessionStatusMsg,
    member: {
      name: licenseDoc.memberLabel || 'عضو ZAD FX',
      status: licenseDoc.status,
      expiryDate: expDate,
      daysLeft,
      defaultMode: licenseDoc.defaultMode || 'AUTO',
      tradeStakeUsd: Number(licenseDoc.tradeStake) || 5
    },
    activeSignal
  };
}

export async function syncAllAdminStateToFirestore(state: {
  subscribers?: any[];
  signals?: any[];
  plans?: any[];
  contactLinks?: any;
  robotSettings?: any;
}): Promise<boolean> {
  if (!isFirebaseAdminSignedIn() || Date.now() < clientFirestoreWriteBackoffUntilMs) return false;

  const mirrorFingerprint = JSON.stringify({
    signals: Array.isArray(state.signals) ? state.signals.slice(0, 50).map((s: any) => `${s?.id}:${s?.status}:${s?.resultSent ? 1 : 0}`) : null,
    plans: Array.isArray(state.plans) ? state.plans : null,
    contactLinks: state.contactLinks || null,
    robotSettings: state.robotSettings || null,
    subscribers: Array.isArray(state.subscribers) ? state.subscribers.map(normalizeCloudSubscriber) : null
  });
  if (mirrorFingerprint === lastSyncedAdminMirrorSig) {
    return true;
  }

  const [existing, existingCloudSubs] = await Promise.all([
    readMainStateDoc().then(r => r || {}),
    loadSubscribersFromFirestore<any[]>().then(r => (Array.isArray(r) ? r : []))
  ]);
  const mainSubs: any[] = Array.isArray(existing.subscribers) ? existing.subscribers : [];
  const allExistingSubs = mergeSubscriberListsById(existingCloudSubs, mainSubs);

  let mergedSubscribers = allExistingSubs;
  if (Array.isArray(state.subscribers)) {
    mergedSubscribers = mergeSubscriberListsById(state.subscribers, allExistingSubs);
    await saveCloudSubscribers(mergedSubscribers, true).catch(() => false);
  }
  const merged = {
    ...existing,
    ...(Array.isArray(state.signals) ? { signals: state.signals.slice(0, 50) } : {}),
    ...(Array.isArray(state.plans) ? { plans: state.plans } : {}),
    ...(state.contactLinks ? { contactLinks: state.contactLinks } : {}),
    ...(state.robotSettings
      ? {
          robotSettings: {
            ...state.robotSettings,
            strategyEngineMode: 'VIP_WITH_MPB',
            noMartingaleStrict: true
          }
        }
      : {}),
    ...(Array.isArray(state.subscribers) ? { subscribers: mergedSubscribers.map(normalizeCloudSubscriber) } : {})
  };

  const ok = await saveCloudSystemState(merged);
  if (Array.isArray(state.plans) && state.plans.length > 0) {
    await saveCloudPlans(state.plans, true).catch(() => false);
  }
  if (state.contactLinks) {
    await saveCloudContactLinks(state.contactLinks).catch(() => false);
  }
  if (ok) {
    lastSyncedAdminMirrorSig = mirrorFingerprint;
  }
  return ok;
}

export async function saveCloudSystemState(payloadObj: any): Promise<boolean> {
  if (!isFirebaseAdminSignedIn() || Date.now() < clientFirestoreWriteBackoffUntilMs) return false;

  const fullPath = `${SYSTEM_STATE_DOC_PATH}/${SYSTEM_STATE_DOC_ID}`;
  try {
    const nowIso = new Date().toISOString();
    const sanitizedObj = payloadObj && typeof payloadObj === 'object' ? { ...payloadObj } : payloadObj;
    if (sanitizedObj && typeof sanitizedObj === 'object') {
      if (sanitizedObj.autopilot) {
        sanitizedObj.autopilot = {
          ...sanitizedObj.autopilot,
          botToken: '', // Redact sensitive Telegram token from cloud
          vipBotToken: '', // Redact sensitive VIP token from cloud
          freeWinImageUrl: sanitizedObj.autopilot.freeWinImageUrl || '',
          freeWinGale1ImageUrl: sanitizedObj.autopilot.freeWinGale1ImageUrl || '',
          freeLossImageUrl: sanitizedObj.autopilot.freeLossImageUrl || '',
          vipWinImageUrl: sanitizedObj.autopilot.vipWinImageUrl || '',
          vipWinGale1ImageUrl: sanitizedObj.autopilot.vipWinGale1ImageUrl || '',
          vipLossImageUrl: sanitizedObj.autopilot.vipLossImageUrl || '',
        };
      }
      if (Array.isArray(sanitizedObj.subscribers)) {
        sanitizedObj.subscribers = sanitizedObj.subscribers.map(normalizeCloudSubscriber);
      }
      sanitizedObj.quickNotes = [];
      sanitizedObj.stateUpdatedAt = nowIso;

      if (!Array.isArray(sanitizedObj.plans) || sanitizedObj.plans.length === 0) {
        if (inMemoryCachedPlans && inMemoryCachedPlans.length > 0) {
          sanitizedObj.plans = inMemoryCachedPlans;
        }
      } else {
        inMemoryCachedPlans = sanitizedObj.plans;
      }

      if (!sanitizedObj.contactLinks) {
        if (inMemoryCachedLinks) {
          sanitizedObj.contactLinks = inMemoryCachedLinks;
        }
      } else {
        inMemoryCachedLinks = sanitizedObj.contactLinks;
      }
    }
    const serialized = JSON.stringify(sanitizedObj);
    if (serialized.length > 495000) return false;
    await setDoc(doc(db, SYSTEM_STATE_DOC_PATH, SYSTEM_STATE_DOC_ID), {
      updatedAt: nowIso,
      payload: serialized,
    });
    return true;
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, fullPath);
    return false;
  }
}

export async function loadCloudSystemState<T = any>(): Promise<T | null> {
  if (!isFirebaseAdminSignedIn()) return null;

  const fullPath = `${SYSTEM_STATE_DOC_PATH}/${SYSTEM_STATE_DOC_ID}`;
  try {
    const snap = await getDoc(doc(db, SYSTEM_STATE_DOC_PATH, SYSTEM_STATE_DOC_ID));
    if (snap.exists()) {
      const data = snap.data();
      if (data && typeof data.payload === 'string') {
        const parsed = JSON.parse(data.payload) as any;
        if (parsed?.plans && Array.isArray(parsed.plans)) {
          inMemoryCachedPlans = parsed.plans;
        }
        if (parsed?.contactLinks) {
          inMemoryCachedLinks = parsed.contactLinks;
        }
        return parsed as T;
      }
    }
    return null;
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, fullPath);
    return null;
  }
}

export async function saveCloudTelegramBotState(config: any, users: any[]): Promise<boolean> {
  if (!isFirebaseAdminSignedIn() || Date.now() < clientFirestoreWriteBackoffUntilMs) return false;

  const fullPath = `${SYSTEM_STATE_DOC_PATH}/${TELEGRAM_BOT_STATE_DOC_ID}`;
  try {
    const nowIso = new Date().toISOString();
    let existingDoc: any = null;
    try {
      const snap = await getDocFromServer(doc(db, SYSTEM_STATE_DOC_PATH, TELEGRAM_BOT_STATE_DOC_ID)).catch(() =>
        getDoc(doc(db, SYSTEM_STATE_DOC_PATH, TELEGRAM_BOT_STATE_DOC_ID))
      );
      if (snap && snap.exists() && typeof snap.data()?.payload === 'string') {
        existingDoc = JSON.parse(snap.data().payload);
      }
    } catch (_e) {}

    const incomingChatId = String(config?.adminNotificationChatId || '').trim();
    const existingChatId = String(existingDoc?.config?.adminNotificationChatId || '').trim();
    const effectiveChatId = /^-?\d{5,20}$/.test(incomingChatId)
      ? incomingChatId
      : /^-?\d{5,20}$/.test(existingChatId)
      ? existingChatId
      : '';

    const nextConfig = {
      ...(existingDoc?.config && typeof existingDoc.config === 'object' ? existingDoc.config : {}),
      ...(config && typeof config === 'object' ? config : {}),
      botToken: '',
      adminNotificationChatId: effectiveChatId
    };

    const payload = JSON.stringify({
      config: nextConfig,
      users: Array.isArray(users) ? users.slice(0, 500) : Array.isArray(existingDoc?.users) ? existingDoc.users.slice(0, 500) : [],
      ...(Array.isArray(existingDoc?.tenSecondsTrialRequests) ? { tenSecondsTrialRequests: existingDoc.tenSecondsTrialRequests.slice(0, 120) } : {})
    });
    if (payload.length > 495000) return false;
    await setDoc(doc(db, SYSTEM_STATE_DOC_PATH, TELEGRAM_BOT_STATE_DOC_ID), {
      updatedAt: nowIso,
      payload,
    });
    return true;
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, fullPath);
    return false;
  }
}

export async function loadCloudTelegramBotState(): Promise<{ config?: any; users?: any[]; tenSecondsTrialRequests?: any[] } | null> {
  if (!isFirebaseAdminSignedIn()) return null;

  const fullPath = `${SYSTEM_STATE_DOC_PATH}/${TELEGRAM_BOT_STATE_DOC_ID}`;
  try {
    const snap = await getDocFromServer(doc(db, SYSTEM_STATE_DOC_PATH, TELEGRAM_BOT_STATE_DOC_ID)).catch(() =>
      getDoc(doc(db, SYSTEM_STATE_DOC_PATH, TELEGRAM_BOT_STATE_DOC_ID))
    );
    if (snap.exists()) {
      const d = snap.data();
      if (d?.payload && typeof d.payload === 'string') {
        const parsed = JSON.parse(d.payload);
        return parsed;
      }
    }
    return null;
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, fullPath);
    return null;
  }
}

export async function loadCloudTenSecondsAdminConfig(): Promise<{
  adminNotificationChatId: string;
  trialRequests: any[];
}> {
  if (!isFirebaseAdminSignedIn()) {
    return { adminNotificationChatId: '', trialRequests: [] };
  }

  let chatId = '';
  const mergedTrials = new Map<string, any>();
  const absorbTrials = (arr: any) => {
    if (!Array.isArray(arr)) return;
    for (const r of arr) {
      if (!r || typeof r !== 'object' || !r.id) continue;
      const prev = mergedTrials.get(String(r.id));
      mergedTrials.set(String(r.id), {
        ...(prev || {}),
        ...r,
        telegramDelivered: Boolean(prev?.telegramDelivered || r.telegramDelivered)
      });
    }
  };

  try {
    const tgState = await loadCloudTelegramBotState().catch(() => null);
    const tgChat = String(tgState?.config?.adminNotificationChatId || '').trim();
    if (/^-?\d{5,20}$/.test(tgChat)) {
      chatId = tgChat;
    }
    absorbTrials(tgState?.tenSecondsTrialRequests);
  } catch (_e) {}

  try {
    const mainSnap = await getDocFromServer(doc(db, SYSTEM_STATE_DOC_PATH, SYSTEM_STATE_DOC_ID)).catch(() =>
      getDoc(doc(db, SYSTEM_STATE_DOC_PATH, SYSTEM_STATE_DOC_ID))
    );
    if (mainSnap && mainSnap.exists() && typeof mainSnap.data()?.payload === 'string') {
      const mainParsed = JSON.parse(mainSnap.data().payload);
      const mainChat = String(mainParsed?.telegramBotConfig?.adminNotificationChatId || '').trim();
      if (!chatId && /^-?\d{5,20}$/.test(mainChat)) {
        chatId = mainChat;
      }
      absorbTrials(mainParsed?.tenSecondsTrialRequests);
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, `${SYSTEM_STATE_DOC_PATH}/${SYSTEM_STATE_DOC_ID}`);
  }

  const trialRequests = Array.from(mergedTrials.values())
    .sort((a, b) => new Date(b?.createdAt || 0).getTime() - new Date(a?.createdAt || 0).getTime())
    .slice(0, 120);

  return { adminNotificationChatId: chatId, trialRequests };
}

export async function saveCloudTenSecondsAdminConfig(params: {
  adminNotificationChatId?: string;
  botUsername?: string;
  trialRequests?: any[];
}): Promise<boolean> {
  if (!isFirebaseAdminSignedIn() || Date.now() < clientFirestoreWriteBackoffUntilMs) return false;

  const cleanChatId = String(params.adminNotificationChatId || '').trim();
  const validChatId = /^-?\d{5,20}$/.test(cleanChatId) ? cleanChatId : '';
  const nowIso = new Date().toISOString();

  let tgOk = false;
  try {
    const existingTg = (await loadCloudTelegramBotState().catch(() => null)) || {};
    const existingCfg = existingTg?.config && typeof existingTg.config === 'object' ? existingTg.config : {};
    const prevChat = String(existingCfg.adminNotificationChatId || '').trim();
    const finalChatId = validChatId || (/^-?\d{5,20}$/.test(prevChat) ? prevChat : '');

    const byId = new Map<string, any>();
    for (const r of [
      ...(Array.isArray(existingTg?.tenSecondsTrialRequests) ? existingTg.tenSecondsTrialRequests : []),
      ...(Array.isArray(params.trialRequests) ? params.trialRequests : [])
    ]) {
      if (!r || typeof r !== 'object' || !r.id) continue;
      const prev = byId.get(String(r.id));
      byId.set(String(r.id), {
        ...(prev || {}),
        ...r,
        telegramDelivered: Boolean(prev?.telegramDelivered || r.telegramDelivered)
      });
    }
    const mergedTrials = Array.from(byId.values())
      .sort((a, b) => new Date(b?.createdAt || 0).getTime() - new Date(a?.createdAt || 0).getTime())
      .slice(0, 120);

    const payload = JSON.stringify({
      config: {
        ...existingCfg,
        botToken: '',
        ...(params.botUsername ? { botUsername: params.botUsername } : {}),
        adminNotificationChatId: finalChatId
      },
      users: Array.isArray(existingTg?.users) ? existingTg.users.slice(0, 500) : [],
      tenSecondsTrialRequests: mergedTrials
    });
    if (payload.length <= 495000) {
      await setDoc(doc(db, SYSTEM_STATE_DOC_PATH, TELEGRAM_BOT_STATE_DOC_ID), {
        updatedAt: nowIso,
        payload
      });
      tgOk = true;
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `${SYSTEM_STATE_DOC_PATH}/${TELEGRAM_BOT_STATE_DOC_ID}`);
  }

  try {
    const existingMain = (await readMainStateDoc().catch(() => null)) || {};
    const prevMainCfg =
      existingMain.telegramBotConfig && typeof existingMain.telegramBotConfig === 'object'
        ? existingMain.telegramBotConfig
        : {};
    const prevMainChat = String(prevMainCfg.adminNotificationChatId || '').trim();
    const finalChatId = validChatId || (/^-?\d{5,20}$/.test(prevMainChat) ? prevMainChat : '');

    const byId = new Map<string, any>();
    for (const r of [
      ...(Array.isArray(existingMain.tenSecondsTrialRequests) ? existingMain.tenSecondsTrialRequests : []),
      ...(Array.isArray(params.trialRequests) ? params.trialRequests : [])
    ]) {
      if (!r || typeof r !== 'object' || !r.id) continue;
      const prev = byId.get(String(r.id));
      byId.set(String(r.id), {
        ...(prev || {}),
        ...r,
        telegramDelivered: Boolean(prev?.telegramDelivered || r.telegramDelivered)
      });
    }
    const mergedTrials = Array.from(byId.values())
      .sort((a, b) => new Date(b?.createdAt || 0).getTime() - new Date(a?.createdAt || 0).getTime())
      .slice(0, 120);

    await writeMainStateDoc({
      ...existingMain,
      telegramBotConfig: {
        ...prevMainCfg,
        ...(params.botUsername ? { botUsername: params.botUsername } : {}),
        adminNotificationChatId: finalChatId
      },
      tenSecondsTrialRequests: mergedTrials
    });
  } catch (_e) {}

  return tgOk;
}

async function sha256Utf8Hex(raw: string): Promise<string> {
  if (!raw || typeof crypto === 'undefined' || !crypto.subtle) return '';
  const data = new TextEncoder().encode(raw);
  const digest = await crypto.subtle.digest('SHA-256', data);
  return Array.from(new Uint8Array(digest))
    .map(b => b.toString(16).padStart(2, '0'))
    .join('');
}

export async function loadCloudTenSecondsLicenses(): Promise<TenSecondsLicenseStorePayload | null> {
  if (!isFirebaseAdminSignedIn()) return null;

  const fullPath = `${SYSTEM_STATE_DOC_PATH}/${TEN_SECONDS_LICENSES_DOC_ID}`;
  try {
    let docStore: TenSecondsLicenseStorePayload | null = null;
    const snap = await getDocFromServer(doc(db, SYSTEM_STATE_DOC_PATH, TEN_SECONDS_LICENSES_DOC_ID)).catch(() =>
      getDoc(doc(db, SYSTEM_STATE_DOC_PATH, TEN_SECONDS_LICENSES_DOC_ID))
    );
    if (snap && snap.exists()) {
      const d = snap.data();
      if (d?.payload && typeof d.payload === 'string') {
        const parsed = JSON.parse(d.payload);
        if (parsed && typeof parsed === 'object') {
          docStore = {
            globalEnabled: parsed.globalEnabled !== false,
            minBotVersion: normalizeSemverString(parsed.minBotVersion, TEN_SECONDS_DEFAULT_MIN_VERSION),
            updatedAt: String(parsed.updatedAt || d.updatedAt || new Date().toISOString()),
            licenses: Array.isArray(parsed.licenses) ? parsed.licenses : [],
            deletedKeys: Array.isArray(parsed.deletedKeys) ? parsed.deletedKeys : []
          };
        }
      }
    }

    const mainState = await readMainStateDoc().catch(() => null);
    const mainStore =
      mainState?.tenSecondsLicenseStore && typeof mainState.tenSecondsLicenseStore === 'object'
        ? (mainState.tenSecondsLicenseStore as TenSecondsLicenseStorePayload)
        : null;

    if (docStore && mainStore) {
      return mergeTenSecondsLicenseStores(docStore, mainStore);
    }
    return docStore || mainStore;
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, fullPath);
    return null;
  }
}

export async function saveCloudTenSecondsLicenses(store: TenSecondsLicenseStorePayload): Promise<boolean> {
  if (!isFirebaseAdminSignedIn() || Date.now() < clientFirestoreWriteBackoffUntilMs || !store) return false;

  const nowIso = new Date().toISOString();
  const minVer = normalizeSemverString(store.minBotVersion, TEN_SECONDS_DEFAULT_MIN_VERSION);
  const normalizedStore: TenSecondsLicenseStorePayload = {
    globalEnabled: store.globalEnabled !== false,
    minBotVersion: minVer,
    updatedAt: store.updatedAt || nowIso,
    licenses: (Array.isArray(store.licenses) ? store.licenses : []).slice(0, 200).map((item) => {
      const cleanKey = cleanTenSecondsLicenseKey(item.key);
      const rawExp = String(item.expiryDate || '').trim();
      const expiryDate = /^\d{4}-\d{2}-\d{2}$/.test(rawExp) ? rawExp : '2099-12-31';
      const status = item.status === 'PENDING' || item.status === 'BANNED' ? item.status : 'ACTIVE';
      return {
        ...item,
        key: cleanKey,
        label: String(item.label || 'عضو 10 ثواني').trim().slice(0, 120) || 'عضو 10 ثواني',
        active: Boolean(item.active) && status === 'ACTIVE',
        status,
        expiryDate,
        deviceLockEnabled: Boolean(item.deviceLockEnabled),
        boundDeviceId: String(item.boundDeviceId || '').trim().slice(0, 120),
        boundDeviceSeenAt: String(item.boundDeviceSeenAt || '').trim().slice(0, 64),
        notes: String(item.notes || '').trim().slice(0, 240),
        createdAt: String(item.createdAt || nowIso).slice(0, 64),
        updatedAt: String(item.updatedAt || nowIso).slice(0, 64)
      };
    }),
    deletedKeys: Array.isArray(store.deletedKeys) ? store.deletedKeys.slice(-200) : []
  };

  const fullPath = `${SYSTEM_STATE_DOC_PATH}/${TEN_SECONDS_LICENSES_DOC_ID}`;
  try {
    const serialized = JSON.stringify(normalizedStore);
    if (serialized.length > 495000) return false;
    if (serialized !== lastSyncedTenSecLicensesSig) {
      await setDoc(doc(db, SYSTEM_STATE_DOC_PATH, TEN_SECONDS_LICENSES_DOC_ID), {
        updatedAt: nowIso,
        payload: serialized
      });
      lastSyncedTenSecLicensesSig = serialized;
    }

    // Also mirror safely into zad_main_state_v1 so main-state snapshots never revert to empty licenses
    try {
      const existingMain = await readMainStateDoc();
      if (existingMain) {
        const mergedMainLic = mergeTenSecondsLicenseStores(
          normalizedStore,
          existingMain.tenSecondsLicenseStore || null
        );
        existingMain.tenSecondsLicenseStore = mergedMainLic;
        await writeMainStateDoc(existingMain);
      }
    } catch (_ignoreMain) {}

    // 1. Sync Global Master Kill Switch & MinVersion gate doc in robot_licenses/{sha256(TEN_SECONDS_MASTER_GATE_KEY)}
    const gateHash = await sha256Utf8Hex(TEN_SECONDS_MASTER_GATE_KEY);
    if (gateHash) {
      const gateStatus = normalizedStore.globalEnabled ? 'ACTIVE' : 'BANNED';
      const gateMemberLabel = `ZAD 10S GLOBAL GATE|v${minVer}`;
      const gateSig = `GATE|${normalizedStore.globalEnabled}|${gateStatus}|${minVer}`;
      if (syncedLicenseSignatures.get(gateHash) !== gateSig) {
        try {
          await setDoc(doc(db, ROBOT_LICENSES_COLLECTION, gateHash), {
            active: normalizedStore.globalEnabled,
            status: gateStatus,
            expiryDate: '2099-12-31',
            defaultMode: 'AUTO',
            tradeStake: 1,
            memberLabel: gateMemberLabel,
            updatedAt: nowIso
          });
          syncedLicenseSignatures.set(gateHash, gateSig);
        } catch (err) {
          handleFirestoreError(err, OperationType.WRITE, `${ROBOT_LICENSES_COLLECTION}/${gateHash}`);
        }
      }
    }

    // 2. Sync each 10s license doc in robot_licenses/{sha256('ZAD10S_KEY:' + key)}
    for (const item of normalizedStore.licenses) {
      if (!item.key || item.key.length < 4) continue;
      const hash = await sha256Utf8Hex(`${TEN_SECONDS_KEY_HASH_PREFIX}${item.key}`);
      if (!hash) continue;
      const docActive = normalizedStore.globalEnabled && item.active && item.status === 'ACTIVE';
      const docStatus = !normalizedStore.globalEnabled && item.status === 'ACTIVE' ? 'BANNED' : item.status;
      const sig = `10S|${docActive}|${docStatus}|${item.expiryDate}|${item.label}`;
      if (syncedLicenseSignatures.get(hash) === sig) continue;
      try {
        await setDoc(doc(db, ROBOT_LICENSES_COLLECTION, hash), {
          active: docActive,
          status: docStatus,
          expiryDate: item.expiryDate,
          defaultMode: 'AUTO',
          tradeStake: 1,
          memberLabel: item.label.slice(0, 120),
          updatedAt: nowIso
        });
        syncedLicenseSignatures.set(hash, sig);
      } catch (err) {
        handleFirestoreError(err, OperationType.WRITE, `${ROBOT_LICENSES_COLLECTION}/${hash}`);
      }
    }

    return true;
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, fullPath);
    return false;
  }
}

export async function deleteTenSecondsLicenseDocFromFirestore(rawKey: string): Promise<void> {
  if (!isFirebaseAdminSignedIn()) return;
  const cleanKey = cleanTenSecondsLicenseKey(rawKey);
  if (!cleanKey) return;
  const hash = await sha256Utf8Hex(`${TEN_SECONDS_KEY_HASH_PREFIX}${cleanKey}`);
  if (!hash) return;
  syncedLicenseSignatures.delete(hash);
  try {
    await deleteDoc(doc(db, ROBOT_LICENSES_COLLECTION, hash));
  } catch (_e) {}
}

export const VISITOR_REGISTRATIONS_COLLECTION = 'visitor_registrations';

export interface VisitorRegistrationPayload {
  id: string;
  requestType: 'membership_signup' | 'ten_seconds_trial';
  name: string;
  country: string;
  email: string;
  phone: string;
  telegramUsername: string;
  broker: string;
  brokerAccountId: string;
  subscriptionType: 'quotex_referral' | 'paid_plan' | 'free_trial';
  planDuration: string;
  paymentMethod: string;
  status: 'PENDING' | 'SYNCED' | 'ACTIVE' | 'REJECTED';
  createdAtIso: string;
}

export async function submitPublicVisitorRegistration(input: {
  requestType: 'membership_signup' | 'ten_seconds_trial';
  name: string;
  country?: string;
  email?: string;
  phone?: string;
  telegramUsername?: string;
  broker?: string;
  brokerAccountId?: string;
  subscriptionType?: 'quotex_referral' | 'paid_plan' | 'free_trial';
  planDuration?: string;
  paymentMethod?: string;
}): Promise<{ ok: boolean; id?: string; error?: string }> {
  const cleanName = String(input.name || '').trim().slice(0, 120);
  if (cleanName.length < 2) {
    return { ok: false, error: 'يرجى إدخال الاسم الكامل' };
  }
  const randSuffix = Math.random().toString(36).slice(2, 8);
  const reqId = `vreg_${Date.now()}_${randSuffix}`;
  const fullPath = `${VISITOR_REGISTRATIONS_COLLECTION}/${reqId}`;

  const docPayload = {
    requestType: input.requestType === 'ten_seconds_trial' ? 'ten_seconds_trial' : 'membership_signup',
    name: cleanName,
    country: String(input.country || 'مصر 🇪🇬').trim().slice(0, 80),
    email: String(input.email || '').trim().slice(0, 150),
    phone: String(input.phone || '').trim().slice(0, 50),
    telegramUsername: String(input.telegramUsername || '').trim().slice(0, 100),
    broker: String(input.broker || 'بدون منصة محددة').trim().slice(0, 80),
    brokerAccountId: String(input.brokerAccountId || '').trim().slice(0, 80),
    subscriptionType:
      input.subscriptionType === 'quotex_referral' || input.subscriptionType === 'free_trial'
        ? input.subscriptionType
        : 'paid_plan',
    planDuration: String(input.planDuration || '1_month').trim().slice(0, 64),
    paymentMethod: String(input.paymentMethod || '').trim().slice(0, 120),
    status: 'PENDING',
    createdAt: serverTimestamp()
  };

  try {
    await setDoc(doc(db, VISITOR_REGISTRATIONS_COLLECTION, reqId), docPayload);
    return { ok: true, id: reqId };
  } catch (error: any) {
    handleFirestoreError(error, OperationType.CREATE, fullPath);
    return { ok: false, error: error?.message || 'تعذر حفظ الطلب في السحابة' };
  }
}

export async function loadCloudVisitorRegistrations(
  statusFilter: 'PENDING' | 'SYNCED' | 'ACTIVE' | 'REJECTED' = 'PENDING'
): Promise<VisitorRegistrationPayload[]> {
  if (!isFirebaseAdminSignedIn()) return [];
  try {
    const q = query(
      collection(db, VISITOR_REGISTRATIONS_COLLECTION),
      where('status', '==', statusFilter),
      limit(60)
    );
    const snap = await getDocs(q);
    const items: VisitorRegistrationPayload[] = [];
    snap.forEach((docSnap) => {
      const d: any = docSnap.data();
      if (!d || typeof d !== 'object') return;
      let createdAtIso = new Date().toISOString();
      if (d.createdAt && typeof d.createdAt.toDate === 'function') {
        createdAtIso = d.createdAt.toDate().toISOString();
      } else if (typeof d.createdAt === 'string') {
        createdAtIso = d.createdAt;
      }
      items.push({
        id: docSnap.id,
        requestType: d.requestType === 'ten_seconds_trial' ? 'ten_seconds_trial' : 'membership_signup',
        name: String(d.name || ''),
        country: String(d.country || ''),
        email: String(d.email || ''),
        phone: String(d.phone || ''),
        telegramUsername: String(d.telegramUsername || ''),
        broker: String(d.broker || ''),
        brokerAccountId: String(d.brokerAccountId || ''),
        subscriptionType: d.subscriptionType || 'paid_plan',
        planDuration: String(d.planDuration || ''),
        paymentMethod: String(d.paymentMethod || ''),
        status: d.status || 'PENDING',
        createdAtIso
      });
    });
    return items.sort(
      (a, b) => new Date(b.createdAtIso).getTime() - new Date(a.createdAtIso).getTime()
    );
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, VISITOR_REGISTRATIONS_COLLECTION);
    return [];
  }
}

export async function markCloudVisitorRegistrationStatus(
  requestId: string,
  status: 'SYNCED' | 'ACTIVE' | 'REJECTED'
): Promise<boolean> {
  if (!isFirebaseAdminSignedIn() || !requestId) return false;
  const fullPath = `${VISITOR_REGISTRATIONS_COLLECTION}/${requestId}`;
  try {
    await updateDoc(doc(db, VISITOR_REGISTRATIONS_COLLECTION, requestId), { status });
    return true;
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, fullPath);
    return false;
  }
}
