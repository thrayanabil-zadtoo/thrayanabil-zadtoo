import firebaseConfig from '../../firebase-applet-config.json';

export interface RobotScriptBuildOptions {
  serverOrigin?: string;
  fallbackOrigins?: string[];
  apiKey?: string;
  defaultStake?: number;
  defaultMode?: 'AUTO' | 'MANUAL';
  soundDefault?: boolean;
  autoPairDefault?: boolean;
  autoM1Default?: boolean;
  strategyDefault?: 'VIP_WITH_MPB';
}

export function buildFloatingQuotexRobotScript(opts: RobotScriptBuildOptions): string {
  const cleanOrigin = (val: string) =>
    String(val || '')
      .trim()
      .replace(/\/+$/, '')
      .replace(/['"\\]/g, '');

  const safeOrigin = cleanOrigin(opts.serverOrigin || '') || 'https://fx.zadtoo.com';
  const defaultFallbacks = [
    safeOrigin,
    ...(Array.isArray(opts.fallbackOrigins) ? opts.fallbackOrigins : []),
    'https://ais-pre-vplsbzvt35dzg6l6qdryd4-317188159968.europe-west2.run.app',
    'https://ais-dev-vplsbzvt35dzg6l6qdryd4-317188159968.europe-west2.run.app',
    'https://fx.zadtoo.com'
  ]
    .map(cleanOrigin)
    .filter((u, idx, arr) => Boolean(u) && /^https?:\/\//i.test(u) && arr.indexOf(u) === idx);

  const escapedApiKey = String(opts.apiKey || '').trim().replace(/['"\\]/g, '');
  const defaultStake = Math.max(1, Number(opts.defaultStake) || 5);
  const defaultMode = opts.defaultMode === 'AUTO' ? 'AUTO' : 'MANUAL';
  const soundDefault = opts.soundDefault !== false;
  const autoPairDefault = opts.autoPairDefault !== false;
  const autoM1Default = opts.autoM1Default !== false;
  const strategyDefault = 'VIP_WITH_MPB';
  const fsRestBase = `https://firestore.googleapis.com/v1/projects/${firebaseConfig.projectId}/databases/${firebaseConfig.firestoreDatabaseId || '(default)'}/documents`;
  const fsWebKey = String(firebaseConfig.apiKey || '').replace(/['"\\]/g, '');

  return `// ==UserScript==
// @name         ZAD FX Floating Quotex Robot v7.0 (M1/M5 Dual-Timeframe + Exact :00 Lock)
// @namespace    https://fx.zadtoo.com
// @version      7.0
// @description  روبوت ZAD FX العائم — اختيار فريم الدقيقة (M1) أو الخمس دقائق (M5)، تحقق تلقائي من مدة الصفقة، قفل صارم للدخول في موعده الدقيق (:00) فقط، وحماية العائد ≥80% للأزواج الستة المعتمدة
// @author       ZAD FX
// @match        *://*/*
// @grant        GM_xmlhttpRequest
// @grant        GM.xmlHttpRequest
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_addValueChangeListener
// @connect      *
// @run-at       document-idle
// ==/UserScript==

(function () {
  'use strict';
  const currentHostInit = String(window.location.hostname || '').toLowerCase();
  const isHubHostInit =
    currentHostInit.includes('zadtoo.com') ||
    currentHostInit.includes('run.app') ||
    currentHostInit === 'localhost' ||
    currentHostInit === '127.0.0.1';
  const hasGmInit =
    typeof GM_xmlhttpRequest === 'function' ||
    (typeof GM !== 'undefined' && typeof GM.xmlHttpRequest === 'function');
  if (window.__ZAD_FX_ROBOT_LOADED__) {
    if (document.getElementById('zad-fx-floating-hud') || (isHubHostInit && hasGmInit)) return;
  }
  window.__ZAD_FX_ROBOT_LOADED__ = true;

  const SERVER_URL = '${safeOrigin}';
  const CANDIDATE_ORIGINS = ${JSON.stringify(defaultFallbacks)};
  const FIRESTORE_REST_BASE = '${fsRestBase}';
  const FIREBASE_WEB_KEY = '${fsWebKey}';
  const DEFAULT_MEMBER_KEY = '${escapedApiKey}';
  const DEFAULT_MODE = '${defaultMode}';
  const DEFAULT_STAKE = ${defaultStake};
  const DEFAULT_SOUND = ${soundDefault};
  const AUTO_SELECT_PAIR = ${autoPairDefault};
  const AUTO_SET_EXPIRY_M1 = ${autoM1Default};
  const STRATEGY_MODE = '${strategyDefault}';
  const PERMANENT_SIX_PAIRS = ['EUR/JPY', 'GBP/JPY', 'USD/CAD', 'USD/CHF', 'EUR/GBP', 'AUD/JPY'];

  const currentHost = String(window.location.hostname || '').toLowerCase();
  const isWebPlatformHub =
    currentHost.includes('zadtoo.com') ||
    currentHost.includes('run.app') ||
    currentHost === 'localhost' ||
    currentHost === '127.0.0.1';

  function readStore(key, fallback) {
    try {
      if (typeof GM_getValue === 'function') {
        const v = GM_getValue(key, undefined);
        if (v !== undefined && v !== null && v !== '') return v;
      }
    } catch (_) {}
    try {
      const v = localStorage.getItem('zad_robot_' + key);
      if (v !== null && v !== '') return JSON.parse(v);
    } catch (_) {}
    return fallback;
  }

  function writeStore(key, val) {
    try {
      if (typeof GM_setValue === 'function') GM_setValue(key, val);
    } catch (_) {}
    try {
      localStorage.setItem('zad_robot_' + key, JSON.stringify(val));
    } catch (_) {}
  }

  function cleanRobotKey(v) {
    return String(v || '').replace(/[\\s\\u200B-\\u200F\\u202A-\\u202E\\uFEFF]+/g, '').toUpperCase();
  }

  const normalizedDefaultKey = cleanRobotKey(DEFAULT_MEMBER_KEY);
  const lastEmbeddedKey = cleanRobotKey(readStore('embeddedMemberKey', ''));
  const rawStoredKey = cleanRobotKey(readStore('apiKey', normalizedDefaultKey));
  let apiKey = /^(QX-ADMIN-MASTER-TEST|ADMIN-MASTER-TEST|DEMO)$/i.test(rawStoredKey)
    ? normalizedDefaultKey
    : (rawStoredKey || normalizedDefaultKey);
  if (normalizedDefaultKey && normalizedDefaultKey !== lastEmbeddedKey) {
    apiKey = normalizedDefaultKey;
    writeStore('embeddedMemberKey', normalizedDefaultKey);
    writeStore('apiKey', normalizedDefaultKey);
    try {
      if (typeof GM_setValue === 'function') GM_setValue('zad_robot_live_payload_v5', '');
    } catch (_) {}
  } else if (apiKey && apiKey !== rawStoredKey) {
    writeStore('apiKey', apiKey);
  }
  if (SERVER_URL) writeStore('serverUrl', SERVER_URL);

  let activeServerOrigin = SERVER_URL;
  let serverOffsetMs = 0;
  let tradeMode = readStore('tradeMode', DEFAULT_MODE) === 'AUTO' ? 'AUTO' : 'MANUAL';
  let stakeUsd = Math.max(1, Number(readStore('stakeUsd', DEFAULT_STAKE)) || DEFAULT_STAKE);
  let soundOn = readStore('soundOn', DEFAULT_SOUND) !== false;
  let minimized = Boolean(readStore('minimized', false));
  let hidden = false;
  let winsCount = Math.max(0, Number(readStore('winsCount', 0)) || 0);
  let lossesCount = Math.max(0, Number(readStore('lossesCount', 0)) || 0);

  function getCairoDateString(offsetMs) {
    const safeOffset = typeof offsetMs === 'number' && Number.isFinite(offsetMs) ? offsetMs : 0;
    try {
      const now = new Date(Date.now() + safeOffset);
      const parts = new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Africa/Cairo',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit'
      }).formatToParts(now);
      const y = parts.find(p => p.type === 'year')?.value;
      const m = parts.find(p => p.type === 'month')?.value;
      const d = parts.find(p => p.type === 'day')?.value;
      if (y && m && d) return y + '-' + m + '-' + d;
    } catch (_) {}
    return new Date(Date.now() + safeOffset + 2 * 3600 * 1000).toISOString().slice(0, 10);
  }

  function ensureDailyStatsReset() {
    const todayCairo = getCairoDateString(typeof serverOffsetMs === 'number' ? serverOffsetMs : 0);
    const storedDate = String(readStore('statsCairoDate', '') || '');
    if (storedDate !== todayCairo) {
      if (storedDate || winsCount > 0 || lossesCount > 0) {
        winsCount = 0;
        lossesCount = 0;
        writeStore('winsCount', 0);
        writeStore('lossesCount', 0);
      }
      writeStore('statsCairoDate', todayCairo);
    }
  }
  ensureDailyStatsReset();

  let pinnedCallSelector = String(readStore('pinnedCallSel', '') || '');
  let pinnedPutSelector = String(readStore('pinnedPutSel', '') || '');
  let pinStep = 0;

  let lastFeed = null;
  let lastConnError = '';
  let connErrorMode = '';
  let lastAlertedId = null;
  let lastPairWarmId = null;
  let activeTradeStickySig = null;
  let scheduledEntryTimer = null;
  let scheduledPrecheckTimer = null;
  let scheduledPrecisionInterval = null;
  let scheduledEntrySigId = '';
  let scheduledEntrySigObj = null;
  let precheckDoneSigId = '';
  let prewarmedTradeBtn = null;
  let prewarmedTradeDir = '';
  let cachedHudDomAtMs = 0;
  let cachedHudCallEl = null;
  let cachedHudPutEl = null;
  let cachedHudPair = '';
  let cachedOpenPairsSet = new Set();
  const cachedPairPayoutMap = new Map();
  let minPayoutPct = Math.max(80, Math.min(95, Number(readStore('minPayoutPct', 80)) || 80));
  let selectedTimeframe = readStore('selectedTimeframe', 'M1') === 'M5' ? 'M5' : 'M1';
  let lastExpressClockSyncMs = 0;
  const executedSignals = new Set();
  const blockedByPayoutSignals = new Map();
  const blockedByTimingSignals = new Map();
  const reportedOutcomes = new Set();
  let showKeyPanel = !apiKey;
  let isCheckingKey = false;
  let keyPanelError = '';
  let showInfoPanel = false;
  let showToolsPanel = false;
  let showQuranBar = false;
  let isQuranPlaying = false;
  let quranAudio = null;
  let testFeedback = '';
  const hasGmTransport =
    typeof GM_xmlhttpRequest === 'function' ||
    (typeof GM !== 'undefined' && typeof GM.xmlHttpRequest === 'function');

  // ZAD FX Hub Bridge: when running inside an Express-capable ZAD FX preview/server tab,
  // it polls same-origin /api/quotex-robot/feed and relays it via GM storage to Quotex tabs
  // without hammering Firestore from static hosting tabs like fx.zadtoo.com.
  if (isWebPlatformHub && hasGmTransport) {
    const isStaticHostingHost = currentHost.includes('zadtoo.com');
    const bridgeCooldown = new Map();
    const bridgeSync = async () => {
      const k = cleanRobotKey(readStore('apiKey', normalizedDefaultKey));
      if (!k) return;
      if (isStaticHostingHost) return;
      const nowMs = Date.now();
      if ((bridgeCooldown.get(window.location.origin) || 0) <= nowMs) {
        try {
          const res = await fetch(window.location.origin + '/api/quotex-robot/feed?apiKey=' + encodeURIComponent(k), {
            cache: 'no-store'
          });
          const ct = res.headers.get('content-type') || '';
          if (ct.includes('application/json')) {
            const data = await res.json().catch(() => null);
            if (data && data.authorized === true && typeof GM_setValue === 'function') {
              GM_setValue('zad_robot_live_payload_v5', JSON.stringify({ origin: window.location.origin, ts: Date.now(), key: k, data }));
              return;
            }
          } else {
            bridgeCooldown.set(window.location.origin, Date.now() + 60000);
          }
        } catch (_) {
          bridgeCooldown.set(window.location.origin, Date.now() + 30000);
        }
      }

      if (typeof GM_xmlhttpRequest === 'function') {
        for (const origin of CANDIDATE_ORIGINS) {
          if (!origin || origin === window.location.origin || origin.includes('zadtoo.com') || (bridgeCooldown.get(origin) || 0) > Date.now()) continue;
          const ok = await new Promise((resolve) => {
            GM_xmlhttpRequest({
              method: 'GET',
              url: origin + '/api/quotex-robot/feed?apiKey=' + encodeURIComponent(k),
              headers: { Accept: 'application/json' },
              anonymous: false,
              timeout: 4500,
              onload: (r) => {
                const txt = String(r.responseText || '').trim();
                if (!txt || txt.startsWith('<')) {
                  bridgeCooldown.set(origin, Date.now() + 60000);
                  return resolve(false);
                }
                try {
                  const data = JSON.parse(txt);
                  if (data && data.authorized === true && typeof GM_setValue === 'function') {
                    GM_setValue('zad_robot_live_payload_v5', JSON.stringify({ origin, ts: Date.now(), key: k, data }));
                    return resolve(true);
                  }
                } catch (_) {}
                resolve(false);
              },
              onerror: () => { bridgeCooldown.set(origin, Date.now() + 30000); resolve(false); },
              ontimeout: () => { bridgeCooldown.set(origin, Date.now() + 30000); resolve(false); }
            });
          });
          if (ok) return;
        }
      }
    };
    if (!isStaticHostingHost) {
      bridgeSync();
      setInterval(bridgeSync, 1500);
    }
    if (typeof GM_addValueChangeListener === 'function') {
      try {
        GM_addValueChangeListener('apiKey', () => { bridgeSync(); });
      } catch (_) {}
    }
    window.addEventListener('storage', (ev) => {
      if (ev.key === 'zad_robot_apiKey') bridgeSync();
    });
    return;
  }

  function playTone(type) {
    if (!soundOn) return;
    try {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) return;
      const ctx = new Ctx();
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = type === 'open' ? 'triangle' : 'sine';
      osc.frequency.setValueAtTime(
        type === 'open' ? 880 : type === 'win' ? 1040 : type === 'loss' ? 320 : 660,
        ctx.currentTime
      );
      gain.gain.setValueAtTime(0.14, ctx.currentTime);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start();
      osc.stop(ctx.currentTime + (type === 'open' ? 0.3 : 0.2));
    } catch (_) {}
  }

  function toggleQuran() {
    if (!quranAudio) {
      quranAudio = new Audio('https://backup.qurango.net/radio/maher');
      quranAudio.preload = 'none';
      quranAudio.onplay = () => { isQuranPlaying = true; renderHud(); };
      quranAudio.onpause = () => { isQuranPlaying = false; renderHud(); };
      quranAudio.onerror = () => {
        try {
          quranAudio.src = 'https://qurango.net/radio/maher';
          quranAudio.play().catch(() => {});
        } catch (_) {}
      };
    }
    if (!showQuranBar) {
      showQuranBar = true;
      quranAudio.play().then(() => { isQuranPlaying = true; renderHud(); }).catch(() => { renderHud(); });
    } else if (isQuranPlaying) {
      quranAudio.pause();
    } else {
      quranAudio.play().catch(() => {});
    }
    renderHud();
  }

  function parseHttpDateHeader(headersStr) {
    if (!headersStr) return null;
    const m = String(headersStr).match(/^date:\s*(.+)$/im);
    if (!m) return null;
    const parsed = Date.parse(m[1].trim());
    return Number.isFinite(parsed) && parsed > 1700000000000 ? parsed : null;
  }

  function requestJson(url, method, body, timeoutMs) {
    const reqTimeout = Math.max(1200, Number(timeoutMs) || 4500);
    const reqStartMs = Date.now();
    return new Promise((resolve) => {
      const parseSafe = (status, rawText, serverDateMs, rttHalfMs) => {
        const text = String(rawText || '').trim();
        if (!text) {
          return { ok: false, status, data: null, serverDateMs: serverDateMs || null, rttHalfMs: rttHalfMs || 0, error: status ? ('HTTP ' + status) : 'استجابة فارغة من السيرفر' };
        }
        if (text.startsWith('<')) {
          return { ok: false, status, isHtmlRedirect: true, data: null, serverDateMs: serverDateMs || null, rttHalfMs: rttHalfMs || 0, error: 'HTML_REDIRECT' };
        }
        try {
          const parsed = JSON.parse(text);
          return { ok: status >= 200 && status < 300, status, data: parsed, serverDateMs: serverDateMs || null, rttHalfMs: rttHalfMs || 0, error: parsed?.error?.message || parsed?.error || '' };
        } catch (_) {
          return { ok: false, status, data: null, serverDateMs: serverDateMs || null, rttHalfMs: rttHalfMs || 0, error: 'استجابة غير صالحة من السيرفر (' + status + ')' };
        }
      };

      const hasGmSync = typeof GM_xmlhttpRequest === 'function';
      const hasGmAsync = typeof GM !== 'undefined' && typeof GM.xmlHttpRequest === 'function';

      if (hasGmSync) {
        GM_xmlhttpRequest({
          method: method || 'GET',
          url,
          headers: Object.assign({ Accept: 'application/json' }, body ? { 'Content-Type': 'application/json' } : {}),
          data: body ? JSON.stringify(body) : undefined,
          anonymous: false,
          timeout: reqTimeout,
          onload: (resp) => {
            const sDate = parseHttpDateHeader(resp.responseHeaders);
            const rttHalf = Math.min(600, Math.max(0, Math.round((Date.now() - reqStartMs) / 2)));
            resolve(parseSafe(resp.status, resp.responseText, sDate ? sDate + 500 + rttHalf : null, rttHalf));
          },
          onerror: () => resolve({ ok: false, status: 0, data: null, error: 'تعذر الوصول للخادم' }),
          ontimeout: () => resolve({ ok: false, status: 0, data: null, error: 'انتهت مهلة الاتصال بالسيرفر' })
        });
      } else if (hasGmAsync) {
        GM.xmlHttpRequest({
          method: method || 'GET',
          url,
          headers: Object.assign({ Accept: 'application/json' }, body ? { 'Content-Type': 'application/json' } : {}),
          data: body ? JSON.stringify(body) : undefined,
          anonymous: false,
          timeout: reqTimeout,
          onload: (resp) => {
            const sDate = parseHttpDateHeader(resp.responseHeaders);
            const rttHalf = Math.min(600, Math.max(0, Math.round((Date.now() - reqStartMs) / 2)));
            resolve(parseSafe(resp.status, resp.responseText, sDate ? sDate + 500 + rttHalf : null, rttHalf));
          },
          onerror: () => resolve({ ok: false, status: 0, data: null, error: 'تعذر الوصول للخادم' }),
          ontimeout: () => resolve({ ok: false, status: 0, data: null, error: 'انتهت مهلة الاتصال بالسيرفر' })
        });
      } else {
        const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
        const tId = ctrl ? setTimeout(() => { try { ctrl.abort(); } catch (_) {} }, reqTimeout) : null;
        fetch(url, {
          method: method || 'GET',
          mode: 'cors',
          credentials: 'omit',
          cache: 'no-store',
          signal: ctrl ? ctrl.signal : undefined,
          headers: Object.assign({ Accept: 'application/json' }, body ? { 'Content-Type': 'application/json' } : {}),
          body: body ? JSON.stringify(body) : undefined
        })
          .then(async (r) => {
            const hdrDate = r.headers ? r.headers.get('date') : null;
            const sDate = hdrDate ? Date.parse(hdrDate) : null;
            const rttHalf = Math.min(600, Math.max(0, Math.round((Date.now() - reqStartMs) / 2)));
            return parseSafe(r.status, await r.text(), Number.isFinite(sDate) ? sDate + 500 + rttHalf : null, rttHalf);
          })
          .then((resObj) => { if (tId) clearTimeout(tId); resolve(resObj); })
          .catch(() => {
            if (tId) clearTimeout(tId);
            resolve({
              ok: false,
              status: 0,
              isFetchCorsOrNetwork: true,
              data: null,
              error: 'تعذر الوصول للخادم — تحقق من الاتصال أو رابط السيرفر'
            });
          });
      }
    });
  }

  // Direct Google Cloud Firestore verification fallback (works everywhere with zero server proxy issues)
  const originCooldownUntil = new Map();

  function sha256PureJs(ascii) {
    const rightRotate = (value, amount) => (value >>> amount) | (value << (32 - amount));
    const maxWord = Math.pow(2, 32);
    const words = [];
    const asciiBitLength = ascii.length * 8;
    const hash = [];
    const k = [];
    let primeCounter = 0;
    const isComposite = {};
    for (let candidate = 2; primeCounter < 64; candidate++) {
      if (!isComposite[candidate]) {
        for (let i = 0; i < 313; i += candidate) isComposite[i] = candidate;
        hash[primeCounter] = (Math.pow(candidate, 0.5) * maxWord) | 0;
        k[primeCounter++] = (Math.pow(candidate, 1 / 3) * maxWord) | 0;
      }
    }
    ascii += '\\x80';
    while ((ascii.length % 64) - 56) ascii += '\\x00';
    for (let i = 0; i < ascii.length; i++) {
      const j = ascii.charCodeAt(i);
      words[i >> 2] |= j << (((3 - i) % 4) * 8);
    }
    words[words.length] = (asciiBitLength / maxWord) | 0;
    words[words.length] = asciiBitLength;
    for (let j = 0; j < words.length; ) {
      const w = words.slice(j, (j += 16));
      const oldHash = hash.slice(0);
      for (let i = 0; i < 64; i++) {
        const w15 = w[i - 15];
        const w2 = w[i - 2];
        const a = hash[0];
        const e = hash[4];
        const temp1 =
          hash[7] +
          (rightRotate(e, 6) ^ rightRotate(e, 11) ^ rightRotate(e, 25)) +
          ((e & hash[5]) ^ (~e & hash[6])) +
          k[i] +
          (w[i] =
            i < 16
              ? w[i]
              : (w[i - 16] +
                  (rightRotate(w15, 7) ^ rightRotate(w15, 18) ^ (w15 >>> 3)) +
                  w[i - 7] +
                  (rightRotate(w2, 17) ^ rightRotate(w2, 19) ^ (w2 >>> 10))) |
                0);
        const temp2 =
          (rightRotate(a, 2) ^ rightRotate(a, 13) ^ rightRotate(a, 22)) +
          ((a & hash[1]) ^ (a & hash[2]) ^ (hash[1] & hash[2]));
        hash.unshift((temp1 + temp2) | 0);
        hash[4] = (hash[4] + temp1) | 0;
        hash.pop();
      }
      for (let i = 0; i < 8; i++) hash[i] = (hash[i] + oldHash[i]) | 0;
    }
    let result = '';
    for (let i = 0; i < 8; i++) {
      for (let j = 3; j + 1; j--) {
        const b = (hash[i] >> (j * 8)) & 255;
        result += (b < 16 ? '0' : '') + b.toString(16);
      }
    }
    return result;
  }

  async function sha256KeyHex(keyVal) {
    const clean = cleanRobotKey(keyVal);
    if (!clean) return '';
    try {
      if (window.crypto && window.crypto.subtle) {
        const buf = new TextEncoder().encode(clean);
        const dig = await window.crypto.subtle.digest('SHA-256', buf);
        return Array.from(new Uint8Array(dig)).map(b => b.toString(16).padStart(2, '0')).join('');
      }
    } catch (_) {}
    const utf8 = unescape(encodeURIComponent(clean));
    return sha256PureJs(utf8);
  }

  function decodeFsVal(val) {
    if (!val || typeof val !== 'object') return undefined;
    if ('nullValue' in val) return null;
    if ('booleanValue' in val) return Boolean(val.booleanValue);
    if ('integerValue' in val) return Number(val.integerValue);
    if ('doubleValue' in val) return Number(val.doubleValue);
    if ('stringValue' in val) return String(val.stringValue);
    if ('timestampValue' in val) return String(val.timestampValue);
    if ('arrayValue' in val) {
      const arr = Array.isArray(val.arrayValue?.values) ? val.arrayValue.values : [];
      return arr.map(decodeFsVal);
    }
    if ('mapValue' in val) {
      const f = val.mapValue?.fields || {};
      const o = {};
      for (const k of Object.keys(f)) o[k] = decodeFsVal(f[k]);
      return o;
    }
    return undefined;
  }

  function decodeFsDoc(json) {
    if (!json || !json.fields) return null;
    const o = {};
    for (const k of Object.keys(json.fields)) o[k] = decodeFsVal(json.fields[k]);
    return o;
  }

  function getCairoSched() {
    const now = new Date();
    const dUtc = now.getUTCDay();
    const hUtc = now.getUTCHours();
    const marketOpen = !(dUtc === 6 || (dUtc === 5 && hUtc >= 21) || (dUtc === 0 && hUtc < 21));
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Africa/Cairo',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false
    }).formatToParts(now);
    const m = {};
    for (const p of parts) {
      if (p.type !== 'literal') m[p.type] = p.value;
    }
    const todayStr = \`\${m.year}-\${m.month}-\${m.day}\`;
    const mins = (Number(m.hour) % 24) * 60 + Number(m.minute);
    const inMorningWindow = mins >= 10 * 60 + 30 && mins < 13 * 60;
    const inMorningWarmup = mins >= 10 * 60 + 30 && mins < 10 * 60 + 38;
    const inEveningVipWindow = mins >= 16 * 60 + 30 && mins < 19 * 60;
    const inEveningWarmup = mins >= 16 * 60 + 30 && mins < 16 * 60 + 40;
    const inTradingWindow = inMorningWindow || inEveningVipWindow;

    let sessionStatusMsg = 'ساعات التداول نشطة';
    let sessionLockReason = '';
    if (!inTradingWindow) {
      if (mins < 10 * 60 + 30) {
        sessionLockReason = 'تبدأ الجلسة الصباحية يومياً الساعة 10:30 صباحاً بتوقيت القاهرة.';
        sessionStatusMsg = 'الروبوت بانتظار الجلسة الصباحية 10:30 ص بتوقيت القاهرة';
      } else if (mins < 16 * 60 + 30) {
        sessionLockReason = 'انتهت الجلسة الصباحية — تبدأ الجلسة المسائية VIP الساعة 04:30 عصراً بتوقيت القاهرة.';
        sessionStatusMsg = 'الروبوت بانتظار موعد الجلسة المسائية 04:30 م بتوقيت القاهرة';
      } else {
        sessionLockReason = 'انتهت جلسات اليوم — تبدأ الجلسة الصباحية غداً الساعة 10:30 صباحاً بتوقيت القاهرة.';
        sessionStatusMsg = 'انتهت جلسات اليوم — نلتقي غداً الساعة 10:30 ص بتوقيت القاهرة';
      }
    } else if (inMorningWarmup) {
      const rem = Math.max(1, (10 * 60 + 38) - mins);
      sessionStatusMsg = \`جاري مسح الأزواج المعتمدة (استعداد \${rem} د) — الجلسة الصباحية\`;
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
      inEveningWarmup,
      inTradingWindow,
      sessionStatusMsg,
      sessionLockReason
    };
  }

  let firestoreQuotaBackoffUntilMs = 0;
  let lastFsFeedPollAtMs = 0;
  let cachedFsFeedResult = null;
  let cachedFsLicMem = readStore('cachedLicV6', null);

  async function fetchDirectFromFirestore(keyStr, forceRefresh) {
    if (!FIRESTORE_REST_BASE || !FIREBASE_WEB_KEY) return null;
    if (!forceRefresh && Date.now() < firestoreQuotaBackoffUntilMs) {
      return cachedFsFeedResult;
    }
    const keyHash = await sha256KeyHex(keyStr);
    if (!keyHash) return null;

    const sched = getCairoSched();
    const nowMs = Date.now();
    const secNow = new Date(nowMs + serverOffsetMs).getSeconds();
    const hasPendingSticky = Boolean(activeTradeStickySig && activeTradeStickySig.status === 'PENDING');
    const isDispatchWindow = secNow >= 47 || secNow <= 4;

    let minFeedIntervalMs = 60000;
    if (!sched.marketOpen) {
      minFeedIntervalMs = 300000;
    } else if (!sched.inTradingWindow) {
      minFeedIntervalMs = 60000;
    } else if (sched.inMorningWarmup || sched.inEveningWarmup) {
      minFeedIntervalMs = 15000;
    } else if (isDispatchWindow) {
      minFeedIntervalMs = 800;
    } else if (hasPendingSticky) {
      minFeedIntervalMs = 1800;
    } else {
      minFeedIntervalMs = 10000;
    }

    if (!forceRefresh && cachedFsFeedResult && (nowMs - lastFsFeedPollAtMs) < minFeedIntervalMs) {
      return cachedFsFeedResult;
    }

    const licCacheValid = Boolean(
      !forceRefresh &&
      cachedFsLicMem &&
      cachedFsLicMem.keyHash === keyHash &&
      cachedFsLicMem.doc &&
      cachedFsLicMem.doc.status === 'ACTIVE' &&
      cachedFsLicMem.doc.active !== false &&
      String(cachedFsLicMem.doc.expiryDate || '') >= sched.todayStr &&
      (nowMs - Number(cachedFsLicMem.fetchedAtMs || 0)) < 30 * 60 * 1000
    );

    const licUrl = \`\${FIRESTORE_REST_BASE}/robot_licenses/\${keyHash}?key=\${encodeURIComponent(FIREBASE_WEB_KEY)}\`;
    const feedUrl = \`\${FIRESTORE_REST_BASE}/robot_feed/live?key=\${encodeURIComponent(FIREBASE_WEB_KEY)}\`;

    let licResp = null;
    let feedResp = null;
    if (licCacheValid) {
      feedResp = await requestJson(feedUrl, 'GET');
    } else {
      [licResp, feedResp] = await Promise.all([
        requestJson(licUrl, 'GET'),
        requestJson(feedUrl, 'GET')
      ]);
    }

    if ((licResp && licResp.status === 429) || (feedResp && feedResp.status === 429)) {
      firestoreQuotaBackoffUntilMs = Date.now() + 90000;
      if (cachedFsFeedResult && cachedFsFeedResult.authorized) {
        return cachedFsFeedResult;
      }
      return null;
    }

    if ((!licResp || licResp.status === 0) && (!feedResp || feedResp.status === 0)) {
      return null;
    }
    if (licResp && (licResp.status === 404 || (!licResp.ok && licResp.status === 403))) {
      cachedFsLicMem = null;
      writeStore('cachedLicV6', null);
      return {
        ok: false,
        authorized: false,
        error: 'مفتاح الروبوت أو رقم حساب البروكر غير مسجل أو غير مصادق عليه من المشرف.'
      };
    }

    const licDoc = licCacheValid
      ? cachedFsLicMem.doc
      : (licResp && licResp.ok ? decodeFsDoc(licResp.data) : null);
    if (!licDoc) return null;

    if (!licCacheValid && licDoc) {
      cachedFsLicMem = { keyHash, fetchedAtMs: Date.now(), doc: licDoc };
      writeStore('cachedLicV6', cachedFsLicMem);
    }

    if (licDoc.status === 'PENDING') {
      return { ok: false, authorized: false, error: 'حسابك قيد المراجعة وبانتظار مصادقة المشرف وتحديد خطتك وصلاحيتها.' };
    }
    if (licDoc.status === 'BANNED' || licDoc.active === false) {
      return { ok: false, authorized: false, error: 'تم إيقاف صلاحية الروبوت لهذا الحساب من قِبل المشرف.' };
    }
    const expDate = String(licDoc.expiryDate || '').trim();
    if (!expDate || !/^\\d{4}-\\d{2}-\\d{2}$/.test(expDate)) {
      return { ok: false, authorized: false, error: 'لم يحدد المشرف مدة صلاحية الخطة لهذا الحساب بعد.' };
    }
    if (expDate < sched.todayStr) {
      return { ok: false, authorized: false, error: \`انتهت مدة صلاحية خطتك بتاريخ (\${expDate}). يرجى مراجعة المشرف لتجديد الاشتراك.\` };
    }

    const diffMs = new Date(\`\${expDate}T23:59:59Z\`).getTime() - Date.now();
    const daysLeft = Math.max(0, Math.ceil(diffMs / 86400000));

    const feedDoc = feedResp && feedResp.ok ? decodeFsDoc(feedResp.data) : null;
    let feedMeta = {};
    if (feedDoc && typeof feedDoc.payload === 'string') {
      try { feedMeta = JSON.parse(feedDoc.payload) || {}; } catch (_) {}
    }

    const normalizeFsSig = (rawSig, tfExpected) => {
      if (!rawSig || !rawSig.id || !sched.marketOpen) return null;
      const sigTf = (Number(rawSig.expirySeconds) === 300 || /\\bM5\\b|5\\s*دق/i.test(String(rawSig.timeframe || ''))) ? 'M5' : 'M1';
      if (tfExpected && sigTf !== tfExpected) return null;
      const durSec = sigTf === 'M5' ? 300 : 60;
      const maxAgeSec = sigTf === 'M5' ? 420 : 180;
      const maxLeadSec = sigTf === 'M5' ? 360 : 180;
      const minDiffSec = sigTf === 'M5' ? -305 : -65;
      const nowSec = Math.floor(Date.now() / 1000);
      const targetSec = Number(rawSig.targetEntryTimestamp || 0);
      const ageSec = rawSig.createdAt ? Math.floor((Date.now() - new Date(rawSig.createdAt).getTime()) / 1000) : 0;
      const isFreshPending = rawSig.status === 'PENDING' && ageSec <= maxAgeSec && (!targetSec || (targetSec - nowSec >= minDiffSec && targetSec - nowSec <= maxLeadSec));
      const isRecentResult = (rawSig.status === 'WIN' || rawSig.status === 'LOSS' || rawSig.status === 'DRAW') && targetSec > 0 && nowSec - (targetSec + durSec) >= 0 && nowSec - (targetSec + durSec) <= 18;
      if (isFreshPending || isRecentResult) {
        return Object.assign({}, rawSig, {
          timeframe: sigTf === 'M5' ? 'M5 (5 دقائق)' : 'M1 (1 دقيقة)',
          expirySeconds: durSec,
          secondsUntilEntry: targetSec ? Math.round(targetSec - nowSec) : 0
        });
      }
      return null;
    };

    const rawSigM1 = feedMeta.activeSignalM1 || (!feedMeta.activeSignalM5 ? (feedMeta.activeSignal || feedDoc?.signal) : null);
    const rawSigM5 = feedMeta.activeSignalM5 || (feedMeta.activeSignal && Number(feedMeta.activeSignal.expirySeconds) === 300 ? feedMeta.activeSignal : null);
    const activeSignalM1 = normalizeFsSig(rawSigM1, 'M1');
    const activeSignalM5 = normalizeFsSig(rawSigM5, 'M5');
    const activeSignal = selectedTimeframe === 'M5' ? activeSignalM5 : activeSignalM1;

    const feedAgeMs = feedDoc?.updatedAt ? (Date.now() - new Date(feedDoc.updatedAt).getTime()) : Infinity;
    const useFeedSess = feedAgeMs < 720000 && typeof feedMeta.isTradingHours === 'boolean';
    const isTradingHours = useFeedSess ? Boolean(feedMeta.isTradingHours) : sched.inTradingWindow;
    const isLockedOutsideHours = useFeedSess ? Boolean(feedMeta.isLockedOutsideHours) : !sched.inTradingWindow;

    const cloudDateMs = (feedResp && feedResp.serverDateMs) || (licResp && licResp.serverDateMs) || null;
    const hasRecentExpressSync = Date.now() - lastExpressClockSyncMs < 120000;
    const cloudOffsetCandidate = cloudDateMs ? (cloudDateMs - Date.now()) : serverOffsetMs;
    const skewedCloudClock = Boolean(!hasRecentExpressSync && cloudDateMs && Math.abs(cloudOffsetCandidate - serverOffsetMs) >= 400);

    const payloadOut = {
      ok: true,
      authorized: true,
      source: 'cloud_firestore',
      clockSynced: skewedCloudClock,
      serverEpochMs: skewedCloudClock ? cloudDateMs : undefined,
      marketOpen: sched.marketOpen,
      isTradingHours,
      isLockedOutsideHours,
      lockReason: useFeedSess ? (feedMeta.lockReason || '') : sched.sessionLockReason,
      isWarmup: useFeedSess ? Boolean(feedMeta.isWarmup) : sched.inMorningWarmup,
      tradingHoursMessage: useFeedSess ? (feedMeta.tradingHoursMessage || '') : sched.sessionStatusMsg,
      member: {
        name: licDoc.memberLabel || 'عضو ZAD FX',
        status: licDoc.status,
        expiryDate: expDate,
        daysLeft,
        defaultMode: licDoc.defaultMode || 'AUTO',
        tradeStakeUsd: Number(licDoc.tradeStake) || 5
      },
      allowedPairs: Array.isArray(feedMeta.allowedPairs) && feedMeta.allowedPairs.length > 0 ? feedMeta.allowedPairs : PERMANENT_SIX_PAIRS,
      timeframeMode: feedMeta.timeframeMode === 'M5' ? 'M5' : feedMeta.timeframeMode === 'M1' ? 'M1' : 'BOTH',
      activeSignal,
      activeSignalM1,
      activeSignalM5
    };
    lastFsFeedPollAtMs = Date.now();
    cachedFsFeedResult = payloadOut;
    return payloadOut;
  }

  function buildUniqueSelector(el) {
    if (!el || el === document.body) return '';
    if (el.id) return '#' + CSS.escape(el.id);
    const parts = [];
    let cur = el;
    let depth = 0;
    while (cur && cur.nodeType === 1 && depth < 5) {
      let part = cur.tagName.toLowerCase();
      if (cur.classList && cur.classList.length > 0) {
        const cls = Array.from(cur.classList).filter(c => !c.startsWith('hover') && !c.startsWith('active')).slice(0, 2);
        if (cls.length) part += '.' + cls.map(c => CSS.escape(c)).join('.');
      }
      const parent = cur.parentElement;
      if (parent) {
        const sameTag = Array.from(parent.children).filter(ch => ch.tagName === cur.tagName);
        if (sameTag.length > 1) {
          part += ':nth-of-type(' + (sameTag.indexOf(cur) + 1) + ')';
        }
      }
      parts.unshift(part);
      cur = cur.parentElement;
      depth++;
    }
    return parts.join(' > ');
  }

  function simulateRealClick(el) {
    if (!el) return false;
    try {
      const rect = el.getBoundingClientRect ? el.getBoundingClientRect() : { left: 0, top: 0, width: 0, height: 0 };
      const cx = Math.round(rect.left + rect.width / 2);
      const cy = Math.round(rect.top + rect.height / 2);
      const common = { bubbles: true, cancelable: true, view: window, clientX: cx, clientY: cy, button: 0 };
      if (typeof PointerEvent === 'function') {
        el.dispatchEvent(new PointerEvent('pointerdown', Object.assign({ pointerId: 1, pointerType: 'mouse', isPrimary: true }, common)));
      }
      el.dispatchEvent(new MouseEvent('mousedown', common));
      if (typeof PointerEvent === 'function') {
        el.dispatchEvent(new PointerEvent('pointerup', Object.assign({ pointerId: 1, pointerType: 'mouse', isPrimary: true }, common)));
      }
      el.dispatchEvent(new MouseEvent('mouseup', common));
      if (typeof el.click === 'function') {
        el.click();
      } else {
        el.dispatchEvent(new MouseEvent('click', common));
      }
      return true;
    } catch (_) {
      try {
        if (typeof el.click === 'function') {
          el.click();
          return true;
        }
      } catch (_e) {}
      return false;
    }
  }

  function parseRgbColor(str) {
    if (!str) return null;
    const m = String(str).match(/rgba?\\(\\s*(\\d+)\\s*,\\s*(\\d+)\\s*,\\s*(\\d+)/i);
    if (!m) return null;
    return { r: Number(m[1]), g: Number(m[2]), b: Number(m[3]) };
  }

  function isZadHudEl(el) {
    if (!el || !el.closest) return false;
    return Boolean(el.closest('#zad-fx-floating-hud') || el.closest('#zad-fx-detached-panel'));
  }

  function analyzeTradeButtonCandidate(el) {
    if (!el || el.nodeType !== 1) return null;
    if (isZadHudEl(el)) return null;
    if (el.disabled || el.getAttribute('aria-disabled') === 'true') return null;
    if (el.offsetParent === null) return null;
    const rect = el.getBoundingClientRect ? el.getBoundingClientRect() : { left: 0, top: 0, width: 0, height: 0 };
    if (rect.width < 22 || rect.height < 16) return null;

    const rawTxt = (el.textContent || '').replace(/\\s+/g, ' ').trim();
    const lowerTxt = rawTxt.toLowerCase();
    const aria = ((el.getAttribute('aria-label') || '') + ' ' + (el.getAttribute('title') || '')).trim().toLowerCase();
    const cls = (typeof el.className === 'string' ? el.className : '').toLowerCase();

    if (lowerTxt.length > 48) return null;
    if (/sell\\s*now|cash\\s*out|cancel|close|deposit|withdraw|history|switch|pending|بيع\\s*الآن|إيداع|سحب|إلغاء|إغلاق/i.test(lowerTxt)) {
      return null;
    }

    const callTextRe = /(?:^|\\b)(buy|up|call|higher)(?:\\b|$)|شراء|صعود/i;
    const putTextRe = /(?:^|\\b)(sell|down|put|lower)(?:\\b|$)|بيع|هبوط/i;
    const hasCallText = callTextRe.test(lowerTxt) || callTextRe.test(aria);
    const hasPutText = putTextRe.test(lowerTxt) || putTextRe.test(aria);

    const hasCallClass = /(?:^|[\\s_-])(call|up|buy|success|green)(?:$|[\\s_-])/i.test(cls);
    const hasPutClass = /(?:^|[\\s_-])(put|down|sell|danger|red)(?:$|[\\s_-])/i.test(cls);

    let bg = null;
    try {
      bg = parseRgbColor(window.getComputedStyle(el).backgroundColor);
    } catch (_) {}
    const isGreen = Boolean(bg && (bg.g - bg.r >= 25) && bg.g >= 90);
    const isRed = Boolean(bg && (bg.r - bg.g >= 25) && bg.r >= 110);

    return {
      el,
      rect,
      rawTxt,
      lowerTxt,
      hasCallText,
      hasPutText,
      hasCallClass,
      hasPutClass,
      isGreen,
      isRed
    };
  }

  function isCandidateValidForDirection(meta, direction) {
    if (!meta) return false;
    if (direction === 'CALL') {
      if (meta.hasPutText || meta.hasPutClass || meta.isRed) return false;
      return meta.hasCallText || meta.hasCallClass || meta.isGreen;
    }
    if (meta.hasCallText || meta.hasCallClass || meta.isGreen) return false;
    return meta.hasPutText || meta.hasPutClass || meta.isRed;
  }

  function findTradeButton(direction) {
    const isCall = direction === 'CALL';
    const pinnedSel = isCall ? pinnedCallSelector : pinnedPutSelector;
    const otherPinnedSel = isCall ? pinnedPutSelector : pinnedCallSelector;
    let otherPinnedEl = null;
    if (otherPinnedSel) {
      try {
        otherPinnedEl = document.querySelector(otherPinnedSel);
      } catch (_) {}
    }

    if (pinnedSel) {
      try {
        const pinnedEl = document.querySelector(pinnedSel);
        if (pinnedEl && !isZadHudEl(pinnedEl)) {
          const meta = analyzeTradeButtonCandidate(pinnedEl);
          if (meta && pinnedEl !== otherPinnedEl && isCandidateValidForDirection(meta, direction)) {
            return pinnedEl;
          }
          // Auto-heal corrupted or inverted manual pin so it never fires the wrong direction
          if (meta && (!isCandidateValidForDirection(meta, direction) || pinnedEl === otherPinnedEl)) {
            if (isCall) {
              pinnedCallSelector = '';
              writeStore('pinnedCallSel', '');
            } else {
              pinnedPutSelector = '';
              writeStore('pinnedPutSel', '');
            }
          }
        }
      } catch (_) {}
    }

    const allBtns = Array.from(document.querySelectorAll('button, [role="button"]'));
    const metas = [];
    for (const b of allBtns) {
      const m = analyzeTradeButtonCandidate(b);
      if (m) metas.push(m);
    }

    const callMetas = metas.filter(m => isCandidateValidForDirection(m, 'CALL'));
    const putMetas = metas.filter(m => isCandidateValidForDirection(m, 'PUT'));
    const targetList = isCall ? callMetas : putMetas;
    const oppositeList = isCall ? putMetas : callMetas;

    const dealSelectors = isCall
      ? ['.call-btn', '.deal-button--up', '[data-test="deal-up"]', '.button-call-wrap button', '.section-deal__button--up', '.section-deal__success button', 'button.button--success']
      : ['.put-btn', '.deal-button--down', '[data-test="deal-down"]', '.button-put-wrap button', '.section-deal__button--down', '.section-deal__danger button', 'button.button--danger'];

    let bestEl = null;
    let bestScore = -1;

    for (const m of targetList) {
      let score = 0;
      const exactLabel = isCall ? /^(buy|up|call|higher|شراء|صعود)$/i : /^(sell|down|put|lower|بيع|هبوط)$/i;
      if (exactLabel.test(m.lowerTxt)) score += 120;
      else if (isCall ? m.hasCallText : m.hasPutText) score += 85;
      if (isCall ? m.isGreen : m.isRed) score += 70;
      if (isCall ? m.hasCallClass : m.hasPutClass) score += 45;
      if (m.el.closest('[class*="deal"], [class*="trade"], aside, .sidebar')) score += 35;
      if (m.rect.left >= (window.innerWidth || 800) * 0.5) score += 20;

      for (const ds of dealSelectors) {
        try {
          if (m.el.matches(ds)) { score += 30; break; }
        } catch (_) {}
      }

      // Bonus if paired vertically with the opposite button in the same deal column (Buy above Sell)
      for (const opp of oppositeList) {
        if (Math.abs(opp.rect.left - m.rect.left) <= 60) {
          if (isCall && m.rect.top < opp.rect.top) score += 50;
          if (!isCall && m.rect.top > opp.rect.top) score += 50;
          break;
        }
      }

      if (score > bestScore) {
        bestScore = score;
        bestEl = m.el;
      }
    }

    return bestEl;
  }

  function getDealPanelBounds() {
    const winW = window.innerWidth || 1200;
    const buyEl = findTradeButton('CALL');
    const sellEl = findTradeButton('PUT');
    const ref = buyEl || sellEl;
    if (ref && ref.getBoundingClientRect) {
      const r = ref.getBoundingClientRect();
      if (r.width > 0 && r.height > 0) {
        if (r.left < winW * 0.45) {
          return { side: 'left', left: 0, right: Math.max(r.right + 20, winW * 0.22) };
        }
        return { side: 'right', left: Math.max(0, r.left - 16), right: winW };
      }
    }
    let isRtl = false;
    try {
      isRtl = (document.documentElement && document.documentElement.dir === 'rtl') ||
        (document.body && window.getComputedStyle(document.body).direction === 'rtl');
    } catch (_) {}
    if (isRtl) {
      return { side: 'left', left: 0, right: winW * 0.24 };
    }
    return { side: 'right', left: winW * 0.78, right: winW };
  }

  function isRectInDealPanel(rect, pad) {
    if (!rect) return false;
    const b = getDealPanelBounds();
    const p = Number(pad || 0);
    if (b.side === 'left') {
      return rect.right <= b.right + p;
    }
    return rect.left >= b.left - p;
  }

  function getCurrentActivePairOnQuotex() {
    // 1. Check active tab selectors in top bar (top <= 240)
    const activeNodes = Array.from(document.querySelectorAll('.tab.active, [role="tab"][aria-selected="true"], [class*="active"], [class*="Active"]'));
    for (const node of activeNodes) {
      if (!node || isZadHudEl(node) || node.offsetParent === null) continue;
      if (isInsideTradeHistoryList(node)) continue;
      const rect = node.getBoundingClientRect ? node.getBoundingClientRect() : null;
      if (!rect || rect.top < 0 || rect.top > 240) continue;
      const txt = normalizeQuotexText(node.textContent || '');
      if (!txt || txt.length > 52 || txt.includes('OTC')) continue;
      const m = txt.match(/([A-Z]{3}\\s*\\/\\s*[A-Z]{3})/g);
      if (m && m.length === 1) return m[0].replace(/\\s+/g, '');
    }

    // 2. Check Quotex deal panel header on either side (right in LTR, left in Arabic RTL)
    const panelNodes = Array.from(document.querySelectorAll('div, span, p, a, button'));
    for (const node of panelNodes) {
      if (!node || isZadHudEl(node) || node.offsetParent === null) continue;
      if (isInsideTradeHistoryList(node)) continue;
      const rect = node.getBoundingClientRect ? node.getBoundingClientRect() : null;
      if (!rect || !isRectInDealPanel(rect, 24) || rect.top < 45 || rect.top > 260 || rect.height > 80) continue;
      const txt = normalizeQuotexText(node.textContent || '');
      if (!txt || txt.length > 40 || txt.includes('OTC')) continue;
      const m = txt.match(/^([A-Z]{3}\\s*\\/\\s*[A-Z]{3})(?:\\s+\\+?\\d{1,3}%)?(?:\\s+[+-]?\\d+(?:\\.\\d+)?\\s*\\$)?$/);
      if (m) return m[1].replace(/\\s+/g, '');
    }

    // 3. Fallback: check top-bar tab carrying live $ badge (Quotex only puts "$ amount" badge on the active tab)
    for (const node of panelNodes) {
      if (!node || isZadHudEl(node) || node.offsetParent === null) continue;
      if (isInsideTradeHistoryList(node)) continue;
      const rect = node.getBoundingClientRect ? node.getBoundingClientRect() : null;
      if (!rect || rect.top < 0 || rect.top > 175 || rect.height > 110) continue;
      const txt = normalizeQuotexText(node.textContent || '');
      if (!txt || txt.length > 52 || txt.includes('OTC') || !txt.includes('$')) continue;
      const m = txt.match(/([A-Z]{3}\\s*\\/\\s*[A-Z]{3})/g);
      if (m && m.length === 1) return m[0].replace(/\\s+/g, '');
    }
    return '';
  }

  function normalizeQuotexText(v) {
    return String(v || '')
      .replace(/[\\u200B-\\u200F\\u202A-\\u202E\\uFEFF\\u00A0]+/g, ' ')
      .replace(/\\s+/g, ' ')
      .trim()
      .toUpperCase();
  }

  function isInsideTradeHistoryList(el) {
    if (!el || !el.closest) return false;
    return Boolean(
      el.closest('[class*="trades-list" i], [class*="deals-list" i], [class*="history" i], [class*="open-trades" i], [class*="closed-trades" i], [class*="trade-list" i]')
    );
  }

  function extractSinglePairFromText(txt) {
    const clean = normalizeQuotexText(txt);
    if (!clean || clean.includes('OTC')) return '';
    const slashMatches = clean.match(/[A-Z]{3}\\s*\\/\\s*[A-Z]{3}/g);
    if (slashMatches) {
      if (slashMatches.length !== 1) return '';
      return slashMatches[0].replace(/\\s+/g, '');
    }
    return '';
  }

  function extractPayoutPercentFromText(txt) {
    const raw = normalizeQuotexText(txt);
    if (!raw || raw.length > 90) return null;
    const match = raw.match(/(?:\\+\\s*)?(\\d{2,3})\\s*%/);
    if (!match) return null;
    const val = Number(match[1]);
    if (!Number.isFinite(val) || val < 20 || val > 100) return null;
    return Math.round(val);
  }

  function isPairActiveOnQuotex(cleanPair, compactPair) {
    const cur = getCurrentActivePairOnQuotex();
    if (cur) {
      return cur === cleanPair || cur.replace('/', '') === compactPair;
    }
    return false;
  }

  function findTopAssetTabsBar() {
    const candidates = Array.from(document.querySelectorAll('a, button, div, span, li, [role="tab"]'));
    let anchorTab = null;
    let bestAnchorScore = -1;
    for (const el of candidates) {
      if (!el || isZadHudEl(el) || isInsideTradeHistoryList(el)) continue;
      if (el.offsetParent === null) continue;
      const rect = el.getBoundingClientRect ? el.getBoundingClientRect() : null;
      if (!rect || rect.top < 0 || rect.top > 180 || rect.height < 14 || rect.height > 110 || rect.width < 32 || rect.width > 340) continue;
      const txt = normalizeQuotexText(el.textContent || '');
      if (!txt || txt.length > 52 || txt.includes('OTC')) continue;
      const pair = extractSinglePairFromText(txt);
      if (!pair) continue;
      const hasPct = extractPayoutPercentFromText(txt) !== null;
      const score = (hasPct ? 100 : 20) + (rect.top <= 135 ? 40 : 0) - Math.round(txt.length / 4);
      if (score > bestAnchorScore) {
        bestAnchorScore = score;
        anchorTab = el;
      }
    }
    if (!anchorTab) return null;
    let cur = anchorTab.parentElement;
    let bar = null;
    let steps = 0;
    while (cur && cur !== document.body && steps < 6) {
      if (isZadHudEl(cur) || isInsideTradeHistoryList(cur)) break;
      const cRect = cur.getBoundingClientRect ? cur.getBoundingClientRect() : null;
      if (!cRect || cRect.height > 190 || cRect.top > 185) break;
      const cTxt = normalizeQuotexText(cur.textContent || '');
      const matches = cTxt.match(/[A-Z]{3}\\s*\\/\\s*[A-Z]{3}/g) || [];
      const uniq = new Set(matches.map(m => m.replace(/\\s+/g, '')));
      if (uniq.size >= 2) {
        bar = cur;
        // Walk up one more level if parent is still a compact tabs wrapper holding even more tabs
        const nextParent = cur.parentElement;
        if (nextParent && nextParent !== document.body && !isZadHudEl(nextParent) && !isInsideTradeHistoryList(nextParent)) {
          const nRect = nextParent.getBoundingClientRect ? nextParent.getBoundingClientRect() : null;
          if (nRect && nRect.height <= 190 && nRect.top <= 185) {
            const nMatches = normalizeQuotexText(nextParent.textContent || '').match(/[A-Z]{3}\\s*\\/\\s*[A-Z]{3}/g) || [];
            const nUniq = new Set(nMatches.map(m => m.replace(/\\s+/g, '')));
            if (nUniq.size > uniq.size) {
              bar = nextParent;
            }
          }
        }
        break;
      }
      cur = cur.parentElement;
      steps++;
    }
    return bar;
  }

  function collectTopAssetTabs() {
    const results = [];
    const byPairBest = new Map();
    const bar = findTopAssetTabsBar();
    const scopeNodes = bar
      ? Array.from(bar.querySelectorAll('a, button, div, span, li, p, [role="tab"], [role="button"]'))
      : Array.from(document.querySelectorAll('a, button, div, span, li, p, [role="tab"], [role="button"]'));

    for (const el of scopeNodes) {
      if (!el || isZadHudEl(el) || isInsideTradeHistoryList(el)) continue;
      const clsStr = String(el.className || '');
      if (el.closest('[class*="close" i], [class*="remove" i]') || /close|remove|delete/i.test(clsStr)) continue;

      const txt = normalizeQuotexText(el.textContent || '');
      if (!txt || txt.length < 6 || txt.length > 56 || txt.includes('OTC')) continue;
      const pair = extractSinglePairFromText(txt);
      if (!pair) continue;

      const rect = el.getBoundingClientRect ? el.getBoundingClientRect() : null;
      // When inside the identified top tabs bar, allow horizontally scrolled / edge tabs on both LTR & RTL!
      if (!bar) {
        if (el.offsetParent === null) continue;
        if (!rect || rect.top < 0 || rect.top > 175 || rect.height < 12 || rect.height > 110 || rect.width < 24 || rect.width > 360) continue;
        if (isRectInDealPanel(rect, 0) && rect.top >= 145) continue;
      } else {
        if (!rect || (rect.width === 0 && rect.height === 0)) {
          if (el.offsetParent === null) continue;
        }
        if (rect && (rect.height > 140 || rect.width > 380)) continue;
      }

      // Walk UP to the outermost single-pair clickable tab element inside the same bar
      let target = el;
      let cur = el.parentElement;
      let steps = 0;
      while (cur && cur !== document.body && cur !== bar && steps < 4) {
        if (isZadHudEl(cur) || isInsideTradeHistoryList(cur)) break;
        const cTxt = normalizeQuotexText(cur.textContent || '');
        const cMatches = cTxt.match(/[A-Z]{3}\\s*\\/\\s*[A-Z]{3}/g) || [];
        const cUniq = new Set(cMatches.map(m => m.replace(/\\s+/g, '')));
        const cRect = cur.getBoundingClientRect ? cur.getBoundingClientRect() : null;
        if (!cTxt || cTxt.length > 60 || cTxt.includes('OTC') || cUniq.size > 1 || (cRect && (cRect.height > 120 || cRect.width > 360))) {
          break;
        }
        target = cur;
        if (cur.matches('a, button, [role="tab"], [role="button"]')) break;
        cur = cur.parentElement;
        steps++;
      }

      const tabTxt = normalizeQuotexText(target.textContent || '');
      let pct = extractPayoutPercentFromText(tabTxt);
      if (pct === null && target.parentElement && target.parentElement !== bar && !isZadHudEl(target.parentElement)) {
        const pTxt = normalizeQuotexText(target.parentElement.textContent || '');
        const pUniq = new Set((pTxt.match(/[A-Z]{3}\\s*\\/\\s*[A-Z]{3}/g) || []).map(m => m.replace(/\\s+/g, '')));
        if (pTxt.length <= 64 && !pTxt.includes('OTC') && pUniq.size <= 1) {
          pct = extractPayoutPercentFromText(pTxt);
        }
      }

      const tRect = target.getBoundingClientRect ? target.getBoundingClientRect() : rect;
      let cursorVal = '';
      try { cursorVal = window.getComputedStyle(target).cursor || ''; } catch (_) {}

      let score = 100 - Math.min(80, txt.length);
      if (bar) score += 100;
      if (tRect && tRect.top >= 0 && tRect.top <= 165) score += 100;
      if (pct !== null) score += 95;
      if (cursorVal === 'pointer') score += 45;
      if (target.matches('a, button, [role="tab"], [role="button"]')) score += 40;
      if (tRect && tRect.width >= 60 && tRect.height >= 24) score += 20;

      const prev = byPairBest.get(pair);
      if (!prev || score > prev.score || (prev.payout === null && pct !== null)) {
        byPairBest.set(pair, {
          pair,
          compactPair: pair.replace('/', ''),
          bestTab: target,
          bestInner: el,
          payout: pct !== null ? pct : (prev ? prev.payout : null),
          score
        });
      }
    }

    for (const item of byPairBest.values()) {
      results.push(item);
      if (item.payout !== null) {
        cachedPairPayoutMap.set(item.pair, item.payout);
      }
    }
    return results;
  }

  function getOpenPairsSetOnQuotex() {
    const openSet = new Set();
    const tabs = collectTopAssetTabs();
    for (const t of tabs) {
      openSet.add(t.pair);
    }
    return openSet;
  }

  function findPairTabOnQuotex(assetName) {
    if (!assetName) return null;
    const cleanPair = String(assetName).replace(/\\s*\\(OTC\\)/gi, '').trim().toUpperCase();
    const compactPair = cleanPair.replace('/', '');

    // 1) Primary: container-aware top tab bar lookup (handles edge/scrolled asset tabs cleanly)
    const barTabs = collectTopAssetTabs();
    const matchedBarTab = barTabs.find(t => t.pair === cleanPair || t.compactPair === compactPair);
    if (matchedBarTab) {
      return {
        bestTab: matchedBarTab.bestTab,
        bestInner: matchedBarTab.bestInner,
        cleanPair,
        compactPair,
        payout: matchedBarTab.payout
      };
    }

    // 2) Secondary fallback: full document scan excluding trade history lists
    const pairRegex = new RegExp('(?:^|[^A-Z0-9])' + cleanPair.replace('/', '\\\\s*\\\\/\\\\s*') + '(?:[^A-Z0-9]|$)');
    const rawNodes = Array.from(document.querySelectorAll('div, a, button, span, li, p, [role="tab"], [role="button"]'));

    let bestTab = null;
    let bestInner = null;
    let bestScore = -1;
    let bestPayout = null;

    for (const el of rawNodes) {
      if (!el || isZadHudEl(el) || isInsideTradeHistoryList(el) || el.offsetParent === null) continue;
      const clsStr = String(el.className || '');
      if (el.closest('[class*="close" i], [class*="remove" i]') || /close|remove|delete/i.test(clsStr)) continue;

      const txt = normalizeQuotexText(el.textContent || '');
      if (!txt || txt.length < 6 || txt.length > 56 || txt.includes('OTC')) continue;

      const pairMatches = txt.match(/[A-Z]{3}\\s*\\/\\s*[A-Z]{3}/g);
      if (pairMatches && pairMatches.length > 1) continue;
      if (!pairRegex.test(txt) && !txt.includes(compactPair)) continue;

      const rect = el.getBoundingClientRect ? el.getBoundingClientRect() : null;
      if (!rect || rect.width < 24 || rect.width > 360 || rect.height < 12 || rect.height > 110) continue;

      // Only exclude deal panel BELOW the top asset tabs row (>= 145px), works for both LTR & Arabic RTL
      if (isRectInDealPanel(rect, 0) && rect.top >= 145) continue;

      let target = el;
      let cur = el.parentElement;
      let steps = 0;
      while (cur && cur !== document.body && steps < 4) {
        if (isZadHudEl(cur) || isInsideTradeHistoryList(cur)) break;
        const cTxt = normalizeQuotexText(cur.textContent || '');
        const cMatches = cTxt.match(/[A-Z]{3}\\s*\\/\\s*[A-Z]{3}/g);
        const cRect = cur.getBoundingClientRect ? cur.getBoundingClientRect() : null;
        if (
          !cTxt ||
          cTxt.length > 60 ||
          cTxt.includes('OTC') ||
          (cMatches && cMatches.length > 1) ||
          !cRect ||
          cRect.height > 120 ||
          cRect.width > 360
        ) {
          break;
        }
        target = cur;
        if (cur.matches('a, button, [role="tab"], [role="button"]')) break;
        cur = cur.parentElement;
        steps++;
      }

      if (isZadHudEl(target) || isInsideTradeHistoryList(target)) continue;
      const tRect = target.getBoundingClientRect ? target.getBoundingClientRect() : rect;
      if (isRectInDealPanel(tRect, 0) && tRect.top >= 145) continue;

      let cursorVal = '';
      try { cursorVal = window.getComputedStyle(target).cursor || ''; } catch (_) {}
      const pct = extractPayoutPercentFromText(normalizeQuotexText(target.textContent || ''));

      let score = 100 - Math.min(80, txt.length);
      if (tRect.top >= 0 && tRect.top <= 165) score += 120;
      if (pct !== null) score += 80;
      if (cursorVal === 'pointer') score += 55;
      if (target.matches('a, button, [role="tab"], [role="button"]')) score += 45;
      if (tRect.width >= 60 && tRect.height >= 24) score += 20;

      if (score > bestScore) {
        bestScore = score;
        bestTab = target;
        bestInner = el;
        bestPayout = pct;
      }
    }

    if (!bestTab) return null;
    return { bestTab, bestInner, cleanPair, compactPair, payout: bestPayout };
  }

  function pageExposesAnyTabPayout() {
    const barTabs = collectTopAssetTabs();
    return barTabs.some(t => t.payout !== null);
  }

  function readPairPayoutPercent(assetName) {
    if (!assetName) return null;
    const cleanPair = String(assetName).replace(/\\s*\\(OTC\\)/gi, '').trim().toUpperCase();
    const compactPair = cleanPair.replace('/', '');
    let foundPct = null;

    // 1) Read from container-aware top Quotex asset tab bar (works for ALL open non-OTC tabs)
    const barTabs = collectTopAssetTabs();
    const barMatch = barTabs.find(t => t.pair === cleanPair || t.compactPair === compactPair);
    if (barMatch && barMatch.payout !== null) {
      foundPct = barMatch.payout;
    }

    // 2) Secondary lookup from best matching tab & its single-pair parent
    if (foundPct === null) {
      const tabMatch = findPairTabOnQuotex(cleanPair);
      if (tabMatch) {
        if (typeof tabMatch.payout === 'number') {
          foundPct = tabMatch.payout;
        } else if (tabMatch.bestTab) {
          foundPct = extractPayoutPercentFromText(tabMatch.bestTab.textContent || '');
          if (foundPct === null && tabMatch.bestTab.parentElement && !isZadHudEl(tabMatch.bestTab.parentElement)) {
            const pTxt = normalizeQuotexText(tabMatch.bestTab.parentElement.textContent || '');
            const pMatches = pTxt.match(/[A-Z]{3}\\s*\\/\\s*[A-Z]{3}/g);
            if (pTxt.length <= 64 && !pTxt.includes('OTC') && (!pMatches || pMatches.length <= 1)) {
              foundPct = extractPayoutPercentFromText(pTxt);
            }
          }
        }
      }
    }

    // 3) Fallback: read from the deal panel (right in LTR, left in Arabic RTL) if this pair is currently active
    if (foundPct === null && isPairActiveOnQuotex(cleanPair, compactPair)) {
      const dealNodes = Array.from(document.querySelectorAll('[class*="payout" i], [class*="profit" i], [class*="percent" i], [class*="asset" i], [class*="pair" i]'));
      for (const el of dealNodes) {
        if (!el || isZadHudEl(el) || isInsideTradeHistoryList(el) || el.offsetParent === null) continue;
        const rect = el.getBoundingClientRect ? el.getBoundingClientRect() : null;
        if (!rect || !isRectInDealPanel(rect, 24) || rect.top < 30 || rect.top > 580 || rect.height > 130) continue;
        const txt = normalizeQuotexText(el.textContent || '');
        if (!txt || txt.length > 42 || !txt.includes('%')) continue;
        if (/WIN|LOSS|RATE|BONUS|ربح|خسارة|نسبة النجاح/i.test(txt)) continue;
        const pct = extractPayoutPercentFromText(txt);
        if (pct !== null) {
          foundPct = pct;
          break;
        }
      }
    }

    if (foundPct !== null) {
      cachedPairPayoutMap.set(cleanPair, foundPct);
    }
    return foundPct;
  }

  function checkPayoutGuardForAsset(assetName) {
    const cleanPair = String(assetName || '').replace(/\\s*\\(OTC\\)/gi, '').trim().toUpperCase();
    const payout = readPairPayoutPercent(cleanPair);
    if (payout !== null) {
      if (payout < minPayoutPct) {
        return { allowed: false, payout, minPayout: minPayoutPct, reason: 'low_payout' };
      }
      return { allowed: true, payout, minPayout: minPayoutPct, reason: 'ok' };
    }
    if (pageExposesAnyTabPayout()) {
      return { allowed: false, payout: null, minPayout: minPayoutPct, reason: 'unreadable_payout' };
    }
    return { allowed: true, payout: null, minPayout: minPayoutPct, reason: 'ok' };
  }

  function recordBlockedByPayout(sig, guard) {
    if (!sig || !sig.id) return;
    executedSignals.add(sig.id);
    blockedByPayoutSignals.set(sig.id, {
      asset: sig.asset,
      payout: guard.payout,
      minPayout: guard.minPayout || minPayoutPct,
      reason: guard.reason || 'low_payout'
    });
    clearScheduledEntryTimers();
    playTone('loss');
    if (!hidden) renderHud();
  }

  function clickPairOnQuotex(assetName, forceManual) {
    if ((!AUTO_SELECT_PAIR && !forceManual) || !assetName) {
      return { found: false, alreadyActive: false, switched: false };
    }
    const cleanPair = assetName.replace(/\\s*\\(OTC\\)/gi, '').trim().toUpperCase();
    const compactPair = cleanPair.replace('/', '');

    if (isPairActiveOnQuotex(cleanPair, compactPair)) {
      return { found: true, alreadyActive: true, switched: false };
    }

    const match = findPairTabOnQuotex(cleanPair);
    if (match && match.bestTab) {
      simulateRealClick(match.bestTab);
      if (match.bestInner && match.bestInner !== match.bestTab) {
        setTimeout(() => {
          if (!isPairActiveOnQuotex(cleanPair, compactPair)) {
            simulateRealClick(match.bestInner);
          }
        }, 90);
      }
      return { found: true, alreadyActive: false, switched: true };
    }
    return { found: false, alreadyActive: false, switched: false };
  }

  function getSignalTf(sig) {
    if (!sig) return selectedTimeframe;
    if (Number(sig.expirySeconds) === 300 || /\\bM5\\b|5\\s*دق/i.test(String(sig.timeframe || ''))) return 'M5';
    return 'M1';
  }

  function pickSignalForTimeframe(feedObj, tf) {
    if (!feedObj) return null;
    const targetTf = tf === 'M5' ? 'M5' : 'M1';
    const explicit = targetTf === 'M5' ? feedObj.activeSignalM5 : feedObj.activeSignalM1;
    if (explicit && explicit.id) {
      return getSignalTf(explicit) === targetTf ? explicit : null;
    }
    const fallback = feedObj.activeSignal;
    if (fallback && fallback.id && getSignalTf(fallback) === targetTf) {
      return fallback;
    }
    return null;
  }

  function isSignalBoundaryAligned(sig, tf) {
    if (!sig || !sig.targetEntryTimestamp) return false;
    const ts = Number(sig.targetEntryTimestamp);
    if (!Number.isFinite(ts) || ts <= 0) return false;
    return ts % (tf === 'M5' ? 300 : 60) === 0;
  }

  function recordBlockedByTiming(sig, reasonText) {
    if (!sig || !sig.id) return;
    executedSignals.add(sig.id);
    blockedByTimingSignals.set(sig.id, {
      asset: sig.asset,
      reason: reasonText || 'فات موعد الدخول الدقيق (:00)'
    });
    clearScheduledEntryTimers();
    playTone('loss');
    if (!hidden) renderHud();
  }

  function getExpiryRegexForTf(tf) {
    return tf === 'M5'
      ? /^(00:05:00|05:00|5m|5\\s*min|5\\s*د(?:قائق)?)$/i
      : /^(00:01:00|01:00|1m|1\\s*min|1\\s*د(?:قيقة)?)$/i;
  }

  function readDisplayedExpiryInfo() {
    const m1Re = getExpiryRegexForTf('M1');
    const m5Re = getExpiryRegexForTf('M5');
    const nodes = Array.from(document.querySelectorAll('[class*="expiration"], [class*="time-select"], [class*="section-deal"] [class*="value"], .input-control__dropdown'));
    for (const dn of nodes) {
      if (isZadHudEl(dn) || dn.offsetParent === null) continue;
      if (dn.children && dn.children.length > 4) continue;
      const t = (dn.textContent || '').replace(/\\s+/g, ' ').trim();
      if (!t || t.length > 22) continue;
      if (m5Re.test(t)) return { readable: true, tf: 'M5', text: t };
      if (m1Re.test(t)) return { readable: true, tf: 'M1', text: t };
      if (/^00:\\d{2}:\\d{2}$/.test(t) || /^\\d{1,2}:\\d{2}$/.test(t)) {
        return { readable: true, tf: 'OTHER', text: t };
      }
    }
    return { readable: false, tf: 'UNKNOWN', text: '' };
  }

  function ensureExpiryOnQuotex(tfOverride) {
    const targetTf = tfOverride === 'M5' ? 'M5' : tfOverride === 'M1' ? 'M1' : selectedTimeframe;
    if (!findTradeButton('CALL') && !findTradeButton('PUT')) {
      return { ok: true, matched: false, readable: false, detected: 'NO_DEAL_PANEL', switched: false };
    }
    const currentInfo = readDisplayedExpiryInfo();
    if (currentInfo.readable && currentInfo.tf === targetTf) {
      return { ok: true, matched: true, readable: true, detected: currentInfo.text, switched: false };
    }
    const targetRe = getExpiryRegexForTf(targetTf);
    const timeCandidates = Array.from(document.querySelectorAll('[class*="expiration"] button, [class*="time-select"] button, .input-control__dropdown button, [class*="expiration"] [role="option"], [class*="dropdown"] button, [class*="dropdown"] div'));
    for (const el of timeCandidates) {
      if (isZadHudEl(el) || el.offsetParent === null) continue;
      if (el.children && el.children.length > 2) continue;
      const txt = (el.textContent || '').replace(/\\s+/g, ' ').trim();
      if (targetRe.test(txt)) {
        simulateRealClick(el);
        return { ok: true, matched: true, readable: true, detected: txt, switched: true };
      }
    }
    // If displayed timer is readable and explicitly WRONG duration, report ok: false so trade is refused
    if (currentInfo.readable && currentInfo.tf !== targetTf) {
      return { ok: false, matched: false, readable: true, detected: currentInfo.text, switched: false };
    }
    return { ok: true, matched: false, readable: false, detected: '', switched: false };
  }

  function clickTradeButton(direction) {
    const btn = findTradeButton(direction);
    if (btn) {
      return simulateRealClick(btn);
    }
    return false;
  }

  document.addEventListener('click', (e) => {
    if (pinStep === 0) return;
    const target = e.target;
    if (!target || isZadHudEl(target)) return;
    const btn = (target.closest && target.closest('button, [role="button"]')) || target;
    e.preventDefault();
    e.stopPropagation();
    const meta = analyzeTradeButtonCandidate(btn);
    const sel = buildUniqueSelector(btn);
    if (pinStep === 1) {
      if (meta && (meta.hasPutText || meta.hasPutClass || meta.isRed)) {
        testFeedback = '⚠️ يبدو أنك ضغطت على زر البيع الأحمر! يرجى الضغط على زر الشراء الأخضر (Buy / صعود)';
        renderHud();
        return;
      }
      pinnedCallSelector = sel;
      writeStore('pinnedCallSel', sel);
      pinStep = 2;
      testFeedback = '✅ تم حفظ زر الشراء (CALL) — اضغط الآن على زر الهبوط الأحمر (Sell / PUT) في كيوتكس';
    } else if (pinStep === 2) {
      const callEl = pinnedCallSelector ? (() => { try { return document.querySelector(pinnedCallSelector); } catch (_) { return null; } })() : null;
      if (btn === callEl || (meta && (meta.hasCallText || meta.hasCallClass || meta.isGreen))) {
        testFeedback = '⚠️ يبدو أنك ضغطت على زر الشراء الأخضر! يرجى الضغط على زر البيع الأحمر (Sell / هبوط)';
        renderHud();
        return;
      }
      pinnedPutSelector = sel;
      writeStore('pinnedPutSel', sel);
      pinStep = 0;
      testFeedback = '✅ تم تثبيت أزرار المنصة (Buy / Sell) بنجاح!';
      setTimeout(() => { testFeedback = ''; renderHud(); }, 4500);
    }
    renderHud();
  }, true);

  if (!document.getElementById('zad-fx-radar-styles')) {
    const styleEl = document.createElement('style');
    styleEl.id = 'zad-fx-radar-styles';
    styleEl.textContent = \`
      @keyframes zadRadarPulse {
        0%, 100% { transform: scale(1); border-color: #ef4444; box-shadow: 0 0 16px rgba(239,68,68,0.92), inset 0 0 12px rgba(239,68,68,0.42); opacity: 0.94; }
        50% { transform: scale(1.07); border-color: #38bdf8; box-shadow: 0 0 24px rgba(56,189,248,0.98), inset 0 0 16px rgba(56,189,248,0.48); opacity: 1; }
      }
      @keyframes zadRadarHalo {
        0% { transform: scale(0.75); opacity: 0.92; border-color: rgba(239,68,68,0.88); }
        45% { border-color: rgba(56,189,248,0.85); }
        100% { transform: scale(1.36); opacity: 0; border-color: rgba(239,68,68,0); }
      }
      @keyframes zadRadarIconGlow {
        0%, 100% { filter: drop-shadow(0 0 5px rgba(239,68,68,0.95)); }
        50% { filter: drop-shadow(0 0 7px rgba(56,189,248,0.95)); }
      }
      @keyframes zadRadarSpin {
        0% { transform: rotate(0deg); }
        100% { transform: rotate(360deg); }
      }
      @keyframes zadRadarSweep {
        0% { transform: translateX(-100%); }
        100% { transform: translateX(220%); }
      }
    \`;
    (document.head || document.documentElement).appendChild(styleEl);
  }

  const root = document.createElement('div');
  root.id = 'zad-fx-floating-hud';
  root.dir = 'rtl';
  root.style.cssText = 'position:fixed;bottom:14px;left:16px;z-index:2147483647;width:274px;max-height:calc(100vh - 24px);overflow-y:auto;background:rgba(11,15,23,0.96);backdrop-filter:blur(10px);color:#f8fafc;border:1.5px solid rgba(16,185,129,0.88);border-radius:12px;box-shadow:0 16px 40px rgba(0,0,0,0.88),0 0 20px rgba(16,185,129,0.24);font-family:system-ui,-apple-system,Segoe UI,Tahoma,sans-serif;font-size:10.5px;user-select:none;';
  document.body.appendChild(root);

  const detachedPanel = document.createElement('div');
  detachedPanel.id = 'zad-fx-detached-panel';
  detachedPanel.dir = 'rtl';
  detachedPanel.style.cssText = 'display:none;position:fixed;z-index:2147483647;width:254px;background:rgba(11,15,23,0.97);backdrop-filter:blur(12px);color:#f8fafc;border:1.5px solid rgba(56,189,248,0.75);border-radius:11px;box-shadow:0 16px 38px rgba(0,0,0,0.9),0 0 18px rgba(56,189,248,0.2);font-family:system-ui,-apple-system,Segoe UI,Tahoma,sans-serif;font-size:10px;user-select:none;overflow:hidden;';
  document.body.appendChild(detachedPanel);

  function positionDetachedPanel() {
    if (detachedPanel.style.display === 'none') return;
    const rect = root.getBoundingClientRect();
    const winW = window.innerWidth || 1200;
    const winH = window.innerHeight || 800;
    const panelW = 254;
    const panelH = detachedPanel.offsetHeight || 160;
    let leftPos = rect.right + 10;
    let topPos = Math.max(8, Math.min(winH - panelH - 12, rect.bottom - panelH));
    if (leftPos + panelW > winW - 8) {
      if (rect.left - panelW - 10 >= 8) {
        leftPos = rect.left - panelW - 10;
      } else {
        leftPos = Math.max(8, Math.min(winW - panelW - 8, rect.left));
        topPos = Math.max(8, rect.top - panelH - 8);
      }
    }
    detachedPanel.style.left = leftPos + 'px';
    detachedPanel.style.top = topPos + 'px';
  }

  const restorePill = document.createElement('button');
  restorePill.textContent = '🤖 إظهار روبوت ZAD FX';
  restorePill.style.cssText = 'display:none;position:fixed;bottom:22px;left:22px;z-index:2147483647;padding:9px 16px;background:#0b0f17;color:#34d399;border:2px solid #10b981;border-radius:999px;font-weight:800;font-size:12px;cursor:pointer;box-shadow:0 10px 30px rgba(0,0,0,0.75);';
  restorePill.onclick = () => {
    hidden = false;
    restorePill.style.display = 'none';
    root.style.display = 'block';
    renderHud();
  };
  document.body.appendChild(restorePill);

  let dragPos = { x: 0, y: 0 };
  function attachDrag(headerEl) {
    headerEl.onmousedown = (e) => {
      if (e.target.tagName === 'BUTTON' || e.target.closest('button')) return;
      const startX = e.clientX;
      const startY = e.clientY;
      const initX = dragPos.x;
      const initY = dragPos.y;
      const onMove = (ev) => {
        dragPos = { x: initX + (ev.clientX - startX), y: initY + (ev.clientY - startY) };
        root.style.transform = \`translate(\${dragPos.x}px, \${dragPos.y}px)\`;
        positionDetachedPanel();
      };
      const onUp = () => {
        window.removeEventListener('mousemove', onMove);
        window.removeEventListener('mouseup', onUp);
      };
      window.addEventListener('mousemove', onMove);
      window.addEventListener('mouseup', onUp);
    };
  }

  function esc(str) {
    return String(str || '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  function clearScheduledEntryTimers() {
    if (scheduledEntryTimer) { clearTimeout(scheduledEntryTimer); scheduledEntryTimer = null; }
    if (scheduledPrecheckTimer) { clearTimeout(scheduledPrecheckTimer); scheduledPrecheckTimer = null; }
    if (scheduledPrecisionInterval) { clearInterval(scheduledPrecisionInterval); scheduledPrecisionInterval = null; }
  }

  function warmUpSignalDom(sig) {
    if (!sig || !sig.asset) return;
    const tf = getSignalTf(sig);
    if (tf !== selectedTimeframe) return;
    const cleanPair = String(sig.asset || '').replace(/\\s*\\(OTC\\)/gi, '').trim().toUpperCase();
    const compactPair = cleanPair.replace('/', '');
    if (cleanPair && !isPairActiveOnQuotex(cleanPair, compactPair)) {
      clickPairOnQuotex(sig.asset);
    }
    ensureExpiryOnQuotex(tf);
    const btn = findTradeButton(sig.direction);
    if (btn && btn.isConnected && btn.offsetParent !== null) {
      prewarmedTradeBtn = btn;
      prewarmedTradeDir = sig.direction;
    }
    cachedHudDomAtMs = 0;
  }

  function executeSignalTradeNow(sig) {
    if (!sig || !sig.id || tradeMode !== 'AUTO' || executedSignals.has(sig.id)) return;
    const sigTf = getSignalTf(sig);
    if (sigTf !== selectedTimeframe) return;
    clearScheduledEntryTimers();

    // STRICT EXACT-TIME & BOUNDARY LOCK: Refuse misaligned or late trades (>1.2s after :00)
    if (!isSignalBoundaryAligned(sig, sigTf)) {
      recordBlockedByTiming(sig, 'توقيت الإشارة غير مطابق لبداية شمعة ' + sigTf);
      return;
    }
    const exactLocalMs = Number(sig.targetEntryTimestamp) * 1000 - serverOffsetMs;
    const msLeftNow = exactLocalMs - Date.now();
    if (msLeftNow > 600) {
      scheduleExactSignalEntry(sig);
      return;
    }
    if (msLeftNow < -1200) {
      recordBlockedByTiming(sig, 'فات موعد الدخول الدقيق (:00) بـ ' + Math.abs(Math.round(msLeftNow / 100) / 10) + 'ث — تم التخطي');
      return;
    }

    // Verify Quotex expiry matches selected timeframe (refuse to open if timer clearly shows wrong duration)
    const expCheck = ensureExpiryOnQuotex(sigTf);
    if (expCheck && expCheck.readable && !expCheck.ok) {
      recordBlockedByTiming(sig, 'مدة المنصة (' + expCheck.detected + ') لا تطابق ' + sigTf + ' — تم التخطي لحماية الصفقة');
      return;
    }

    // Fast 0ms path: if pre-warmed button is valid and pair matches cached/active pair, verify payout >= minPayoutPct then click!
    const cleanPair = String(sig.asset || '').replace(/\\s*\\(OTC\\)/gi, '').trim().toUpperCase();
    const compactPair = cleanPair.replace('/', '');
    const cachedBtnValid = Boolean(
      prewarmedTradeBtn &&
      prewarmedTradeDir === sig.direction &&
      prewarmedTradeBtn.isConnected &&
      prewarmedTradeBtn.offsetParent !== null &&
      !prewarmedTradeBtn.disabled
    );
    const fastPairMatch = Boolean(cleanPair && (cachedHudPair === cleanPair || isPairActiveOnQuotex(cleanPair, compactPair)));
    if (fastPairMatch) {
      const fastGuard = checkPayoutGuardForAsset(sig.asset);
      if (!fastGuard.allowed) {
        recordBlockedByPayout(sig, fastGuard);
        return;
      }
      executedSignals.add(sig.id);
      if (cachedBtnValid) {
        if (simulateRealClick(prewarmedTradeBtn)) {
          playTone('open');
          return;
        }
      }
      if (clickTradeButton(sig.direction)) {
        playTone('open');
        return;
      }
      return;
    }

    // Check payout BEFORE switching tabs if the target pair's tab already exposes a payout below threshold
    const preSwitchGuard = checkPayoutGuardForAsset(sig.asset);
    if (!preSwitchGuard.allowed && preSwitchGuard.reason === 'low_payout') {
      recordBlockedByPayout(sig, preSwitchGuard);
      return;
    }

    const pairRes = clickPairOnQuotex(sig.asset);
    const expAfterPair = ensureExpiryOnQuotex(sigTf);
    if (expAfterPair && expAfterPair.readable && !expAfterPair.ok) {
      recordBlockedByTiming(sig, 'مدة المنصة (' + expAfterPair.detected + ') لا تطابق ' + sigTf + ' — تم التخطي');
      return;
    }
    if (pairRes.alreadyActive || !pairRes.switched) {
      const activeGuard = checkPayoutGuardForAsset(sig.asset);
      if (!activeGuard.allowed) {
        recordBlockedByPayout(sig, activeGuard);
        return;
      }
      executedSignals.add(sig.id);
      if (clickTradeButton(sig.direction)) playTone('open');
    } else {
      setTimeout(() => {
        if (executedSignals.has(sig.id) || tradeMode !== 'AUTO') return;
        const lateMsLeft = (Number(sig.targetEntryTimestamp) * 1000 - serverOffsetMs) - Date.now();
        if (lateMsLeft < -1200) {
          recordBlockedByTiming(sig, 'فات موعد الدخول الدقيق (:00) بعد تبديل الزوج — تم التخطي');
          return;
        }
        const postSwitchGuard = checkPayoutGuardForAsset(sig.asset);
        if (!postSwitchGuard.allowed) {
          recordBlockedByPayout(sig, postSwitchGuard);
          return;
        }
        executedSignals.add(sig.id);
        if (clickTradeButton(sig.direction)) playTone('open');
      }, 120);
    }
  }

  function startPrecisionFinalCountdown(sig) {
    if (scheduledPrecisionInterval) return;
    scheduledPrecisionInterval = setInterval(() => {
      if (!scheduledEntrySigObj || scheduledEntrySigObj.id !== sig.id || executedSignals.has(sig.id)) {
        clearScheduledEntryTimers();
        return;
      }
      const sigTf = getSignalTf(scheduledEntrySigObj);
      if (sigTf !== selectedTimeframe) {
        clearScheduledEntryTimers();
        return;
      }
      const exactLocalMs = Number(scheduledEntrySigObj.targetEntryTimestamp) * 1000 - serverOffsetMs;
      const msLeft = exactLocalMs - Date.now();
      if (msLeft <= 2200 && precheckDoneSigId !== sig.id) {
        precheckDoneSigId = sig.id;
        warmUpSignalDom(scheduledEntrySigObj);
      }
      // Strict on-time entry window: fire 450ms before exact :00.00 up to max +1200ms (never 10s late!)
      if (msLeft <= 450 && msLeft >= -1200) {
        executeSignalTradeNow(scheduledEntrySigObj);
        if (!hidden) renderHud();
      } else if (msLeft < -1200) {
        recordBlockedByTiming(scheduledEntrySigObj, 'فات موعد الدخول الدقيق (:00) — تم التخطي');
        clearScheduledEntryTimers();
      }
    }, 20);
  }

  function scheduleExactSignalEntry(sig) {
    if (!sig || !sig.id || sig.status !== 'PENDING' || !sig.targetEntryTimestamp) return;
    if (executedSignals.has(sig.id)) return;
    const sigTf = getSignalTf(sig);
    if (sigTf !== selectedTimeframe) return;
    if (!isSignalBoundaryAligned(sig, sigTf)) {
      recordBlockedByTiming(sig, 'توقيت الإشارة غير مطابق لبداية شمعة ' + sigTf);
      return;
    }

    // Always keep latest signal reference so serverOffsetMs updates dynamically adjust remaining ms
    scheduledEntrySigObj = sig;
    const exactEntryLocalMs = Number(sig.targetEntryTimestamp) * 1000 - serverOffsetMs;
    const msRemaining = exactEntryLocalMs - Date.now();

    if (msRemaining <= 450 && msRemaining >= -1200) {
      executeSignalTradeNow(sig);
      return;
    }
    if (msRemaining < -1200) {
      recordBlockedByTiming(sig, 'فات موعد الدخول الدقيق (:00) — تم التخطي');
      return;
    }

    if (scheduledEntrySigId === sig.id) {
      if (msRemaining <= 3000 && !scheduledPrecisionInterval) {
        if (scheduledEntryTimer) { clearTimeout(scheduledEntryTimer); scheduledEntryTimer = null; }
        startPrecisionFinalCountdown(sig);
      }
      return;
    }

    clearScheduledEntryTimers();
    scheduledEntrySigId = sig.id;
    precheckDoneSigId = '';

    const maxScheduleWindowMs = sigTf === 'M5' ? 360000 : 180000;
    if (msRemaining > 450 && msRemaining <= maxScheduleWindowMs) {
      if (msRemaining <= 3000) {
        if (msRemaining > 800) {
          precheckDoneSigId = sig.id;
          warmUpSignalDom(sig);
        }
        startPrecisionFinalCountdown(sig);
      } else {
        scheduledPrecheckTimer = setTimeout(() => {
          if (scheduledEntrySigObj && scheduledEntrySigObj.id === sig.id && precheckDoneSigId !== sig.id) {
            precheckDoneSigId = sig.id;
            warmUpSignalDom(scheduledEntrySigObj);
          }
          startPrecisionFinalCountdown(sig);
        }, Math.max(0, msRemaining - 2600));

        scheduledEntryTimer = setTimeout(() => {
          if (!executedSignals.has(sig.id)) {
            startPrecisionFinalCountdown(sig);
          }
        }, Math.max(0, msRemaining - 1200));
      }
    }
  }

  function applyFeedPayload(data, originUsed) {
    if (!data || typeof data.authorized !== 'boolean') return;
    if (originUsed) activeServerOrigin = originUsed;
    if (typeof data.serverEpochMs === 'number' && data.source !== 'cloud_firestore') {
      const rttComp = Math.min(400, Math.max(0, Number(data._rttHalfMs) || 0));
      serverOffsetMs = (data.serverEpochMs + rttComp) - Date.now();
      lastExpressClockSyncMs = Date.now();
    } else if (typeof data.serverEpochMs === 'number' && data.clockSynced === true) {
      serverOffsetMs = data.serverEpochMs - Date.now();
    }

    const activeDurSec = selectedTimeframe === 'M5' ? 300 : 60;
    const incomingSig = (data.ok && data.authorized) ? pickSignalForTimeframe(data, selectedTimeframe) : null;
    let normalizedData = Object.assign({}, data, { activeSignal: incomingSig });
    const nowSecCheck = Math.floor((Date.now() + serverOffsetMs) / 1000);

    if (incomingSig && incomingSig.id) {
      if (incomingSig.status === 'PENDING') {
        activeTradeStickySig = Object.assign({}, incomingSig);
      } else if (incomingSig.status === 'WIN' || incomingSig.status === 'LOSS' || incomingSig.status === 'DRAW') {
        activeTradeStickySig = Object.assign({}, incomingSig, { stickyUntilMs: Date.now() + 14000 });
      }
    } else if (data.ok && data.authorized && data.marketOpen && activeTradeStickySig && getSignalTf(activeTradeStickySig) === selectedTimeframe) {
      const stickyTargetSec = Number(activeTradeStickySig.targetEntryTimestamp || 0);
      const maxStickyLead = selectedTimeframe === 'M5' ? 360 : 180;
      if (
        activeTradeStickySig.status === 'PENDING' &&
        stickyTargetSec > 0 &&
        stickyTargetSec - nowSecCheck >= -(activeDurSec + 2) &&
        stickyTargetSec - nowSecCheck <= maxStickyLead
      ) {
        normalizedData = Object.assign({}, data, { activeSignal: activeTradeStickySig });
      } else if (
        (activeTradeStickySig.status === 'WIN' || activeTradeStickySig.status === 'LOSS' || activeTradeStickySig.status === 'DRAW') &&
        activeTradeStickySig.stickyUntilMs &&
        Date.now() < activeTradeStickySig.stickyUntilMs
      ) {
        normalizedData = Object.assign({}, data, { activeSignal: activeTradeStickySig });
      } else {
        activeTradeStickySig = null;
      }
    } else {
      activeTradeStickySig = null;
    }

    ensureDailyStatsReset();
    lastFeed = normalizedData;
    connErrorMode = '';
    lastConnError = normalizedData.authorized ? '' : (normalizedData.error || 'الحساب غير مصرح له بتشغيل الروبوت');

    if (normalizedData.ok && normalizedData.authorized && normalizedData.activeSignal) {
      const sig = normalizedData.activeSignal;
      if (sig.status === 'PENDING' && getSignalTf(sig) === selectedTimeframe) {
        const nowServerMs = Date.now() + serverOffsetMs;
        const targetMs = sig.targetEntryTimestamp ? Number(sig.targetEntryTimestamp) * 1000 : 0;
        const diffMs = targetMs ? (targetMs - nowServerMs) : ((sig.secondsUntilEntry ?? 0) * 1000);

        if (lastAlertedId !== sig.id) {
          lastAlertedId = sig.id;
          playTone('signal');
          warmUpSignalDom(sig);
        } else if (diffMs > 0) {
          const cleanSigPair = String(sig.asset || '').replace(/\\s*\\(OTC\\)/gi, '').trim().toUpperCase();
          if (cleanSigPair && !isPairActiveOnQuotex(cleanSigPair, cleanSigPair.replace('/', ''))) {
            warmUpSignalDom(sig);
          }
        }

        scheduleExactSignalEntry(sig);

        if (tradeMode === 'AUTO' && !executedSignals.has(sig.id) && diffMs <= 450 && diffMs >= -1200) {
          executeSignalTradeNow(sig);
        }
      } else if ((sig.status === 'WIN' || sig.status === 'LOSS') && !reportedOutcomes.has(sig.id)) {
        reportedOutcomes.add(sig.id);
        if (blockedByPayoutSignals.has(sig.id) || blockedByTimingSignals.has(sig.id)) {
          return;
        }
        if (sig.status === 'WIN') {
          winsCount += 1;
          writeStore('winsCount', winsCount);
          playTone('win');
        } else {
          lossesCount += 1;
          writeStore('lossesCount', lossesCount);
          playTone('loss');
        }
        if (executedSignals.has(sig.id)) {
          requestJson(\`\${activeServerOrigin}/api/quotex-robot/report-trade\`, 'POST', { apiKey, outcome: sig.status }).catch(() => {});
        }
      }
    }
  }

  function renderHud() {
    const feed = lastFeed;
    const isAuth = Boolean(feed && feed.ok && feed.authorized);
    const sig = isAuth ? feed.activeSignal : null;
    const nowServerSec = Math.floor((Date.now() + serverOffsetMs) / 1000);
    const secsToEntry = sig && sig.targetEntryTimestamp
      ? (sig.targetEntryTimestamp - nowServerSec)
      : (sig?.secondsUntilEntry ?? 0);

    if (Date.now() - cachedHudDomAtMs > 2500 || (cachedHudCallEl && !cachedHudCallEl.isConnected) || (cachedHudPutEl && !cachedHudPutEl.isConnected)) {
      cachedHudCallEl = findTradeButton('CALL');
      cachedHudPutEl = findTradeButton('PUT');
      cachedHudPair = getCurrentActivePairOnQuotex();
      if (showToolsPanel) {
        const tabs = collectTopAssetTabs();
        cachedOpenPairsSet = new Set(tabs.map(t => t.pair));
        for (const p of PERMANENT_SIX_PAIRS) {
          if (!cachedOpenPairsSet.has(p) && cachedHudPair !== p) {
            cachedPairPayoutMap.delete(p);
          } else if (!cachedPairPayoutMap.has(p)) {
            readPairPayoutPercent(p);
          }
        }
      } else if (cachedHudPair) {
        readPairPayoutPercent(cachedHudPair);
      }
      cachedHudDomAtMs = Date.now();
    }
    const detectedCallEl = cachedHudCallEl;
    const detectedPutEl = cachedHudPutEl;
    const callBtnDetected = Boolean(detectedCallEl);
    const putBtnDetected = Boolean(detectedPutEl);
    const callBtnText = detectedCallEl ? (detectedCallEl.textContent || '').replace(/\\s+/g, ' ').trim().slice(0, 14) : '';
    const putBtnText = detectedPutEl ? (detectedPutEl.textContent || '').replace(/\\s+/g, ' ').trim().slice(0, 14) : '';
    const currentQuotexPair = cachedHudPair;
    const shortOriginHost = String(activeServerOrigin || 'fx.zadtoo.com').replace(/^https?:\\/\\//i, '').split('/')[0];

    let statusLineHtml = '';
    if (!apiKey) {
      statusLineHtml = '<span style="display:inline-block;padding:1px 7px;border-radius:999px;background:rgba(245,158,11,0.14);border:1px solid rgba(245,158,11,0.45);color:#fbbf24;">🟡 غير متصل — أدخل مفتاح العضو</span>';
    } else if (isCheckingKey && !feed) {
      statusLineHtml = '<span style="display:inline-block;padding:1px 7px;border-radius:999px;background:rgba(56,189,248,0.14);border:1px solid rgba(56,189,248,0.45);color:#38bdf8;">🟡 جاري الفحص والتحقق الآن...</span>';
    } else if (lastConnError && !isAuth) {
      statusLineHtml = \`<span style="display:inline-block;padding:1px 7px;border-radius:999px;background:rgba(239,68,68,0.14);border:1px solid rgba(239,68,68,0.45);color:#f87171;">🔴 غير متصل — \${esc(lastConnError)}</span>\`;
    } else if (!feed) {
      statusLineHtml = \`<span style="display:inline-block;padding:1px 7px;border-radius:999px;background:rgba(245,158,11,0.14);border:1px solid rgba(245,158,11,0.45);color:#fbbf24;">🟡 جاري الاتصال بالسيرفر...</span>\`;
    } else if (!isAuth) {
      statusLineHtml = \`<span style="display:inline-block;padding:1px 7px;border-radius:999px;background:rgba(239,68,68,0.14);border:1px solid rgba(239,68,68,0.45);color:#f87171;">🔴 غير متصل — \${esc(feed.error || 'غير مصرح له')}</span>\`;
    } else {
      statusLineHtml = \`<span style="display:inline-block;padding:1px 7px;border-radius:999px;background:rgba(16,185,129,0.16);border:1px solid rgba(16,185,129,0.5);color:#34d399;">🟢 متصل — تم التحقق (\${esc(shortOriginHost.slice(0, 20))})</span>\`;
    }

    let signalHtml = '';
    if (!apiKey) {
      signalHtml = '<div style="padding:7px;background:#09121d;border:1px solid #6366f1;border-radius:8px;text-align:center;color:#c7d2fe;font-size:10px;">🔑 اضغط زر <b>🔑 ID</b> وأدخل مفتاح العضو (API Key) للبدء</div>';
    } else if (!feed && lastConnError) {
      signalHtml = \`
        <div style="padding:6px;background:#450a0a;border:1px solid #ef4444;border-radius:8px;text-align:center;color:#fecaca;font-size:9.5px;line-height:1.35;">
          <div>❌ \${esc(lastConnError)}</div>
          <div style="margin-top:2px;color:#fde68a;font-size:8.5px;">تحقق من اتصال الإنترنت أو اضغط 🔑 ID للتأكد من مفتاح العضو.</div>
        </div>\`;
    } else if (!feed) {
      signalHtml = \`<div style="padding:7px;background:#09121d;border:1px solid #334155;border-radius:8px;text-align:center;color:#94a3b8;font-size:10px;">\${isCheckingKey ? '🔍 جاري التحقق من صلاحية المفتاح في قاعدة البيانات...' : '📡 جاري الاتصال والمزامنة مع السيرفر...'}</div>\`;
    } else if (!isAuth) {
      signalHtml = \`
        <div style="padding:7px;background:#450a0a;border:1px solid #ef4444;border-radius:8px;text-align:center;color:#fecaca;font-size:10px;line-height:1.35;">
          <div>❌ \${esc(feed.error || 'مفتاح العضو غير مصرح له')}</div>
          <button id="zad-btn-rekey" style="margin-top:4px;padding:3px 8px;border-radius:5px;border:1px solid #fbbf24;background:#0f172a;color:#fbbf24;font-weight:800;font-size:9px;cursor:pointer;">🔑 تعديل / إعادة إدخال المفتاح</button>
        </div>\`;
    } else if (!feed.marketOpen) {
      signalHtml = \`
        <div style="padding:7px;background:#09121d;border:1px solid rgba(239,68,68,0.5);border-radius:8px;text-align:center;">
          <div style="color:#fca5a5;font-weight:900;font-size:10.5px;">⏸️ السوق مغلق (عطلة أسبوعية)</div>
          <div style="color:#94a3b8;font-size:9px;margin-top:2px;">يُستأنف التداول مع افتتاح الأسواق العالمية</div>
        </div>\`;
    } else if (sig && (sig.status === 'WIN' || sig.status === 'LOSS')) {
      const isWin = sig.status === 'WIN';
      signalHtml = \`
        <div style="padding:7px;background:\${isWin ? 'linear-gradient(135deg,#064e3b,#022c22)' : 'linear-gradient(135deg,#7f1d1d,#450a0a)'};border:1.5px solid \${isWin ? '#34d399' : '#f87171'};border-radius:8px;text-align:center;box-shadow:0 0 12px \${isWin ? 'rgba(16,185,129,0.3)' : 'rgba(239,68,68,0.3)'};">
          <div style="font-size:12px;font-weight:900;color:#fff;">\${isWin ? '✅ ربح مباشر (WIN)' : '❌ خسارة (LOSS)'}</div>
          <div style="font-size:10px;color:#e2e8f0;margin-top:2px;font-family:monospace;">\${esc(sig.asset)} • \${esc(sig.entryTime)} (\${sig.direction === 'CALL' ? 'صعود 🟢' : 'هبوط 🔴'})</div>
          <div style="margin-top:2px;font-size:9px;color:\${isWin ? '#6ee7b7' : '#fca5a5'};">اكتملت الصفقة — العودة للمسح خلال ثوانٍ</div>
        </div>\`;
    } else if (sig && sig.status === 'PENDING' && secsToEntry <= 0 && secsToEntry >= -(selectedTimeframe === 'M5' ? 305 : 65)) {
      const isCall = sig.direction === 'CALL';
      const durSec = selectedTimeframe === 'M5' ? 300 : 60;
      const elapsedSec = Math.min(durSec, Math.max(0, -secsToEntry));
      const remainingSec = Math.max(0, durSec - elapsedSec);
      const progressPct = Math.round((elapsedSec / durSec) * 100);
      const remLabel = selectedTimeframe === 'M5'
        ? (Math.floor(remainingSec / 60) + ':' + String(remainingSec % 60).padStart(2, '0'))
        : (remainingSec + ' ثانية');
      const wasExecuted = executedSignals.has(sig.id) && !blockedByPayoutSignals.has(sig.id) && !blockedByTimingSignals.has(sig.id);
      signalHtml = \`
        <div style="padding:6px 7px;background:linear-gradient(145deg,#022c22,#071324);border:1.5px solid \${isCall ? '#10b981' : '#ef4444'};border-radius:8px;box-shadow:0 0 12px \${isCall ? 'rgba(16,185,129,0.28)' : 'rgba(239,68,68,0.25)'};">
          <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:3px;">
            <span style="color:#6ee7b7;font-weight:900;font-size:10px;">⚡ الصفقة جارية بالمنصة</span>
            <span style="padding:1px 5px;border-radius:4px;background:rgba(16,185,129,0.2);border:1px solid rgba(16,185,129,0.5);color:#34d399;font-size:8.5px;font-weight:800;">\${selectedTimeframe === 'M5' ? 'M5 (5د)' : 'M1 (60ث)'}</span>
          </div>
          <div style="display:flex;justify-content:space-between;align-items:center;background:rgba(0,0,0,0.45);padding:3px 6px;border-radius:6px;margin-bottom:3px;">
            <span style="font-size:11px;font-weight:900;color:#38bdf8;font-family:monospace;">\${esc(sig.asset)}</span>
            <span style="padding:1px 6px;border-radius:4px;font-weight:900;background:\${isCall ? '#10b981' : '#ef4444'};color:#020617;font-size:9.5px;">\${isCall ? 'صعود CALL 🟢' : 'هبوط PUT 🔴'}</span>
          </div>
          <div style="display:flex;justify-content:space-between;font-size:8.5px;color:#94a3b8;margin-bottom:3px;">
            <span style="color:#34d399;font-weight:700;">① دخول (\${esc(sig.entryTime)}) ✓</span>
            <span style="color:#fbbf24;font-weight:800;">② سريان الصفقة ⏳</span>
            <span>③ الإغلاق</span>
          </div>
          <div style="width:100%;height:5px;background:#0f172a;border-radius:999px;overflow:hidden;border:1px solid #1e293b;margin-bottom:4px;">
            <div style="width:\${progressPct}%;height:100%;background:\${isCall ? 'linear-gradient(90deg,#10b981,#34d399)' : 'linear-gradient(90deg,#ef4444,#fb7185)'};transition:width 0.4s linear;"></div>
          </div>
          <div style="padding:3px 5px;background:#041e18;border:1px solid rgba(16,185,129,0.5);border-radius:6px;display:flex;justify-content:space-between;align-items:center;">
            <span style="font-size:9px;color:#a7f3d0;">⏳ متبقي للإغلاق:</span>
            <b style="font-size:12px;font-weight:900;color:#fbbf24;font-family:monospace;">\${remLabel}</b>
          </div>
          <div style="margin-top:3px;text-align:center;font-size:8.5px;color:\${(blockedByPayoutSignals.has(sig.id) || blockedByTimingSignals.has(sig.id)) ? '#fde68a' : '#94a3b8'};font-weight:\${(blockedByPayoutSignals.has(sig.id) || blockedByTimingSignals.has(sig.id)) ? '800' : '600'};">\${
            blockedByTimingSignals.has(sig.id)
              ? '⏰ ' + esc(blockedByTimingSignals.get(sig.id)?.reason || 'فات موعد الدخول الدقيق (:00)')
              : blockedByPayoutSignals.has(sig.id)
              ? (() => {
                  const info = blockedByPayoutSignals.get(sig.id);
                  return info && info.payout !== null
                    ? '🛡️ تم التخطي (حماية رأس المال): العائد ' + info.payout + '% أقل من ' + info.minPayout + '%'
                    : '🛡️ تم التخطي (حماية رأس المال): تعذر قراءة عائد الزوج للتحقق من ≥' + minPayoutPct + '%';
                })()
              : (wasExecuted ? '✅ تم فتح الصفقة آلياً بقيمة $' + stakeUsd : '📊 راقب نتيجة الصفقة على الشارت')
          }</div>
        </div>\`;
    } else if (sig && sig.status === 'PENDING') {
      const isCall = sig.direction === 'CALL';
      const maxPrepSec = selectedTimeframe === 'M5' ? 60 : 60;
      const prepPct = Math.min(100, Math.max(8, Math.round(((maxPrepSec - Math.min(maxPrepSec, Math.max(0, secsToEntry))) / maxPrepSec) * 100)));
      const liveSigPayout = readPairPayoutPercent(sig.asset);
      const payoutWarnLow = liveSigPayout !== null && liveSigPayout < minPayoutPct;
      signalHtml = \`
        <div style="padding:6px 7px;background:\${isCall ? 'rgba(6,78,59,0.48)' : 'rgba(127,29,29,0.48)'};border:1.5px solid \${isCall ? '#10b981' : '#ef4444'};border-radius:8px;">
          <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:3px;">
            <div style="display:flex;align-items:center;gap:4px;">
              <strong style="font-size:12px;color:#fff;font-family:monospace;">\${esc(sig.asset)}</strong>
              <span style="padding:1px 4px;border-radius:4px;background:#022c22;border:1px solid #065f46;color:#6ee7b7;font-size:8px;font-weight:700;">\${selectedTimeframe} 🎯</span>
            </div>
            <span style="padding:1px 6px;border-radius:4px;font-weight:900;background:\${isCall ? '#10b981' : '#ef4444'};color:#020617;font-size:9.5px;">\${isCall ? 'صعود CALL 🟢' : 'هبوط PUT 🔴'}</span>
          </div>
          <div style="display:flex;justify-content:space-between;font-size:8.5px;color:#cbd5e1;margin-bottom:3px;">
            <span style="color:#34d399;">① رصد ✓</span>
            <span style="color:#38bdf8;">② تجهيز الزوج/\${selectedTimeframe} ✓</span>
            <span style="color:#fbbf24;font-weight:800;">③ الدخول :00 ⏳</span>
          </div>
          <div style="width:100%;height:5px;background:#0f172a;border-radius:999px;overflow:hidden;border:1px solid #1e293b;margin-bottom:3px;">
            <div style="width:\${prepPct}%;height:100%;background:#fbbf24;transition:width 0.4s linear;"></div>
          </div>
          <div style="display:flex;justify-content:space-between;font-size:9.5px;color:#e2e8f0;margin-bottom:3px;">
            <span>الدخول: <b style="color:#fbbf24;font-family:monospace;">\${esc(sig.entryTime)}:00</b></span>
            <span>⏳ بدء بعد <b style="color:#38bdf8;font-family:monospace;">\${Math.max(0, secsToEntry)}ث</b></span>
          </div>
          <div style="padding:3px;background:\${payoutWarnLow ? 'rgba(120,53,15,0.65)' : 'rgba(2,44,34,0.6)'};border:1px solid \${payoutWarnLow ? 'rgba(245,158,11,0.65)' : 'rgba(16,185,129,0.35)'};border-radius:5px;text-align:center;font-size:9px;color:\${payoutWarnLow ? '#fde68a' : '#6ee7b7'};font-weight:700;">
            \${payoutWarnLow
              ? '🛡️ تحذير: عائد الزوج ' + liveSigPayout + '% أقل من ' + minPayoutPct + '% — سيتم التخطي عند الدخول'
              : (liveSigPayout !== null
                  ? '🛡️ العائد ' + liveSigPayout + '% (≥' + minPayoutPct + '%) — جاهز للتنفيذ عند :00'
                  : '🎯 جاهز للتنفيذ (' + (tradeMode === 'AUTO' ? 'آلياً' : 'يدوياً') + ') عند ثانية :00')}
          </div>
        </div>\`;
    } else if (feed.isLockedOutsideHours) {
      signalHtml = \`
        <div style="padding:7px;background:#09121d;border:1px solid rgba(245,158,11,0.5);border-radius:8px;text-align:center;color:#fde68a;font-size:9.5px;line-height:1.35;">
          ⏸️ \${esc(feed.tradingHoursMessage || feed.lockReason || 'الروبوت في فترة استراحة مجدولة')}
        </div>\`;
    } else {
      const durSec = selectedTimeframe === 'M5' ? 300 : 60;
      const nowServerSec = Math.floor((Date.now() + serverOffsetMs) / 1000);
      const candleLeft = durSec - (nowServerSec % durSec);
      const scanPct = Math.min(100, Math.max(8, Math.round(((durSec - candleLeft) / durSec) * 100)));
      const candleLabel = selectedTimeframe === 'M5'
        ? (Math.floor(candleLeft / 60) + ':' + String(candleLeft % 60).padStart(2, '0'))
        : (candleLeft + 'ث');
      const scanSubtitle = feed.isWarmup
        ? (feed.warmupReason || feed.tradingHoursMessage || 'فترة الاستعداد — سيتم بث الإشارة قريبا')
        : (selectedTimeframe === 'M5' ? 'مسح فريم 5 دقائق (فلتر M15)' : 'سيتم بث الإشارة قريبا');
      signalHtml = \`
        <div id="zad-radar-card" style="position:relative;padding:9px 9px 7px;background:linear-gradient(155deg,#05070c 0%,#0b0f17 58%,#1a060b 100%);border:1.5px solid rgba(239,68,68,0.58);border-radius:10px;text-align:center;overflow:hidden;box-shadow:0 5px 18px rgba(0,0,0,0.65),inset 0 0 15px rgba(239,68,68,0.12);">
          <div style="position:relative;width:62px;height:62px;margin:0 auto 5px;display:flex;align-items:center;justify-content:center;">
            <div style="position:absolute;inset:2px;border-radius:50%;border:1.5px solid rgba(239,68,68,0.85);animation:zadRadarHalo 2.2s ease-out infinite;pointer-events:none;"></div>
            <div style="position:absolute;inset:0;border-radius:50%;border:1px solid rgba(239,68,68,0.25);pointer-events:none;"></div>
            <div style="position:absolute;inset:5px;border-radius:50%;border:1.5px dashed rgba(239,68,68,0.78);animation:zadRadarSpin 10s linear infinite;pointer-events:none;"></div>
            <div style="position:relative;width:38px;height:38px;border-radius:50%;border:2.5px solid #ef4444;background:radial-gradient(circle,#16060b 0%,#05070c 85%);display:flex;align-items:center;justify-content:center;animation:zadRadarPulse 2.2s ease-in-out infinite;">
              <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="#ffffff" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" style="animation:zadRadarIconGlow 2.2s ease-in-out infinite;">
                <polyline points="4 16 9 11 13 14 20 7"></polyline>
                <polyline points="16 7 20 7 20 11"></polyline>
              </svg>
            </div>
          </div>
          <div style="color:#ffffff;font-weight:900;font-size:12.5px;line-height:1.2;text-shadow:0 1px 6px rgba(0,0,0,0.65);">جاري المسح (\${selectedTimeframe})</div>
          <div style="color:#fca5a5;font-weight:700;font-size:9px;margin-top:2px;opacity:0.95;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;" title="\${esc(scanSubtitle)}">\${esc(scanSubtitle)}</div>
          <div style="position:relative;width:100%;height:4px;background:rgba(5,7,12,0.92);border-radius:999px;overflow:hidden;border:1px solid rgba(239,68,68,0.38);margin:6px 0 4px;">
            <div id="zad-radar-bar-fill" style="width:\${scanPct}%;height:100%;background:linear-gradient(90deg,#ef4444,#38bdf8,#ef4444);border-radius:999px;transition:width 0.45s linear;box-shadow:0 0 8px rgba(239,68,68,0.75);"></div>
            <div style="position:absolute;top:0;bottom:0;width:36%;background:linear-gradient(90deg,transparent,rgba(255,255,255,0.5),transparent);animation:zadRadarSweep 1.7s linear infinite;"></div>
          </div>
          <div style="display:flex;justify-content:space-between;align-items:center;font-size:8.5px;color:#cbd5e1;padding:0 2px;">
            <span>⏳ الشمعة: <b id="zad-radar-countdown" style="color:#ffffff;font-family:monospace;">\${candleLabel}</b></span>
            <span style="color:#fca5a5;font-weight:700;">التنفيذ: \${tradeMode === 'AUTO' ? '🤖 آلياً' : '🖐️ يدوياً'}</span>
          </div>
        </div>\`;
    }

    const total = winsCount + lossesCount;
    const rate = total > 0 ? Math.round((winsCount / total) * 100) : 100;
    const memberName = feed?.member?.name || (apiKey ? 'جاري التحقق...' : 'غير مربوط');
    const validityLabel = isAuth
      ? (feed.member?.daysLeft >= 3650 ? 'دائم ✓' : \`\${feed.member?.daysLeft ?? 30} يوم\`)
      : 'غير متصل';

    root.innerHTML = \`
      <div id="zad-hud-hdr" style="padding:5px 7px;background:linear-gradient(90deg,#022c22,#0f172a);border-bottom:1px solid #1e293b;display:flex;justify-content:space-between;align-items:center;cursor:move;gap:3px;">
        <div style="display:flex;align-items:center;gap:4px;min-width:0;">
          <span style="width:6px;height:6px;border-radius:999px;background:\${isAuth ? '#10b981' : (lastConnError ? '#ef4444' : '#f59e0b')};flex-shrink:0;box-shadow:0 0 6px \${isAuth ? '#10b981' : '#f59e0b'};"></span>
          <strong style="font-size:10px;color:#fff;white-space:nowrap;">روبوت ZAD FX</strong>
          <span style="padding:0px 4px;border-radius:4px;background:#78350f;border:1px solid #b45309;color:#fde68a;font-size:8px;font-weight:800;">v7.0</span>
        </div>
        <div style="display:flex;align-items:center;gap:2px;flex-shrink:0;">
          <button id="zad-btn-tools" title="اختبار أزرار المنصة" style="padding:1px 4px;border-radius:4px;border:1px solid \${showToolsPanel ? '#38bdf8' : '#334155'};background:\${showToolsPanel ? '#0ea5e9' : '#1e293b'};color:\${showToolsPanel ? '#020617' : '#bae6fd'};font-size:8.5px;font-weight:700;cursor:pointer;white-space:nowrap;">🛠️ اختبار</button>
          <button id="zad-btn-info" title="معلومات" style="padding:1px 4px;border-radius:4px;border:1px solid \${showInfoPanel ? '#38bdf8' : '#334155'};background:\${showInfoPanel ? '#0ea5e9' : '#1e293b'};color:\${showInfoPanel ? '#020617' : '#7dd3fc'};font-size:8.5px;font-weight:700;cursor:pointer;white-space:nowrap;">ℹ️ info</button>
          <button id="zad-btn-quran" title="القرآن الكريم — ماهر المعيقلي" style="padding:1px 4px;border-radius:4px;border:1px solid #065f46;background:\${showQuranBar ? '#10b981' : '#022c22'};color:\${showQuranBar ? '#020617' : '#6ee7b7'};font-size:8.5px;font-weight:700;cursor:pointer;white-space:nowrap;">🎧 قرآن</button>
          <button id="zad-btn-min" style="padding:1px 5px;border-radius:4px;border:1px solid #334155;background:#1e293b;color:#cbd5e1;font-size:8.5px;font-weight:700;cursor:pointer;">\${minimized ? '+' : '−'}</button>
          <button id="zad-btn-close" style="padding:0px 3px;border:none;background:transparent;color:#94a3b8;font-size:11px;font-weight:700;cursor:pointer;">✕</button>
        </div>
      </div>
      \${minimized ? \`
        <div style="padding:5px 8px;display:flex;justify-content:space-between;font-size:10px;">
          <span>\${tradeMode === 'AUTO' ? '🤖 آلي' : '🖐️ يدوي'}</span>
          <span style="color:#34d399;font-family:monospace;">✅ \${winsCount} | ❌ \${lossesCount} (\${rate}%)</span>
        </div>\` : \`
        <div style="padding:5px 6px;display:flex;flex-direction:column;gap:4px;">
          \${showQuranBar ? \`
            <div style="padding:4px 6px;background:linear-gradient(90deg,#022c22,#0f172a);border:1px solid rgba(16,185,129,0.5);border-radius:6px;display:flex;justify-content:space-between;align-items:center;font-size:9px;">
              <span style="color:#a7f3d0;font-weight:800;">📖 الشيخ ماهر المعيقلي</span>
              <div style="display:flex;gap:4px;">
                <button id="zad-quran-play" style="padding:1px 5px;border-radius:4px;border:none;background:#059669;color:#fff;font-size:8.5px;cursor:pointer;">\${isQuranPlaying ? '⏸️' : '▶️'}</button>
                <button id="zad-quran-stop" style="border:none;background:transparent;color:#94a3b8;font-size:9.5px;cursor:pointer;">✕</button>
              </div>
            </div>\` : ''}

          <div style="padding:4px 6px;background:#0f172a;border:1px solid #1e293b;border-radius:7px;display:flex;justify-content:space-between;align-items:center;gap:4px;font-size:9.5px;">
            <div style="min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">
              <span style="color:#94a3b8;">العضو: </span>
              <strong style="color:#fbbf24;">\${esc(memberName)}</strong>
            </div>
            <div style="display:flex;align-items:center;gap:4px;flex-shrink:0;">
              <span style="color:\${isAuth ? '#34d399' : '#f87171'};font-weight:800;font-size:9px;">\${esc(validityLabel)}</span>
              <button id="zad-btn-key" style="padding:1px 5px;border-radius:4px;border:1px solid #334155;background:#1e293b;color:#38bdf8;font-size:9px;font-weight:800;cursor:pointer;">🔑 ID</button>
            </div>
          </div>

          \${showKeyPanel ? \`
            <div style="padding:6px;background:#0f172a;border:1px solid #334155;border-radius:7px;display:flex;flex-direction:column;gap:4px;">
              <label style="font-size:9px;color:#cbd5e1;font-weight:700;">مفتاح العضو (API Key):</label>
              <input id="zad-inp-key" dir="ltr" value="\${esc(apiKey)}" placeholder="QX-ZAD-XXXX-XXXX-XXXX" style="width:100%;box-sizing:border-box;padding:4px 6px;background:#020617;border:1px solid #475569;border-radius:5px;color:#fbbf24;font-family:monospace;font-size:10.5px;outline:none;" />
              \${keyPanelError ? \`<div style="font-size:9px;color:#fca5a5;font-weight:700;">\${esc(keyPanelError)}</div>\` : ''}
              <button id="zad-btn-savekey" style="padding:4px;background:#10b981;color:#020617;font-weight:800;border:none;border-radius:5px;cursor:pointer;font-size:10px;">💾 حفظ وتفعيل الاشتراك</button>
            </div>\` : ''}

          <div style="text-align:center;font-size:9px;font-weight:800;">\${statusLineHtml}</div>

          <div style="display:grid;grid-template-columns:1fr 1fr;gap:3px;background:#0f172a;padding:2px;border-radius:7px;border:1px solid #1e293b;">
            <button id="zad-mode-auto" style="padding:3px 4px;border-radius:5px;border:none;font-weight:800;font-size:9.5px;cursor:pointer;background:\${tradeMode === 'AUTO' ? '#10b981' : 'transparent'};color:\${tradeMode === 'AUTO' ? '#020617' : '#94a3b8'};">🤖 تداول آلي</button>
            <button id="zad-mode-manual" style="padding:3px 4px;border-radius:5px;border:none;font-weight:800;font-size:9.5px;cursor:pointer;background:\${tradeMode === 'MANUAL' ? '#fbbf24' : 'transparent'};color:\${tradeMode === 'MANUAL' ? '#020617' : '#94a3b8'};">🖐️ تداول يدوي</button>
          </div>

          \${signalHtml}

          <div style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:4px;text-align:center;font-size:9px;">
            <div id="zad-stat-win" title="اضغط لزيادة عداد الربح" style="padding:3px 4px;background:rgba(16,185,129,0.12);border:1px solid rgba(16,185,129,0.65);border-radius:6px;cursor:pointer;white-space:nowrap;">✅ ربح <b style="font-size:11px;color:#fff;font-family:monospace;">\${winsCount}</b></div>
            <div id="zad-stat-loss" title="اضغط لزيادة عداد الخسارة" style="padding:3px 4px;background:rgba(239,68,68,0.12);border:1px solid rgba(239,68,68,0.65);border-radius:6px;cursor:pointer;white-space:nowrap;">❌ خسارة <b style="font-size:11px;color:#fff;font-family:monospace;">\${lossesCount}</b></div>
            <div style="padding:3px 4px;background:rgba(245,158,11,0.12);border:1px solid rgba(245,158,11,0.65);border-radius:6px;white-space:nowrap;">🎯 <b style="font-size:11px;color:#fbbf24;font-family:monospace;">\${rate}%</b></div>
          </div>

          <div style="display:flex;justify-content:space-between;align-items:center;padding-top:3px;border-top:1px solid #1e293b;font-size:9px;gap:3px;">
            <div style="display:flex;gap:3px;">
              \${[1, 5, 10, 20].map(a => \`<button class="zad-stake-btn" data-amt="\${a}" style="padding:2px 5px;border-radius:4px;border:none;font-weight:800;cursor:pointer;font-family:monospace;background:\${stakeUsd === a ? '#34d399' : '#1e293b'};color:\${stakeUsd === a ? '#020617' : '#cbd5e1'};">$\${a}</button>\`).join('')}
            </div>
            <button id="zad-btn-tf-chip" title="تغيير الإطار الزمني (M1 / M5)" style="padding:2px 5px;border-radius:4px;border:1px solid rgba(56,189,248,0.55);background:rgba(12,74,110,0.55);color:#7dd3fc;font-weight:800;font-size:8.5px;cursor:pointer;font-family:monospace;white-space:nowrap;">⏱️\${selectedTimeframe}</button>
            <button id="zad-btn-payout-chip" title="حماية رأس المال: رفض أي صفقة أقل من الحد الأدنى للعائد" style="padding:2px 5px;border-radius:4px;border:1px solid rgba(16,185,129,0.55);background:rgba(6,78,59,0.45);color:#6ee7b7;font-weight:800;font-size:8.5px;cursor:pointer;font-family:monospace;white-space:nowrap;">🛡️≥\${minPayoutPct}%</button>
            <button id="zad-btn-sound" style="padding:2px 5px;border-radius:4px;border:none;cursor:pointer;background:#1e293b;color:\${soundOn ? '#38bdf8' : '#64748b'};font-weight:700;font-size:9px;">\${soundOn ? '🔔' : '🔕'}</button>
          </div>
        </div>\`}
    \`;

    if (!hidden && (showToolsPanel || showInfoPanel)) {
      detachedPanel.style.display = 'block';
      detachedPanel.innerHTML = \`
        <div style="padding:5px 8px;background:linear-gradient(90deg,#0c4a6e,#0f172a);border-bottom:1px solid #1e293b;display:flex;justify-content:space-between;align-items:center;">
          <span style="color:\${showToolsPanel ? '#38bdf8' : '#7dd3fc'};font-weight:800;font-size:9.5px;">\${showToolsPanel ? '🛠️ اختبار أزرار المنصة' : 'ℹ️ معلومات الروبوت'}</span>
          <button id="zad-detached-close" style="padding:0px 4px;border:none;background:transparent;color:#94a3b8;font-size:11px;font-weight:700;cursor:pointer;">✕</button>
        </div>
        \${showToolsPanel ? \`
          <div style="padding:7px;display:flex;flex-direction:column;gap:5px;">
            <div style="display:flex;justify-content:space-between;align-items:center;font-size:9px;">
              <span style="color:#94a3b8;">الحالة التلقائية:</span>
              <button id="zad-btn-pin" style="padding:2px 6px;border-radius:4px;border:1px solid rgba(245,158,11,0.55);background:\${pinStep > 0 ? '#f59e0b' : 'rgba(120,53,15,0.45)'};color:\${pinStep > 0 ? '#020617' : '#fbbf24'};font-size:8.5px;font-weight:800;cursor:pointer;">\${pinStep > 0 ? '⏳ اختر من الشاشة...' : '📌 تثبيت يدوي'}</button>
            </div>
            <div style="display:flex;justify-content:space-around;font-size:8.5px;color:#cbd5e1;background:#090d16;padding:4px;border-radius:6px;border:1px solid #1e293b;">
              <span>🟢 شراء: <b style="color:\${callBtnDetected ? '#34d399' : '#fbbf24'};">\${callBtnDetected ? ('مكتشف' + (callBtnText ? ' (' + esc(callBtnText) + ')' : '') + ' ✓') : 'غير مكتشف ⚠️'}</b></span>
              <span>🔴 بيع: <b style="color:\${putBtnDetected ? '#34d399' : '#fbbf24'};">\${putBtnDetected ? ('مكتشف' + (putBtnText ? ' (' + esc(putBtnText) + ')' : '') + ' ✓') : 'غير مكتشف ⚠️'}</b></span>
            </div>
            <div style="background:#090d16;border:1px solid rgba(56,189,248,0.45);border-radius:6px;padding:4px 5px;display:flex;flex-direction:column;gap:3px;">
              <div style="display:flex;justify-content:space-between;align-items:center;font-size:8px;color:#7dd3fc;font-weight:800;">
                <span>⏱️ الإطار الزمني (الفريم):</span>
                <span style="font-family:monospace;color:#bae6fd;">\${selectedTimeframe === 'M5' ? '5 دقائق (M5)' : '1 دقيقة (M1)'}</span>
              </div>
              <div style="display:grid;grid-template-columns:repeat(2,1fr);gap:3px;">
                <button class="zad-tf-btn" data-tf="M1" style="padding:3px 4px;border-radius:4px;border:1px solid \${selectedTimeframe === 'M1' ? '#38bdf8' : '#334155'};background:\${selectedTimeframe === 'M1' ? '#0ea5e9' : '#1e293b'};color:\${selectedTimeframe === 'M1' ? '#020617' : '#cbd5e1'};font-size:8.5px;font-weight:800;cursor:pointer;">1 دقيقة (M1)</button>
                <button class="zad-tf-btn" data-tf="M5" style="padding:3px 4px;border-radius:4px;border:1px solid \${selectedTimeframe === 'M5' ? '#38bdf8' : '#334155'};background:\${selectedTimeframe === 'M5' ? '#0ea5e9' : '#1e293b'};color:\${selectedTimeframe === 'M5' ? '#020617' : '#cbd5e1'};font-size:8.5px;font-weight:800;cursor:pointer;">5 دقائق (M5)</button>
              </div>
            </div>
            <div style="background:#090d16;border:1px solid rgba(16,185,129,0.45);border-radius:6px;padding:4px 5px;display:flex;flex-direction:column;gap:3px;">
              <div style="display:flex;justify-content:space-between;align-items:center;font-size:8px;color:#6ee7b7;font-weight:800;">
                <span>🛡️ حماية رأس المال (أقل عائد):</span>
                <span style="font-family:monospace;color:\${(() => { const cp = cachedHudPair ? cachedPairPayoutMap.get(cachedHudPair) : null; return cp == null ? '#94a3b8' : cp >= minPayoutPct ? '#34d399' : '#f87171'; })()};">\${(() => { const cp = cachedHudPair ? cachedPairPayoutMap.get(cachedHudPair) : null; return cp == null ? 'العائد: --' : 'الحالي: ' + cp + '%' + (cp >= minPayoutPct ? ' ✓' : ' محظور'); })()}</span>
              </div>
              <div style="display:grid;grid-template-columns:repeat(3,1fr);gap:3px;">
                \${[80, 85, 90].map(pct => \`<button class="zad-min-payout-btn" data-pct="\${pct}" style="padding:2px 4px;border-radius:4px;border:1px solid \${minPayoutPct === pct ? '#10b981' : '#334155'};background:\${minPayoutPct === pct ? '#10b981' : '#1e293b'};color:\${minPayoutPct === pct ? '#020617' : '#cbd5e1'};font-family:monospace;font-size:8.5px;font-weight:800;cursor:pointer;">≥ \${pct}%</button>\`).join('')}
              </div>
            </div>
            <div style="display:flex;justify-content:space-between;align-items:center;font-size:8.5px;color:#94a3b8;padding:0 1px;">
              <span>📊 الزوج: <b style="color:#38bdf8;font-family:monospace;">\${esc(currentQuotexPair || 'غير محدد')}</b></span>
              <button id="zad-test-pair" style="padding:2px 6px;border-radius:4px;border:1px solid rgba(56,189,248,0.45);background:#0c4a6e;color:#bae6fd;font-size:8.5px;font-weight:700;cursor:pointer;">🔄 اختبار تبديل الزوج</button>
            </div>
            <div style="background:#090d16;border:1px solid #1e293b;border-radius:6px;padding:4px 5px;display:flex;flex-direction:column;gap:4px;">
              <div style="display:flex;justify-content:space-between;align-items:center;font-size:8px;color:#7dd3fc;font-weight:800;">
                <span>📋 الأزواج المعتمدة (قائمة الاختبار):</span>
                <span style="color:#64748b;font-family:monospace;">\${PERMANENT_SIX_PAIRS.filter(p => cachedOpenPairsSet.has(p) || currentQuotexPair === p).length}/\${PERMANENT_SIX_PAIRS.length} مفتوح</span>
              </div>
              <div style="display:grid;grid-template-columns:repeat(3,1fr);gap:3px;">
                \${PERMANENT_SIX_PAIRS.map(p => {
                  const isActivePair = currentQuotexPair === p;
                  const isOpenTab = isActivePair || cachedOpenPairsSet.has(p);
                  const pairPct = isOpenTab ? cachedPairPayoutMap.get(p) : null;
                  const pctLow = pairPct != null && pairPct < minPayoutPct;
                  const pctTag = pairPct != null ? \`<span style="font-size:7px;color:\${isActivePair ? '#020617' : pctLow ? '#fca5a5' : '#6ee7b7'};">\${pairPct}%</span>\` : '';
                  return \`<button class="zad-test-pair-btn" data-pair="\${p}" title="\${isOpenTab ? (pairPct != null ? 'مفتوح — العائد: ' + pairPct + '%' + (pctLow ? ' (محظور أقل من ' + minPayoutPct + '%)' : ' (مسموح)') : 'مفتوح في المنصة — اضغط للتبديل') : 'غير مفتوح في تبويبات المنصة حالياً'}" style="padding:3px 2px;border-radius:4px;border:1px solid \${isActivePair ? '#38bdf8' : pctLow ? 'rgba(239,68,68,0.6)' : isOpenTab ? 'rgba(16,185,129,0.5)' : '#334155'};background:\${isActivePair ? '#0ea5e9' : '#1e293b'};color:\${isActivePair ? '#020617' : isOpenTab ? '#f1f5f9' : '#94a3b8'};font-family:monospace;font-size:7.6px;font-weight:800;cursor:pointer;white-space:nowrap;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:0px;line-height:1.15;"><span><span style="color:\${isActivePair ? '#020617' : pctLow ? '#ef4444' : isOpenTab ? '#34d399' : '#64748b'};font-size:6.5px;">●</span> \${p}</span>\${pctTag}</button>\`;
                }).join('')}
              </div>
              \${(() => {
                const extraServerPairs = [];
                if (isAuth && Array.isArray(feed?.allowedPairs)) {
                  for (const sp of feed.allowedPairs) {
                    const norm = String(sp || '').trim().toUpperCase();
                    if (norm && !PERMANENT_SIX_PAIRS.includes(norm) && !extraServerPairs.includes(norm)) {
                      extraServerPairs.push(norm);
                    }
                  }
                }
                if (sig && sig.asset) {
                  const sNorm = String(sig.asset || '').trim().toUpperCase();
                  if (sNorm && !PERMANENT_SIX_PAIRS.includes(sNorm) && !extraServerPairs.includes(sNorm)) {
                    extraServerPairs.push(sNorm);
                  }
                }
                if (extraServerPairs.length === 0) return '';
                return \`<div style="border-top:1px dashed #1e293b;padding-top:3px;margin-top:1px;display:flex;flex-direction:column;gap:3px;"><div style="font-size:7.5px;color:#fbbf24;font-weight:700;">📡 أزواج السيرفر النشطة أيضاً:</div><div style="display:grid;grid-template-columns:repeat(3,1fr);gap:3px;">\${extraServerPairs.map(p => {
                  const isActivePair = currentQuotexPair === p;
                  const isOpenTab = isActivePair || cachedOpenPairsSet.has(p);
                  return \`<button class="zad-test-pair-btn" data-pair="\${p}" style="padding:2.5px 2px;border-radius:4px;border:1px solid \${isActivePair ? '#fbbf24' : isOpenTab ? 'rgba(245,158,11,0.5)' : '#334155'};background:\${isActivePair ? '#f59e0b' : '#111827'};color:\${isActivePair ? '#020617' : '#fde68a'};font-family:monospace;font-size:8px;font-weight:800;cursor:pointer;white-space:nowrap;">\${p}</button>\`;
                }).join('')}</div></div>\`;
              })()}
            </div>
            <div style="display:grid;grid-template-columns:1fr 1fr;gap:4px;">
              <button id="zad-test-call" style="padding:4px;border-radius:5px;border:1px solid #10b981;background:#022c22;color:#6ee7b7;font-weight:800;font-size:9px;cursor:pointer;">🟢 شراء (CALL)</button>
              <button id="zad-test-put" style="padding:4px;border-radius:5px;border:1px solid #ef4444;background:#450a0a;color:#fca5a5;font-weight:800;font-size:9px;cursor:pointer;">🔴 بيع (PUT)</button>
            </div>
            \${testFeedback ? \`<div style="padding:4px;border-radius:4px;background:\${testFeedback.includes('⚠️') ? 'rgba(245,158,11,0.14)' : 'rgba(16,185,129,0.14)'};border:1px solid \${testFeedback.includes('⚠️') ? 'rgba(245,158,11,0.45)' : 'rgba(16,185,129,0.4)'};color:\${testFeedback.includes('⚠️') ? '#fde68a' : '#6ee7b7'};font-size:8.5px;text-align:center;font-weight:700;">\${esc(testFeedback)}</div>\` : ''}
          </div>
        \` : \`
          <div style="padding:8px 10px;font-size:9.5px;color:#cbd5e1;display:flex;flex-direction:column;gap:5px;">
            <div style="display:flex;justify-content:space-between;"><span>🌐 الموقع:</span><a href="https://fx.zadtoo.com" target="_blank" style="color:#34d399;font-weight:700;text-decoration:none;">fx.zadtoo.com</a></div>
            <div style="display:flex;justify-content:space-between;"><span>📢 القناة:</span><a href="https://t.me/ZadNBFX" target="_blank" style="color:#38bdf8;font-weight:700;text-decoration:none;">@ZadNBFX</a></div>
            <div style="display:flex;justify-content:space-between;border-top:1px solid #1e293b;padding-top:4px;"><span>👨‍💻 برمجة:</span><strong style="color:#fbbf24;">Nabil Barakat</strong></div>
          </div>
        \`}
      \`;
      positionDetachedPanel();
    } else {
      detachedPanel.style.display = 'none';
    }

    const hdr = root.querySelector('#zad-hud-hdr');
    if (hdr) attachDrag(hdr);
    const bTools = root.querySelector('#zad-btn-tools');
    if (bTools) bTools.onclick = () => {
      showToolsPanel = !showToolsPanel;
      if (showToolsPanel) {
        showInfoPanel = false;
        cachedHudDomAtMs = 0;
      }
      renderHud();
    };
    const bInfo = root.querySelector('#zad-btn-info');
    if (bInfo) bInfo.onclick = () => {
      showInfoPanel = !showInfoPanel;
      if (showInfoPanel) showToolsPanel = false;
      renderHud();
    };
    const bDetachedClose = detachedPanel.querySelector('#zad-detached-close');
    if (bDetachedClose) bDetachedClose.onclick = () => {
      showToolsPanel = false;
      showInfoPanel = false;
      renderHud();
    };
    const bQuran = root.querySelector('#zad-btn-quran');
    if (bQuran) bQuran.onclick = toggleQuran;
    const bQuranPlay = root.querySelector('#zad-quran-play');
    if (bQuranPlay) bQuranPlay.onclick = () => { if (quranAudio) { isQuranPlaying ? quranAudio.pause() : quranAudio.play().catch(() => {}); } };
    const bQuranStop = root.querySelector('#zad-quran-stop');
    if (bQuranStop) bQuranStop.onclick = () => { if (quranAudio) { quranAudio.pause(); } isQuranPlaying = false; showQuranBar = false; renderHud(); };
    const bKey = root.querySelector('#zad-btn-key');
    if (bKey) bKey.onclick = () => { showKeyPanel = !showKeyPanel; keyPanelError = ''; renderHud(); };
    const bReKey = root.querySelector('#zad-btn-rekey');
    if (bReKey) bReKey.onclick = () => { showKeyPanel = true; keyPanelError = ''; renderHud(); };
    const bMin = root.querySelector('#zad-btn-min');
    if (bMin) bMin.onclick = () => { minimized = !minimized; writeStore('minimized', minimized); renderHud(); };
    const bClose = root.querySelector('#zad-btn-close');
    if (bClose) bClose.onclick = () => { hidden = true; root.style.display = 'none'; detachedPanel.style.display = 'none'; restorePill.style.display = 'block'; };
    const kInpField = root.querySelector('#zad-inp-key');
    const bSaveKey = root.querySelector('#zad-btn-savekey');
    if (kInpField && bSaveKey) {
      kInpField.onkeydown = (ev) => {
        if (ev.key === 'Enter') {
          ev.preventDefault();
          bSaveKey.click();
        }
      };
    }
    if (bSaveKey) {
      bSaveKey.onclick = () => {
        const kInp = root.querySelector('#zad-inp-key');
        const nextKey = cleanRobotKey(kInp?.value || '');
        if (!nextKey) {
          keyPanelError = '⚠️ يرجى إدخال مفتاح العضو أولاً قبل الحفظ.';
          showKeyPanel = true;
          renderHud();
          return;
        }
        apiKey = nextKey;
        keyPanelError = '';
        pollGeneration += 1;
        isPollingInFlight = false;
        isCheckingKey = true;
        writeStore('apiKey', apiKey);
        try {
          if (typeof GM_setValue === 'function') GM_setValue('zad_robot_live_payload_v5', '');
        } catch (_) {}
        showKeyPanel = false;
        lastFeed = null;
        lastConnError = '';
        renderHud();
        pollFeed(true);
      };
    }
    const bAuto = root.querySelector('#zad-mode-auto');
    if (bAuto) bAuto.onclick = () => { tradeMode = 'AUTO'; writeStore('tradeMode', 'AUTO'); renderHud(); };
    const bManual = root.querySelector('#zad-mode-manual');
    if (bManual) bManual.onclick = () => { tradeMode = 'MANUAL'; writeStore('tradeMode', 'MANUAL'); renderHud(); };
    const bSound = root.querySelector('#zad-btn-sound');
    if (bSound) bSound.onclick = () => { soundOn = !soundOn; writeStore('soundOn', soundOn); renderHud(); };
    const bStatW = root.querySelector('#zad-stat-win');
    if (bStatW) bStatW.onclick = () => { winsCount += 1; writeStore('winsCount', winsCount); renderHud(); };
    const bStatL = root.querySelector('#zad-stat-loss');
    if (bStatL) bStatL.onclick = () => { lossesCount += 1; writeStore('lossesCount', lossesCount); renderHud(); };
    root.querySelectorAll('.zad-stake-btn').forEach(btn => {
      btn.onclick = () => { stakeUsd = Number(btn.getAttribute('data-amt')) || 5; writeStore('stakeUsd', stakeUsd); renderHud(); };
    });
    const applySelectedTimeframe = (tfNext) => {
      const normalizedTf = tfNext === 'M5' ? 'M5' : 'M1';
      selectedTimeframe = normalizedTf;
      writeStore('selectedTimeframe', normalizedTf);
      clearScheduledEntryTimers();
      activeTradeStickySig = null;
      lastAlertedId = null;
      scheduledEntrySigId = '';
      scheduledEntrySigObj = null;
      prewarmedTradeBtn = null;
      prewarmedTradeDir = '';
      const expRes = ensureExpiryOnQuotex(normalizedTf);
      if (lastFeed && typeof lastFeed === 'object') {
        lastFeed = Object.assign({}, lastFeed, { activeSignal: pickSignalForTimeframe(lastFeed, normalizedTf) });
      }
      testFeedback = normalizedTf === 'M5'
        ? (expRes.readable && !expRes.ok ? '⏱️ تم اختيار M5 — اضبط مدة المنصة يدوياً على 00:05:00' : '⏱️ تم تفعيل فريم 5 دقائق (M5) مع فلتر M15')
        : (expRes.readable && !expRes.ok ? '⏱️ تم اختيار M1 — اضبط مدة المنصة يدوياً على 00:01:00' : '⏱️ تم تفعيل فريم الدقيقة (M1)');
      renderHud();
      setTimeout(() => { testFeedback = ''; renderHud(); }, 3500);
    };
    const bTfChip = root.querySelector('#zad-btn-tf-chip');
    if (bTfChip) {
      bTfChip.onclick = () => {
        showToolsPanel = true;
        showInfoPanel = false;
        cachedHudDomAtMs = 0;
        renderHud();
      };
    }
    detachedPanel.querySelectorAll('.zad-tf-btn').forEach(btn => {
      btn.onclick = () => applySelectedTimeframe(btn.getAttribute('data-tf'));
    });
    const bPayoutChip = root.querySelector('#zad-btn-payout-chip');
    if (bPayoutChip) {
      bPayoutChip.onclick = () => {
        showToolsPanel = true;
        showInfoPanel = false;
        cachedHudDomAtMs = 0;
        renderHud();
      };
    }
    detachedPanel.querySelectorAll('.zad-min-payout-btn').forEach(btn => {
      btn.onclick = () => {
        const pct = Math.max(80, Math.min(95, Number(btn.getAttribute('data-pct')) || 80));
        minPayoutPct = pct;
        writeStore('minPayoutPct', pct);
        testFeedback = '🛡️ تم ضبط حماية رأس المال: رفض أي صفقة أقل من ' + pct + '%';
        renderHud();
        setTimeout(() => { testFeedback = ''; renderHud(); }, 3200);
      };
    });
    const bPin = detachedPanel.querySelector('#zad-btn-pin');
    if (bPin) {
      bPin.onclick = () => {
        pinStep = 1;
        testFeedback = '📌 الخطوة 1/2: اضغط الآن على زر الصعود الأخضر (CALL) في منصة كيوتكس';
        renderHud();
      };
    }
    const triggerTestPairSwitch = (targetTestPair) => {
      if (!targetTestPair) return;
      const res = clickPairOnQuotex(targetTestPair, true);
      if (res && res.alreadyActive) {
        testFeedback = '✅ الزوج ' + targetTestPair + ' مفعّل بالفعل على الشارت!';
        renderHud();
        setTimeout(() => { testFeedback = ''; renderHud(); }, 3200);
        return;
      }
      if (!res || !res.found) {
        testFeedback = '⚠️ تبويب ' + targetTestPair + ' غير مفتوح في كيوتكس — افتحه من (+) أولاً';
        renderHud();
        setTimeout(() => { testFeedback = ''; renderHud(); }, 4200);
        return;
      }
      testFeedback = '🔄 جاري تبديل الشارت إلى ' + targetTestPair + '...';
      cachedHudDomAtMs = 0;
      renderHud();
      setTimeout(() => {
        cachedHudDomAtMs = 0;
        const afterP = getCurrentActivePairOnQuotex();
        testFeedback = afterP === targetTestPair
          ? ('✅ تم التبديل بنجاح إلى ' + afterP + '!')
          : ('⚠️ تعذر تأكيد التبديل إلى ' + targetTestPair + ' (الحالي: ' + (afterP || 'غير محدد') + ')');
        renderHud();
        setTimeout(() => { testFeedback = ''; renderHud(); }, 3800);
      }, 320);
    };

    const bTestPair = detachedPanel.querySelector('#zad-test-pair');
    if (bTestPair) {
      bTestPair.onclick = () => {
        const curP = getCurrentActivePairOnQuotex();
        const serverExtras = (isAuth && Array.isArray(feed?.allowedPairs)) ? feed.allowedPairs : [];
        const candidates = [...PERMANENT_SIX_PAIRS, ...serverExtras.filter(p => !PERMANENT_SIX_PAIRS.includes(p))];
        const targetTestPair = candidates.find(p => p !== curP && Boolean(findPairTabOnQuotex(p))) || (curP === 'GBP/JPY' ? 'EUR/JPY' : 'GBP/JPY');
        triggerTestPairSwitch(targetTestPair);
      };
    }
    detachedPanel.querySelectorAll('.zad-test-pair-btn').forEach(btn => {
      btn.onclick = () => {
        const targetTestPair = String(btn.getAttribute('data-pair') || '').trim();
        triggerTestPairSwitch(targetTestPair);
      };
    });
    const bTestCall = detachedPanel.querySelector('#zad-test-call');
    if (bTestCall) {
      bTestCall.onclick = () => {
        const ok = clickTradeButton('CALL');
        testFeedback = ok ? '✅ تم النقر على زر الشراء (CALL) بنجاح!' : '⚠️ لم يتم العثور على زر CALL — اضغط "📌 تثبيت يدوي"';
        renderHud();
        setTimeout(() => { testFeedback = ''; renderHud(); }, 4000);
      };
    }
    const bTestPut = detachedPanel.querySelector('#zad-test-put');
    if (bTestPut) {
      bTestPut.onclick = () => {
        const ok = clickTradeButton('PUT');
        testFeedback = ok ? '✅ تم النقر على زر البيع (PUT) بنجاح!' : '⚠️ لم يتم العثور على زر PUT — اضغط "📌 تثبيت يدوي"';
        renderHud();
        setTimeout(() => { testFeedback = ''; renderHud(); }, 4000);
      };
    }
  }

  let isPollingInFlight = false;
  let pollGeneration = 0;

  async function pollFeed(force) {
    if (!apiKey) {
      isCheckingKey = false;
      isPollingInFlight = false;
      renderHud();
      return;
    }
    if (isPollingInFlight && !force) {
      return;
    }
    const myGen = pollGeneration;
    const keySnapshot = apiKey;
    isPollingInFlight = true;

    let resolvedData = null;
    let resolvedOrigin = activeServerOrigin;
    let lastErrorSeen = '';

    try {
      // 1. Fast path: check cross-tab Express/Cloud bridge ONLY if it holds an authorized session within 8s
      let fromBridge = false;
      try {
        if (typeof GM_getValue === 'function') {
          const bridgeRaw = GM_getValue('zad_robot_live_payload_v5', '');
          if (bridgeRaw) {
            const parsedBridge = JSON.parse(bridgeRaw);
            const bridgeKeyMatch = !parsedBridge?.key || cleanRobotKey(parsedBridge.key) === cleanRobotKey(apiKey);
            if (
              parsedBridge &&
              parsedBridge.data &&
              parsedBridge.data.authorized === true &&
              bridgeKeyMatch &&
              Date.now() - (parsedBridge.ts || 0) < 8000
            ) {
              resolvedData = parsedBridge.data;
              resolvedOrigin = parsedBridge.origin || activeServerOrigin;
              fromBridge = true;
            }
          }
        }
      } catch (_) {}

      // 2. Direct Google Cloud Firestore verification FIRST (cached license + adaptive low-quota polling)
      let fsRejectData = null;
      if (!resolvedData) {
        const fsData = await fetchDirectFromFirestore(apiKey, Boolean(force)).catch(() => null);
        if (fsData && fsData.authorized === true) {
          resolvedData = fsData;
          resolvedOrigin = 'fx.zadtoo.com (Cloud)';
        } else if (fsData && typeof fsData.authorized === 'boolean') {
          fsRejectData = fsData;
        }
      }

      // 3. Non-blocking Express check: NEVER stall Firestore polling behind a slow 2s Express race
      let expressRejectData = null;
      const needClockCalib = Date.now() - lastExpressClockSyncMs >= 120000;
      const shouldProbeExpress = !fromBridge && (!resolvedData || (!resolvedData.activeSignal && needClockCalib));
      if (shouldProbeExpress) {
        const nowMs = Date.now();
        const orderedOrigins = [
          activeServerOrigin,
          ...CANDIDATE_ORIGINS.filter(o => o !== activeServerOrigin)
        ].filter(o => o && o !== 'fx.zadtoo.com (Cloud)' && !o.includes('zadtoo.com') && (originCooldownUntil.get(o) || 0) <= nowMs);

        if (orderedOrigins.length > 0) {
          const raceResult = await new Promise((resolveRace) => {
            let pending = orderedOrigins.length;
            let settled = false;
            let bestAuthPayload = null;
            let bestOrigin = '';
            let bestReject = null;
            let bestErr = '';

            orderedOrigins.forEach((origin) => {
              const feedUrl = \`\${origin}/api/quotex-robot/feed?apiKey=\${encodeURIComponent(apiKey)}\`;
              requestJson(feedUrl, 'GET', undefined, 1200).then((resp) => {
                if (settled) return;
                if (resp && resp.data && resp.data.authorized === true) {
                  resp.data._rttHalfMs = resp.rttHalfMs || 0;
                  if (!bestAuthPayload || resp.data.activeSignal) {
                    bestAuthPayload = resp.data;
                    bestOrigin = origin;
                  }
                  if (resp.data.activeSignal || !resolvedData) {
                    settled = true;
                    return resolveRace({ data: resp.data, origin, reject: null, err: '' });
                  }
                } else if (resp && resp.data && typeof resp.data.authorized === 'boolean') {
                  bestReject = resp.data;
                } else if (resp && resp.isHtmlRedirect) {
                  originCooldownUntil.set(origin, Date.now() + 60000);
                } else if (resp && resp.error && resp.error !== 'HTML_REDIRECT') {
                  bestErr = resp.error;
                  originCooldownUntil.set(origin, Date.now() + 30000);
                }
                pending -= 1;
                if (pending <= 0 && !settled) {
                  settled = true;
                  resolveRace({ data: bestAuthPayload, origin: bestOrigin, reject: bestReject, err: bestErr });
                }
              });
            });
          });

          if (raceResult.data) {
            if (!resolvedData || raceResult.data.activeSignal) {
              resolvedData = raceResult.data;
              resolvedOrigin = raceResult.origin;
            } else if (typeof raceResult.data.serverEpochMs === 'number') {
              const rttComp = Math.min(400, Math.max(0, Number(raceResult.data._rttHalfMs) || 0));
              serverOffsetMs = (raceResult.data.serverEpochMs + rttComp) - Date.now();
              lastExpressClockSyncMs = Date.now();
            }
          }
          if (raceResult.reject) expressRejectData = raceResult.reject;
          if (raceResult.err) lastErrorSeen = raceResult.err;
        }
      }

      if (!resolvedData) {
        resolvedData = fsRejectData || expressRejectData;
        if (fsRejectData) resolvedOrigin = 'fx.zadtoo.com (Cloud)';
      }

      if (myGen !== pollGeneration || keySnapshot !== apiKey) {
        return;
      }

      if (resolvedData) {
        applyFeedPayload(resolvedData, resolvedOrigin);
      } else {
        connErrorMode = 'NET';
        lastConnError = lastErrorSeen || 'تعذر الاتصال بالسيرفر أو السحابة للتحقق من الصلاحية';
      }
    } finally {
      isPollingInFlight = false;
      if (myGen === pollGeneration) {
        isCheckingKey = false;
      }
    }

    const activeEl = document.activeElement;
    const isTypingKey = showKeyPanel && activeEl && activeEl.id === 'zad-inp-key';
    if (!hidden && !isTypingKey) renderHud();
  }

  if (typeof GM_addValueChangeListener === 'function') {
    try {
      GM_addValueChangeListener('zad_robot_live_payload_v5', (_name, _oldVal, newVal) => {
        try {
          if (!newVal) return;
          const parsedBridge = JSON.parse(newVal);
          const bridgeKeyMatch = !parsedBridge?.key || cleanRobotKey(parsedBridge.key) === cleanRobotKey(apiKey);
          if (parsedBridge && parsedBridge.data && bridgeKeyMatch) {
            applyFeedPayload(parsedBridge.data, parsedBridge.origin || activeServerOrigin);
            const activeEl = document.activeElement;
            const isTypingKey = showKeyPanel && activeEl && activeEl.id === 'zad-inp-key';
            if (!hidden && !isTypingKey) renderHud();
          }
        } catch (_) {}
      });
    } catch (_) {}
  }

  renderHud();
  pollFeed();
  setInterval(pollFeed, 600);
  setInterval(() => {
    const activeEl = document.activeElement;
    const isTypingKey = showKeyPanel && activeEl && activeEl.id === 'zad-inp-key';
    if (hidden || isTypingKey) return;
    const isRadarState = Boolean(
      !minimized &&
      apiKey &&
      lastFeed &&
      lastFeed.ok &&
      lastFeed.authorized &&
      lastFeed.marketOpen &&
      !lastFeed.isLockedOutsideHours &&
      !lastFeed.activeSignal
    );
    const radarCard = root.querySelector('#zad-radar-card');
    if (isRadarState && radarCard) {
      const cdEl = root.querySelector('#zad-radar-countdown');
      const barEl = root.querySelector('#zad-radar-bar-fill');
      const durSec = selectedTimeframe === 'M5' ? 300 : 60;
      const nowServerSec = Math.floor((Date.now() + serverOffsetMs) / 1000);
      const candleLeft = durSec - (nowServerSec % durSec);
      const scanPct = Math.min(100, Math.max(8, Math.round(((durSec - candleLeft) / durSec) * 100)));
      if (cdEl) {
        cdEl.textContent = selectedTimeframe === 'M5'
          ? (Math.floor(candleLeft / 60) + ':' + String(candleLeft % 60).padStart(2, '0'))
          : (candleLeft + 'ث');
      }
      if (barEl) barEl.style.width = scanPct + '%';
      return;
    }
    renderHud();
  }, 1000);
})();
`;
}
