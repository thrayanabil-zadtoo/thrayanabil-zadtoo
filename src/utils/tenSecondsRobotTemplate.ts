import firebaseConfig from '../../firebase-applet-config.json';
import {
  TEN_SECONDS_BOT_VERSION,
  TEN_SECONDS_KEY_HASH_PREFIX,
  TEN_SECONDS_MASTER_GATE_KEY,
  cleanTenSecondsLicenseKey
} from '../types/tenSecondsLicense';

export type EntryTimingMode = 'INSTANT' | 'ON_30S_MARK' | 'ON_MINUTE_00' | 'ON_10S_MARK';

export interface TenSecondsConfigOptions {
  botName?: string;
  tradeMode?: 'AUTO' | 'MANUAL';
  entryTiming?: EntryTimingMode;
  timeframeSec?: number;
  strategyStyle?: 'BALANCED' | 'MOMENTUM' | 'REVERSAL';
  sensitivity?: 'FAST' | 'NORMAL' | 'STRICT';
  baseStakeUsd?: number;
  compensationEnabled?: boolean;
  compensationMultiplier?: number;
  maxCompensationSteps?: number;
  soundEnabled?: boolean;
  autoSet10sExpiry?: boolean;
  instantCooldownMs?: number;
  profitLockMode?: 'BALANCED' | 'FAST' | 'TRAILING' | 'OFF';
  rapidOtcMode?: boolean;
  licenseKey?: string;
  serverOrigin?: string;
  fallbackOrigins?: string[];
}

const VALID_TIMEFRAMES_SEC = [5, 10, 15, 30, 60, 120, 180, 300];
const VALID_ENTRY_TIMINGS: readonly EntryTimingMode[] = ['INSTANT', 'ON_30S_MARK', 'ON_MINUTE_00', 'ON_10S_MARK'];
const VALID_PROFIT_LOCK_MODES = ['BALANCED', 'FAST', 'TRAILING', 'OFF'] as const;

// Kept as a standalone raw string so server-side obfuscation of the outer userscript
// never injects sandbox-scoped string-array references into the page-context <script>.
const PAGE_HOOKS_IIFE_CODE = String.raw`(function installRealPageHooks() {
  if (window.__zad10sPageHooksInstalled) return;
  window.__zad10sPageHooksInstalled = true;

  const mainQuotes = { ws: {}, hist: {}, c1: null, c2: null, t: 0 };
  let lastDomFlushAt = 0;
  let flushScheduled = false;

  const flushToDom = () => {
    flushScheduled = false;
    try {
      const rootEl = document.documentElement;
      if (!rootEl) return;
      mainQuotes.t = Date.now();
      const keys = Object.keys(mainQuotes.ws);
      if (keys.length > 40) {
        for (const k of keys) {
          if (mainQuotes.t - mainQuotes.ws[k][1] > 30000) delete mainQuotes.ws[k];
        }
      }
      const hKeys = Object.keys(mainQuotes.hist);
      for (const hk of hKeys) {
        if (mainQuotes.t - mainQuotes.hist[hk].ts > 25000) delete mainQuotes.hist[hk];
      }
      rootEl.setAttribute('data-zad10s-live', JSON.stringify(mainQuotes));
      lastDomFlushAt = mainQuotes.t;
    } catch (_) {}
  };

  const scheduleFlush = () => {
    const now = Date.now();
    if (now - lastDomFlushAt >= 65) {
      flushToDom();
    } else if (!flushScheduled) {
      flushScheduled = true;
      setTimeout(flushToDom, 65);
    }
  };

  const normMainPk = (s) => String(s || '').toUpperCase().replace(/\(OTC\)/gi, 'OTC').replace(/[^A-Z0-9]/g, '');

  const recordMainQuote = (pairStr, priceVal, srcKind) => {
    const p = Number(priceVal);
    if (!Number.isFinite(p) || p <= 0 || p >= 1000000) return;
    const now = Date.now();
    if (srcKind === 'canvas') {
      mainQuotes.c1 = [p, now];
      scheduleFlush();
      return;
    }
    if (srcKind === 'canvas2') {
      mainQuotes.c2 = [p, now];
      scheduleFlush();
      return;
    }
    const pk = normMainPk(pairStr);
    if (pk.length >= 5) {
      mainQuotes.ws[pk] = [p, now];
      scheduleFlush();
    }
  };

  const extractMainQuotes = (rawMsg) => {
    if (!rawMsg || typeof rawMsg !== 'string') return;
    const payloadStr = rawMsg.trim();
    if (!payloadStr) return;
    const b1 = payloadStr.indexOf('[');
    const b2 = payloadStr.indexOf('{');
    const sIdx = b1 >= 0 && b2 >= 0 ? Math.min(b1, b2) : Math.max(b1, b2);
    if (sIdx < 0) return;
    let parsed;
    try { parsed = JSON.parse(payloadStr.slice(sIdx)); } catch (_) { return; }

    const walk = (node) => {
      if (!node) return;
      if (Array.isArray(node)) {
        if (node.length >= 2 && typeof node[0] === 'string') {
          const pk = normMainPk(node[0]);
          if (pk.length >= 5 && !/^\d+$/.test(pk) && /(USD|EUR|GBP|JPY|AUD|CAD|CHF|NZD|OTC|BTC|ETH|XAU|GOLD|SILVER)/i.test(node[0])) {
            const hasTs = typeof node[1] === 'number' && node[1] >= 100000000;
            for (let i = 1; i < Math.min(node.length, 6); i++) {
              const v = Number(node[i]);
              if (Number.isFinite(v) && v > 0 && v < 1000000) {
                if (Math.abs(v - Math.round(v)) > 1e-6 || (hasTs && i >= 2 && v > 0.01)) {
                  recordMainQuote(node[0], v, 'ws');
                  return;
                }
              }
            }
          }
        }
        for (let i = 0; i < Math.min(node.length, 400); i++) walk(node[i]);
        return;
      }
      if (typeof node === 'object') {
        const pairStr = node.asset || node.pair || node.symbol || node.ticker || node.name || node.s || node.a || '';
        const priceVal = Number(node.price ?? node.close ?? node.rate ?? node.quote ?? node.value ?? node.last ?? node.bid ?? node.ask ?? node.p ?? node.c ?? node.q);
        if (pairStr && Number.isFinite(priceVal) && priceVal > 0 && priceVal < 1000000 && Math.abs(priceVal - Math.round(priceVal)) > 1e-6) {
          recordMainQuote(pairStr, priceVal, 'ws');
        }
        const seriesArr = Array.isArray(node.data) ? node.data : Array.isArray(node.candles) ? node.candles : Array.isArray(node.history) ? node.history : null;
        if (pairStr && seriesArr && seriesArr.length > 0) {
          if (seriesArr.length >= 3) {
            const pkHist = normMainPk(pairStr);
            if (pkHist.length >= 5) {
              const nowH = Date.now();
              const condensed = [];
              const tail = seriesArr.slice(-36);
              for (let ci = 0; ci < tail.length; ci++) {
                const it = tail[ci];
                if (Array.isArray(it) && it.length >= 5) {
                  const rt = Number(it[0]);
                  const tsMs = rt > 1e12 ? rt : (rt > 1e9 ? rt * 1000 : nowH);
                  const p1 = Number(it[1]), p2 = Number(it[2]), p3 = Number(it[3]), p4 = Number(it[4]);
                  if ([p1, p2, p3, p4].every((v) => Number.isFinite(v) && v > 0 && v < 1000000)) {
                    const hi = Math.max(p1, p2, p3, p4), lo = Math.min(p1, p2, p3, p4);
                    const cl = (p2 === hi && p3 === lo) ? p4 : ((p3 === hi && p4 === lo && p2 !== hi && p2 !== lo) || p3 > p4 ? p2 : p4);
                    condensed.push([tsMs, p1, hi, lo, cl]);
                  }
                } else if (it && typeof it === 'object') {
                  const rt = Number(it.time ?? it.timestamp ?? it.ts ?? it.t ?? 0);
                  const tsMs = rt > 1e12 ? rt : (rt > 1e9 ? rt * 1000 : nowH);
                  const o = Number(it.open ?? it.o), c = Number(it.close ?? it.c ?? it.price ?? it.value);
                  const h = Number(it.high ?? it.h ?? Math.max(o || 0, c || 0)), l = Number(it.low ?? it.l ?? Math.min(o || Infinity, c || Infinity));
                  if (Number.isFinite(o) && Number.isFinite(c) && o > 0 && c > 0) {
                    condensed.push([tsMs, o, Math.max(h || o, o, c), Math.min(l || o, o, c), c]);
                  }
                }
              }
              if (condensed.length >= 3) {
                mainQuotes.hist[pkHist] = { ts: nowH, bars: condensed };
                scheduleFlush();
              }
            }
          }
          const lastCandle = seriesArr[seriesArr.length - 1];
          const cPrice = Array.isArray(lastCandle)
            ? Number(lastCandle[4] ?? lastCandle[1] ?? lastCandle[2])
            : lastCandle && typeof lastCandle === 'object'
            ? Number(lastCandle.close ?? lastCandle.c ?? lastCandle.price ?? lastCandle.value)
            : NaN;
          if (Number.isFinite(cPrice) && cPrice > 0 && cPrice < 1000000 && Math.abs(cPrice - Math.round(cPrice)) > 1e-6) {
            recordMainQuote(pairStr, cPrice, 'ws');
          }
        }
        const keys = Object.keys(node);
        for (let i = 0; i < Math.min(keys.length, 25); i++) {
          const k = keys[i];
          const val = node[k];
          if (typeof val === 'number' && Number.isFinite(val) && val > 0 && val < 1000000 && Math.abs(val - Math.round(val)) > 1e-6 && /^[A-Z0-9_\/\-]{5,18}$/i.test(k) && /(USD|EUR|GBP|JPY|AUD|CAD|CHF|NZD|OTC|BTC|ETH|XAU)/i.test(k)) {
            recordMainQuote(k, val, 'ws');
          } else if (val && typeof val === 'object') {
            walk(val);
          }
        }
      }
    };
    walk(parsed);
  };

  const scanMainMsgPack = (u8) => {
    try {
      if (!u8 || u8.byteLength < 14 || u8.byteLength > 131072) return;
      const latin = new TextDecoder('latin1').decode(u8);
      const re = /([A-Z0-9]{2,8}(?:\/[A-Z0-9]{2,6}|_[A-Z]{3,5})?(?:_otc)?)/gi;
      let m;
      const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
      while ((m = re.exec(latin)) !== null) {
        const tok = m[1];
        if (!tok || tok.length < 5 || /^\d+$/.test(tok)) continue;
        if (!/(USD|EUR|GBP|JPY|AUD|CAD|CHF|NZD|OTC|BTC|ETH|XAU|GOLD|SILVER)/i.test(tok)) continue;
        const startOff = m.index + tok.length;
        const lim = Math.min(u8.byteLength - 5, startOff + 42);
        for (let i = startOff; i <= lim; i++) {
          if (u8[i] === 0xcb && i + 8 < u8.byteLength) {
            const v = dv.getFloat64(i + 1, false);
            if (Number.isFinite(v) && v > 0.0001 && v < 1000000 && Math.abs(v - Math.round(v)) > 1e-6) {
              recordMainQuote(tok, v, 'ws');
              break;
            }
            if (Number.isFinite(v) && v >= 100000000 && v <= 9999999999999) i += 8;
          } else if (u8[i] === 0xca && i + 4 < u8.byteLength) {
            const v = dv.getFloat32(i + 1, false);
            if (Number.isFinite(v) && v > 0.0001 && v < 1000000 && Math.abs(v - Math.round(v)) > 1e-6) {
              recordMainQuote(tok, v, 'ws');
              break;
            }
            if (Number.isFinite(v) && v >= 100000000 && v <= 9999999999999) i += 4;
          }
        }
      }
    } catch (_) {}
  };

  const handleMainU8 = (u8) => {
    if (!u8 || !u8.length) return;
    const txt = new TextDecoder('utf-8', { fatal: false }).decode(u8);
    if (txt.includes('[') || txt.includes('{')) extractMainQuotes(txt);
    scanMainMsgPack(u8);
    if (typeof DecompressionStream === 'function' && u8.length > 6 && !txt.includes('[{')) {
      const payloads = u8[0] < 0x20 && u8.length > 7 ? [u8, u8.subarray(1)] : [u8];
      for (const sl of payloads) {
        for (const fmt of ['deflate', 'deflate-raw', 'gzip']) {
          try {
            const ds = new DecompressionStream(fmt);
            new Response(new Blob([sl]).stream().pipeThrough(ds)).text().then((dec) => {
              if (dec && (dec.includes('[') || dec.includes('{'))) extractMainQuotes(dec);
            }).catch(() => {});
          } catch (_) {}
        }
      }
    }
  };

  const sendCanvasPrice = (price, src) => {
    recordMainQuote('', price, src || 'canvas');
  };

  const forwardData = (d) => {
    try {
      if (d === null || d === undefined) return;
      if (typeof d === 'string') {
        extractMainQuotes(d);
        return;
      }
      const tag = Object.prototype.toString.call(d);
      const isAB = (typeof ArrayBuffer !== 'undefined' && d instanceof ArrayBuffer) || tag === '[object ArrayBuffer]';
      const isBlob = (typeof Blob !== 'undefined' && d instanceof Blob) || tag === '[object Blob]';
      const isView =
        ArrayBuffer.isView(d) ||
        Boolean(d && typeof d === 'object' && d.buffer && Object.prototype.toString.call(d.buffer) === '[object ArrayBuffer]' && typeof d.byteLength === 'number');
      if (isAB) {
        handleMainU8(new Uint8Array(d));
      } else if (isView) {
        handleMainU8(new Uint8Array(d.buffer, d.byteOffset || 0, d.byteLength));
      } else if (isBlob && typeof d.arrayBuffer === 'function') {
        d.arrayBuffer().then((buf) => handleMainU8(new Uint8Array(buf))).catch(() => {});
      } else if (typeof d === 'object') {
        try { extractMainQuotes(JSON.stringify(d)); } catch (_) {}
      }
    } catch (_) {}
  };

  // 1. WebSocket constructor hook
  try {
    const OrigWS = window.WebSocket;
    if (OrigWS && !window.__zad10sWsHooked) {
      window.__zad10sWsHooked = true;
      const WrappedWS = function (url, protocols) {
        const ws = protocols !== undefined ? new OrigWS(url, protocols) : new OrigWS(url);
        try {
          ws.addEventListener('message', (ev) => forwardData(ev.data));
        } catch (_) {}
        return ws;
      };
      WrappedWS.prototype = OrigWS.prototype;
      WrappedWS.CONNECTING = OrigWS.CONNECTING;
      WrappedWS.OPEN = OrigWS.OPEN;
      WrappedWS.CLOSING = OrigWS.CLOSING;
      WrappedWS.CLOSED = OrigWS.CLOSED;
      window.WebSocket = WrappedWS;
    }
  } catch (_) {}

  // 2. MessageEvent.prototype.data getter hook (catches WebSockets opened BEFORE script injected + Worker messages)
  try {
    if (MessageEvent.prototype && !window.__zad10sMsgEvHooked) {
      window.__zad10sMsgEvHooked = true;
      const seenEvents = new WeakSet();
      const desc = Object.getOwnPropertyDescriptor(MessageEvent.prototype, 'data');
      if (desc && desc.get) {
        const origGet = desc.get;
        Object.defineProperty(MessageEvent.prototype, 'data', {
          configurable: true,
          get: function () {
            const val = origGet.call(this);
            try {
              if (!seenEvents.has(this)) {
                seenEvents.add(this);
                const tgt = this.target;
                const isWsOrWorker =
                  !tgt ||
                  (typeof WebSocket !== 'undefined' && tgt instanceof WebSocket) ||
                  (typeof Worker !== 'undefined' && tgt instanceof Worker) ||
                  (typeof MessagePort !== 'undefined' && tgt instanceof MessagePort);
                if (isWsOrWorker) forwardData(val);
              }
            } catch (_) {}
            return val;
          }
        });
      }
    }
  } catch (_) {}

  // 3. Web Worker message listener (in case Quotex runs WS inside a Worker)
  try {
    const OrigWorker = window.Worker;
    if (OrigWorker && !window.__zad10sWorkerHooked) {
      window.__zad10sWorkerHooked = true;
      const WrappedWorker = function (url, options) {
        const w = options !== undefined ? new OrigWorker(url, options) : new OrigWorker(url);
        try {
          w.addEventListener('message', (ev) => forwardData(ev.data));
        } catch (_) {}
        return w;
      };
      WrappedWorker.prototype = OrigWorker.prototype;
      window.Worker = WrappedWorker;
    }
  } catch (_) {}

  // 4. Universal Canvas fillText / strokeText live price pill interceptor (supports visible canvas, narrow Y-axis canvas & offscreen buffer canvas)
  try {
    const isPillContrastText = (style, globalAlpha) => {
      if (typeof globalAlpha === 'number' && globalAlpha < 0.72) return false;
      if (typeof style !== 'string') return false;
      const s = style.trim().toLowerCase();
      if (s === '#fff' || s === '#ffffff' || s === 'white' || s === '#000' || s === '#000000' || s === 'black') return true;
      const hexMatch = s.match(/^#([0-9a-f]{6})$/);
      if (hexMatch) {
        const h = hexMatch[1];
        const r = parseInt(h.slice(0, 2), 16);
        const g = parseInt(h.slice(2, 4), 16);
        const b = parseInt(h.slice(4, 6), 16);
        return (r >= 190 && g >= 190 && b >= 190) || (r <= 35 && g <= 45 && b <= 60);
      }
      const rgbMatch = s.match(/^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)(?:\s*,\s*([\d.]+))?\s*\)$/);
      if (rgbMatch) {
        const r = Number(rgbMatch[1]);
        const g = Number(rgbMatch[2]);
        const b = Number(rgbMatch[3]);
        const a = rgbMatch[4] !== undefined ? Number(rgbMatch[4]) : 1;
        return a >= 0.75 && ((r >= 190 && g >= 190 && b >= 190) || (r <= 35 && g <= 45 && b <= 60));
      }
      return false;
    };

    let lastAxisPrice = null;

    const wrapCanvasProto = (proto) => {
      if (!proto || !proto.fillText || proto.__zad10sCanvasHooked) return;
      proto.__zad10sCanvasHooked = true;
      const inspectDrawCall = (ctx, text, x, y) => {
        try {
          if (text === null || text === undefined) return;
          const clean = String(text).replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069\s]+/g, '').trim();
          if (clean.length < 4 || clean.length > 14) return;
          if (!/^\d{1,6}\.\d{2,6}$/.test(clean)) return;
          const p = parseFloat(clean);
          if (!Number.isFinite(p) || p <= 0 || p >= 1000000) return;

          let onRightAxis = false;
          let m = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };
          try { if (ctx.getTransform) m = ctx.getTransform(); } catch (_) {}

          if (ctx.canvas && ctx.canvas.getBoundingClientRect) {
            const rect = ctx.canvas.getBoundingClientRect();
            if (rect.width >= 28 && rect.height >= 60) {
              const dprX = ctx.canvas.width / Math.max(1, rect.width);
              const dprY = ctx.canvas.height / Math.max(1, rect.height);
              const cssX = (m.a * x + m.c * y + m.e) / (dprX || 1);
              const cssY = (m.b * x + m.d * y + m.f) / (dprY || 1);
              const screenY = rect.top + cssY;
              if (screenY >= 40 && screenY <= (window.innerHeight || 900) - 25) {
                onRightAxis = rect.width <= 200 || cssX >= rect.width * 0.58;
              }
            } else if (ctx.canvas.width >= 40 && ctx.canvas.height >= 80) {
              const pxX = m.a * x + m.c * y + m.e;
              onRightAxis = ctx.canvas.width <= 280 || pxX >= ctx.canvas.width * 0.58;
            }
          } else {
            onRightAxis = true;
          }

          if (onRightAxis) {
            if (isPillContrastText(ctx.fillStyle, ctx.globalAlpha)) {
              sendCanvasPrice(p, 'canvas');
            } else if (!clean.endsWith('00')) {
              if (lastAxisPrice !== null && lastAxisPrice !== p && Math.abs(p - lastAxisPrice) / Math.max(p, 1e-6) < 0.025) {
                sendCanvasPrice(p, 'canvas2');
              }
              lastAxisPrice = p;
            }
          }
        } catch (_) {}
      };

      const origFillText = proto.fillText;
      proto.fillText = function (text, x, y, maxWidth) {
        inspectDrawCall(this, text, x, y);
        return maxWidth !== undefined
          ? origFillText.call(this, text, x, y, maxWidth)
          : origFillText.call(this, text, x, y);
      };
      if (proto.strokeText) {
        const origStrokeText = proto.strokeText;
        proto.strokeText = function (text, x, y, maxWidth) {
          inspectDrawCall(this, text, x, y);
          return maxWidth !== undefined
            ? origStrokeText.call(this, text, x, y, maxWidth)
            : origStrokeText.call(this, text, x, y);
        };
      }
    };

    if (window.CanvasRenderingContext2D) wrapCanvasProto(window.CanvasRenderingContext2D.prototype);
    if (window.OffscreenCanvasRenderingContext2D) wrapCanvasProto(window.OffscreenCanvasRenderingContext2D.prototype);
  } catch (_) {}
})();`;

export function buildTenSecondsOtcRobotScript(opts: TenSecondsConfigOptions = {}): string {
  const cleanOrigin = (val: string) =>
    String(val || '')
      .trim()
      .replace(/\/+$/, '')
      .replace(/['"\\]/g, '');

  const botName = (opts.botName || '10 seconds').trim() || '10 seconds';
  const tradeMode = opts.tradeMode === 'MANUAL' ? 'MANUAL' : 'AUTO';
  const entryTiming: EntryTimingMode =
    opts.entryTiming && VALID_ENTRY_TIMINGS.includes(opts.entryTiming) ? opts.entryTiming : 'INSTANT';
  const rawTf = Math.round(Number(opts.timeframeSec) || 10);
  const timeframeSec = VALID_TIMEFRAMES_SEC.includes(rawTf) ? rawTf : 10;
  const strategyStyle =
    opts.strategyStyle === 'MOMENTUM' || opts.strategyStyle === 'REVERSAL'
      ? opts.strategyStyle
      : 'BALANCED';
  const sensitivity =
    opts.sensitivity === 'FAST' || opts.sensitivity === 'STRICT'
      ? opts.sensitivity
      : 'NORMAL';
  const baseStakeUsd = Math.max(1, Number(opts.baseStakeUsd) || 1);
  const compensationEnabled = opts.compensationEnabled !== false;
  const compensationMultiplier = Math.min(3.5, Math.max(1, Number(opts.compensationMultiplier) || 2));
  const maxCompensationSteps = Math.min(6, Math.max(1, Math.round(Number(opts.maxCompensationSteps) || 1)));
  const soundEnabled = opts.soundEnabled !== false;
  const autoSet10sExpiry = opts.autoSet10sExpiry !== false;
  const instantCooldownMs = Math.max(800, Math.min(10000, Number(opts.instantCooldownMs) || 1500));
  const profitLockMode =
    opts.profitLockMode && (VALID_PROFIT_LOCK_MODES as readonly string[]).includes(opts.profitLockMode)
      ? opts.profitLockMode
      : 'BALANCED';
  const rapidOtcMode = opts.rapidOtcMode !== false;
  const preEmbeddedKey = cleanTenSecondsLicenseKey(opts.licenseKey || '').replace(/['"\\]/g, '');
  const safeOrigin = cleanOrigin(opts.serverOrigin || '') || 'https://fx.zadtoo.com';
  const candidateOrigins = [
    safeOrigin,
    ...(Array.isArray(opts.fallbackOrigins) ? opts.fallbackOrigins : []),
    'https://ais-pre-vplsbzvt35dzg6l6qdryd4-317188159968.europe-west2.run.app',
    'https://ais-dev-vplsbzvt35dzg6l6qdryd4-317188159968.europe-west2.run.app',
    'https://fx.zadtoo.com'
  ]
    .map(cleanOrigin)
    .filter((u, idx, arr) => Boolean(u) && /^https?:\/\//i.test(u) && arr.indexOf(u) === idx);
  const fsRestBase = `https://firestore.googleapis.com/v1/projects/${firebaseConfig.projectId}/databases/${firebaseConfig.firestoreDatabaseId || '(default)'}/documents`;
  const fsWebKey = String(firebaseConfig.apiKey || '').replace(/['"\\]/g, '');

  const brandTitle = 'روبوت ابوسليم';
  const brandSite = 'FX.ZADTOO.COM';
  const brandSiteUrl = 'https://fx.zadtoo.com';
  const brandAvatarFallbackPath = '/abu-salim-avatar.jpg';
  const lockedOutMsg = 'صلاحية المفتاح منتهية أو هناك إصدار أحدث، راجع المشرف';
  const avatarUri = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBUODAsLDBkSEw8VHhsgHx4bHR0hJTApISMtJB0dKjkqLTEzNjY2ICg7Pzo0PjA1NjP/2wBDAQkJCQwLDBgODhgzIh0iMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzP/wAARCACgAKADASIAAhEBAxEB/8QAHAAAAgIDAQEAAAAAAAAAAAAAAAUEBgMHCAIB/8QAPBAAAQMDAgMFBAgFBAMAAAAAAQACAwQFEQYhEjFBBxNRYZEiMnGBCBQjQlJiobEVQ1PB0RdyktIzY+H/xAAYAQEBAQEBAAAAAAAAAAAAAAAAAQMCBP/EACIRAQEAAgICAgIDAAAAAAAAAAABAhEDMRIhBBMiQUJRof/aAAwDAQACEQMRAD8A3+hCEAhCEAhCEAhCEAheJZooWF8sjI2jq9wASqXVmnYHlkt9trHDoapn+UDhCRDWuli/gGobZxeH1pn+U0pbhRVzOOkq4J2+MUgd+yCShCEAhCEAhCEAhCEAhCEAhCEAgkAZJwAlWoNRWzTFpluV1qWwQMG2feefADqVzLrztnvOqXyUdtc+3Ws7BjHYkkH5j/YIN06y7ZNN6Te+miebjXt2MNO4cLT+Z3JaWv8A276vu5eyilhtkB5Cnbl+P9x/stashknJdvvzceqmxUDQMuBd8VNjxXXq7XaUyV1wqqp7uZklc5QhDIeTHeibiJkfL0C8432ym10V9xKP5bvRe4amqpHh0E00Lh1Y4tP6JlwHB2K8hmSQ4eoU2aWOxdr2tLCWNjuz6uBv8mrHeDHxO/6rcGkvpAWe6vjpb/TG21Dtu/YeKInz6t/Vc9OoopMjGD4hRJqKSLJHtN8ldmneFNVU9bTsqKWaOaF4y2SNwc0jyIWVcWaN7Q79omsD6CpdJSk/aUkpJjePh0PmF1NobtCs+urd3tE/uqyMfbUkh9tnmPEeaqLahCEAhCEAhCEAkuqdT27SNhnu1yk4YoxhjB70jujR5pvLKyGJ8srwyNjS5znHAAHMrkDtU17LrfUr+4e4WqkJZSx52d4vPmf2QKNaa2uuuL0+trpC2EHEFM0+xE3wHn5pRBRFo45W79GrxSxcGJDz6eSlcbnHBJJQSYIC7pyWaaRoaGMG4XlrjFBsfaKk2q1VN2qu4pwARvLKeTP/AKub6jrGXK6iAxnE/ABe/wDCOqa0lhuVVgtp3Nb4YWxrHpigtkYDIhJL96R25KsUVGGjZgAWF5f6evH481+TTsumLm1nF3D8JRNRVdM494xwx0cFvqWEcJyNvgkddQU8uQ+Jh+Sn239rfj43ppni4jncH9FKpXse7u5vhlWq76YhfxSUpEb/AA6FU+aJ8ExhlHBI3l5rXHKV58+O4dvNxtDmAyxjY9Qolou9w09dobhbqh9PVQOy1zT+h8R5JxFXk05jk3GMJTVwCQlzRv0WjJ1v2b9odHr2y957MNzpwBVU+eR/E38pV2XDeldS12kdRU12oXESQu9tmdpGdWn4rtKwXyj1JYqS7UD+KnqYw4eLT1B8wdlUMkIQgEIQg1J286wdY9KMstLJw1dzy15ad2xD3vXl6rmCCPvJN+Q5q6drmoXah7RrlI1/FT0rvq0OOWG7H1OVV6WIthBxu7dB7AXuIe3uvnCfBZYYy48kVIa0yyYbz5N+K2XYLcy2UccLQOMjie78Tuq1/Zmg3GEOGQH5P9lsSKqI4fFvNefmv6er40nun0E3BIMjPwTQVTSw4aN+aTUs8YcO8IHxU53dvaeCQEDosY9etsk9UTHgMKUVkgjaSQcpiI+IZDw3bmk1Y1gefb7w+ZVJNFsr+8Dt8KqXmjZVwySNA7xh2I6+SsdZKYQRjA5pBJUBvwySV1h2y5NWaVNh3IPNen8OMHmskbA6qmA5cRwvr4wHbr07eDRTVxgO428jzW5/o9avdS3Sp0vVS/Y1IM1LxHlIPeaPiN/ktUyU7XxOZ4hRLJdJ7Ff6K5wOLZaSdsgx5HcemVYju9Cj0NZFcLfT1sBzFURNkYfIjIUhVAoF8rxarBcLg44FNTvl9Gkqeqf2p1Bpuy/UDwcE0pZ/yIH90HGrnvqqtz3nL5XkuPmSnjYwGgY5JLR4+tx55A5TsTMG2cqVY84GVkjcGZWN8rCcheqWWN1VEHND2lwy07Z8lFntKoHhlzg8DhXGav8AqUZ4eEzO2aXcm+aq9cymfPFV0MZiIIaYichjvEeSUzSySycb3uc48yTlZ+My9tplePcWee9XmCPjEkErPAOaSstt1LVzSiPhLXuIABVPdK7hDSTgKbY6aatvNPBBG2R7js1/L5q3GaMeXLyXS76lmox3Oc8s8Jyq8dS10shENOSPEjdYNVUVRb7iIpo4ozj+TsEmiqJoiCyQgjkpjhNLycuW9LIy/SVAMNXHwZ2DvAqJUScMLznOOvik5nfIcvdk8+SzvleaBznbjiwr4ydOZyWzVYqJ2Z5CpL2hz1ho4O6DpJfvDZqxfWTnOV1Kzss7SeEB+Ejr4+6rZAOR3TL6y4nIIUC4PMkzXHnwqxzXW/Y3c3XTsvtLnuy+na6nJ/2nA/TCvi1B9HapMug6yAn/AMNc7Hza0rb66QKk9rsRl7K78B92EO9HAq7JDrWgNz0Pe6Joy6WjkDR4nhJCDiOnOJ2qfnzS1h4ZG56FM2syoPmCV6YXRyNe3m05C+hjl9DHILbSUsdXDFUNwIsGQ7bkjp6pDW0clLKQ4ZYfdI8E/sPeOsZYGF4D3AEfc67+WFJgp46mYtk90LDfja9nj5yKYGFzsAZWxdAWZkTP4iXAynYDHuhLZ7fBNWx0lJCAXbuI8E5o9VUdK8wQw9yIxw8GPBMstz074+KYXdQ9a0cdXNJNJ7Dh7h81rx7S0kEYV8u+pKWSqjc9nG0HJHPKWQQ0tTJxPgHczElm3upjlZPacmEzvpVA0uOAMnwTeOl4qDuX44veKn1FGylmLWgY6HG6jOeeBxGxXXltl9fj2g1bw2nHQuGMJWptWBxNa44wNvgsAjjI99d4z0y5LusIUWrOXt+CYcEY240vrCPrBAOQBhdRm6R+jjEW6Much5PrcD5MC3MtZdg9CaPswppXNwamokl+Izwj9ls1UC+OaHtLXDIIwQvqEHDusrK/T2srta3AgQVDgzzaTlp9CFDhkJjBC3R9InSro6ui1RTx+xIBT1JA5OHuk/EZHyC0dSyYJYevJBN43eK+cbvEryhQTqK7VdA17IZS2OQjjb4q3wO+1a5mcPbkYVDwrdZa8PoWcRHGz2VlnPW3o4cveqeU1XT2cvlqngSSnG/QdEqu7rdWyGSmnjEjtyDsPVMohS1EpqqljXYHC0HcKHV1fd8UMdHA6PpsspXqs3CEMgjdiSVnF8cplHPE+m4I3A92Q4YWExMlG9MxuefCskNNTwzezgYHtALq1xJoV0pkLcjfCWVFQaeDjAyc4GVMqZWume4Hbok1xmaSyIk+K6wjPkyRJ5XTymR2BnoFj5Ia6N54eItPmF6c0tOCFt08vYAAaSeigxxyVVS2ONpdJK8NaB1JOAs9RJwsLOrv2V97E9KnUWu4aqaPiorb9vISNi77g9d/kqjp/S1obYdK2u1AAGlpmMdj8WN/1ym6EIBCEIFWo7DSam09W2etaDDUxlucbtd0cPMHBXFF/sdbpq/VdprmFlRTSFpPRw6OHkRuu7FrDtf7NRrK0/xK2xgXmkZ7IG3fs/AfPwQcvQSCRueo5rOMu2aMnyS8iaiqnMkjLJY3Fr2PGCCOYITimqIpmcUbWsI94dUI8mHuWZkO5+6FKtMsjnynGGAZHhlYWQSVspDB7AOCVYoKWOCnlaxoHDho+GM/uuM7qNeKbyT7RWU8uIZ2gY6HqnRktsYI7phz1KoshMUuR7p5eS9ipe/YSnbxWGnrxz16WeoNtwXNw045BIa2WCMHuzklQJJXjIMij8Ze7x8yrI5yz2ycZx5lLq32pOecBMGNaSS52AAd8KBIC+TA3yVph2w5OkWSHjbxj3h1WcSM+pkynGBseuV7lLIIi5yUyzGU45NHILVi9NbNW1TWMa6SaVwa1rRkuJ2AC7F7MNFs0Vo+CkkaPr9RiarcPxn7vyG3qtb9iPZe6AxarvkBa/GaGnkG4/8AYR+3qt+IgQhCAQhCAQhCDU3al2QU+rGyXeytZT3kDL2cmVPx8HefquZK6grrNcJKOtp5aWqiOHxyNwQu9FWNX6CsOtqTurrSjv2jEVVH7Mkfz6jyKDkS13iGDDJ28H5hyKsbKtkjeKN7XNPUHYppqzsK1LYnvmtTRdqIbgxDErR5t/xla1lirrbO6OWOemlacFr2lp9CpZt1jlZdrdU8Lo8DmNwl5J6BKYb3VRgB3BIPzBZf42CcmmA+Dll4WdN/txvZnHESA44O+OFZ4KKSZ4jijc956NBJUKj1U2kdtQMkaT7Yc/3h4ZxsmH+o1ZSxBlstdDRvxgzFpkkPzJx+ixyx5v4xtjnwSflXiqpZqd74pWGPgHtgjGEtbcqCkdK4wuqJeEtjw7DWk9T4pfcLtcr1VGWsqJJ5X9Mc/kFbtKdkWq9UvZI2iNDRu3NTVgsGPJvMrfDC+Osnmz5J5bw/1SHOmrJ2tAdJI44axoySfABb67LOxRzXwX3VcGMYfT0Dx6Ok/wCvqthaH7JtP6LDKhsf165gb1c7fdP5W8m/ur6tWL4AGgAAADYAL6hCAQhCAQhCAQhCAQhCAS266fs98iMdzttNVNP9WMEj580yQg1dc+wTRle5z6dlXRPP9GXLR8nAqtT/AEa6EuPcajqGjoH07T+xC3shBoVn0aqfP2mpZSPy0o/7J3bvo76VpiDW1lwrD4cYjH6DP6rb6EFdsWhNMabDTa7NSwyD+a5nG/8A5HdWJCEAhCEAhCEAhCEH/9k=';
  const sealPayload = `${brandTitle}|${brandSite}|${brandSiteUrl}|${TEN_SECONDS_BOT_VERSION}|${brandAvatarFallbackPath}|${avatarUri}`;
  let sealHash = 2166136261;
  for (let si = 0; si < sealPayload.length; si++) {
    sealHash ^= sealPayload.charCodeAt(si);
    sealHash = Math.imul(sealHash, 16777619);
  }
  const sealA = 0x5E2A19C3;
  const sealB = ((sealHash >>> 0) ^ sealA) >>> 0;

  return `// ==UserScript==
// @name         ${brandTitle} (${botName}) — v${TEN_SECONDS_BOT_VERSION}
// @namespace    https://fx.zadtoo.com/ten-seconds
// @version      ${TEN_SECONDS_BOT_VERSION}
// @description  ${brandTitle} v${TEN_SECONDS_BOT_VERSION} — قنص OTC المتكيف (5ث / 10ث) بنظام صلاحيات وترخيص سحابي محمي
// @author       ZAD FX (Isolated Module)
// @match        *://*.qxbroker.com/*
// @match        *://qxbroker.com/*
// @match        *://*.quotex.io/*
// @match        *://quotex.io/*
// @match        *://*.quotex.com/*
// @match        *://quotex.com/*
// @match        *://*.broker-qx.pro/*
// @match        *://broker-qx.pro/*
// @match        *://*.qx-broker.com/*
// @match        *://qx-broker.com/*
// @match        *://*.market-qx.pro/*
// @match        *://market-qx.pro/*
// @match        *://*.quotex-trade.com/*
// @match        *://quotex-trade.com/*
// @match        *://*.quotex-broker.com/*
// @match        *://quotex-broker.com/*
// @include      *://*quotex*/*
// @include      *://*qxbroker*/*
// @include      *://*broker-qx*/*
// @include      *://*qx-broker*/*
// @include      *://*market-qx*/*
// @grant        GM_xmlhttpRequest
// @grant        GM.xmlHttpRequest
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_addElement
// @grant        unsafeWindow
// @connect      *
// @run-at       document-start
// ==/UserScript==

(function () {
  'use strict';

  const BOT_NAME = ${JSON.stringify(botName)};
  const BOT_VERSION = ${JSON.stringify(TEN_SECONDS_BOT_VERSION)};
  const FIRESTORE_REST_BASE = ${JSON.stringify(fsRestBase)};
  const FIREBASE_WEB_KEY = ${JSON.stringify(fsWebKey)};
  const CANDIDATE_ORIGINS = ${JSON.stringify(candidateOrigins)};
  const MASTER_GATE_KEY = ${JSON.stringify(TEN_SECONDS_MASTER_GATE_KEY)};
  const KEY_HASH_PREFIX = ${JSON.stringify(TEN_SECONDS_KEY_HASH_PREFIX)};
  const PREEMBEDDED_LICENSE_KEY = ${JSON.stringify(preEmbeddedKey)};
  const STORE_PREFIX = 'zad_10s_otc_v1_';
  const SUPPORTED_TF = [5, 10, 15, 30, 60, 120, 180, 300];
  const DEFAULT_CFG = {
    tradeMode: ${JSON.stringify(tradeMode)},
    entryTiming: ${JSON.stringify(entryTiming)},
    timeframeSec: ${timeframeSec},
    strategyStyle: ${JSON.stringify(strategyStyle)},
    sensitivity: ${JSON.stringify(sensitivity)},
    baseStakeUsd: ${baseStakeUsd},
    compensationEnabled: ${compensationEnabled},
    compensationMultiplier: ${compensationMultiplier},
    maxCompensationSteps: ${maxCompensationSteps},
    soundEnabled: ${soundEnabled},
    autoSet10sExpiry: ${autoSet10sExpiry},
    instantCooldownMs: ${instantCooldownMs},
    profitLockMode: ${JSON.stringify(profitLockMode)},
    rapidOtcMode: ${rapidOtcMode}
  };

  const BRAND_TITLE = ${JSON.stringify(brandTitle)};
  const BRAND_SITE = ${JSON.stringify(brandSite)};
  const BRAND_SITE_URL = ${JSON.stringify(brandSiteUrl)};
  const BRAND_AVATAR_FALLBACK = CANDIDATE_ORIGINS[0] + ${JSON.stringify(brandAvatarFallbackPath)};
  const LOCKED_OUT_MSG = ${JSON.stringify(lockedOutMsg)};
  const BRAND_SEAL_A = ${sealA};
  const BRAND_SEAL_B = ${sealB};
  const PROFIT_LOCK_PRESETS = {
    BALANCED: { label: 'متوازن (+5)', short: 'متوازن +5', targetNet: 5, trailMinPeak: 3, trailDrop: 2, maxConsecLosses: 3, minNetStop: -3 },
    FAST: { label: 'سريع (+3)', short: 'سريع +3', targetNet: 3, trailMinPeak: 2, trailDrop: 2, maxConsecLosses: 3, minNetStop: -3 },
    TRAILING: { label: 'قفل القمة', short: 'قفل القمة', targetNet: 0, trailMinPeak: 3, trailDrop: 2, maxConsecLosses: 3, minNetStop: -3 },
    OFF: { label: 'إلغاء القفل (ملغى)', short: 'ملغى ♾️', targetNet: 0, trailMinPeak: 0, trailDrop: 0, maxConsecLosses: 0, minNetStop: 0 }
  };
  const PROFIT_LOCK_ORDER = ['BALANCED', 'FAST', 'TRAILING', 'OFF'];
  const ABU_SALIM_AVATAR_URI = ${JSON.stringify(avatarUri)};
  const BRAND_AVATAR_FALLBACK_PATH = ${JSON.stringify(brandAvatarFallbackPath)};

  function readStore(key, fallback) {
    try {
      if (typeof GM_getValue === 'function') {
        const v = GM_getValue(STORE_PREFIX + key, undefined);
        if (v !== undefined && v !== null && v !== '') return v;
      }
    } catch (_) {}
    try {
      const raw = localStorage.getItem(STORE_PREFIX + key);
      if (raw !== null) return JSON.parse(raw);
    } catch (_) {}
    return fallback;
  }

  function writeStore(key, val) {
    try {
      if (typeof GM_setValue === 'function') {
        GM_setValue(STORE_PREFIX + key, val);
      }
    } catch (_) {}
    try {
      localStorage.setItem(STORE_PREFIX + key, JSON.stringify(val));
    } catch (_) {}
  }

  // Passive WebSocket + Worker + MessageEvent + Chart Canvas Quote Engine (JSON, binary MsgPack, deflate, Canvas Y-axis)
  const wsLatestQuotes = Object.create(null);
  const wsPairHistory = Object.create(null); // { [pk]: Array<{ price, ts }> } strictly bounded & pruned by timestamp
  const wsPairCandles = Object.create(null); // { [pk]: { receivedAtMs, bars: Array<{ bucketTs, open, high, low, close, ticks }> } }
  const WS_HISTORY_TTL_MS = 8 * 60 * 1000;
  const WS_CONTINUITY_GAP_MS = 45 * 1000;
  let lastWsAnyPrice = null;
  let lastWsAnyPair = '';
  let lastWsAtMs = 0;
  let canvasLivePrice = null;
  let canvasLiveAtMs = 0;
  let canvasSecondaryPrice = null;
  let canvasSecondaryAtMs = 0;
  let canvasLastChangeAtMs = 0;

  function normalizePairKey(str) {
    return String(str || '')
      .toUpperCase()
      .replace(/\\(OTC\\)/gi, 'OTC')
      .replace(/[^A-Z0-9]/g, '');
  }

  function pushBackgroundPairTick(pk, price, now) {
    if (!pk || pk.length < 5 || !Number.isFinite(price) || price <= 0) return;
    let arr = wsPairHistory[pk];
    if (!arr) {
      arr = [];
      wsPairHistory[pk] = arr;
    }
    const last = arr.length ? arr[arr.length - 1] : null;
    if (last && now - last.ts > WS_CONTINUITY_GAP_MS) {
      arr.length = 0; // Reset immediately if stream had >45s gap so stale sessions never blend
    }
    if (!last || now - last.ts >= 180 || last.price !== price) {
      arr.push({ price, ts: now });
    }
    const cutoff = now - WS_HISTORY_TTL_MS;
    while (arr.length > 0 && (arr[0].ts < cutoff || arr.length > 500)) {
      arr.shift();
    }
  }

  function parseNormalizedCandleItem(item, now) {
    if (!item) return null;
    let tsMs = 0;
    let open = NaN;
    let high = NaN;
    let low = NaN;
    let close = NaN;
    if (Array.isArray(item) && item.length >= 5) {
      const rawTs = Number(item[0]);
      tsMs = rawTs > 1e12 ? rawTs : (rawTs > 1e9 ? rawTs * 1000 : 0);
      const v1 = Number(item[1]);
      const v2 = Number(item[2]);
      const v3 = Number(item[3]);
      const v4 = Number(item[4]);
      if ([v1, v2, v3, v4].every((v) => Number.isFinite(v) && v > 0 && v < 1000000)) {
        open = v1;
        high = Math.max(v1, v2, v3, v4);
        low = Math.min(v1, v2, v3, v4);
        // Auto-detect [ts, o, c, h, l] vs [ts, o, h, l, c]
        close = (v3 === high && v4 === low && v2 !== high && v2 !== low) || v3 > v4 ? v2 : v4;
        if (v2 === high && v3 === low) close = v4;
      }
    } else if (typeof item === 'object') {
      const rawTs = Number(item.time ?? item.timestamp ?? item.ts ?? item.t ?? item.date ?? 0);
      tsMs = rawTs > 1e12 ? rawTs : (rawTs > 1e9 ? rawTs * 1000 : 0);
      open = Number(item.open ?? item.o);
      close = Number(item.close ?? item.c ?? item.price ?? item.value);
      high = Number(item.high ?? item.h ?? Math.max(open || 0, close || 0));
      low = Number(item.low ?? item.l ?? Math.min(open || Infinity, close || Infinity));
    }
    if (!Number.isFinite(open) || !Number.isFinite(close) || open <= 0 || close <= 0) return null;
    if (!Number.isFinite(high) || high <= 0) high = Math.max(open, close);
    if (!Number.isFinite(low) || low <= 0) low = Math.min(open, close);
    if (tsMs && (tsMs > now + 180000 || now - tsMs > 45 * 60 * 1000)) return null;
    return { bucketTs: tsMs || now, open, high: Math.max(high, open, close), low: Math.min(low, open, close), close, ticks: 4 };
  }

  function recordExternalCandleSeries(pairStr, seriesArr, receivedTs) {
    const pk = normalizePairKey(pairStr);
    if (!pk || pk.length < 5 || !Array.isArray(seriesArr) || seriesArr.length < 3) return;
    const now = Number(receivedTs) || Date.now();
    const bars = [];
    const slice = seriesArr.slice(-60);
    for (let i = 0; i < slice.length; i++) {
      const parsed = parseNormalizedCandleItem(slice[i], now);
      if (parsed) bars.push(parsed);
    }
    if (bars.length < 3) return;
    bars.sort((a, b) => a.bucketTs - b.bucketTs);
    // Reject disconnected old snapshots where the newest candle is >5m behind now
    if (now - bars[bars.length - 1].bucketTs > 5 * 60 * 1000) return;
    wsPairCandles[pk] = { receivedAtMs: now, bars: bars.slice(-45) };
  }

  function recordExternalQuote(pairStr, priceVal, srcKind) {
    const p = Number(priceVal);
    if (!Number.isFinite(p) || p <= 0 || p >= 1000000) return;
    const now = Date.now();
    if (srcKind === 'canvas') {
      if (canvasLivePrice !== p) canvasLastChangeAtMs = now;
      canvasLivePrice = p;
      canvasLiveAtMs = now;
      return;
    }
    if (srcKind === 'canvas2') {
      canvasSecondaryPrice = p;
      canvasSecondaryAtMs = now;
      return;
    }
    const pk = normalizePairKey(pairStr);
    if (pk.length >= 5) {
      wsLatestQuotes[pk] = { price: p, ts: now };
      pushBackgroundPairTick(pk, p, now);
      lastWsAnyPair = String(pairStr);
      lastWsAnyPrice = p;
      lastWsAtMs = now;
    }
  }

  function extractWsQuotes(rawMsg) {
    if (!rawMsg || typeof rawMsg !== 'string') return;
    let payloadStr = rawMsg.trim();
    if (!payloadStr) return;
    // Strip binary/Engine.IO prefix before first JSON '[' or '{'
    const bracketIdx = payloadStr.indexOf('[');
    const braceIdx = payloadStr.indexOf('{');
    const startIdx =
      bracketIdx >= 0 && braceIdx >= 0
        ? Math.min(bracketIdx, braceIdx)
        : Math.max(bracketIdx, braceIdx);
    if (startIdx < 0) return;
    payloadStr = payloadStr.slice(startIdx);
    let parsed;
    try {
      parsed = JSON.parse(payloadStr);
    } catch (_) {
      return;
    }

    const inspectNode = (node) => {
      if (!node) return;
      if (Array.isArray(node)) {
        // Quotex WS tuple formats: ["AUDNZD_otc", 1733261982.34, 1.18893, 0] etc.
        if (node.length >= 2 && typeof node[0] === 'string') {
          const pk = normalizePairKey(node[0]);
          if (pk.length >= 5 && !/^\\d+$/.test(pk) && /(USD|EUR|GBP|JPY|AUD|CAD|CHF|NZD|OTC|BTC|ETH|XAU|GOLD|SILVER)/i.test(node[0])) {
            const hasTimestamp = typeof node[1] === 'number' && node[1] >= 100000000;
            let foundPrice = null;
            for (let i = 1; i < Math.min(node.length, 6); i++) {
              const v = Number(node[i]);
              if (Number.isFinite(v) && v > 0 && v < 1000000) {
                const isFractional = Math.abs(v - Math.round(v)) > 1e-6;
                if (isFractional || (hasTimestamp && i >= 2 && v > 0.01)) {
                  foundPrice = v;
                  break;
                }
              }
            }
            if (foundPrice !== null) {
              recordExternalQuote(node[0], foundPrice, 'ws');
              return;
            }
          }
        }
        for (let i = 0; i < Math.min(node.length, 400); i++) {
          inspectNode(node[i]);
        }
        return;
      }
      if (typeof node === 'object') {
        const pairStr = node.asset || node.pair || node.symbol || node.ticker || node.name || node.s || node.a || '';
        const priceVal = Number(node.price ?? node.close ?? node.rate ?? node.quote ?? node.value ?? node.last ?? node.bid ?? node.ask ?? node.p ?? node.c ?? node.q);
        if (pairStr && Number.isFinite(priceVal) && priceVal > 0 && priceVal < 1000000 && Math.abs(priceVal - Math.round(priceVal)) > 1e-6) {
          recordExternalQuote(pairStr, priceVal, 'ws');
        }
        const seriesArr = Array.isArray(node.data) ? node.data : Array.isArray(node.candles) ? node.candles : Array.isArray(node.history) ? node.history : null;
        if (pairStr && seriesArr && seriesArr.length > 0) {
          if (seriesArr.length >= 3) {
            recordExternalCandleSeries(pairStr, seriesArr, Date.now());
          }
          const lastCandle = seriesArr[seriesArr.length - 1];
          const cPrice = Array.isArray(lastCandle)
            ? Number(lastCandle[4] ?? lastCandle[1] ?? lastCandle[2])
            : lastCandle && typeof lastCandle === 'object'
            ? Number(lastCandle.close ?? lastCandle.c ?? lastCandle.price ?? lastCandle.value)
            : NaN;
          if (Number.isFinite(cPrice) && cPrice > 0 && cPrice < 1000000 && Math.abs(cPrice - Math.round(cPrice)) > 1e-6) {
            recordExternalQuote(pairStr, cPrice, 'ws');
          }
        }
        const keys = Object.keys(node);
        for (let i = 0; i < Math.min(keys.length, 25); i++) {
          const k = keys[i];
          const val = node[k];
          if (
            typeof val === 'number' &&
            Number.isFinite(val) &&
            val > 0 &&
            val < 1000000 &&
            Math.abs(val - Math.round(val)) > 1e-6 &&
            /^[A-Z0-9_\\/\\-]{5,18}$/i.test(k) &&
            /(USD|EUR|GBP|JPY|AUD|CAD|CHF|NZD|OTC|BTC|ETH|XAU)/i.test(k)
          ) {
            recordExternalQuote(k, val, 'ws');
          } else if (val && typeof val === 'object') {
            inspectNode(val);
          }
        }
      }
    };
    inspectNode(parsed);
  }

  function scanBinaryMsgPack(u8) {
    try {
      if (!u8 || u8.byteLength < 14 || u8.byteLength > 131072) return;
      const latin = new TextDecoder('latin1').decode(u8);
      const re = /([A-Z0-9]{2,8}(?:\\/[A-Z0-9]{2,6}|_[A-Z]{3,5})?(?:_otc)?)/gi;
      let match;
      const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
      while ((match = re.exec(latin)) !== null) {
        const pairToken = match[1];
        if (!pairToken || pairToken.length < 5 || /^\\d+$/.test(pairToken)) continue;
        if (!/(USD|EUR|GBP|JPY|AUD|CAD|CHF|NZD|OTC|BTC|ETH|XAU|GOLD|SILVER)/i.test(pairToken)) continue;
        const startOffset = match.index + pairToken.length;
        const limit = Math.min(u8.byteLength - 5, startOffset + 42);
        for (let i = startOffset; i <= limit; i++) {
          if (u8[i] === 0xcb && i + 8 < u8.byteLength) {
            const val = dv.getFloat64(i + 1, false);
            if (Number.isFinite(val) && val > 0.0001 && val < 1000000 && Math.abs(val - Math.round(val)) > 1e-6) {
              recordExternalQuote(pairToken, val, 'ws');
              break;
            }
            if (Number.isFinite(val) && val >= 100000000 && val <= 9999999999999) {
              i += 8;
            }
          } else if (u8[i] === 0xca && i + 4 < u8.byteLength) {
            const val = dv.getFloat32(i + 1, false);
            if (Number.isFinite(val) && val > 0.0001 && val < 1000000 && Math.abs(val - Math.round(val)) > 1e-6) {
              recordExternalQuote(pairToken, val, 'ws');
              break;
            }
            if (Number.isFinite(val) && val >= 100000000 && val <= 9999999999999) {
              i += 4;
            }
          }
        }
      }
    } catch (_) {}
  }

  function decodeBinaryWsPayload(data) {
    try {
      if (data === null || data === undefined) return;
      if (typeof data === 'string') {
        extractWsQuotes(data);
        return;
      }
      const tag = Object.prototype.toString.call(data);
      const isAB = (typeof ArrayBuffer !== 'undefined' && data instanceof ArrayBuffer) || tag === '[object ArrayBuffer]';
      const isBlob = (typeof Blob !== 'undefined' && data instanceof Blob) || tag === '[object Blob]';
      const isView =
        ArrayBuffer.isView(data) ||
        Boolean(data && typeof data === 'object' && data.buffer && Object.prototype.toString.call(data.buffer) === '[object ArrayBuffer]' && typeof data.byteLength === 'number');

      if (!isAB && !isBlob && !isView && typeof data === 'object') {
        try {
          extractWsQuotes(JSON.stringify(data));
        } catch (_) {}
        return;
      }
      const handleUint8 = (u8) => {
        if (!u8 || !u8.length) return;
        const txt = new TextDecoder('utf-8', { fatal: false }).decode(u8);
        if (txt.includes('[') || txt.includes('{')) {
          extractWsQuotes(txt);
        }
        scanBinaryMsgPack(u8);
        if (typeof DecompressionStream === 'function' && u8.length > 6 && !txt.includes('[{')) {
          const payloads = u8[0] < 0x20 && u8.length > 7 ? [u8, u8.subarray(1)] : [u8];
          for (const sliceU8 of payloads) {
            for (const fmt of ['deflate', 'deflate-raw', 'gzip']) {
              try {
                const ds = new DecompressionStream(fmt);
                new Response(new Blob([sliceU8]).stream().pipeThrough(ds))
                  .text()
                  .then((decompressed) => {
                    if (decompressed && (decompressed.includes('[') || decompressed.includes('{'))) {
                      extractWsQuotes(decompressed);
                    }
                  })
                  .catch(() => {});
              } catch (_) {}
            }
          }
        }
      };

      if (isAB) {
        handleUint8(new Uint8Array(data));
      } else if (isView) {
        handleUint8(new Uint8Array(data.buffer, data.byteOffset || 0, data.byteLength));
      } else if (isBlob && typeof data.arrayBuffer === 'function') {
        data.arrayBuffer().then((buf) => handleUint8(new Uint8Array(buf))).catch(() => {});
      }
    } catch (_) {}
  }

  let lastDomBridgeReadTs = 0;
  function syncBridgeQuotesFromDom() {
    try {
      const rootEl = document.documentElement;
      if (!rootEl) return;
      const raw = rootEl.getAttribute('data-zad10s-live');
      if (!raw) return;
      const snap = JSON.parse(raw);
      if (!snap || typeof snap !== 'object') return;
      if (snap.t && snap.t === lastDomBridgeReadTs) return;
      if (snap.t) lastDomBridgeReadTs = snap.t;
      const now = Date.now();
      if (snap.ws && typeof snap.ws === 'object') {
        for (const pk of Object.keys(snap.ws)) {
          const entry = snap.ws[pk];
          if (Array.isArray(entry) && Number.isFinite(entry[0]) && entry[0] > 0 && now - Number(entry[1] || 0) < 12000) {
            const existing = wsLatestQuotes[pk];
            const entryTs = Number(entry[1]);
            if (!existing || entryTs >= existing.ts) {
              const entryPrice = Number(entry[0]);
              wsLatestQuotes[pk] = { price: entryPrice, ts: entryTs };
              pushBackgroundPairTick(pk, entryPrice, entryTs);
              lastWsAnyPair = pk;
              lastWsAnyPrice = entryPrice;
              lastWsAtMs = Math.max(lastWsAtMs, entryTs);
            }
          }
        }
      }
      if (snap.hist && typeof snap.hist === 'object') {
        for (const pk of Object.keys(snap.hist)) {
          const hEntry = snap.hist[pk];
          if (hEntry && Array.isArray(hEntry.bars) && hEntry.bars.length >= 3 && now - Number(hEntry.ts || 0) < 20000) {
            const existingH = wsPairCandles[pk];
            if (!existingH || Number(hEntry.ts) > existingH.receivedAtMs) {
              recordExternalCandleSeries(pk, hEntry.bars, Number(hEntry.ts));
            }
          }
        }
      }
      if (Array.isArray(snap.c1) && Number.isFinite(snap.c1[0]) && snap.c1[0] > 0 && Number(snap.c1[1] || 0) >= canvasLiveAtMs) {
        if (canvasLivePrice !== Number(snap.c1[0])) canvasLastChangeAtMs = now;
        canvasLivePrice = Number(snap.c1[0]);
        canvasLiveAtMs = Number(snap.c1[1]);
      }
      if (Array.isArray(snap.c2) && Number.isFinite(snap.c2[0]) && snap.c2[0] > 0 && Number(snap.c2[1] || 0) >= canvasSecondaryAtMs) {
        canvasSecondaryPrice = Number(snap.c2[0]);
        canvasSecondaryAtMs = Number(snap.c2[1]);
      }
    } catch (_) {}
  }

  // Fallback listener for primitive-string CustomEvents from page context
  window.addEventListener('__zad10s_quote_ev', (ev) => {
    try {
      const rawDetail = ev && ev.detail;
      const d = typeof rawDetail === 'string' ? JSON.parse(rawDetail) : rawDetail;
      if (!d) return;
      if (d.rawText) {
        extractWsQuotes(d.rawText);
      } else if (d.price) {
        recordExternalQuote(d.pair || '', d.price, d.src || 'canvas');
      }
    } catch (_) {}
  });

  // Self-contained main-world page hook payload (serialized prior to outer obfuscation)
  const PAGE_HOOKS_CODE = ${JSON.stringify(PAGE_HOOKS_IIFE_CODE)};

  // Inject into real page context AND verify execution (uses GM_addElement CSP bypass first, then <script>, then exportFunction/unsafeWindow fallback)
  function tryInjectPageScript() {
    const pageWin = typeof unsafeWindow !== 'undefined' ? unsafeWindow : window;
    try {
      if (pageWin && pageWin.__zad10sPageHooksInstalled) return true;
      const rootTarget = document.head || document.documentElement;
      if (!rootTarget) return false;
      const codeStr = PAGE_HOOKS_CODE;
      if (typeof GM_addElement === 'function') {
        try {
          const el = GM_addElement(rootTarget, 'script', { textContent: codeStr });
          if (el && el.remove) el.remove();
          if (pageWin && pageWin.__zad10sPageHooksInstalled) return true;
        } catch (_) {}
      }
      const injectScript = document.createElement('script');
      injectScript.textContent = codeStr;
      rootTarget.appendChild(injectScript);
      injectScript.remove();
      return Boolean(pageWin && pageWin.__zad10sPageHooksInstalled);
    } catch (_) {
      return false;
    }
  }

  function installFallbackPageHooks() {
    try {
      const pageWin = typeof unsafeWindow !== 'undefined' ? unsafeWindow : window;
      if (!pageWin || pageWin.__zad10sPageHooksInstalled) return;
      const hasExportFn = typeof exportFunction === 'function';
      const wrapForPage = (fn) => (hasExportFn ? exportFunction(fn, pageWin) : fn);

      if (!hasExportFn && pageWin.WebSocket && !pageWin.__zad10sWsHooked) {
        pageWin.__zad10sWsHooked = true;
        const OrigWS = pageWin.WebSocket;
        const WrappedWS = function (url, protocols) {
          const ws = protocols !== undefined ? new OrigWS(url, protocols) : new OrigWS(url);
          try {
            ws.addEventListener('message', (ev) => decodeBinaryWsPayload(ev.data));
          } catch (_) {}
          return ws;
        };
        WrappedWS.prototype = OrigWS.prototype;
        WrappedWS.CONNECTING = OrigWS.CONNECTING;
        WrappedWS.OPEN = OrigWS.OPEN;
        WrappedWS.CLOSING = OrigWS.CLOSING;
        WrappedWS.CLOSED = OrigWS.CLOSED;
        pageWin.WebSocket = WrappedWS;
      }

      if (!hasExportFn && pageWin.Worker && !pageWin.__zad10sWorkerHooked) {
        pageWin.__zad10sWorkerHooked = true;
        const OrigWorker = pageWin.Worker;
        const WrappedWorker = function (url, options) {
          const w = options !== undefined ? new OrigWorker(url, options) : new OrigWorker(url);
          try {
            w.addEventListener('message', (ev) => decodeBinaryWsPayload(ev.data));
          } catch (_) {}
          return w;
        };
        WrappedWorker.prototype = OrigWorker.prototype;
        pageWin.Worker = WrappedWorker;
      }

      if (pageWin.MessageEvent && pageWin.MessageEvent.prototype && !pageWin.__zad10sMsgEvHooked) {
        pageWin.__zad10sMsgEvHooked = true;
        const seenEv = new WeakSet();
        const desc = Object.getOwnPropertyDescriptor(pageWin.MessageEvent.prototype, 'data');
        if (desc && desc.get) {
          const origGet = desc.get;
          Object.defineProperty(pageWin.MessageEvent.prototype, 'data', {
            configurable: true,
            get: wrapForPage(function () {
              const val = origGet.call(this);
              try {
                if (!seenEv.has(this)) {
                  seenEv.add(this);
                  decodeBinaryWsPayload(val);
                }
              } catch (_) {}
              return val;
            })
          });
        }
      }

      const isPillContrastFallback = (style, globalAlpha) => {
        if (typeof globalAlpha === 'number' && globalAlpha < 0.72) return false;
        if (typeof style !== 'string') return false;
        const s = style.trim().toLowerCase();
        if (s === '#fff' || s === '#ffffff' || s === 'white' || s === '#000' || s === '#000000' || s === 'black') return true;
        const hexMatch = s.match(/^#([0-9a-f]{6})$/);
        if (hexMatch) {
          const h = hexMatch[1];
          const r = parseInt(h.slice(0, 2), 16);
          const g = parseInt(h.slice(2, 4), 16);
          const b = parseInt(h.slice(4, 6), 16);
          return (r >= 190 && g >= 190 && b >= 190) || (r <= 35 && g <= 45 && b <= 60);
        }
        const rgbMatch = s.match(/^rgba?\\(\\s*(\\d+)\\s*,\\s*(\\d+)\\s*,\\s*(\\d+)(?:\\s*,\\s*([\\d.]+))?\\s*\\)$/);
        if (rgbMatch) {
          const r = Number(rgbMatch[1]);
          const g = Number(rgbMatch[2]);
          const b = Number(rgbMatch[3]);
          const a = rgbMatch[4] !== undefined ? Number(rgbMatch[4]) : 1;
          return a >= 0.75 && ((r >= 190 && g >= 190 && b >= 190) || (r <= 35 && g <= 45 && b <= 60));
        }
        return false;
      };

      const wrapFallbackCanvasProto = (proto) => {
        if (!proto || !proto.fillText || proto.__zad10sCanvasHooked) return;
        proto.__zad10sCanvasHooked = true;
        let lastAxisFallback = null;
        const inspectFallbackCall = (ctx, text, x, y) => {
          try {
            if (text === null || text === undefined) return;
            const clean = String(text).replace(/[\\u200e\\u200f\\u202a-\\u202e\\u2066-\\u2069\\s]+/g, '').trim();
            if (clean.length < 4 || clean.length > 14) return;
            if (!/^\\d{1,6}\\.\\d{2,6}$/.test(clean)) return;
            const p = parseFloat(clean);
            if (!Number.isFinite(p) || p <= 0 || p >= 1000000) return;

            let onRightAxis = false;
            let m = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };
            try { if (ctx.getTransform) m = ctx.getTransform(); } catch (_) {}

            if (ctx.canvas && ctx.canvas.getBoundingClientRect) {
              const rect = ctx.canvas.getBoundingClientRect();
              if (rect.width >= 28 && rect.height >= 60) {
                const dprX = ctx.canvas.width / Math.max(1, rect.width);
                const dprY = ctx.canvas.height / Math.max(1, rect.height);
                const cssX = (m.a * x + m.c * y + m.e) / (dprX || 1);
                const cssY = (m.b * x + m.d * y + m.f) / (dprY || 1);
                const screenY = rect.top + cssY;
                if (screenY >= 40 && screenY <= (window.innerHeight || 900) - 25) {
                  onRightAxis = rect.width <= 200 || cssX >= rect.width * 0.58;
                }
              } else if (ctx.canvas.width >= 40 && ctx.canvas.height >= 80) {
                const pxX = m.a * x + m.c * y + m.e;
                onRightAxis = ctx.canvas.width <= 280 || pxX >= ctx.canvas.width * 0.58;
              }
            } else {
              onRightAxis = true;
            }
            if (onRightAxis) {
              if (isPillContrastFallback(ctx.fillStyle, ctx.globalAlpha)) {
                recordExternalQuote('', p, 'canvas');
              } else if (!clean.endsWith('00')) {
                if (lastAxisFallback !== null && lastAxisFallback !== p && Math.abs(p - lastAxisFallback) / Math.max(p, 1e-6) < 0.025) {
                  recordExternalQuote('', p, 'canvas2');
                }
                lastAxisFallback = p;
              }
            }
          } catch (_) {}
        };
        const origFillText = proto.fillText;
        proto.fillText = wrapForPage(function (text, x, y, maxWidth) {
          inspectFallbackCall(this, text, x, y);
          return maxWidth !== undefined
            ? origFillText.call(this, text, x, y, maxWidth)
            : origFillText.call(this, text, x, y);
        });
        if (proto.strokeText) {
          const origStrokeText = proto.strokeText;
          proto.strokeText = wrapForPage(function (text, x, y, maxWidth) {
            inspectFallbackCall(this, text, x, y);
            return maxWidth !== undefined
              ? origStrokeText.call(this, text, x, y, maxWidth)
              : origStrokeText.call(this, text, x, y);
          });
        }
      };

      if (pageWin.CanvasRenderingContext2D) wrapFallbackCanvasProto(pageWin.CanvasRenderingContext2D.prototype);
      if (pageWin.OffscreenCanvasRenderingContext2D) wrapFallbackCanvasProto(pageWin.OffscreenCanvasRenderingContext2D.prototype);
    } catch (_) {}
  }

  if (!tryInjectPageScript()) {
    installFallbackPageHooks();
    document.addEventListener('DOMContentLoaded', () => {
      if (!tryInjectPageScript()) installFallbackPageHooks();
    }, { once: true });
  }

  function waitForBody(cb) {
    let started = false;
    const tryStart = () => {
      if (started || !document.body) return false;
      started = true;
      cb();
      return true;
    };
    if (tryStart()) return;
    document.addEventListener('DOMContentLoaded', tryStart, { once: true });
    window.addEventListener('load', tryStart, { once: true });
    const t = setInterval(() => {
      if (tryStart()) clearInterval(t);
    }, 60);
  }

  waitForBody(() => {
    try {
      if (window.top !== window.self) return;
    } catch (_) {}
    if (document.getElementById('zad-10s-floating-hud')) return;

    // Runtime State (completely isolated from any ZAD FX main robot state)
    let isRunning = readStore('isRunning', true) !== false;
    // Safety Lock: ALWAYS disabled (false) on every page refresh — ONLY enabled via trusted user click on the ✓ checkbox
    let autoArmChecked = false;
    let autoArmUserConfirmed = false;
    const VALID_ENTRY_TIMING_MODES = ['INSTANT', 'ON_30S_MARK', 'ON_MINUTE_00', 'ON_10S_MARK'];
    const rawEntryTiming = String(readStore('entryTiming', DEFAULT_CFG.entryTiming) || 'INSTANT');
    let entryTiming = VALID_ENTRY_TIMING_MODES.includes(rawEntryTiming) ? rawEntryTiming : 'INSTANT';
    const rawStoredTf = Math.round(Number(readStore('timeframeSec', DEFAULT_CFG.timeframeSec)) || DEFAULT_CFG.timeframeSec || 10);
    let timeframeSec = SUPPORTED_TF.includes(rawStoredTf) ? rawStoredTf : 10;
    let quotexClockOffsetMs = 0;
    let lastClockSyncAtMs = 0;
    let lastObservedQuotexSec = -1;
    let lastEntered10sBucket = -1;
    let compRetryCount = 0;
    // One-time v1.7.0 default migration ($1 base stake + 2-stage ladder $1 -> $2)
    if (readStore('v17_defaults_applied', false) !== true) {
      writeStore('v17_defaults_applied', true);
      writeStore('baseStakeUsd', DEFAULT_CFG.baseStakeUsd);
      writeStore('maxCompSteps', DEFAULT_CFG.maxCompensationSteps);
    }
    let strategyStyle = String(readStore('strategyStyle', DEFAULT_CFG.strategyStyle) || 'BALANCED');
    let sensitivity = String(readStore('sensitivity', DEFAULT_CFG.sensitivity) || 'NORMAL');
    let baseStakeUsd = Math.max(1, Number(readStore('baseStakeUsd', DEFAULT_CFG.baseStakeUsd)) || 1);
    let compEnabled = readStore('compEnabled', DEFAULT_CFG.compensationEnabled) !== false;
    let compMultiplier = Math.min(3.5, Math.max(1, Number(readStore('compMultiplier', DEFAULT_CFG.compensationMultiplier)) || 2));
    let maxCompSteps = Math.min(6, Math.max(1, Number(readStore('maxCompSteps', DEFAULT_CFG.maxCompensationSteps)) || 1));
    let soundOn = readStore('soundOn', DEFAULT_CFG.soundEnabled) !== false;
    let autoSet10s = readStore('autoSet10s', DEFAULT_CFG.autoSet10sExpiry) !== false;
    let rapidOtcMode = readStore('rapidOtcMode', DEFAULT_CFG.rapidOtcMode) !== false;
    const rawLockMode = String(readStore('profitLockMode', DEFAULT_CFG.profitLockMode) || 'BALANCED');
    let profitLockMode = PROFIT_LOCK_PRESETS[rawLockMode] ? rawLockMode : 'BALANCED';
    let minimized = Boolean(readStore('minimized', false));
    let showTools = false;
    let showSettings = false;
    let showEntrySplash = true;

    function isRapidOtcActive() {
      return Boolean(rapidOtcMode && timeframeSec <= 10);
    }

    function formatTfShort(sec) {
      return sec < 60 ? (sec + 'ث') : (Math.round(sec / 60) + 'د');
    }

    function formatTfClock(sec) {
      const m = Math.floor(sec / 60);
      const s = sec % 60;
      return '00:' + String(m).padStart(2, '0') + ':' + String(s).padStart(2, '0');
    }

    function getCandleBucketMs(sec) {
      if (sec <= 5) return 2000;
      if (sec <= 10) return 3000;
      if (sec <= 15) return 5000;
      if (sec <= 30) return 10000;
      if (sec <= 60) return 15000;
      return 30000;
    }

    function getMinRequiredTicks(sec, _forComp) {
      if (rapidOtcMode && sec <= 10) return 4;
      if (sec <= 5) return 10;
      if (sec <= 15) return 14;
      return 24;
    }

    function getMinRequiredBars(sec) {
      if (sec <= 15) return 0;
      if (sec <= 30) return 6;
      return 8;
    }

    function rebuildMicroBars() {
      const barMs = getCandleBucketMs(timeframeSec);
      const rebuilt = [];
      for (let i = 0; i < tickHistory.length; i++) {
        const tk = tickHistory[i];
        const bTs = Math.floor(tk.ts / barMs) * barMs;
        const prev = rebuilt.length ? rebuilt[rebuilt.length - 1] : null;
        if (!prev || prev.bucketTs !== bTs) {
          rebuilt.push({ bucketTs: bTs, open: tk.price, high: tk.price, low: tk.price, close: tk.price, ticks: 1 });
          if (rebuilt.length > 120) rebuilt.shift();
        } else {
          if (tk.price > prev.high) prev.high = tk.price;
          if (tk.price < prev.low) prev.low = tk.price;
          prev.close = tk.price;
          prev.ticks += 1;
        }
      }
      microBars = rebuilt;
    }

    let winsCount = Math.max(0, Number(readStore('winsCount', 0)) || 0);
    let lossesCount = Math.max(0, Number(readStore('lossesCount', 0)) || 0);
    let drawsCount = Math.max(0, Number(readStore('drawsCount', 0)) || 0);
    let compStep = 0;

    // Current armed-session counters for Profit Lock & Trailing Peak Protection (unit-based, works for any $ stake)
    let sessionWins = 0;
    let sessionLosses = 0;
    let sessionNetUnits = 0;
    let sessionPeakNet = 0;
    let sessionConsecLosses = 0;
    let sessionLockNotice = null; // { kind: 'TARGET' | 'TRAILING' | 'STOPLOSS', title, detail, netUnits, peakNet, wins, losses, atMs }

    // Manual DOM pin selectors (optional fallback if Quotex updates layout classes)
    let pinnedCallSel = String(readStore('pinnedCallSel', '') || '');
    let pinnedPutSel = String(readStore('pinnedPutSel', '') || '');
    let pinnedPriceSel = String(readStore('pinnedPriceSel', '') || '');
    let pinnedAmountSel = String(readStore('pinnedAmountSel', '') || '');
    let pinTargetMode = ''; // 'CALL' | 'PUT' | 'PRICE' | 'AMOUNT' | ''
    let feedbackMsg = '';

    // Cloud & Server License Authorization Gate (tamper-resistant against unauthorized sharing/resale)
    function cleanLicKey(raw) {
      return String(raw || '')
        .replace(/[\\s\\u200B-\\u200F\\u202A-\\u202E\\uFEFF]+/g, '')
        .trim()
        .toUpperCase();
    }

    let licenseKey = cleanLicKey(PREEMBEDDED_LICENSE_KEY || readStore('licenseKey', ''));
    let deviceId = String(readStore('deviceId', '') || '').trim();
    if (!deviceId || deviceId.length < 6) {
      deviceId = 'dev-' + Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-5);
      writeStore('deviceId', deviceId);
    }

    const licenseState = {
      verified: false,
      checking: false,
      globalDisabled: false,
      lockedOut: false,
      outdatedVersion: false,
      reason: licenseKey ? 'جاري التحقق من صلاحية الترخيص...' : 'أدخل مفتاح التفعيل الصادر من المشرف لتشغيل الروبوت',
      memberLabel: '',
      expiryDate: '',
      daysLeft: 0,
      onlineUsersCount: 0,
      armedUsersCount: 0,
      lastVerifiedAtMs: 0,
      lastAttemptAtMs: 0,
      lastPresenceAtMs: 0,
      presenceOrigin: ''
    };

    const _kCore = {
      permit: '',
      vrGain: 0,
      bbScale: 0,
      rsiScale: 0,
      execMask: 0,
      gateCheck: 0,
      integritySig: 0
    };

    function resetKernelCore() {
      _kCore.permit = '';
      _kCore.vrGain = 0;
      _kCore.bbScale = 0;
      _kCore.rsiScale = 0;
      _kCore.execMask = 0;
      _kCore.gateCheck = 0;
      _kCore.integritySig = 0;
    }

    function applyRuntimeMatrix(m) {
      if (!m || typeof m !== 'object') return false;
      const mask = Number(m.execMask) || 0;
      const gate = Number(m.gateCheck) || 0;
      const permit = String(m.permit || '');
      if (permit.length < 8 || mask <= 0 || ((mask ^ 0x5A3C) >>> 0) !== (gate >>> 0)) {
        return false;
      }
      if (Number(m.vrGain) !== 1 || Number(m.bbScale) !== 1 || Number(m.rsiScale) !== 1) {
        return false;
      }
      _kCore.permit = permit;
      _kCore.vrGain = 1;
      _kCore.bbScale = 1;
      _kCore.rsiScale = 1;
      _kCore.execMask = mask;
      _kCore.gateCheck = gate >>> 0;
      _kCore.integritySig = ((mask * 31) ^ 0x373F) >>> 0;
      return true;
    }

    function isBrandConstantsIntact() {
      const s = BRAND_TITLE + '|' + BRAND_SITE + '|' + BRAND_SITE_URL + '|' + BOT_VERSION + '|' + BRAND_AVATAR_FALLBACK_PATH + '|' + ABU_SALIM_AVATAR_URI;
      let h = 2166136261;
      for (let i = 0; i < s.length; i++) {
        h ^= s.charCodeAt(i);
        h = Math.imul(h, 16777619);
      }
      return (h >>> 0) === ((BRAND_SEAL_A ^ BRAND_SEAL_B) >>> 0);
    }

    function isBrandDomIntact() {
      if (!isBrandConstantsIntact()) return false;
      if (!root || !root.innerHTML) return true;
      const txt = root.textContent || '';
      if (!txt.includes(BRAND_TITLE) || !txt.includes(BRAND_SITE) || !txt.includes('v' + BOT_VERSION)) {
        return false;
      }
      const siteHdrEl = root.querySelector('#zad-10s-site-hdr-link');
      if (!siteHdrEl || siteHdrEl.getAttribute('href') !== BRAND_SITE_URL || !(siteHdrEl.textContent || '').includes(BRAND_SITE)) {
        return false;
      }
      const splashBody = root.querySelector('#zad-10s-splash-body') || root.querySelector('#zad-10s-lock-body');
      if (splashBody) {
        const avImg = splashBody.querySelector('#zad-10s-avatar-img');
        const avSrc = avImg ? String(avImg.getAttribute('src') || '') : '';
        if (!avImg || (avSrc !== ABU_SALIM_AVATAR_URI && avSrc !== BRAND_AVATAR_FALLBACK)) return false;
      }
      return true;
    }

    function isKernelLive() {
      if (!isBrandConstantsIntact()) return false;
      if (!licenseState.verified || licenseState.globalDisabled) return false;
      if (!_kCore.permit || _kCore.permit.length < 8 || _kCore.execMask <= 0) return false;
      if (((_kCore.execMask ^ 0x5A3C) >>> 0) !== (_kCore.gateCheck >>> 0)) return false;
      if ((_kCore.vrGain * _kCore.bbScale * _kCore.rsiScale) !== 1) return false;
      return _kCore.integritySig === (((_kCore.execMask * 31) ^ 0x373F) >>> 0);
    }

    function requestJsonCross(url, method, body, timeoutMs) {
      return new Promise((resolve) => {
        const ms = timeoutMs || 5500;
        const parseSafe = (status, text) => {
          let data = null;
          try { data = text ? JSON.parse(text) : null; } catch (_) {}
          return { ok: status >= 200 && status < 300, status, data };
        };
        const gmReq =
          (typeof GM_xmlhttpRequest === 'function' && GM_xmlhttpRequest) ||
          (typeof GM !== 'undefined' && typeof GM.xmlHttpRequest === 'function' && GM.xmlHttpRequest);
        if (gmReq) {
          try {
            gmReq({
              method: method || 'GET',
              url,
              timeout: ms,
              headers: Object.assign({ Accept: 'application/json' }, body ? { 'Content-Type': 'application/json' } : {}),
              data: body ? JSON.stringify(body) : undefined,
              onload: (resp) => resolve(parseSafe(resp.status || 0, resp.responseText || '')),
              onerror: () => resolve({ ok: false, status: 0, data: null }),
              ontimeout: () => resolve({ ok: false, status: 0, data: null })
            });
            return;
          } catch (_) {}
        }
        const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
        const tId = ctrl ? setTimeout(() => ctrl.abort(), ms) : null;
        fetch(url, {
          method: method || 'GET',
          mode: 'cors',
          credentials: 'omit',
          cache: 'no-store',
          signal: ctrl ? ctrl.signal : undefined,
          headers: Object.assign({ Accept: 'application/json' }, body ? { 'Content-Type': 'application/json' } : {}),
          body: body ? JSON.stringify(body) : undefined
        })
          .then(async (r) => parseSafe(r.status, await r.text()))
          .then((res) => { if (tId) clearTimeout(tId); resolve(res); })
          .catch(() => {
            if (tId) clearTimeout(tId);
            resolve({ ok: false, status: 0, data: null });
          });
      });
    }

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

    async function sha256Utf8Hex(str) {
      if (!str) return '';
      try {
        if (window.crypto && window.crypto.subtle) {
          const buf = new TextEncoder().encode(str);
          const dig = await window.crypto.subtle.digest('SHA-256', buf);
          return Array.from(new Uint8Array(dig)).map(b => b.toString(16).padStart(2, '0')).join('');
        }
      } catch (_) {}
      return sha256PureJs(unescape(encodeURIComponent(str)));
    }

    function decodeFsVal(val) {
      if (!val || typeof val !== 'object') return undefined;
      if ('nullValue' in val) return null;
      if ('booleanValue' in val) return Boolean(val.booleanValue);
      if ('integerValue' in val) return Number(val.integerValue);
      if ('doubleValue' in val) return Number(val.doubleValue);
      if ('stringValue' in val) return String(val.stringValue);
      if ('timestampValue' in val) return String(val.timestampValue);
      return undefined;
    }

    function decodeFsDoc(json) {
      if (!json || !json.fields) return null;
      const o = {};
      for (const k of Object.keys(json.fields)) o[k] = decodeFsVal(json.fields[k]);
      return o;
    }

    function getCairoTodayStr() {
      try {
        const parts = new Intl.DateTimeFormat('en-GB', {
          timeZone: 'Africa/Cairo',
          year: 'numeric',
          month: '2-digit',
          day: '2-digit'
        }).formatToParts(new Date());
        const m = {};
        for (const p of parts) if (p.type !== 'literal') m[p.type] = p.value;
        return m.year + '-' + m.month + '-' + m.day;
      } catch (_) {
        return new Date().toISOString().slice(0, 10);
      }
    }

    function isVersionOlder(currentVer, minVer) {
      const p = (v) => String(v || '0.0.0').replace(/^v/i, '').split('.').slice(0, 3).map((n) => parseInt(n, 10) || 0);
      const a = p(currentVer);
      const b = p(minVer);
      for (let i = 0; i < 3; i++) {
        if ((a[i] || 0) < (b[i] || 0)) return true;
        if ((a[i] || 0) > (b[i] || 0)) return false;
      }
      return false;
    }

    function revokeLicenseLocally(reason, globalDisabled, lockedOut, outdatedVersion) {
      licenseState.verified = false;
      licenseState.globalDisabled = Boolean(globalDisabled);
      licenseState.lockedOut = Boolean(lockedOut);
      licenseState.outdatedVersion = Boolean(outdatedVersion);
      licenseState.reason = reason || LOCKED_OUT_MSG;
      resetKernelCore();
      if (lockedOut) {
        showEntrySplash = true;
        isRunning = false;
        showTools = false;
        showSettings = false;
        if (detachedPanel) detachedPanel.style.display = 'none';
      }
      if (autoArmChecked) {
        autoArmChecked = false;
        autoArmUserConfirmed = false;
        pendingCompAtMs = 0;
        compRetryCount = 0;
        try { playBeep('lock'); } catch (_) {}
      }
    }

    async function verifyLicenseViaFirestoreDirect(cleanKey) {
      if (!FIRESTORE_REST_BASE || !FIREBASE_WEB_KEY) return null;
      const [gateHash, keyHash] = await Promise.all([
        sha256Utf8Hex(MASTER_GATE_KEY),
        sha256Utf8Hex(KEY_HASH_PREFIX + cleanKey)
      ]);
      if (!gateHash || !keyHash) return null;

      const gateUrl = FIRESTORE_REST_BASE + '/robot_licenses/' + gateHash + '?key=' + encodeURIComponent(FIREBASE_WEB_KEY);
      const keyUrl = FIRESTORE_REST_BASE + '/robot_licenses/' + keyHash + '?key=' + encodeURIComponent(FIREBASE_WEB_KEY);
      const [gateResp, keyResp] = await Promise.all([
        requestJsonCross(gateUrl, 'GET', null, 5500),
        requestJsonCross(keyUrl, 'GET', null, 5500)
      ]);

      if ((gateResp && gateResp.status === 429) || (keyResp && keyResp.status === 429)) {
        return { networkError: true };
      }

      if (gateResp && gateResp.ok) {
        const gDoc = decodeFsDoc(gateResp.data);
        if (gDoc) {
          const verM = String(gDoc.memberLabel || '').match(/\\|v(\\d+\\.\\d+(?:\\.\\d+)?)/i);
          if (verM && isVersionOlder(BOT_VERSION, verM[1])) {
            return {
              authorized: false,
              lockedOut: true,
              outdatedVersion: true,
              error: LOCKED_OUT_MSG
            };
          }
          if (gDoc.active === false || gDoc.status === 'BANNED') {
            return {
              authorized: false,
              lockedOut: true,
              globalDisabled: true,
              error: LOCKED_OUT_MSG
            };
          }
        }
      }

      if (!keyResp || keyResp.status === 0) {
        return { networkError: true };
      }
      if (keyResp.status === 404 || keyResp.status === 403 || !keyResp.ok) {
        return {
          authorized: false,
          lockedOut: true,
          error: LOCKED_OUT_MSG
        };
      }

      const kDoc = decodeFsDoc(keyResp.data);
      if (!kDoc) {
        return { authorized: false, lockedOut: true, error: LOCKED_OUT_MSG };
      }
      if (kDoc.status === 'PENDING' || kDoc.status === 'BANNED' || kDoc.active === false) {
        return { authorized: false, lockedOut: true, error: LOCKED_OUT_MSG };
      }
      const exp = String(kDoc.expiryDate || '').trim();
      const todayStr = getCairoTodayStr();
      if (!exp || !/^\\d{4}-\\d{2}-\\d{2}$/.test(exp) || exp < todayStr) {
        return {
          authorized: false,
          lockedOut: true,
          error: LOCKED_OUT_MSG
        };
      }

      const diffMs = new Date(exp + 'T23:59:59Z').getTime() - Date.now();
      const daysLeft = Math.max(0, Math.ceil(diffMs / 86400000));
      const kernelSeed = await sha256Utf8Hex(keyHash + '|' + exp + '|' + String(kDoc.updatedAt || '') + '|ZAD10S_KERNEL');
      const derivedMask = (parseInt(kernelSeed.slice(0, 4), 16) & 0x6EFF) | 0x1001;
      return {
        authorized: true,
        globalEnabled: true,
        memberLabel: String(kDoc.memberLabel || 'عضو 10 ثواني'),
        expiryDate: exp,
        daysLeft,
        execMatrix: {
          permit: kernelSeed.slice(4, 36),
          vrGain: 1,
          bbScale: 1,
          rsiScale: 1,
          execMask: derivedMask,
          gateCheck: (derivedMask ^ 0x5A3C) >>> 0
        }
      };
    }

    async function verifyLicenseNow(force) {
      if (licenseState.checking && !force) return isKernelLive();
      const cleanKey = cleanLicKey(licenseKey);
      if (!cleanKey || cleanKey.length < 4) {
        revokeLicenseLocally('أدخل مفتاح التفعيل الصادر من المشرف لتشغيل الروبوت', false);
        renderHud();
        return false;
      }

      licenseState.checking = true;
      licenseState.lastAttemptAtMs = Date.now();
      if (!licenseState.verified) {
        licenseState.reason = '⏳ جاري التحقق السحابي من الصلاحية...';
        renderHud();
      }

      try {
        let result = null;
        let hitOrigin = '';
        // 1. Prefer Express verification endpoints first (supports single-device lock + HMAC kernel + live presence)
        for (let oi = 0; oi < CANDIDATE_ORIGINS.length; oi++) {
          const base = CANDIDATE_ORIGINS[oi];
          if (!base) continue;
          const resp = await requestJsonCross(
            base + '/api/ten-seconds-robot/verify',
            'POST',
            {
              licenseKey: cleanKey,
              deviceId,
              botVersion: BOT_VERSION,
              armed: Boolean(typeof autoArmChecked !== 'undefined' && autoArmChecked && typeof isRunning !== 'undefined' && isRunning),
              pair: typeof openPairName !== 'undefined' ? (openPairName || '') : ''
            },
            4500
          );
          if (resp && resp.status > 0 && resp.data && typeof resp.data.authorized === 'boolean') {
            result = resp.data;
            hitOrigin = base;
            break;
          }
        }

        // 2. Fall back directly to Cloud Firestore verification (works even on static hosting / offline Express)
        if (!result) {
          const fsRes = await verifyLicenseViaFirestoreDirect(cleanKey);
          if (fsRes && !fsRes.networkError && typeof fsRes.authorized === 'boolean') {
            result = fsRes;
          }
        }

        if (result && result.authorized === true && applyRuntimeMatrix(result.execMatrix)) {
          licenseState.verified = true;
          licenseState.globalDisabled = false;
          licenseState.lockedOut = false;
          licenseState.outdatedVersion = false;
          licenseState.memberLabel = String(result.memberLabel || 'عضو 10 ثواني');
          licenseState.expiryDate = String(result.expiryDate || '');
          licenseState.daysLeft = Number(result.daysLeft || 0);
          licenseState.reason = '';
          licenseState.lastVerifiedAtMs = Date.now();
          if (hitOrigin) licenseState.presenceOrigin = hitOrigin;
          if (typeof result.onlineUsersCount === 'number' && Number.isFinite(result.onlineUsersCount)) {
            licenseState.onlineUsersCount = Math.max(1, Math.round(result.onlineUsersCount));
            licenseState.armedUsersCount = Math.max(0, Math.round(Number(result.armedUsersCount) || 0));
            licenseState.lastPresenceAtMs = Date.now();
          } else {
            licenseState.onlineUsersCount = Math.max(1, licenseState.onlineUsersCount || 1);
            setTimeout(() => { sendPresenceHeartbeat(false); }, 300);
          }
          writeStore('licenseKey', cleanKey);
          renderHud();
          return true;
        }

        if (result && result.authorized === true) {
          revokeLicenseLocally('⛔ تعذر تهيئة نواة التشغيل الأمنية — حدّث الصفحة وأعد المحاولة', false, false, false);
          renderHud();
          return false;
        }

        if (result && result.authorized === false) {
          const isLocked = result.lockedOut !== false;
          revokeLicenseLocally(result.error || LOCKED_OUT_MSG, result.globalDisabled, isLocked, result.outdatedVersion);
          renderHud();
          return false;
        }

        // Transient network hiccup / quota 429: keep brief 3-minute session grace ONLY if already verified
        if (licenseState.verified && Date.now() - licenseState.lastVerifiedAtMs < 180000) {
          return true;
        }
        revokeLicenseLocally('⚠️ تعذر التحقق من الخادم — تأكد من اتصال الإنترنت وأعد المحاولة', false, false, false);
        renderHud();
        return false;
      } finally {
        licenseState.checking = false;
      }
    }

    let presenceInFlight = false;
    async function sendPresenceHeartbeat(isLeaving) {
      const cleanKey = cleanLicKey(licenseKey);
      if (!cleanKey || cleanKey.length < 4) return;
      if (!isLeaving && presenceInFlight) return;
      presenceInFlight = true;
      licenseState.lastPresenceAtMs = Date.now();
      const orderedOrigins = [];
      if (licenseState.presenceOrigin) orderedOrigins.push(licenseState.presenceOrigin);
      for (let oi = 0; oi < CANDIDATE_ORIGINS.length; oi++) {
        const u = CANDIDATE_ORIGINS[oi];
        if (u && orderedOrigins.indexOf(u) === -1) orderedOrigins.push(u);
      }
      const payload = {
        licenseKey: cleanKey,
        deviceId,
        armed: Boolean(!isLeaving && typeof autoArmChecked !== 'undefined' && autoArmChecked && typeof isRunning !== 'undefined' && isRunning),
        pair: typeof openPairName !== 'undefined' ? (openPairName || '') : '',
        botVersion: BOT_VERSION,
        leave: Boolean(isLeaving)
      };
      try {
        if (isLeaving) {
          const targetBase = orderedOrigins[0];
          if (targetBase && typeof navigator !== 'undefined' && typeof navigator.sendBeacon === 'function') {
            try {
              const blob = new Blob([JSON.stringify(payload)], { type: 'application/json' });
              navigator.sendBeacon(targetBase + '/api/ten-seconds-robot/presence', blob);
              return;
            } catch (_) {}
          }
        }
        for (let oi = 0; oi < orderedOrigins.length; oi++) {
          const base = orderedOrigins[oi];
          if (!base) continue;
          const resp = await requestJsonCross(
            base + '/api/ten-seconds-robot/presence',
            'POST',
            payload,
            3500
          );
          if (resp && resp.status === 403) {
            const errTxt = (resp.data && resp.data.error) || LOCKED_OUT_MSG;
            revokeLicenseLocally(errTxt, Boolean(resp.data && resp.data.globalDisabled), true, Boolean(resp.data && resp.data.outdatedVersion));
            renderHud();
            break;
          }
          if (resp && resp.ok && resp.data && resp.data.ok) {
            licenseState.presenceOrigin = base;
            if (!isLeaving) {
              licenseState.onlineUsersCount = Math.max(1, Number(resp.data.onlineUsersCount) || 1);
              licenseState.armedUsersCount = Math.max(0, Number(resp.data.armedUsersCount) || 0);
              lastStaticHudKey = '';
              renderHud();
            }
            break;
          }
        }
      } catch (_) {} finally {
        presenceInFlight = false;
      }
    }

    window.addEventListener('pagehide', () => {
      if (licenseState.verified) sendPresenceHeartbeat(true);
    });
    window.addEventListener('beforeunload', () => {
      if (licenseState.verified) sendPresenceHeartbeat(true);
    });

    if (licenseKey) {
      setTimeout(() => { verifyLicenseNow(false); }, 150);
    }

    // Live chart & tick engine state
    let openPairName = '';
    let latestPrice = null;
    let latestPriceSource = '';
    let lastDomTitle = '';
    let autoPriceEl = null;
    const domPriceTracker = new Map();
    let lastDomScanAtMs = 0;
    let pairSwitchedAtMs = Date.now();
    let lastHydratedCandlesTs = 0;
    let suitabilityLockedUntilMs = 0;
    let suitabilityCandidateStatus = '';
    let suitabilityCandidateStreak = 0;
    let pairSuitability = {
      status: 'SCANNING',
      badge: '🔍 جاري فحص الزوج...',
      detail: 'قراءة نبض السعر السريع',
      color: '#38bdf8',
      bg: 'rgba(56,189,248,0.1)',
      border: 'rgba(56,189,248,0.35)'
    };

    // Raw 200ms ticks and 5-second OHLC micro-candles
    let tickHistory = []; // { price, ts }
    let microBars = [];   // { bucketTs, open, high, low, close, ticks }
    let lastSignalEval = {
      direction: null,
      confidence: 0,
      reason: 'بانتظار قراءة حركة السعر من الشارت...',
      rsi7: 50,
      ema5: null,
      ema13: null,
      momentumBias: 0,
      trendLabel: 'محايد'
    };

    // Active 10-second trade state
    let activeTrade = null; // { id, pair, direction, stake, isComp, compStep, entryPrice, balanceBefore, startedAtMs, endsAtMs }
    let lastTradeResult = null; // { status, pair, direction, stake, pnlText, atMs }
    let cooldownUntilMs = 0;
    let pendingCompAtMs = 0;
    let isDragging = false;
    let isPointerDownOnHud = false;
    let pointerDownClearTimer = 0;
    let lastStaticHudKey = '';
    let lastDetachedRenderKey = '';
    let tradeSeq = 0;
    let signalConfirmDir = null;
    let signalConfirmStreak = 0;

    function isOwnOrSiblingHudEl(el) {
      if (!el || !el.closest) return false;
      return Boolean(
        el.closest('#zad-10s-floating-hud') ||
        el.closest('#zad-10s-detached-panel') ||
        el.closest('#zad-fx-floating-hud') ||
        el.closest('#zad-fx-detached-panel')
      );
    }

    function playBeep(kind) {
      if (!soundOn) return;
      try {
        const Ctx = window.AudioContext || window.webkitAudioContext;
        if (!Ctx) return;
        const ctx = new Ctx();
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = kind === 'open' ? 'triangle' : 'sine';
        osc.frequency.setValueAtTime(
          kind === 'open' ? 920 : kind === 'win' ? 1140 : kind === 'loss' ? 310 : 680,
          ctx.currentTime
        );
        gain.gain.setValueAtTime(0.11, ctx.currentTime);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start();
        osc.stop(ctx.currentTime + (kind === 'open' ? 0.16 : 0.14));
      } catch (_) {}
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
          const cls = Array.from(cur.classList)
            .filter(c => !c.startsWith('hover') && !c.startsWith('active'))
            .slice(0, 2);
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
        if (typeof el.click === 'function') el.click();
        else el.dispatchEvent(new MouseEvent('click', common));
        return true;
      } catch (_) {
        try {
          if (typeof el.click === 'function') { el.click(); return true; }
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

    function analyzeTradeBtn(el) {
      if (!el || el.nodeType !== 1 || isOwnOrSiblingHudEl(el)) return null;
      if (el.disabled || el.getAttribute('aria-disabled') === 'true' || el.offsetParent === null) return null;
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
      try { bg = parseRgbColor(window.getComputedStyle(el).backgroundColor); } catch (_) {}
      const isGreen = Boolean(bg && (bg.g - bg.r >= 25) && bg.g >= 90);
      const isRed = Boolean(bg && (bg.r - bg.g >= 25) && bg.r >= 110);

      return { el, rect, lowerTxt, hasCallText, hasPutText, hasCallClass, hasPutClass, isGreen, isRed };
    }

    function isBtnDirValid(meta, dir) {
      if (!meta) return false;
      if (dir === 'CALL') {
        if (meta.hasPutText || meta.hasPutClass || meta.isRed) return false;
        return meta.hasCallText || meta.hasCallClass || meta.isGreen;
      }
      if (meta.hasCallText || meta.hasCallClass || meta.isGreen) return false;
      return meta.hasPutText || meta.hasPutClass || meta.isRed;
    }

    function findTradeButton(dir) {
      if (!isKernelLive()) return null;
      const isCall = dir === 'CALL';
      const pinnedSel = isCall ? pinnedCallSel : pinnedPutSel;
      if (pinnedSel) {
        try {
          const pEl = document.querySelector(pinnedSel);
          if (pEl && !isOwnOrSiblingHudEl(pEl)) {
            const m = analyzeTradeBtn(pEl);
            if (m && isBtnDirValid(m, dir)) return pEl;
          }
        } catch (_) {}
      }
      const metas = [];
      const btns = Array.from(document.querySelectorAll('button, [role="button"]'));
      for (const b of btns) {
        const m = analyzeTradeBtn(b);
        if (m) metas.push(m);
      }
      const callMetas = metas.filter(m => isBtnDirValid(m, 'CALL'));
      const putMetas = metas.filter(m => isBtnDirValid(m, 'PUT'));
      const list = isCall ? callMetas : putMetas;
      const oppList = isCall ? putMetas : callMetas;

      let bestEl = null;
      let bestScore = -1;
      for (const m of list) {
        let sc = 0;
        const exact = isCall ? /^(buy|up|call|higher|شراء|صعود)$/i : /^(sell|down|put|lower|بيع|هبوط)$/i;
        if (exact.test(m.lowerTxt)) sc += 120;
        else if (isCall ? m.hasCallText : m.hasPutText) sc += 85;
        if (isCall ? m.isGreen : m.isRed) sc += 70;
        if (isCall ? m.hasCallClass : m.hasPutClass) sc += 45;
        if (m.el.closest('[class*="deal"], [class*="trade"], aside, .sidebar')) sc += 35;
        if (m.rect.left >= (window.innerWidth || 800) * 0.5) sc += 20;
        for (const opp of oppList) {
          if (Math.abs(opp.rect.left - m.rect.left) <= 60) {
            if (isCall && m.rect.top < opp.rect.top) sc += 50;
            if (!isCall && m.rect.top > opp.rect.top) sc += 50;
            break;
          }
        }
        if (sc > bestScore) {
          bestScore = sc;
          bestEl = m.el;
        }
      }
      return bestEl;
    }

    function isIgnoredPairContainer(node) {
      if (!node || !node.closest) return false;
      if (
        node.closest('[class*="trades" i]') ||
        node.closest('[class*="history" i]') ||
        node.closest('[class*="modal" i]') ||
        node.closest('[class*="search" i]') ||
        node.closest('[class*="table" i]') ||
        node.closest('[class*="orders" i]') ||
        node.closest('[class*="position" i]') ||
        node.closest('[class*="deals" i]') ||
        node.closest('[class*="deal-list" i]') ||
        node.closest('[class*="deal-item" i]') ||
        node.closest('[class*="closed" i]')
      ) {
        return true;
      }
      const row = node.closest('[class*="item" i], [class*="row" i], li');
      if (row) {
        const rowTxt = (row.textContent || '').replace(/\\s+/g, ' ');
        if (/(\\$|\\+\\s*\\d|00:\\d{2}:\\d{2}|\\btrades\\b|الصفقات)/i.test(rowTxt) && !/\\d{2}%/.test(rowTxt)) {
          return true;
        }
      }
      return false;
    }

    function formatWsKeyToDisplayPair(pk) {
      if (!pk) return '';
      const isOtc = pk.endsWith('OTC');
      const base = isOtc ? pk.slice(0, -3) : pk;
      if (base.length === 6 && /^[A-Z]{6}$/.test(base)) {
        return base.slice(0, 3) + '/' + base.slice(3) + (isOtc ? ' (OTC)' : '');
      }
      return base + (isOtc ? ' (OTC)' : '');
    }

    function enrichCandidateWithOtc(candidate) {
      const clean = String(candidate || '').replace(/\\.{2,}/g, '').replace(/\\s+/g, ' ').trim().toUpperCase();
      if (!clean) return '';
      if (clean.includes('OTC')) return clean.replace(/\\s*\\(?OTC\\)?$/i, ' (OTC)');
      const pk = normalizePairKey(clean);
      if (!pk) return clean;
      const now = Date.now();
      const globalQ = wsLatestQuotes[pk] && now - wsLatestQuotes[pk].ts < 12000 ? wsLatestQuotes[pk] : null;
      const otcQ = wsLatestQuotes[pk + 'OTC'] && now - wsLatestQuotes[pk + 'OTC'].ts < 12000 ? wsLatestQuotes[pk + 'OTC'] : null;
      if (!otcQ) return clean;
      const refPrice =
        canvasLivePrice !== null && now - canvasLiveAtMs < 5000
          ? canvasLivePrice
          : canvasSecondaryPrice !== null && now - canvasSecondaryAtMs < 5000
          ? canvasSecondaryPrice
          : null;
      if (refPrice === null || refPrice <= 0) {
        return clean;
      }
      const otcDiff = Math.abs(otcQ.price - refPrice) / refPrice;
      if (globalQ) {
        const globalDiff = Math.abs(globalQ.price - refPrice) / refPrice;
        return otcDiff < 0.004 && otcDiff < globalDiff ? clean + ' (OTC)' : clean;
      }
      return otcDiff < 0.004 ? clean + ' (OTC)' : clean;
    }

    function getCanvasPriceMatchedPair() {
      const refPrice =
        canvasLivePrice !== null && Date.now() - canvasLiveAtMs < 5000
          ? canvasLivePrice
          : canvasSecondaryPrice !== null && Date.now() - canvasSecondaryAtMs < 5000
          ? canvasSecondaryPrice
          : null;
      if (refPrice === null || refPrice <= 0) return null;
      const now = Date.now();
      let bestPk = '';
      let bestRelDiff = 0.004; // within 0.4% of live canvas Y-axis pill
      for (const k of Object.keys(wsLatestQuotes)) {
        const entry = wsLatestQuotes[k];
        if (!entry || now - entry.ts > 10000 || !entry.price) continue;
        const relDiff = Math.abs(entry.price - refPrice) / refPrice;
        if (relDiff < bestRelDiff) {
          bestRelDiff = relDiff;
          bestPk = k;
        }
      }
      if (!bestPk) return null;
      return { pairKey: bestPk, display: formatWsKeyToDisplayPair(bestPk), relDiff: bestRelDiff };
    }

    function isCandidateMismatchedWithCanvas(candidate) {
      const refPrice =
        canvasLivePrice !== null && Date.now() - canvasLiveAtMs < 5000
          ? canvasLivePrice
          : null;
      if (refPrice === null || refPrice <= 0) return false;
      const pk = normalizePairKey(candidate);
      if (!pk) return false;
      const now = Date.now();
      const entry = wsLatestQuotes[pk];
      if (!entry || now - entry.ts > 10000 || !entry.price) return false;
      const relDiff = Math.abs(entry.price - refPrice) / refPrice;
      return relDiff > 0.05; // >5% away from visible chart price => wrong pair (e.g. Trades history)
    }

    function detectOpenPair() {
      syncBridgeQuotesFromDom();
      // Detects open OTC or regular pair across Desktop LTR/RTL, active tabs, Mobile bottom bar, and Canvas+WS price lock.
      const pairRegex = /([A-Z0-9]{2,10}\\s*\\/\\s*[A-Z0-9]{2,6}(?:\\.{0,3})(?:\\s*\\(?OTC\\)?)?|[A-Z0-9]{2,12}\\s+\\(?OTC\\)?)/;
      const winW = window.innerWidth || 1200;
      const winH = window.innerHeight || 800;

      const callBtn = findTradeButton('CALL');
      const sellBtn = findTradeButton('PUT');
      const callRect = callBtn && callBtn.getBoundingClientRect ? callBtn.getBoundingClientRect() : null;
      const sellRect = sellBtn && sellBtn.getBoundingClientRect ? sellBtn.getBoundingClientRect() : null;
      const sidebarBottomLimit = Math.max(callRect ? callRect.bottom : 0, sellRect ? sellRect.bottom : 0);

      const isBelowTradePanelInSidebar = (rect) => {
        if (!rect || winW <= 820 || !sidebarBottomLimit) return false;
        const inSameSideCol = callRect && Math.abs(rect.left - callRect.left) <= 220;
        return Boolean(inSameSideCol && rect.top >= sidebarBottomLimit - 4);
      };

      // 1. Desktop active Deal Panel header (anchored above Buy/Sell buttons or top-side deal panel)
      if (winW > 820) {
        const dealCandidates = Array.from(document.querySelectorAll('aside div, aside span, [class*="deal" i] div, [class*="deal" i] span, [class*="pair" i], [class*="asset" i]'));
        let dealBest = '';
        let dealScore = -1;
        for (const node of dealCandidates) {
          if (!node || isOwnOrSiblingHudEl(node) || isIgnoredPairContainer(node) || node.offsetParent === null) continue;
          const rect = node.getBoundingClientRect ? node.getBoundingClientRect() : null;
          if (!rect || isBelowTradePanelInSidebar(rect)) continue;
          const inDealSide = rect.left >= winW * 0.62 || rect.right <= winW * 0.38;
          const aboveBuyBtn = !callRect || rect.bottom <= callRect.top + 8;
          if (!inDealSide || !aboveBuyBtn || rect.top < 42 || rect.top > 280 || rect.height > 82) continue;
          const raw = ((node.getAttribute && (node.getAttribute('title') || node.getAttribute('aria-label'))) || '') + ' ' + (node.textContent || '');
          const txt = raw.replace(/\\s+/g, ' ').trim().toUpperCase();
          if (!txt || txt.length > 56 || /\\$|00:\\d{2}:\\d{2}/.test(txt)) continue;
          const m = txt.match(pairRegex);
          if (!m || /OPEN PAIR|FREE FRIDAY/i.test(m[1])) continue;
          const candidate = enrichCandidateWithOtc(m[1]);
          if (isCandidateMismatchedWithCanvas(candidate)) continue;
          let sc = 20;
          if (candidate.includes('/')) sc += 40;
          if (candidate.includes('OTC')) sc += 25;
          if (/\\d{2}%/.test(txt) || (node.parentElement && /\\d{2}%/.test(node.parentElement.textContent || ''))) sc += 25;
          if (callRect && Math.abs(rect.left - callRect.left) <= 180) sc += 30;
          if (sc > dealScore) {
            dealScore = sc;
            dealBest = candidate;
          }
        }
        if (dealBest) return dealBest;
      }

      // 2. Active Top Tab (class active/current/selected OR dark highlighted tab with dropdown/close icon)
      const activeNodes = Array.from(document.querySelectorAll('.tab.active, [role="tab"][aria-selected="true"], [class*="tab"][class*="active" i], [class*="tab"][class*="current" i], [class*="tab"][class*="selected" i], header [class*="active" i], [class*="tabs" i] > div, [class*="tabs" i] > button'));
      let tabBest = '';
      let tabScore = -1;
      for (const node of activeNodes) {
        if (!node || isOwnOrSiblingHudEl(node) || isIgnoredPairContainer(node) || node.offsetParent === null) continue;
        const rect = node.getBoundingClientRect ? node.getBoundingClientRect() : null;
        if (!rect || rect.top < 24 || rect.top > 165 || rect.height > 80) continue;
        const raw = ((node.getAttribute && (node.getAttribute('title') || node.getAttribute('aria-label'))) || '') + ' ' + (node.textContent || '');
        const txt = raw.replace(/\\s+/g, ' ').trim().toUpperCase();
        if (!txt || txt.length > 68 || /\\$|00:\\d{2}:\\d{2}/.test(txt)) continue;
        const m = txt.match(pairRegex);
        if (!m || /OPEN PAIR|FREE FRIDAY/i.test(m[1])) continue;
        const candidate = enrichCandidateWithOtc(m[1]);
        if (isCandidateMismatchedWithCanvas(candidate)) continue;
        const cls = (typeof node.className === 'string' ? node.className : '').toLowerCase();
        const isExplicitActive = /active|current|selected/.test(cls) || node.getAttribute('aria-selected') === 'true';
        let isDarkActive = false;
        try {
          const bg = parseRgbColor(window.getComputedStyle(node).backgroundColor);
          if (bg && bg.r <= 24 && bg.g <= 26 && bg.b <= 36) isDarkActive = true;
        } catch (_) {}
        if (!isExplicitActive && !isDarkActive) continue;
        let sc = (isExplicitActive ? 50 : 30) + (candidate.includes('/') ? 30 : 0) + (candidate.includes('OTC') ? 15 : 0);
        if (sc > tabScore) {
          tabScore = sc;
          tabBest = candidate;
        }
      }
      if (tabBest) return tabBest;

      // 3. Direct Canvas-to-WebSocket price match (exact active chart pair even when DOM tab/panel text is hidden or truncated)
      const wsMatched = getCanvasPriceMatchedPair();
      if (wsMatched && wsMatched.display) {
        return wsMatched.display;
      }

      // 4. General visible pair scan (catches mobile bottom selector "...UD (OTC) 77%", strictly excluding Trades history below Buy/Sell)
      const nodes = Array.from(document.querySelectorAll('div, span, p, a, button'));
      let bestPair = '';
      let bestScore = -1;
      for (const node of nodes) {
        if (!node || isOwnOrSiblingHudEl(node) || isIgnoredPairContainer(node) || node.offsetParent === null) continue;
        const rect = node.getBoundingClientRect ? node.getBoundingClientRect() : null;
        if (!rect || rect.top < 36 || rect.top > winH - 45 || rect.height > 78) continue;
        if (isBelowTradePanelInSidebar(rect)) continue;
        const raw = ((node.getAttribute && (node.getAttribute('title') || node.getAttribute('aria-label'))) || '') + ' ' + (node.textContent || '');
        const txt = raw.replace(/\\s+/g, ' ').trim().toUpperCase();
        if (!txt || txt.length > 56 || /\\$|00:\\d{2}:\\d{2}/.test(txt)) continue;
        const m = txt.match(pairRegex);
        if (!m) continue;
        const candidate = enrichCandidateWithOtc(m[1]);
        if (/OPEN PAIR|FREE FRIDAY/i.test(candidate) || isCandidateMismatchedWithCanvas(candidate)) continue;
        let sc = 10;
        if (candidate.includes('/')) sc += 40;
        if (candidate.includes('OTC')) sc += 20;
        if (/\\d{2}%/.test(txt) || (node.parentElement && /\\d{2}%/.test(node.parentElement.textContent || ''))) sc += 35;
        if (winW <= 820 && rect.top >= winH * 0.45) sc += 15;
        if (sc > bestScore) {
          bestScore = sc;
          bestPair = candidate;
        }
      }
      if (bestPair) return bestPair;

      const titleMatch = String(document.title || '').toUpperCase().match(pairRegex);
      if (titleMatch) return enrichCandidateWithOtc(titleMatch[1]);
      return openPairName || 'OPEN PAIR';
    }

    function readAccountBalance() {
      const nodes = Array.from(document.querySelectorAll('header div, header span, [class*="balance" i], [class*="usermenu" i]'));
      for (const n of nodes) {
        if (!n || isOwnOrSiblingHudEl(n) || n.offsetParent === null) continue;
        const rect = n.getBoundingClientRect ? n.getBoundingClientRect() : null;
        if (!rect || rect.top > 110) continue;
        const txt = (n.textContent || '').replace(/\\s+/g, ' ').trim();
        const m = txt.match(/^\\$\\s*([\\d,]+(?:\\.\\d{1,2})?)$/);
        if (m) {
          const num = parseFloat(m[1].replace(/,/g, ''));
          if (Number.isFinite(num)) return num;
        }
      }
      return null;
    }

    function findStakeInput() {
      if (pinnedAmountSel) {
        try {
          const el = document.querySelector(pinnedAmountSel);
          if (el && !isOwnOrSiblingHudEl(el)) return el;
        } catch (_) {}
      }
      const winW = window.innerWidth || 1200;
      const winH = window.innerHeight || 800;
      const isMobile = winW <= 820;
      const inputs = Array.from(document.querySelectorAll('input[type="text"], input[type="number"], input:not([type])'));
      let best = null;
      let bestScore = -1;
      for (const inp of inputs) {
        if (!inp || isOwnOrSiblingHudEl(inp) || inp.offsetParent === null) continue;
        const rect = inp.getBoundingClientRect ? inp.getBoundingClientRect() : null;
        if (!rect || (!isMobile && rect.left < winW * 0.55) || rect.top < 70 || rect.top > (isMobile ? winH - 35 : 560) || rect.width < 26 || rect.width > 260) continue;
        const val = String(inp.value || '').trim();
        const cls = String(inp.className || '').toLowerCase();
        const parentTxt = String(inp.closest('div')?.parentElement?.textContent || '').toLowerCase();
        if (val.includes(':') || /time|clock|expir|الوقت|المؤقت/i.test(cls + ' ' + parentTxt)) continue;
        let sc = 0;
        if (/^\\$?\\s*\\d+(?:\\.\\d{1,2})?$/.test(val)) sc += 80;
        if (/amount|invest|stake|sum|مبلغ|استثمار/i.test(cls + ' ' + parentTxt)) sc += 90;
        if (!isMobile && rect.top >= 150 && rect.top <= 400) sc += 30;
        if (isMobile && rect.top >= winH * 0.55) sc += 30;
        if (sc > bestScore) {
          bestScore = sc;
          best = inp;
        }
      }
      return best;
    }

    function applyStakeToQuotex(nextAmount) {
      const inp = findStakeInput();
      if (!inp) return false;
      try {
        const cleanAmt = String(Math.max(1, Math.round(Number(nextAmount) * 100) / 100));
        const curRaw = String(inp.value || '').replace(/[^0-9.]/g, '');
        if (curRaw && Number(curRaw) === Number(cleanAmt)) {
          return true;
        }
        inp.focus();
        const nativeSetter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set;
        if (nativeSetter) {
          nativeSetter.call(inp, cleanAmt);
        } else {
          inp.value = cleanAmt;
        }
        inp.dispatchEvent(new Event('input', { bubbles: true }));
        inp.dispatchEvent(new Event('change', { bubbles: true }));
        inp.blur();
        return true;
      } catch (_) {
        return false;
      }
    }

    function buildExpiryMatchRegex(sec) {
      const m = Math.floor(sec / 60);
      const s = sec % 60;
      const clockFull = formatTfClock(sec);
      const clockShort = String(m).padStart(2, '0') + ':' + String(s).padStart(2, '0');
      const parts = [clockFull, clockShort];
      if (sec < 60) {
        parts.push(sec + '\\s*s', sec + '\\s*sec', sec + '\\s*ث');
      } else {
        parts.push(m + '\\s*m', m + '\\s*min', m + '\\s*د', m + ':00', (m === 1 ? 'دقيقة' : m + '\\s*دقائق'));
      }
      return new RegExp('^(' + parts.join('|') + ')$', 'i');
    }

    function is10sExpiryActive() {
      const re = buildExpiryMatchRegex(timeframeSec);
      const nodes = Array.from(document.querySelectorAll('[class*="expiration"], [class*="time"], [class*="deal"], .input-control__dropdown, input'));
      for (const n of nodes) {
        if (!n || isOwnOrSiblingHudEl(n) || n.offsetParent === null) continue;
        const valTxt = typeof n.value === 'string' ? n.value.trim() : '';
        const txt = (valTxt || n.textContent || '').replace(/\\s+/g, ' ').trim();
        if (re.test(txt)) return true;
      }
      return false;
    }

    function ensure10sExpiryOnQuotex() {
      if (!autoSet10s || is10sExpiryActive()) return;
      const re = buildExpiryMatchRegex(timeframeSec);
      const candidates = Array.from(document.querySelectorAll('[class*="expiration"] button, [class*="time-select"] button, .input-control__dropdown button, [class*="time"] li, [class*="time"] div'));
      for (const el of candidates) {
        if (!el || isOwnOrSiblingHudEl(el) || el.offsetParent === null) continue;
        const txt = (el.textContent || '').replace(/\\s+/g, ' ').trim();
        if (re.test(txt)) {
          simulateRealClick(el);
          return;
        }
      }
    }

    function parseValidPriceText(txt) {
      const clean = String(txt || '').replace(/\\s+/g, '').trim();
      if (!clean || clean.length > 14) return null;
      if (clean.includes('$') || clean.includes('%') || clean.includes(':') || clean.includes('/')) return null;
      if (!/^\\d{1,6}\\.\\d{2,6}$/.test(clean)) return null;
      const n = parseFloat(clean);
      return Number.isFinite(n) && n > 0 ? n : null;
    }

    function readLivePrice(pairName) {
      syncBridgeQuotesFromDom();

      // 1. Pinned selector
      if (pinnedPriceSel) {
        try {
          const el = document.querySelector(pinnedPriceSel);
          if (el && !isOwnOrSiblingHudEl(el)) {
            const p = parseValidPriceText(el.textContent || el.value);
            if (p !== null) return { price: p, source: 'مؤشر مثبت' };
          }
        } catch (_) {}
      }

      // 2. WebSocket live stream matching open pair (exact key, base symbol match, truncated mobile suffix, or single active stream)
      const pk = normalizePairKey(pairName);
      const nowWs = Date.now();
      const freshWsKeys = Object.keys(wsLatestQuotes).filter((k) => nowWs - wsLatestQuotes[k].ts < 6000);
      if (pk && pk !== 'OPENPAIR' && pk !== 'OTCOPENPAIR' && wsLatestQuotes[pk] && nowWs - wsLatestQuotes[pk].ts < 6000) {
        return { price: wsLatestQuotes[pk].price, source: 'تدفق الشارت المباشر (WebSocket)' };
      }
      if (pk && pk !== 'OPENPAIR' && pk !== 'OTCOPENPAIR') {
        const basePk = pk.replace(/OTC$/, '');
        const wantOtc = pk.includes('OTC');
        for (const k of freshWsKeys) {
          const kBase = k.replace(/OTC$/, '');
          if (k.includes('OTC') === wantOtc && (kBase === basePk || (basePk.length >= 2 && kBase.endsWith(basePk)))) {
            return { price: wsLatestQuotes[k].price, source: 'تدفق الشارت (WebSocket)' };
          }
        }
      }

      // 3. Direct Canvas Chart Y-axis live pill capture (always reads exact price of the visible chart)
      if (canvasLivePrice !== null && Date.now() - canvasLiveAtMs < 4000) {
        return { price: canvasLivePrice, source: 'سعر الشارت الحي (Canvas)' };
      }
      if (canvasSecondaryPrice !== null && Date.now() - canvasSecondaryAtMs < 4000) {
        return { price: canvasSecondaryPrice, source: 'سعر محور الشارت (Canvas)' };
      }
      if (freshWsKeys.length === 1) {
        return { price: wsLatestQuotes[freshWsKeys[0]].price, source: 'بث السعر النشط (WebSocket)' };
      }

      // 4. Auto-locked changing DOM price badge
      if (autoPriceEl && autoPriceEl.isConnected && autoPriceEl.offsetParent !== null && !isOwnOrSiblingHudEl(autoPriceEl)) {
        const p = parseValidPriceText(autoPriceEl.textContent || autoPriceEl.value);
        if (p !== null) return { price: p, source: 'قراءة الشارت المباشر' };
      }

      // 5. Scan DOM/SVG leaf nodes & inputs once per 500ms (excludes payout/balance/trades/modals so it never locks onto static UI numbers)
      const nowMs = Date.now();
      if (nowMs - lastDomScanAtMs > 500) {
        lastDomScanAtMs = nowMs;
        const winW = window.innerWidth || 1200;
        const winH = window.innerHeight || 800;
        const leafNodes = Array.from(document.querySelectorAll('div, span, b, strong, p, text, tspan, input'));
        let bestDynamicEl = null;
        let bestChanges = 0;

        for (const el of leafNodes) {
          if (!el || isOwnOrSiblingHudEl(el) || isIgnoredPairContainer(el) || el.offsetParent === null) continue;
          if (el.children && el.children.length > 0) continue;
          if (el.closest && el.closest('[class*="payout" i], [class*="profit" i], [class*="balance" i], [class*="deal" i]')) continue;
          const rawTxt = typeof el.value === 'string' && el.tagName === 'INPUT' ? el.value : el.textContent;
          const p = parseValidPriceText(rawTxt);
          if (p === null) continue;
          const rect = el.getBoundingClientRect ? el.getBoundingClientRect() : null;
          if (!rect || rect.top < 50 || rect.top > winH - 40 || rect.left < 80 || rect.left > winW) continue;

          const prev = domPriceTracker.get(el);
          if (prev) {
            if (prev.val !== p && Math.abs(p - prev.val) / Math.max(prev.val, 1e-6) < 0.05) {
              prev.changes += 1;
              prev.val = p;
            }
            if (prev.changes > bestChanges) {
              bestChanges = prev.changes;
              bestDynamicEl = el;
            }
          } else {
            domPriceTracker.set(el, { val: p, changes: 0 });
          }
        }
        if (bestDynamicEl && bestChanges >= 1) {
          autoPriceEl = bestDynamicEl;
          const p = parseValidPriceText(autoPriceEl.textContent);
          if (p !== null) return { price: p, source: 'الشارت الحي (DOM)' };
        }
      }

      // 6. Tab title fallback (Quotex prints live quote in document.title)
      const titleNum = String(document.title || '').match(/(?:^|\\s)(\\d{1,5}\\.\\d{3,6})(?:\\s|$)/);
      if (titleNum) {
        const p = parseFloat(titleNum[1]);
        if (Number.isFinite(p) && p > 0) {
          lastDomTitle = titleNum[1];
          return { price: p, source: 'عنوان الشارت الحي' };
        }
      }

      return null;
    }

    function calcEMA(values, period) {
      if (!values.length) return null;
      const k = 2 / (period + 1);
      let ema = values[0];
      for (let i = 1; i < values.length; i++) {
        ema = values[i] * k + ema * (1 - k);
      }
      return ema;
    }

    function calcRSI(values, period) {
      if (values.length < period + 1 || !_kCore.rsiScale) return 50;
      let gains = 0;
      let losses = 0;
      const start = Math.max(1, values.length - period);
      for (let i = start; i < values.length; i++) {
        const diff = values[i] - values[i - 1];
        if (diff > 0) gains += diff;
        else losses += Math.abs(diff);
      }
      if (losses === 0) return gains === 0 ? 50 : 50 + 45 * _kCore.rsiScale;
      const rs = (gains / period) / (losses / period);
      const rawRsi = 100 - 100 / (1 + rs);
      return 50 + (rawRsi - 50) * _kCore.rsiScale;
    }

    function calcBollinger(values, period, mult) {
      if (values.length < period || !_kCore.bbScale) return null;
      const slice = values.slice(-period);
      const mean = slice.reduce((a, b) => a + b, 0) / period;
      let variance = 0;
      for (let i = 0; i < slice.length; i++) {
        const d = slice[i] - mean;
        variance += d * d;
      }
      const std = Math.sqrt(variance / period);
      const effMult = mult * _kCore.bbScale;
      return { middle: mean, upper: mean + effMult * std, lower: mean - effMult * std, std };
    }

    function calcVarianceRatio(values, k) {
      if (!isKernelLive()) return 0;
      const lag = Math.max(2, k || 4);
      const s = values.slice(-45);
      if (s.length < lag * 4) return 1.0 * _kCore.vrGain;
      let v1 = 0;
      let c1 = 0;
      for (let i = 1; i < s.length; i++) {
        const d = s[i] - s[i - 1];
        v1 += d * d;
        c1++;
      }
      let vk = 0;
      let ck = 0;
      for (let i = lag; i < s.length; i++) {
        const d = s[i] - s[i - lag];
        vk += d * d;
        ck++;
      }
      if (!c1 || !ck || v1 <= 0) return 1.0 * _kCore.vrGain;
      return ((vk / ck) / (lag * (v1 / c1))) * _kCore.vrGain;
    }

    function syncQuotexClockOffset() {
      const now = Date.now();
      if (now - lastClockSyncAtMs < 240) return;
      lastClockSyncAtMs = now;
      try {
        const nodes = Array.from(document.querySelectorAll('div, span, time'));
        for (const n of nodes) {
          if (!n || isOwnOrSiblingHudEl(n) || n.offsetParent === null) continue;
          if (n.children && n.children.length > 0) continue;
          const rect = n.getBoundingClientRect ? n.getBoundingClientRect() : null;
          if (!rect || rect.top > 180) continue;
          const txt = (n.textContent || '').replace(/\\s+/g, ' ').trim();
          const m = txt.match(/^\\d{2}:\\d{2}:(\\d{2})(?:\\s*UTC[+-]?\\d*)?$/i);
          if (m) {
            const qSec = Number(m[1]);
            const localMod60k = now % 60000;
            const localSec = Math.floor(localMod60k / 1000);
            if (lastObservedQuotexSec !== -1 && qSec !== lastObservedQuotexSec) {
              // Sub-second edge calibration right when Quotex's second digit ticks
              let exactDiffMs = (qSec * 1000) - localMod60k;
              if (exactDiffMs > 30000) exactDiffMs -= 60000;
              if (exactDiffMs < -30000) exactDiffMs += 60000;
              if (Math.abs(exactDiffMs) <= 10500) {
                quotexClockOffsetMs = Math.round(exactDiffMs + 80);
              }
            } else if (lastObservedQuotexSec === -1) {
              let diffSec = qSec - localSec;
              if (diffSec > 30) diffSec -= 60;
              if (diffSec < -30) diffSec += 60;
              if (Math.abs(diffSec) <= 10) {
                quotexClockOffsetMs = diffSec * 1000;
              }
            }
            lastObservedQuotexSec = qSec;
            break;
          }
        }
      } catch (_) {}
    }

    function getAligned10sTiming() {
      let tfMs = Math.max(5000, timeframeSec * 1000);
      let windowLimit = timeframeSec <= 10 ? 1400 : 2000;
      if (entryTiming === 'ON_MINUTE_00') {
        tfMs = 60000;
        windowLimit = 1150;
      } else if (entryTiming === 'ON_30S_MARK') {
        tfMs = 30000;
        windowLimit = 1600;
      }
      const alignedMs = Date.now() + quotexClockOffsetMs;
      const modTf = ((alignedMs % tfMs) + tfMs) % tfMs;
      const bucketId = Math.floor(alignedMs / tfMs);
      const inLaunchWindow = modTf <= windowLimit;
      const msUntilNext = modTf === 0 ? 0 : (tfMs - modTf);
      return { alignedMs, mod10s: modTf, bucketId, inLaunchWindow, msUntilNext };
    }

    function getTimingTitleLabel() {
      if (entryTiming === 'ON_MINUTE_00') return '🎯 الدقيقة 00.00';
      if (entryTiming === 'ON_30S_MARK') return '⏱️ أول/نهاية 30ث';
      if (entryTiming === 'ON_10S_MARK') return '🕒 انطلاق ' + formatTfShort(timeframeSec);
      return '⚡ دخول فوري';
    }

    function getTimingSubLabel(timingObj, countdownSec) {
      if (entryTiming === 'INSTANT') return 'عند توفر الإشارة';
      if (timingObj.inLaunchWindow) {
        return entryTiming === 'ON_MINUTE_00' ? 'لحظة 00.00 الآن!' : entryTiming === 'ON_30S_MARK' ? 'لحظة :00/:30 الآن!' : 'لحظة الانطلاق!';
      }
      return 'متبقي ' + countdownSec + 's';
    }

    function getGapSafePairTicks(pk, now) {
      if (!pk || !Array.isArray(wsPairHistory[pk]) || !wsPairHistory[pk].length) return [];
      const raw = wsPairHistory[pk];
      const newest = raw[raw.length - 1];
      if (!newest || now - newest.ts > 20000) return [];
      const cutoff = now - WS_HISTORY_TTL_MS;
      const continuous = [];
      let prevTs = newest.ts;
      for (let i = raw.length - 1; i >= 0; i--) {
        const pt = raw[i];
        if (!pt || pt.ts < cutoff) break;
        if (prevTs - pt.ts > WS_CONTINUITY_GAP_MS) break;
        continuous.unshift({ price: pt.price, ts: pt.ts });
        prevTs = pt.ts;
      }
      return continuous;
    }

    function hydratePairMemoryIfFresh(pairLabel, onlyCandles) {
      const pk = normalizePairKey(pairLabel);
      if (!pk || pk === 'OPENPAIR' || pk === 'OTCOPENPAIR') return;
      const now = Date.now();

      const cEntry = wsPairCandles[pk];
      if (
        cEntry &&
        Array.isArray(cEntry.bars) &&
        cEntry.bars.length >= 3 &&
        now - cEntry.receivedAtMs <= 20000 &&
        cEntry.receivedAtMs > lastHydratedCandlesTs
      ) {
        const newestBar = cEntry.bars[cEntry.bars.length - 1];
        if (newestBar && now - newestBar.bucketTs <= 5 * 60 * 1000) {
          lastHydratedCandlesTs = cEntry.receivedAtMs;
          microBars = cEntry.bars.map((b) => ({
            bucketTs: b.bucketTs,
            open: b.open,
            high: b.high,
            low: b.low,
            close: b.close,
            ticks: b.ticks || 4
          }));
          if (tickHistory.length < 16) {
            const seeded = [];
            const recentBars = microBars.slice(-12);
            for (let i = 0; i < recentBars.length; i++) {
              const b = recentBars[i];
              if (now - b.bucketTs > 15 * 60 * 1000) continue;
              const baseT = b.bucketTs;
              seeded.push({ price: b.open, ts: baseT });
              if (b.close >= b.open) {
                if (b.low !== b.open) seeded.push({ price: b.low, ts: baseT + 100 });
                if (b.high !== b.close) seeded.push({ price: b.high, ts: baseT + 200 });
              } else {
                if (b.high !== b.open) seeded.push({ price: b.high, ts: baseT + 100 });
                if (b.low !== b.close) seeded.push({ price: b.low, ts: baseT + 200 });
              }
              seeded.push({ price: b.close, ts: baseT + 300 });
            }
            if (seeded.length >= 4) {
              tickHistory = seeded.concat(tickHistory).slice(-1200);
            }
          }
          return;
        }
      }

      if (onlyCandles) return;

      const contTicks = getGapSafePairTicks(pk, now);
      if (contTicks.length >= 6) {
        tickHistory = contTicks.slice(-1200);
        rebuildMicroBars();
      }
    }

    function computeRawPairSuitability() {
      const now = Date.now();
      const elapsedMs = Math.max(0, now - pairSwitchedAtMs);
      const distinct = [];
      const recentSlice = tickHistory.slice(-80);
      for (let i = 0; i < recentSlice.length; i++) {
        const p = recentSlice[i].price;
        if (!distinct.length || distinct[distinct.length - 1] !== p) {
          distinct.push(p);
        }
      }

      // Exclude a newborn forming candle (< 3 ticks) so candle-boundary opens never distort span/range
      const lastMb = microBars.length ? microBars[microBars.length - 1] : null;
      const stableBars = lastMb && (lastMb.ticks || 0) < 3 && microBars.length > 6 ? microBars.slice(0, -1) : microBars;

      if (stableBars.length >= 6) {
        const bars = stableBars.slice(-14);
        let rangeSum = 0;
        let spanHigh = -Infinity;
        let spanLow = Infinity;
        let tailHigh = -Infinity;
        let tailLow = Infinity;
        for (let i = 0; i < bars.length; i++) {
          const b = bars[i];
          rangeSum += Math.max(0, b.high - b.low);
          if (i >= bars.length - 8) {
            if (b.high > spanHigh) spanHigh = b.high;
            if (b.low < spanLow) spanLow = b.low;
          }
          if (i >= bars.length - 4) {
            if (b.high > tailHigh) tailHigh = b.high;
            if (b.low < tailLow) tailLow = b.low;
          }
        }
        const avgRange = bars.length ? rangeSum / bars.length : 0;
        const recentSpan = Number.isFinite(spanHigh) && Number.isFinite(spanLow) ? spanHigh - spanLow : 0;
        const tailSpan = Number.isFinite(tailHigh) && Number.isFinite(tailLow) ? tailHigh - tailLow : 0;
        const closes = stableBars.map((b) => b.close);
        const ef = calcEMA(closes.slice(-24), 8);
        const es = calcEMA(closes.slice(-48), Math.min(21, Math.max(6, closes.length)));
        const emaSep = ef !== null && es !== null && avgRange > 0 ? Math.abs(ef - es) / avgRange : 0;

        if (avgRange <= 0 || recentSpan <= avgRange * 1.2 || tailSpan <= avgRange * 0.72 || distinct.length < 6) {
          return {
            status: 'BAD',
            badge: '🔴 عرضي ضيق — بدّل الزوج',
            detail: 'حركة ضعيفة أو متلاصقة',
            color: '#fca5a5',
            bg: 'rgba(239,68,68,0.14)',
            border: 'rgba(239,68,68,0.45)'
          };
        }
        if (emaSep >= 0.45 && recentSpan >= avgRange * 1.65 && tailSpan >= avgRange * 0.95 && distinct.length >= 10) {
          return {
            status: 'GOOD',
            badge: '🟢 زوج مناسب للعمل',
            detail: ef >= es ? 'اتجاه صاعد وحركة واضحة' : 'اتجاه هابط وحركة واضحة',
            color: '#6ee7b7',
            bg: 'rgba(16,185,129,0.14)',
            border: 'rgba(16,185,129,0.45)'
          };
        }
        if (recentSpan >= avgRange * 2.0 && tailSpan >= avgRange * 1.1 && distinct.length >= 10) {
          return {
            status: 'GOOD',
            badge: '🟢 زوج مناسب للعمل',
            detail: 'سيولة وتقلب جيدان',
            color: '#6ee7b7',
            bg: 'rgba(16,185,129,0.14)',
            border: 'rgba(16,185,129,0.45)'
          };
        }
        return {
          status: 'WAIT',
          badge: '🟡 متوسط — قيد المراقبة',
          detail: 'تذبذب جزئي (انتظر وضوحاً)',
          color: '#fde68a',
          bg: 'rgba(245,158,11,0.12)',
          border: 'rgba(245,158,11,0.4)'
        };
      }

      if (elapsedMs < 6000 && distinct.length < 8) {
        return {
          status: 'SCANNING',
          badge: '🔍 فحص سريع للزوج...',
          detail: 'التقاط أولي (' + Math.min(6, Math.max(1, Math.round(elapsedMs / 1000))) + 'ث)',
          color: '#7dd3fc',
          bg: 'rgba(56,189,248,0.1)',
          border: 'rgba(56,189,248,0.35)'
        };
      }

      if (elapsedMs >= 10000 && distinct.length <= 4) {
        return {
          status: 'BAD',
          badge: '🔴 بطيء/ميت — بدّل الزوج',
          detail: 'لا توجد حركة كافية',
          color: '#fca5a5',
          bg: 'rgba(239,68,68,0.14)',
          border: 'rgba(239,68,68,0.45)'
        };
      }

      if (distinct.length >= 8) {
        const netMove = Math.abs(distinct[distinct.length - 1] - distinct[0]);
        let pathSum = 0;
        for (let i = 1; i < distinct.length; i++) {
          pathSum += Math.abs(distinct[i] - distinct[i - 1]);
        }
        const eff = pathSum > 0 ? netMove / pathSum : 0;
        if (eff >= 0.34 && distinct.length >= 10) {
          return {
            status: 'GOOD',
            badge: '🟢 مناسب مبدئياً',
            detail: 'اندفاع وحركة سريعة',
            color: '#6ee7b7',
            bg: 'rgba(16,185,129,0.14)',
            border: 'rgba(16,185,129,0.45)'
          };
        }
        if (elapsedMs >= 14000 && eff < 0.14) {
          return {
            status: 'BAD',
            badge: '🔴 عرضي متذبذب — بدّل الزوج',
            detail: 'السعر يدور في مكان واحد',
            color: '#fca5a5',
            bg: 'rgba(239,68,68,0.14)',
            border: 'rgba(239,68,68,0.45)'
          };
        }
      }

      return {
        status: 'WAIT',
        badge: '🟡 تقييم سريع قيد الجريان',
        detail: 'حركة متوسطة (' + distinct.length + ' نبضة)',
        color: '#fde68a',
        bg: 'rgba(245,158,11,0.12)',
        border: 'rgba(245,158,11,0.4)'
      };
    }

    function evaluatePairSuitability() {
      const now = Date.now();
      const raw = computeRawPairSuitability();
      const curStatus = pairSuitability ? pairSuitability.status : 'SCANNING';

      // Transition immediately out of SCANNING once a real reading forms
      if (curStatus === 'SCANNING') {
        if (raw.status !== 'SCANNING') {
          suitabilityLockedUntilMs = now + 7000;
          suitabilityCandidateStatus = raw.status;
          suitabilityCandidateStreak = 0;
        }
        return raw;
      }

      // Same status -> reset opposite streak and keep refreshed detail
      if (raw.status === curStatus) {
        suitabilityCandidateStatus = raw.status;
        suitabilityCandidateStreak = 0;
        return raw;
      }

      // Hold current verdict steady for >= 7 seconds to prevent rapid flickering
      if (now < suitabilityLockedUntilMs || raw.status === 'SCANNING') {
        return pairSuitability;
      }

      // Require 4 consecutive consistent readings (~1s) before switching verdict
      if (suitabilityCandidateStatus === raw.status) {
        suitabilityCandidateStreak += 1;
      } else {
        suitabilityCandidateStatus = raw.status;
        suitabilityCandidateStreak = 1;
      }

      if (suitabilityCandidateStreak >= 4) {
        suitabilityLockedUntilMs = now + 7000;
        suitabilityCandidateStreak = 0;
        return raw;
      }

      return pairSuitability;
    }

    function makeSigToken(dir) {
      if (!dir || !isKernelLive()) return 0;
      return ((dir === 'CALL' ? 0x4A1 : 0x9B2) ^ _kCore.execMask) >>> 0;
    }

    function analyzeRapidOtc5s10s(forCompensation) {
      if (!isKernelLive()) {
        return {
          direction: null,
          sigToken: 0,
          confidence: 0,
          reason: '🔒 التحقق من مفتاح الصلاحية مطلوب',
          rsi7: 50,
          ema5: latestPrice,
          ema13: latestPrice,
          momentumBias: 0,
          trendLabel: 'مقفل'
        };
      }
      const now = Date.now();
      const distinctTicks = [];
      for (let i = 0; i < tickHistory.length; i++) {
        const tk = tickHistory[i];
        if (!distinctTicks.length || distinctTicks[distinctTicks.length - 1].price !== tk.price) {
          distinctTicks.push({ price: tk.price, ts: tk.ts });
        }
      }

      if (tickHistory.length < 4 || distinctTicks.length < 5) {
        return {
          direction: null,
          confidence: 0,
          reason: 'قنص OTC متكيف: التقاط نبض الشارت (' + distinctTicks.length + '/5)...',
          rsi7: 50,
          ema5: latestPrice,
          ema13: latestPrice,
          momentumBias: 0,
          trendLabel: 'تهيئة سريعة'
        };
      }

      const newestTickTs = tickHistory[tickHistory.length - 1].ts;
      const lastChangeAgeMs = now - distinctTicks[distinctTicks.length - 1].ts;
      if (now - newestTickTs > 4500 || lastChangeAgeMs > 4500) {
        return {
          direction: null,
          confidence: 0,
          reason: 'قنص OTC: انتظار حركة سعرية جديدة...',
          rsi7: 50,
          ema5: latestPrice,
          ema13: latestPrice,
          momentumBias: 0,
          trendLabel: 'سكون مؤقت'
        };
      }

      const recentDistinct = distinctTicks.slice(-64);
      const vals = recentDistinct.map(d => d.price);
      const tailSlice = vals.slice(-10);
      const tailSpan = Math.max(...tailSlice) - Math.min(...tailSlice);
      if (tailSpan <= 0) {
        return {
          direction: null,
          confidence: 0,
          reason: 'قنص OTC: السعر ثابت — بانتظار كسر الحركة...',
          rsi7: 50,
          ema5: latestPrice,
          ema13: latestPrice,
          momentumBias: 0,
          trendLabel: 'ثبات'
        };
      }

      const n = vals.length;
      const curPrice = vals[n - 1];
      const lastTickDelta = n >= 2 ? (curPrice - vals[n - 2]) : 0;
      const prevTickDelta = n >= 3 ? (vals[n - 2] - vals[n - 3]) : 0;
      const shortDelta3 = curPrice - vals[Math.max(0, n - 4)];

      const moveSlice = vals.slice(-9);
      let upMoves = 0;
      let downMoves = 0;
      for (let i = 1; i < moveSlice.length; i++) {
        const d = moveSlice[i] - moveSlice[i - 1];
        if (d > 0) upMoves++;
        else if (d < 0) downMoves++;
      }
      const momentumBias = upMoves - downMoves;

      // Micro path efficiency (filters 1-pip ping-pong coin-flip noise)
      const r10 = vals.slice(-10);
      let path10 = 0;
      for (let i = 1; i < r10.length; i++) path10 += Math.abs(r10[i] - r10[i - 1]);
      const net10 = r10[r10.length - 1] - r10[0];
      const eff10 = path10 > 0 ? Math.abs(net10) / path10 : 0;

      const bb = calcBollinger(vals, Math.min(20, n), 1.9);
      const std = bb && bb.std ? bb.std : 0;
      const z = std > 0 ? (curPrice - bb.middle) / std : 0;

      const rsi6 = Math.round(calcRSI(vals.slice(-18), Math.min(6, Math.max(3, n - 1))) * 10) / 10;
      const ema6 = calcEMA(vals.slice(-18), Math.min(6, n));
      const ema18 = calcEMA(vals.slice(-36), Math.min(18, n));
      const macroPrev = n >= 8 ? calcEMA(vals.slice(-22, -4), Math.min(6, n - 4)) : ema6;
      const macroSlope = ema6 !== null && macroPrev !== null ? (ema6 - macroPrev) : 0;

      const wantMomentum = strategyStyle === 'BALANCED' || strategyStyle === 'MOMENTUM';
      const wantReversal = strategyStyle === 'BALANCED' || strategyStyle === 'REVERSAL';

      let direction = null;
      let confidence = 0;
      let reason = 'قنص OTC متكيف: انتقاء نقطة دخول غير متشبعة...';
      let trendLabel = 'متعادل';

      // Warm-start for first 5..17 distinct ticks (uses Bollinger Z-score guard so it doesn't buy spikes)
      if (n < 18 || std <= 0) {
        const ef = calcEMA(vals, Math.min(4, n));
        const es = calcEMA(vals, Math.min(10, n));
        if (wantReversal && std > 0 && z >= 1.35 && rsi6 >= 70 && lastTickDelta < 0) {
          direction = 'PUT';
          confidence = 78;
          reason = 'قنص OTC مبكر: ارتداد تشبع علوي (RSI ' + rsi6 + ')';
        } else if (wantReversal && std > 0 && z <= -1.35 && rsi6 <= 30 && lastTickDelta > 0) {
          direction = 'CALL';
          confidence = 78;
          reason = 'قنص OTC مبكر: ارتداد تشبع سفلي (RSI ' + rsi6 + ')';
        } else if (wantMomentum && eff10 >= 0.28 && ef !== null && es !== null) {
          if (ef > es && lastTickDelta > 0 && shortDelta3 > 0 && Math.abs(z) <= 1.15 && rsi6 <= 72) {
            direction = 'CALL';
            confidence = 77;
            reason = 'قنص OTC مبكر: زخم صاعد نظيف (RSI ' + rsi6 + ')';
          } else if (ef < es && lastTickDelta < 0 && shortDelta3 < 0 && Math.abs(z) <= 1.15 && rsi6 >= 28) {
            direction = 'PUT';
            confidence = 77;
            reason = 'قنص OTC مبكر: ضغط هابط نظيف (RSI ' + rsi6 + ')';
          }
        }
        return { direction, sigToken: makeSigToken(direction), confidence, reason, rsi7: rsi6, ema5: ef, ema13: es, momentumBias, trendLabel: 'تهيئة ذكية' };
      }

      // Full Adaptive Variance-Ratio Regime Classification (Lo-MacKinlay VR)
      const vr = calcVarianceRatio(vals, 4);
      const vrLow = sensitivity === 'FAST' ? 0.95 : 0.92;
      const vrHigh = sensitivity === 'FAST' ? 1.05 : 1.08;
      const zRevHook = sensitivity === 'FAST' ? 1.0 : sensitivity === 'STRICT' ? 1.38 : 1.15;
      const zRevForce = sensitivity === 'FAST' ? 1.4 : sensitivity === 'STRICT' ? 1.85 : 1.55;
      const zNeutral = sensitivity === 'FAST' ? 1.45 : sensitivity === 'STRICT' ? 1.85 : 1.62;
      const zTrendCap = forCompensation ? 1.15 : 1.25;

      // REGIME 1: Mean-Reverting / Range-Bouncing OTC (VR < vrLow) -> Fade stretched extensions back to equilibrium
      if (vr < vrLow && wantReversal) {
        trendLabel = 'نطاق ارتداد ⇄';
        if (z >= zRevHook && rsi6 >= 65 && lastTickDelta < 0) {
          direction = 'PUT';
          confidence = Math.min(96, Math.round(78 + Math.min(18, (z - zRevHook) * 14 + (rsi6 - 65) * 0.4)));
          reason = (forCompensation ? 'تعويض ارتدادي: ' : 'قنص ارتداد هبوطي ⇄: ') + 'انحراف +' + z.toFixed(2) + 'σ · RSI ' + rsi6;
        } else if (z <= -zRevHook && rsi6 <= 35 && lastTickDelta > 0) {
          direction = 'CALL';
          confidence = Math.min(96, Math.round(78 + Math.min(18, (-z - zRevHook) * 14 + (35 - rsi6) * 0.4)));
          reason = (forCompensation ? 'تعويض ارتدادي: ' : 'قنص ارتداد صعودي ⇄: ') + 'انحراف ' + z.toFixed(2) + 'σ · RSI ' + rsi6;
        } else if (z >= zRevForce && rsi6 >= 72) {
          direction = 'PUT';
          confidence = Math.min(95, Math.round(80 + Math.min(15, (z - zRevForce) * 15)));
          reason = (forCompensation ? 'تعويض تشبع: ' : 'قنص قمة متطرفة ⇄: ') + 'انحراف +' + z.toFixed(2) + 'σ · RSI ' + rsi6;
        } else if (z <= -zRevForce && rsi6 <= 28) {
          direction = 'CALL';
          confidence = Math.min(95, Math.round(80 + Math.min(15, (-z - zRevForce) * 15)));
          reason = (forCompensation ? 'تعويض تشبع: ' : 'قنص قاع متطرف ⇄: ') + 'انحراف ' + z.toFixed(2) + 'σ · RSI ' + rsi6;
        } else {
          reason = 'نطاق ارتداد (VR ' + vr.toFixed(2) + ') — انتظار امتداد السعر عن الوسط...';
        }
        return { direction, sigToken: makeSigToken(direction), confidence, reason, rsi7: rsi6, ema5: ema6, ema13: ema18, momentumBias, trendLabel };
      }

      // Filter pure 50/50 ping-pong micro-chop before checking trend entries
      if (eff10 < (sensitivity === 'FAST' ? 0.21 : 0.24)) {
        return {
          direction: null,
          confidence: 0,
          reason: 'تجنب تذبذب 50/50 (كفاءة ' + Math.round(eff10 * 100) + '%) — بانتظار انحياز واضح',
          rsi7: rsi6,
          ema5: ema6,
          ema13: ema18,
          momentumBias,
          trendLabel: 'تذبذب ضيق'
        };
      }

      // REGIME 2: Trending / Persistent OTC Wave (VR >= vrHigh) -> Follow trend ONLY before over-extension
      if (vr >= vrHigh && wantMomentum && ema6 !== null && ema18 !== null) {
        const upTrend = ema6 > ema18 && macroSlope > 0;
        const dnTrend = ema6 < ema18 && macroSlope < 0;
        trendLabel = upTrend ? 'اتجاه صاعد ↗' : dnTrend ? 'اتجاه هابط ↘' : 'موجة صعبة';

        if (upTrend && z >= -0.8 && z <= zTrendCap && lastTickDelta > 0 && prevTickDelta >= 0 && rsi6 <= 72) {
          direction = 'CALL';
          confidence = Math.min(95, Math.round(79 + (z <= 0.4 ? 6 : 2) + Math.min(8, Math.max(0, momentumBias) * 2)));
          reason = (forCompensation ? 'تعويض مع الموجة: ' : 'قنص مع الاتجاه ↗: ') + (z <= 0.25 ? 'ارتداد دعم ممتاز' : 'استمرار نظيف') + ' · RSI ' + rsi6;
        } else if (dnTrend && z <= 0.8 && z >= -zTrendCap && lastTickDelta < 0 && prevTickDelta <= 0 && rsi6 >= 28) {
          direction = 'PUT';
          confidence = Math.min(95, Math.round(79 + (z >= -0.4 ? 6 : 2) + Math.min(8, Math.max(0, -momentumBias) * 2)));
          reason = (forCompensation ? 'تعويض مع الموجة: ' : 'قنص مع الاتجاه ↘: ') + (z >= -0.25 ? 'ارتداد مقاومة ممتاز' : 'هبوط نظيف') + ' · RSI ' + rsi6;
        } else {
          reason = Math.abs(z) > zTrendCap
            ? 'حماية من ملاحقة القمة/القاع (انتظار تصحيح خفيف)...'
            : 'موجة ممتدة (VR ' + vr.toFixed(2) + ') — انتظار نبضة التأكيد...';
        }
        return { direction, sigToken: makeSigToken(direction), confidence, reason, rsi7: rsi6, ema5: ema6, ema13: ema18, momentumBias, trendLabel };
      }

      // REGIME 3: Neutral Transition Zone -> Only high-conviction extreme band reversal
      trendLabel = 'انتقالي ⚖️';
      if (wantReversal && z >= zNeutral && rsi6 >= 74 && lastTickDelta < 0 && prevTickDelta < 0) {
        direction = 'PUT';
        confidence = Math.min(94, Math.round(81 + Math.min(12, (z - zNeutral) * 14)));
        reason = 'قنص انعكاس مؤكد من القمة (Z +' + z.toFixed(2) + ' · RSI ' + rsi6 + ')';
      } else if (wantReversal && z <= -zNeutral && rsi6 <= 26 && lastTickDelta > 0 && prevTickDelta > 0) {
        direction = 'CALL';
        confidence = Math.min(94, Math.round(81 + Math.min(12, (-z - zNeutral) * 14)));
        reason = 'قنص انعكاس مؤكد من القاع (Z ' + z.toFixed(2) + ' · RSI ' + rsi6 + ')';
      } else {
        reason = 'نطاق انتقالي (VR ' + vr.toFixed(2) + ') — انتقاء فرصة عالية الاحتمال...';
      }

      return { direction, sigToken: makeSigToken(direction), confidence, reason, rsi7: rsi6, ema5: ema6, ema13: ema18, momentumBias, trendLabel };
    }

    function analyze10sStrategy(forCompensation) {
      if (!isKernelLive()) {
        return {
          direction: null,
          sigToken: 0,
          confidence: 0,
          reason: '🔒 التحقق من مفتاح الصلاحية مطلوب',
          rsi7: 50,
          ema5: latestPrice,
          ema13: latestPrice,
          momentumBias: 0,
          trendLabel: 'مقفل'
        };
      }
      if (isRapidOtcActive()) {
        return analyzeRapidOtc5s10s(forCompensation);
      }

      const nTicks = tickHistory.length;
      const reqTicks = getMinRequiredTicks(timeframeSec, forCompensation);
      const minBars = getMinRequiredBars(timeframeSec);
      const isMediumTf = timeframeSec >= 30;

      if (nTicks < reqTicks || (isMediumTf && microBars.length < minBars)) {
        const waitText = isMediumTf && nTicks >= reqTicks
          ? 'بناء شموع فريم ' + formatTfShort(timeframeSec) + ' (' + microBars.length + '/' + minBars + ')...'
          : 'جمع تيكات الشارت (' + nTicks + '/' + reqTicks + ')...';
        return {
          direction: null,
          confidence: 0,
          reason: (forCompensation ? 'تعويض مدروس: ' : '') + waitText,
          rsi7: 50,
          ema5: latestPrice,
          ema13: latestPrice,
          momentumBias: 0,
          trendLabel: 'تهيئة'
        };
      }

      // Build distinct non-flat price sequence so repeated 220ms polls never flatten out directional momentum
      const distinctPrices = [];
      for (let i = 0; i < tickHistory.length; i++) {
        const p = tickHistory[i].price;
        if (!distinctPrices.length || distinctPrices[distinctPrices.length - 1] !== p) {
          distinctPrices.push(p);
        }
      }

      const barCloses = microBars.map(b => b.close);
      const moveSrc = distinctPrices.length >= 6 ? distinctPrices : tickHistory.slice(-16).map(t => t.price);
      const recentMoves = moveSrc.slice(-14);
      let upMoves = 0;
      let downMoves = 0;
      const netDelta = recentMoves.length >= 2 ? (recentMoves[recentMoves.length - 1] - recentMoves[0]) : 0;
      for (let i = 1; i < recentMoves.length; i++) {
        const d = recentMoves[i] - recentMoves[i - 1];
        if (d > 0) upMoves++;
        else if (d < 0) downMoves++;
      }

      const lastMoveDelta = recentMoves.length >= 2 ? (recentMoves[recentMoves.length - 1] - recentMoves[recentMoves.length - 2]) : 0;
      const last3Delta = recentMoves.length >= 4 ? (recentMoves[recentMoves.length - 1] - recentMoves[recentMoves.length - 4]) : netDelta;
      const momentumBias = upMoves - downMoves;

      const latestBar = microBars.length ? microBars[microBars.length - 1] : null;
      const prevBar = microBars.length >= 2 ? microBars[microBars.length - 2] : latestBar;
      const prev2Bar = microBars.length >= 3 ? microBars[microBars.length - 3] : prevBar;
      const barRange = latestBar ? Math.max(1e-9, latestBar.high - latestBar.low) : 1;
      const lowerWickRatio = latestBar ? (Math.min(latestBar.open, latestBar.close) - latestBar.low) / barRange : 0;
      const upperWickRatio = latestBar ? (latestBar.high - Math.max(latestBar.open, latestBar.close)) / barRange : 0;

      const wantMomentum = strategyStyle === 'BALANCED' || strategyStyle === 'MOMENTUM';
      const wantReversal = strategyStyle === 'BALANCED' || strategyStyle === 'REVERSAL';

      // =========================================================================
      // ENGINE A: Medium / 1-Minute+ Structured Trend-Pullback & Rejection (30s–5m)
      // =========================================================================
      if (isMediumTf) {
        const recentBars = microBars.slice(-14);
        let rangeSum = 0;
        let spanHigh = -Infinity;
        let spanLow = Infinity;
        let tailHigh = -Infinity;
        let tailLow = Infinity;
        for (let i = 0; i < recentBars.length; i++) {
          const b = recentBars[i];
          rangeSum += Math.max(0, b.high - b.low);
          if (i >= recentBars.length - 8) {
            if (b.high > spanHigh) spanHigh = b.high;
            if (b.low < spanLow) spanLow = b.low;
          }
          if (i >= recentBars.length - 4) {
            if (b.high > tailHigh) tailHigh = b.high;
            if (b.low < tailLow) tailLow = b.low;
          }
        }
        const avgRange = recentBars.length ? (rangeSum / recentBars.length) : 0;
        const recentSpan = Number.isFinite(spanHigh) && Number.isFinite(spanLow) ? (spanHigh - spanLow) : 0;
        const tailSpan = Number.isFinite(tailHigh) && Number.isFinite(tailLow) ? (tailHigh - tailLow) : 0;

        const emaFast = calcEMA(barCloses.slice(-24), 8);
        const emaPrevFast = barCloses.length >= 4 ? calcEMA(barCloses.slice(-26, -2), 8) : emaFast;
        const emaSlow = calcEMA(barCloses.slice(-48), Math.min(21, Math.max(10, barCloses.length)));
        const emaSlope = emaFast !== null && emaPrevFast !== null ? (emaFast - emaPrevFast) : 0;
        const rsi9 = Math.round(calcRSI(barCloses, Math.min(9, Math.max(4, barCloses.length - 2))) * 10) / 10;
        const bbWide = calcBollinger(barCloses, Math.min(18, barCloses.length), 2.1);
        const curPrice = barCloses[barCloses.length - 1];

        const trendDir =
          emaFast !== null && emaSlow !== null
            ? (emaFast > emaSlow && emaSlope > 0 ? 'UP' : (emaFast < emaSlow && emaSlope < 0 ? 'DOWN' : 'FLAT'))
            : 'FLAT';
        const trendLabel = trendDir === 'UP' ? 'صاعد ↗' : trendDir === 'DOWN' ? 'هابط ↘' : 'عرضي ↔';

        let direction = null;
        let confidence = 0;
        let reason = forCompensation
          ? 'تعويض مدروس (' + formatTfShort(timeframeSec) + '): بانتظار إشارة اتجاه أو ارتداد مؤكدة...'
          : 'قراءة هيكل شموع ' + formatTfShort(timeframeSec) + ' وانتظار تصحيح أو ارتداد...';

        // 1. Flat / Low-volatility chop filter (prevents entering stagnant recent OTC ranges even after an older spike)
        if (avgRange <= 0 || recentSpan <= avgRange * 1.15 || tailSpan <= avgRange * 0.75 || distinctPrices.length < 8) {
          return {
            direction: null,
            confidence: 0,
            reason: (forCompensation ? 'تعويض مدروس: ' : '') + 'سوق عرضي ضيق — تجنب الدخول العشوائي',
            rsi7: rsi9,
            ema5: emaFast,
            ema13: emaSlow,
            momentumBias,
            trendLabel: 'عرضي ضيق'
          };
        }

        const curBody = latestBar ? Math.abs(latestBar.close - latestBar.open) : 0;
        const isOverExtended = curBody > avgRange * 2.25 || curBody < avgRange * 0.1;

        // 2. Trend Pullback & Resumption (never chase an exhausted spike)
        if (wantMomentum && emaFast !== null && emaSlow !== null && !isOverExtended) {
          const hadPullbackDip = Boolean(
            (prevBar && prevBar.low <= emaFast * 1.0002) ||
            (prevBar && prevBar.close < prevBar.open) ||
            (prev2Bar && prev2Bar.close < prev2Bar.open)
          );
          const hadPullbackBounce = Boolean(
            (prevBar && prevBar.high >= emaFast * 0.9998) ||
            (prevBar && prevBar.close > prevBar.open) ||
            (prev2Bar && prev2Bar.close > prev2Bar.open)
          );

          const callRsiMin = forCompensation ? 45 : 42;
          const callRsiMax = sensitivity === 'FAST' ? 68 : forCompensation ? 64 : 66;
          const putRsiMin = sensitivity === 'FAST' ? 32 : forCompensation ? 36 : 34;
          const putRsiMax = forCompensation ? 55 : 58;

          if (
            trendDir === 'UP' &&
            curPrice > emaSlow &&
            hadPullbackDip &&
            latestBar && latestBar.close > latestBar.open &&
            curPrice > prevBar.close &&
            lastMoveDelta >= 0 &&
            last3Delta > 0 &&
            rsi9 >= callRsiMin &&
            rsi9 <= callRsiMax
          ) {
            direction = 'CALL';
            confidence = Math.min(94, 81 + (prevBar.close < prevBar.open ? 4 : 0) + (curPrice > emaFast ? 3 : 0));
            reason = (forCompensation ? 'تعويض مدروس مؤكد: ' : '') + 'تصحيح مع الاتجاه الصاعد (EMA8/21 · RSI ' + rsi9 + ')';
          } else if (
            trendDir === 'DOWN' &&
            curPrice < emaSlow &&
            hadPullbackBounce &&
            latestBar && latestBar.close < latestBar.open &&
            curPrice < prevBar.close &&
            lastMoveDelta <= 0 &&
            last3Delta < 0 &&
            rsi9 >= putRsiMin &&
            rsi9 <= putRsiMax
          ) {
            direction = 'PUT';
            confidence = Math.min(94, 81 + (prevBar.close > prevBar.open ? 4 : 0) + (curPrice < emaFast ? 3 : 0));
            reason = (forCompensation ? 'تعويض مدروس مؤكد: ' : '') + 'تصحيح مع الاتجاه الهابط (EMA8/21 · RSI ' + rsi9 + ')';
          }
        }

        // 3. Double-Confirmed Extreme Rejection (BB 2.1σ touch + RSI extreme + rejection candle/wick)
        if (!direction && wantReversal && bbWide) {
          const osMax = forCompensation ? 22 : sensitivity === 'FAST' ? 28 : sensitivity === 'STRICT' ? 21 : 25;
          const obMin = forCompensation ? 78 : sensitivity === 'FAST' ? 72 : sensitivity === 'STRICT' ? 79 : 75;
          const touchedLowBB = Boolean((prevBar && prevBar.low <= bbWide.lower) || (latestBar && latestBar.low <= bbWide.lower));
          const touchedHighBB = Boolean((prevBar && prevBar.high >= bbWide.upper) || (latestBar && latestBar.high >= bbWide.upper));

          const bullishReject = Boolean(
            (latestBar && latestBar.close > latestBar.open && last3Delta > 0) ||
            (lowerWickRatio >= 0.42 && lastMoveDelta > 0 && last3Delta >= 0)
          );
          const bearishReject = Boolean(
            (latestBar && latestBar.close < latestBar.open && last3Delta < 0) ||
            (upperWickRatio >= 0.42 && lastMoveDelta < 0 && last3Delta <= 0)
          );

          if (touchedLowBB && rsi9 <= osMax && bullishReject) {
            direction = 'CALL';
            confidence = Math.min(93, 80 + Math.max(0, Math.round((osMax - rsi9) * 0.8)));
            reason = (forCompensation ? 'تعويض مدروس مؤكد: ' : '') + 'ارتداد مؤكد من قاع BB + تشبع (' + rsi9 + ')';
          } else if (touchedHighBB && rsi9 >= obMin && bearishReject) {
            direction = 'PUT';
            confidence = Math.min(93, 80 + Math.max(0, Math.round((rsi9 - obMin) * 0.8)));
            reason = (forCompensation ? 'تعويض مدروس مؤكد: ' : '') + 'ارتداد مؤكد من قمة BB + تشبع (' + rsi9 + ')';
          }
        }

        if (forCompensation && direction && confidence < 82) {
          direction = null;
          confidence = 0;
          reason = 'تعويض مدروس: بانتظار تأكيد أقوى على فريم ' + formatTfShort(timeframeSec) + '...';
        }

        return { direction, sigToken: makeSigToken(direction), confidence, reason, rsi7: rsi9, ema5: emaFast, ema13: emaSlow, momentumBias, trendLabel };
      }

      // =========================================================================
      // ENGINE B: Fast 5s–15s Micro-Scalper (v2.0.0 hardened chop & double-confirm)
      // =========================================================================
      const series = barCloses.length >= 6 ? barCloses : (distinctPrices.length >= 8 ? distinctPrices.slice(-30) : tickHistory.slice(-30).map(t => t.price));
      const ema5 = calcEMA(series.slice(-15), 5);
      const ema13 = calcEMA(series.slice(-26), 13);
      const rsi7 = Math.round(calcRSI(series, Math.min(7, Math.max(3, series.length - 2))) * 10) / 10;
      const bb = calcBollinger(series, Math.min(12, series.length), 2);
      const curPrice = series[series.length - 1];

      const baseMoveGap = sensitivity === 'FAST' ? 1 : sensitivity === 'STRICT' ? 3 : 2;
      const minMoveGap = forCompensation ? Math.max(2, baseMoveGap) : baseMoveGap;

      let direction = null;
      let confidence = 0;
      let reason = forCompensation
        ? 'تعويض مدروس: بانتظار إشارة مؤكدة للدخول...'
        : 'مراقبة الزخم والمؤشرات الحية...';
      const trendLabel = ema5 !== null && ema13 !== null ? (ema5 > ema13 ? 'صاعد ↗' : ema5 < ema13 ? 'هابط ↘' : 'عرضي ↔') : 'محايد';

      // Fast-Frame Chop & Dead-Market Filter (prevents random trades in flat/choppy OTC noise)
      const tailSlice = series.slice(-10);
      const tailMin = tailSlice.length ? Math.min(...tailSlice) : 0;
      const tailMax = tailSlice.length ? Math.max(...tailSlice) : 0;
      const tailSpan = tailMax - tailMin;
      let fastPathSum = 0;
      for (let i = 1; i < recentMoves.length; i++) {
        fastPathSum += Math.abs(recentMoves[i] - recentMoves[i - 1]);
      }
      const fastEfficiency = fastPathSum > 0 ? Math.abs(netDelta) / fastPathSum : 0;
      if (distinctPrices.length < 7 || tailSpan <= 0 || (fastEfficiency < 0.14 && Math.abs(momentumBias) < 2)) {
        return {
          direction: null,
          confidence: 0,
          reason: (forCompensation ? 'تعويض مدروس: ' : '') + 'تذبذب عرضي ضعيف — تجنّب الدخول العشوائي',
          rsi7,
          ema5,
          ema13,
          momentumBias,
          trendLabel: 'عرضي ضيق'
        };
      }

      // 1. Momentum Breakout / Continuation (aligned price above/below EMA5 + 2-step tick confirmation)
      if (wantMomentum && ema5 !== null && ema13 !== null) {
        const requireStrictAlign = forCompensation || sensitivity !== 'FAST';
        const callTickAligned = requireStrictAlign ? (lastMoveDelta > 0 && last3Delta > 0) : (lastMoveDelta > 0 || last3Delta > 0);
        const putTickAligned = requireStrictAlign ? (lastMoveDelta < 0 && last3Delta < 0) : (lastMoveDelta < 0 || last3Delta < 0);
        const callRsiCap = forCompensation ? 70 : sensitivity === 'STRICT' ? 72 : 75;
        const putRsiFloor = forCompensation ? 30 : sensitivity === 'STRICT' ? 28 : 25;

        if (ema5 > ema13 && curPrice > ema5 && netDelta > 0 && callTickAligned && momentumBias >= minMoveGap && rsi7 <= callRsiCap) {
          direction = 'CALL';
          confidence = Math.min(96, 78 + momentumBias * 3);
          reason = (forCompensation ? 'إشارة تعويض مؤكدة: ' : '') + 'اندفاع صعودي مؤكد (EMA5>EMA13 + زخم +' + momentumBias + ')';
        } else if (ema5 < ema13 && curPrice < ema5 && netDelta < 0 && putTickAligned && momentumBias <= -minMoveGap && rsi7 >= putRsiFloor) {
          direction = 'PUT';
          confidence = Math.min(96, 78 + Math.abs(momentumBias) * 3);
          reason = (forCompensation ? 'إشارة تعويض مؤكدة: ' : '') + 'اندفاع هبوطي مؤكد (EMA5<EMA13 + زخم ' + momentumBias + ')';
        }
      }

      // 2. Micro-Reversal / Exhaustion Snapback (requires double confirmation BB + RSI or extreme rejection)
      if (!direction && wantReversal) {
        const rawOversoldMax = sensitivity === 'FAST' ? 30 : sensitivity === 'STRICT' ? 21 : 25;
        const rawOverboughtMin = sensitivity === 'FAST' ? 70 : sensitivity === 'STRICT' ? 79 : 75;
        const oversoldMax = forCompensation ? Math.min(rawOversoldMax, 23) : rawOversoldMax;
        const overboughtMin = forCompensation ? Math.max(rawOverboughtMin, 77) : rawOverboughtMin;
        const touchedLowerBB = Boolean(bb && curPrice <= bb.lower);
        const touchedUpperBB = Boolean(bb && curPrice >= bb.upper);

        const callBodyOrWick = Boolean((latestBar && latestBar.close >= latestBar.open) || lowerWickRatio >= 0.36);
        const putBodyOrWick = Boolean((latestBar && latestBar.close <= latestBar.open) || upperWickRatio >= 0.36);
        const callRejectOk = lastMoveDelta > 0 && last3Delta >= 0 && callBodyOrWick;
        const putRejectOk = lastMoveDelta < 0 && last3Delta <= 0 && putBodyOrWick;

        const callConfluenceOk = sensitivity === 'FAST'
          ? (rsi7 <= oversoldMax || touchedLowerBB)
          : ((rsi7 <= oversoldMax && touchedLowerBB) || (rsi7 <= oversoldMax - 4 && lowerWickRatio >= 0.38));
        const putConfluenceOk = sensitivity === 'FAST'
          ? (rsi7 >= overboughtMin || touchedUpperBB)
          : ((rsi7 >= overboughtMin && touchedUpperBB) || (rsi7 >= overboughtMin + 4 && upperWickRatio >= 0.38));

        if (callConfluenceOk && callRejectOk) {
          direction = 'CALL';
          confidence = Math.min(95, 80 + (touchedLowerBB ? 5 : 0) + Math.max(0, Math.round((oversoldMax - rsi7) * 0.7)));
          reason = (forCompensation ? 'إشارة تعويض مؤكدة: ' : '') + 'ارتداد شرائي مزدوج (RSI ' + rsi7 + (touchedLowerBB ? ' + BB سفلي' : '') + ')';
        } else if (putConfluenceOk && putRejectOk) {
          direction = 'PUT';
          confidence = Math.min(95, 80 + (touchedUpperBB ? 5 : 0) + Math.max(0, Math.round((rsi7 - overboughtMin) * 0.7)));
          reason = (forCompensation ? 'إشارة تعويض مؤكدة: ' : '') + 'ارتداد بيعي مزدوج (RSI ' + rsi7 + (touchedUpperBB ? ' + BB علوي' : '') + ')';
        }
      }

      // 3. Deliberate Compensation Gate: never force a blind trade without a genuine confirmed signal (>= 82%)
      if (forCompensation && direction && confidence < 82) {
        direction = null;
        confidence = 0;
        reason = 'تعويض مدروس: بانتظار تأكيد أقوى للإشارة...';
      }

      return { direction, sigToken: makeSigToken(direction), confidence, reason, rsi7, ema5, ema13, momentumBias, trendLabel };
    }

    function execute10sTrade(dir, isCompTrade, sigToken) {
      if (!isKernelLive()) {
        revokeLicenseLocally(licenseState.reason || '⛔ يتطلب مفتاح تفعيل ساري المفعول', licenseState.globalDisabled);
        return false;
      }
      const decodedTokenDir =
        ((Number(sigToken) ^ _kCore.execMask) >>> 0) === 0x4A1
          ? 'CALL'
          : ((Number(sigToken) ^ _kCore.execMask) >>> 0) === 0x9B2
          ? 'PUT'
          : null;
      if (!decodedTokenDir || decodedTokenDir !== dir) {
        return false;
      }
      if (!autoArmChecked || !autoArmUserConfirmed || !isRunning) return false;
      if (isCompTrade && !compEnabled) return false;
      if (!dir || activeTrade) return false;
      const stakeToUse = Math.max(
        1,
        Math.round(baseStakeUsd * Math.pow(compMultiplier, compStep) * 100) / 100
      );

      ensure10sExpiryOnQuotex();
      applyStakeToQuotex(stakeToUse);

      const entryPrice = latestPrice;
      const balanceBefore = readAccountBalance();
      const clicked = simulateRealClick(findTradeButton(decodedTokenDir));
      if (!clicked) {
        feedbackMsg = '⚠️ تعذر العثور على زر ' + decodedTokenDir + ' — ثبته من 🛠️ أدوات';
        return false;
      }

      tradeSeq += 1;
      const nowMs = Date.now();
      const durSec = timeframeSec;
      activeTrade = {
        id: 'tf-' + tradeSeq,
        pair: openPairName || 'CHART',
        direction: dir,
        stake: stakeToUse,
        isComp: Boolean(isCompTrade),
        compStep,
        entryPrice,
        balanceBefore,
        durationSec: durSec,
        startedAtMs: nowMs,
        endsAtMs: nowMs + durSec * 1000
      };
      playBeep('open');
      return true;
    }

    function settleActiveTrade() {
      if (!activeTrade) return;
      const trade = activeTrade;
      const exitPrice = latestPrice;
      const balanceAfter = readAccountBalance();
      const nowSettleMs = Date.now();
      const elapsedAfterExpiryMs = nowSettleMs - trade.endsAtMs;
      const rapidNow = isRapidOtcActive();

      let priceStatus = 'DRAW';
      if (trade.entryPrice !== null && exitPrice !== null) {
        if (trade.direction === 'CALL') {
          priceStatus = exitPrice > trade.entryPrice ? 'WIN' : exitPrice < trade.entryPrice ? 'LOSS' : 'DRAW';
        } else {
          priceStatus = exitPrice < trade.entryPrice ? 'WIN' : exitPrice > trade.entryPrice ? 'LOSS' : 'DRAW';
        }
      }

      let status = 'DRAW';
      let balanceReady = false;
      if (trade.balanceBefore !== null && balanceAfter !== null) {
        if (balanceAfter > trade.balanceBefore + 0.01) {
          status = 'WIN';
          balanceReady = true;
        } else if (balanceAfter < trade.balanceBefore - Math.max(0.1, trade.stake * 0.25)) {
          // If price indicates a WIN/DRAW and Quotex hasn't updated balance yet within 1050ms after expiry, wait briefly to avoid false LOSS
          if ((priceStatus === 'WIN' || priceStatus === 'DRAW') && elapsedAfterExpiryMs < 1050) {
            return;
          }
          status = 'LOSS';
          balanceReady = true;
        }
      }
      if (!balanceReady) {
        status = priceStatus;
      }

      activeTrade = null;

      if (status === 'WIN') {
        winsCount += 1;
        writeStore('winsCount', winsCount);
        sessionWins += 1;
        sessionConsecLosses = 0;
        sessionNetUnits = sessionWins - sessionLosses;
        if (sessionNetUnits > sessionPeakNet) sessionPeakNet = sessionNetUnits;
        compStep = 0;
        applyStakeToQuotex(baseStakeUsd);
        lastTradeResult = {
          status: 'WIN',
          pair: trade.pair,
          direction: trade.direction,
          stake: trade.stake,
          pnlText: '+$' + (Math.round(trade.stake * 0.85 * 100) / 100),
          atMs: Date.now()
        };
        playBeep('win');
        triggerWinBurstEffect(lastTradeResult.pnlText);
        cooldownUntilMs = Date.now() + (rapidNow ? 220 : (timeframeSec >= 30 ? Math.max(DEFAULT_CFG.instantCooldownMs, 3000) : DEFAULT_CFG.instantCooldownMs));
      } else if (status === 'LOSS') {
        lossesCount += 1;
        writeStore('lossesCount', lossesCount);
        sessionLosses += 1;
        sessionConsecLosses += 1;
        sessionNetUnits = sessionWins - sessionLosses;
        lastTradeResult = {
          status: 'LOSS',
          pair: trade.pair,
          direction: trade.direction,
          stake: trade.stake,
          pnlText: '-$' + trade.stake,
          atMs: Date.now()
        };
        playBeep('loss');

        if (compEnabled && compStep < maxCompSteps) {
          compStep += 1;
          compRetryCount = 0;
          const compWaitStart = Date.now() + (rapidNow ? 320 : (timeframeSec >= 30 ? 8000 : 6000));
          pendingCompAtMs = compWaitStart;
          cooldownUntilMs = compWaitStart;
        } else {
          compStep = 0;
          compRetryCount = 0;
          pendingCompAtMs = 0;
          applyStakeToQuotex(baseStakeUsd);
          cooldownUntilMs = Date.now() + (rapidNow ? 320 : (timeframeSec >= 30 ? 12000 : 10000));
        }
      } else {
        drawsCount += 1;
        writeStore('drawsCount', drawsCount);
        lastTradeResult = {
          status: 'DRAW',
          pair: trade.pair,
          direction: trade.direction,
          stake: trade.stake,
          pnlText: '$0',
          atMs: Date.now()
        };
        cooldownUntilMs = Date.now() + (rapidNow ? 180 : 1000);
      }

      evaluateProfitLockAfterTrade();
    }

    function resetArmedSessionCounters() {
      sessionWins = 0;
      sessionLosses = 0;
      sessionNetUnits = 0;
      sessionPeakNet = 0;
      sessionConsecLosses = 0;
      sessionLockNotice = null;
    }

    function evaluateProfitLockAfterTrade() {
      // Safety / Profit Lock applies across all timeframes (including 5s & 10s) unless explicitly cancelled (OFF)
      if (!autoArmChecked || profitLockMode === 'OFF') return;
      const preset = PROFIT_LOCK_PRESETS[profitLockMode];
      if (!preset) return;

      let trigger = null;
      if (preset.targetNet > 0 && sessionNetUnits >= preset.targetNet) {
        trigger = {
          kind: 'TARGET',
          title: '🔒 تم قفل الأرباح تلقائياً (+' + sessionNetUnits + ' صافي)',
          detail: 'تحقق هدف الجلسة (' + sessionWins + ' ربح · ' + sessionLosses + ' خسارة) — التداول الآلي متوقف لحفظ الربح'
        };
      } else if (
        preset.trailMinPeak > 0 &&
        sessionPeakNet >= preset.trailMinPeak &&
        (sessionPeakNet - sessionNetUnits) >= preset.trailDrop
      ) {
        trigger = {
          kind: 'TRAILING',
          title: '🛡️ تأمين القمة: قفل عند ' + (sessionNetUnits >= 0 ? '+' + sessionNetUnits : sessionNetUnits),
          detail: 'تراجع صفقتين من قمة +' + sessionPeakNet + ' — تم إغلاق التداول الآلي لحماية الأرباح'
        };
      } else if (
        (preset.maxConsecLosses > 0 && sessionConsecLosses >= preset.maxConsecLosses) ||
        (preset.minNetStop < 0 && sessionNetUnits <= preset.minNetStop)
      ) {
        trigger = {
          kind: 'STOPLOSS',
          title: '🛑 قفل أمان لحماية الرصيد',
          detail: sessionConsecLosses >= preset.maxConsecLosses
            ? ('تسجيل ' + sessionConsecLosses + ' خسائر متتالية — إيقاف مؤقت لتفادي تقلب السوق')
            : ('وصل صافي الجلسة إلى ' + sessionNetUnits + ' — تم إيقاف التداول الآلي')
        };
      }

      if (trigger) {
        autoArmChecked = false;
        autoArmUserConfirmed = false;
        compStep = 0;
        compRetryCount = 0;
        pendingCompAtMs = 0;
        applyStakeToQuotex(baseStakeUsd);
        sessionLockNotice = {
          kind: trigger.kind,
          title: trigger.title,
          detail: trigger.detail,
          netUnits: sessionNetUnits,
          peakNet: sessionPeakNet,
          wins: sessionWins,
          losses: sessionLosses,
          atMs: Date.now()
        };
        playBeep(trigger.kind === 'STOPLOSS' ? 'loss' : 'win');
      }
    }

    function ensureWinBurstStyles() {
      if (document.getElementById('zad-10s-win-burst-style')) return;
      const st = document.createElement('style');
      st.id = 'zad-10s-win-burst-style';
      st.textContent = [
        '@keyframes zad10sWinBurstBadge {',
        '  0% { opacity: 0; transform: translate(-50%, -50%) scale(0.22); }',
        '  18% { opacity: 1; transform: translate(-50%, -50%) scale(1.22); }',
        '  32% { opacity: 1; transform: translate(-50%, -50%) scale(0.95); }',
        '  46% { opacity: 1; transform: translate(-50%, -50%) scale(1.04); }',
        '  78% { opacity: 1; transform: translate(-50%, -56%) scale(1); }',
        '  100% { opacity: 0; transform: translate(-50%, -95%) scale(0.72); }',
        '}',
        '@keyframes zad10sWinBurstRing {',
        '  0% { opacity: 0.95; transform: translate(-50%, -50%) scale(0.35); }',
        '  100% { opacity: 0; transform: translate(-50%, -50%) scale(2.8); }',
        '}',
        '@keyframes zad10sWinParticle {',
        '  0% { opacity: 1; transform: translate(-50%, -50%) scale(0.4) rotate(0deg); }',
        '  30% { opacity: 1; transform: translate(calc(-50% + var(--tx) * 0.72), calc(-50% + var(--ty) * 0.72)) scale(1.28) rotate(calc(var(--rot) * 0.65)); }',
        '  100% { opacity: 0; transform: translate(calc(-50% + var(--tx)), calc(-50% + var(--ty))) scale(0.78) rotate(var(--rot)); }',
        '}'
      ].join('\\n');
      (document.head || document.documentElement || document.body).appendChild(st);
    }

    function triggerWinBurstEffect(pnlText) {
      try {
        if (!document.body) return;
        ensureWinBurstStyles();
        const prevOverlay = document.getElementById('zad-10s-win-burst-overlay');
        if (prevOverlay) prevOverlay.remove();

        const overlay = document.createElement('div');
        overlay.id = 'zad-10s-win-burst-overlay';
        overlay.style.cssText = 'position:fixed;inset:0;z-index:2147483647;pointer-events:none;overflow:hidden;';

        const ring = document.createElement('div');
        ring.style.cssText = 'position:fixed;top:36%;left:50%;width:120px;height:120px;border-radius:999px;border:3px solid rgba(52,211,153,0.9);box-shadow:0 0 28px rgba(251,191,36,0.75);animation:zad10sWinBurstRing 0.95s ease-out forwards;';
        overlay.appendChild(ring);

        const emojis = ['🎉', '🏆', '💰', '✨', '🔥', '💵', '🥳', '⚡', '🌟', '💎', '🚀', '🎯', '🎊', '💚'];
        for (let i = 0; i < emojis.length; i++) {
          const angle = (Math.PI * 2 * i) / emojis.length + ((i % 2) * 0.14);
          const dist = 85 + (i % 3) * 42;
          const tx = Math.round(Math.cos(angle) * dist);
          const ty = Math.round(Math.sin(angle) * dist - 14);
          const rot = ((i % 2 === 0 ? 1 : -1) * (20 + (i % 4) * 18)) + 'deg';
          const p = document.createElement('div');
          p.textContent = emojis[i];
          p.style.cssText =
            'position:fixed;top:36%;left:50%;font-size:' + (20 + (i % 3) * 5) + 'px;' +
            'line-height:1;filter:drop-shadow(0 4px 10px rgba(0,0,0,0.65));' +
            '--tx:' + tx + 'px;--ty:' + ty + 'px;--rot:' + rot + ';' +
            'animation:zad10sWinParticle 1.45s cubic-bezier(0.16, 1, 0.3, 1) forwards;';
          overlay.appendChild(p);
        }

        const badge = document.createElement('div');
        badge.style.cssText = [
          'position:fixed;top:36%;left:50%;',
          'padding:10px 22px;border-radius:16px;',
          'background:linear-gradient(135deg,#064e3b 0%,#065f46 55%,#047857 100%);',
          'border:2.5px solid #fbbf24;',
          'box-shadow:0 16px 40px rgba(0,0,0,0.65),0 0 30px rgba(16,185,129,0.72),0 0 18px rgba(251,191,36,0.55);',
          'display:flex;flex-direction:column;align-items:center;gap:2px;text-align:center;',
          'font-family:system-ui,-apple-system,Segoe UI,Tahoma,sans-serif;',
          'animation:zad10sWinBurstBadge 2.15s cubic-bezier(0.22, 1, 0.36, 1) forwards;'
        ].join('');
        badge.innerHTML =
          '<div style="display:flex;align-items:center;gap:7px;font-size:24px;font-weight:900;letter-spacing:1.2px;color:#ffffff;text-shadow:0 2px 10px rgba(0,0,0,0.6);" dir="ltr">' +
            '<span>🏆</span><span style="color:#fde68a;">WIN</span><span>🎉</span>' +
          '</div>' +
          (pnlText
            ? '<div style="font-size:13px;font-weight:900;font-family:monospace;color:#6ee7b7;" dir="ltr">' + esc(pnlText) + '</div>'
            : '');
        overlay.appendChild(badge);

        document.body.appendChild(overlay);
        setTimeout(() => {
          try {
            if (overlay.parentNode) overlay.remove();
          } catch (_) {}
        }, 2250);
      } catch (_) {}
    }

    // Build Floating HUD Container (responsive width + touch-draggable + compact minimized bar)
    let savedDrag = readStore('dragPos', { x: 0, y: 0 });
    let dragPos = {
      x: Number(savedDrag && savedDrag.x) || 0,
      y: Number(savedDrag && savedDrag.y) || 0
    };
    if (document.head && !document.getElementById('zad-10s-pulse-style')) {
      const pulseStyle = document.createElement('style');
      pulseStyle.id = 'zad-10s-pulse-style';
      pulseStyle.textContent = '@keyframes zad10sOnlinePulse{0%,100%{opacity:1;transform:scale(1);}50%{opacity:0.45;transform:scale(0.84);}}';
      document.head.appendChild(pulseStyle);
    }
    const root = document.createElement('div');
    root.id = 'zad-10s-floating-hud';
    root.dir = 'rtl';
    root.style.cssText = 'position:fixed;top:62px;left:10px;z-index:2147483647;display:block;visibility:visible;opacity:1;pointer-events:auto;width:248px;max-width:calc(100vw - 16px);background:rgba(10,14,22,0.97);color:#f8fafc;border:1.5px solid rgba(245,158,11,0.88);border-radius:11px;box-shadow:0 12px 28px rgba(0,0,0,0.85);font-family:system-ui,-apple-system,Segoe UI,Tahoma,sans-serif;font-size:10px;user-select:none;overflow:hidden;will-change:transform;touch-action:manipulation;';
    document.body.appendChild(root);
    let lastHudTouchAtMs = 0;
    let hudSelectActiveUntilMs = 0;
    let suppressNextSiteClickUntilMs = 0;
    const markHudPointerDown = () => {
      lastHudTouchAtMs = Date.now();
      isPointerDownOnHud = true;
      if (pointerDownClearTimer) {
        clearTimeout(pointerDownClearTimer);
      }
      pointerDownClearTimer = setTimeout(() => {
        isPointerDownOnHud = false;
        pointerDownClearTimer = 0;
      }, 2200);
    };
    const clearHudPointerDown = () => {
      if (pointerDownClearTimer) {
        clearTimeout(pointerDownClearTimer);
        pointerDownClearTimer = 0;
      }
      if (isPointerDownOnHud) {
        isPointerDownOnHud = false;
        lastHudTouchAtMs = Date.now();
      }
    };
    root.addEventListener('touchstart', markHudPointerDown, { capture: true, passive: true });
    root.addEventListener('mousedown', markHudPointerDown, true);
    window.addEventListener('touchend', clearHudPointerDown, { capture: true, passive: true });
    window.addEventListener('touchcancel', clearHudPointerDown, { capture: true, passive: true });
    window.addEventListener('mouseup', clearHudPointerDown, true);
    root.addEventListener('dragstart', (ev) => { ev.preventDefault(); }, true);
    root.addEventListener('click', (ev) => {
      const target = ev.target;
      const siteLink = target && target.closest ? target.closest('#zad-10s-site-hdr-link') : null;
      if (siteLink && Date.now() < suppressNextSiteClickUntilMs) {
        ev.preventDefault();
        ev.stopPropagation();
      }
    }, true);

    function computeDragBounds() {
      const winW = window.innerWidth || (document.documentElement && document.documentElement.clientWidth) || 380;
      const winH = window.innerHeight || (document.documentElement && document.documentElement.clientHeight) || 800;
      const curW = Math.min(262, root.offsetWidth || 248);
      const curH = Math.max(48, Math.min(winH - 24, root.offsetHeight || 140));
      return {
        minX: -6,
        maxX: Math.max(0, winW - curW - 12),
        minY: -56,
        maxY: Math.max(0, winH - curH - 66)
      };
    }

    function applyDragTransform(cachedBounds) {
      const b = cachedBounds || computeDragBounds();
      const rawX = Number(dragPos && dragPos.x);
      const rawY = Number(dragPos && dragPos.y);
      dragPos.x = Number.isFinite(rawX) ? Math.min(b.maxX, Math.max(b.minX, rawX)) : 0;
      dragPos.y = Number.isFinite(rawY) ? Math.min(b.maxY, Math.max(b.minY, rawY)) : 0;
      root.style.transform = \`translate3d(\${dragPos.x}px, \${dragPos.y}px, 0)\`;
    }
    applyDragTransform();
    window.addEventListener('resize', () => { applyDragTransform(); positionDetachedPanel(); });
    window.addEventListener('blur', () => { isDragging = false; clearHudPointerDown(); });

    const detachedPanel = document.createElement('div');
    detachedPanel.id = 'zad-10s-detached-panel';
    detachedPanel.dir = 'rtl';
    detachedPanel.style.cssText = 'display:none;position:fixed;z-index:2147483646;width:256px;max-width:calc(100vw - 16px);background:rgba(10,14,22,0.97);color:#f8fafc;border:1.5px solid rgba(56,189,248,0.75);border-radius:11px;box-shadow:0 12px 28px rgba(0,0,0,0.88);font-family:system-ui,-apple-system,Segoe UI,Tahoma,sans-serif;font-size:10px;user-select:none;overflow:hidden;will-change:left,top;touch-action:manipulation;';
    document.body.appendChild(detachedPanel);

    function positionDetachedPanel() {
      if (detachedPanel.style.display === 'none') return;
      const rect = root.getBoundingClientRect();
      const winW = window.innerWidth || 1200;
      const winH = window.innerHeight || 800;
      const panelW = Math.min(256, winW - 16);
      const panelH = detachedPanel.offsetHeight || 190;
      let leftPos = rect.right + 10;
      let topPos = Math.max(8, Math.min(winH - panelH - 12, rect.top));
      if (leftPos + panelW > winW - 8) {
        if (rect.left - panelW - 10 >= 8) {
          leftPos = rect.left - panelW - 10;
        } else {
          leftPos = Math.max(8, Math.min(winW - panelW - 8, rect.left));
          topPos = rect.bottom + 8 + panelH <= winH - 8 ? rect.bottom + 8 : Math.max(8, rect.top - panelH - 8);
        }
      }
      detachedPanel.style.left = leftPos + 'px';
      detachedPanel.style.top = topPos + 'px';
    }

    function attachDrag(el) {
      if (!el) return;
      const isControlEl = (target) =>
        Boolean(target && target.closest && target.closest('button, input, select, textarea, label'));
      let activeDragMode = null;

      const startDrag = (clientX, clientY, mode) => {
        if (activeDragMode) return;
        activeDragMode = mode;
        const sx = clientX;
        const sy = clientY;
        const ix = dragPos.x;
        const iy = dragPos.y;
        const bounds = computeDragBounds();
        const detVisible = detachedPanel && detachedPanel.style.display !== 'none';
        const detStartLeft = detVisible ? parseFloat(detachedPanel.style.left || '0') || 0 : 0;
        const detStartTop = detVisible ? parseFloat(detachedPanel.style.top || '0') || 0 : 0;
        let moved = false;
        let pendingFrame = 0;
        let latestX = ix;
        let latestY = iy;
        isDragging = true;
        try { if (el.style) el.style.cursor = 'grabbing'; } catch (_) {}

        const flushFrame = () => {
          pendingFrame = 0;
          dragPos.x = Math.min(bounds.maxX, Math.max(bounds.minX, latestX));
          dragPos.y = Math.min(bounds.maxY, Math.max(bounds.minY, latestY));
          root.style.transform = \`translate3d(\${dragPos.x}px, \${dragPos.y}px, 0)\`;
          if (detVisible) {
            detachedPanel.style.left = (detStartLeft + (dragPos.x - ix)) + 'px';
            detachedPanel.style.top = (detStartTop + (dragPos.y - iy)) + 'px';
          }
        };

        const applyMove = (cx, cy) => {
          const dx = cx - sx;
          const dy = cy - sy;
          if (!moved && (Math.abs(dx) > 3 || Math.abs(dy) > 3)) {
            moved = true;
          }
          if (!moved) return;
          suppressNextSiteClickUntilMs = Date.now() + 500;
          latestX = ix + dx;
          latestY = iy + dy;
          if (typeof requestAnimationFrame === 'function') {
            if (!pendingFrame) {
              pendingFrame = requestAnimationFrame(flushFrame);
            }
          } else {
            flushFrame();
          }
        };

        const onMouseMove = (ev) => {
          applyMove(ev.clientX, ev.clientY);
        };
        const onTouchMove = (ev) => {
          if (!ev.touches || !ev.touches[0]) return;
          if (ev.cancelable) ev.preventDefault();
          applyMove(ev.touches[0].clientX, ev.touches[0].clientY);
        };
        const endDrag = () => {
          if (pendingFrame && typeof cancelAnimationFrame === 'function') {
            cancelAnimationFrame(pendingFrame);
            pendingFrame = 0;
          }
          if (moved) {
            flushFrame();
            suppressNextSiteClickUntilMs = Date.now() + 450;
            writeStore('dragPos', dragPos);
            if (detVisible) positionDetachedPanel();
          }
          isDragging = false;
          activeDragMode = null;
          clearHudPointerDown();
          try { if (el.style) el.style.cursor = 'grab'; } catch (_) {}
          window.removeEventListener('mousemove', onMouseMove, true);
          window.removeEventListener('mouseup', endDrag, true);
          window.removeEventListener('touchmove', onTouchMove, true);
          window.removeEventListener('touchend', endDrag, true);
          window.removeEventListener('touchcancel', endDrag, true);
        };
        window.addEventListener('mousemove', onMouseMove, true);
        window.addEventListener('mouseup', endDrag, true);
        window.addEventListener('touchmove', onTouchMove, { passive: false, capture: true });
        window.addEventListener('touchend', endDrag, true);
        window.addEventListener('touchcancel', endDrag, true);
      };

      el.ondragstart = (e) => {
        if (e && e.preventDefault) e.preventDefault();
        return false;
      };
      el.onmousedown = (e) => {
        if (e.button !== 0 && e.button !== undefined) return;
        if (isControlEl(e.target)) return;
        if (e.cancelable) e.preventDefault();
        startDrag(e.clientX, e.clientY, 'mouse');
      };
      el.ontouchstart = (e) => {
        if (isControlEl(e.target)) return;
        if (!e.touches || !e.touches[0]) return;
        startDrag(e.touches[0].clientX, e.touches[0].clientY, 'touch');
      };
    }

    // Pin interceptor for manual element binding
    document.addEventListener('click', (e) => {
      if (!pinTargetMode) return;
      const target = e.target;
      if (!target || isOwnOrSiblingHudEl(target)) return;
      e.preventDefault();
      e.stopPropagation();

      if (pinTargetMode === 'CALL' || pinTargetMode === 'PUT') {
        const btn = (target.closest && target.closest('button, [role="button"]')) || target;
        const sel = buildUniqueSelector(btn);
        if (pinTargetMode === 'CALL') {
          pinnedCallSel = sel;
          writeStore('pinnedCallSel', sel);
          feedbackMsg = '✅ تم تثبيت زر الشراء (CALL)';
        } else {
          pinnedPutSel = sel;
          writeStore('pinnedPutSel', sel);
          feedbackMsg = '✅ تم تثبيت زر البيع (PUT)';
        }
      } else if (pinTargetMode === 'PRICE') {
        const sel = buildUniqueSelector(target);
        pinnedPriceSel = sel;
        writeStore('pinnedPriceSel', sel);
        feedbackMsg = '✅ تم تثبيت مؤشر السعر الحي';
      } else if (pinTargetMode === 'AMOUNT') {
        const inp = (target.closest && target.closest('input')) || target;
        const sel = buildUniqueSelector(inp);
        pinnedAmountSel = sel;
        writeStore('pinnedAmountSel', sel);
        feedbackMsg = '✅ تم تثبيت حقل المبلغ';
      }
      pinTargetMode = '';
      renderHud();
      setTimeout(() => { feedbackMsg = ''; renderHud(); }, 3500);
    }, true);

    function esc(s) {
      return String(s || '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    }

    function buildSparklineSvg() {
      const pts = tickHistory.slice(-36).map(t => t.price);
      if (pts.length < 3) {
        return '<div style="height:28px;display:flex;align-items:center;justify-content:center;color:#64748b;font-size:9px;">جاري رسم نبض السعر الحي...</div>';
      }
      const min = Math.min(...pts);
      const max = Math.max(...pts);
      const span = Math.max(1e-9, max - min);
      const w = 236;
      const h = 28;
      const coords = pts.map((v, idx) => {
        const x = Math.round((idx / (pts.length - 1)) * (w - 4)) + 2;
        const y = Math.round(h - 3 - ((v - min) / span) * (h - 6));
        return x + ',' + y;
      }).join(' ');
      const rising = pts[pts.length - 1] >= pts[0];
      const stroke = rising ? '#10b981' : '#ef4444';
      return \`<svg width="100%" height="28" viewBox="0 0 \${w} \${h}" style="display:block;"><polyline fill="none" stroke="\${stroke}" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" points="\${coords}" /></svg>\`;
    }

    function getOnlineDisplayNum() {
      const realOnline = Math.max(0, Number(licenseState.onlineUsersCount) || 0);
      return 10 + Math.max(0, realOnline - 1);
    }

    function getAccountSummaryMeta() {
      const memberName = String(licenseState.memberLabel || '').trim() || 'عضو معتمد';
      const expStr = String(licenseState.expiryDate || '').trim();
      const rawDays = Math.max(0, Math.round(Number(licenseState.daysLeft) || 0));
      const isLifetime = rawDays >= 3650 || (expStr >= '2099-01-01');
      const daysLabel = isLifetime
        ? 'دائم ✓'
        : rawDays === 0
        ? 'ينتهي اليوم'
        : ('متبقي ' + rawDays + ' يوم');
      const daysShort = isLifetime ? 'دائم ✓' : (rawDays + ' يوم');
      const daysColor = isLifetime || rawDays > 5 ? '#34d399' : rawDays > 1 ? '#fbbf24' : '#f87171';
      const daysBg = isLifetime || rawDays > 5
        ? 'rgba(16,185,129,0.16)'
        : rawDays > 1
        ? 'rgba(245,158,11,0.16)'
        : 'rgba(239,68,68,0.18)';
      const daysBorder = isLifetime || rawDays > 5
        ? 'rgba(52,211,153,0.48)'
        : rawDays > 1
        ? 'rgba(251,191,36,0.52)'
        : 'rgba(248,113,113,0.55)';
      const expiryTooltip = expStr ? ('تاريخ الانتهاء: ' + expStr) : 'اشتراك مفعل';
      return { memberName, daysLabel, daysShort, daysColor, daysBg, daysBorder, expiryTooltip };
    }

    function buildOnlineBadgeHtml(small) {
      const n = getOnlineDisplayNum();
      const label = small ? ('👥 ' + n) : ('👥 ' + n + ' متصل');
      return \`<span id="zad-10s-online-num" title="عدد المتصلين الآن بالروبوت: \${n}" style="display:inline-flex;align-items:center;justify-content:center;gap:2px;flex-shrink:0;white-space:nowrap;padding:\${small ? '0.5px 4.5px' : '1px 6px'};border-radius:4px;background:rgba(16,185,129,0.22);border:1px solid rgba(52,211,153,0.6);color:#6ee7b7;font-family:monospace;font-size:\${small ? '8px' : '8.8px'};font-weight:900;font-variant-numeric:tabular-nums;line-height:1.35;">\${label}</span>\`;
    }

    function renderHud() {
      try {
        const activeEl = document.activeElement;
        const activeType = activeEl && activeEl.type ? String(activeEl.type).toLowerCase() : '';
        const isInputTyping = Boolean(
          activeEl &&
          (activeEl.tagName === 'SELECT' ||
            (activeEl.tagName === 'INPUT' && activeType !== 'checkbox' && activeType !== 'radio')) &&
          ((root && root.contains && root.contains(activeEl)) || (detachedPanel && detachedPanel.contains && detachedPanel.contains(activeEl)))
        );
        if (
          isDragging ||
          isPointerDownOnHud ||
          isInputTyping ||
          (root.innerHTML && Date.now() < hudSelectActiveUntilMs) ||
          (root.innerHTML && Date.now() - lastHudTouchAtMs < 240)
        ) {
          return;
        }
        const targetMainWidth = minimized ? '236px' : '248px';
        if (root.style.width !== targetMainWidth) root.style.width = targetMainWidth;
        const totalDecisive = winsCount + lossesCount;
        const winRate = totalDecisive > 0 ? Math.round((winsCount / totalDecisive) * 100) : 100;
        const nextStake = Math.round(baseStakeUsd * Math.pow(compMultiplier, compStep) * 100) / 100;
        const ladderParts = [];
        for (let si = 0; si <= maxCompSteps; si++) {
          ladderParts.push('$' + (Math.round(baseStakeUsd * Math.pow(compMultiplier, si) * 100) / 100));
        }
        const ladderText = ladderParts.join('→');
        const expiryOk = is10sExpiryActive();
        const callFound = Boolean(findTradeButton('CALL'));
        const putFound = Boolean(findTradeButton('PUT'));
        const stakeChoices = Array.from(new Set([1, 2, 3, 4, 5, 10, 20, 50, 100, baseStakeUsd])).sort((a, b) => a - b);

        let centerHtml = '';
        if (activeTrade) {
          const remMs = Math.max(0, activeTrade.endsAtMs - Date.now());
          const totalMs = Math.max(5000, (activeTrade.durationSec || timeframeSec) * 1000);
          const remSec = (remMs / 1000).toFixed(1);
          const pct = Math.min(100, Math.max(4, Math.round(((totalMs - remMs) / totalMs) * 100)));
          const isCall = activeTrade.direction === 'CALL';
          centerHtml = \`
            <div style="padding:6px;background:\${isCall ? 'rgba(6,78,59,0.55)' : 'rgba(127,29,29,0.55)'};border:1.5px solid \${isCall ? '#10b981' : '#ef4444'};border-radius:7px;">
              <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:3px;">
                <span style="font-weight:900;font-size:10px;color:#fff;">\${activeTrade.isComp ? '♻️ صفقة تعويضية (' + activeTrade.compStep + '/' + maxCompSteps + ')' : '⚡ صفقة ' + formatTfShort(activeTrade.durationSec || timeframeSec) + ' جارية'}</span>
                <span style="font-family:monospace;font-weight:900;color:#fbbf24;font-size:11.5px;">\${remSec}s</span>
              </div>
              <div style="display:flex;justify-content:space-between;align-items:center;font-size:9px;margin-bottom:4px;">
                <span style="color:#38bdf8;font-family:monospace;font-weight:800;">\${esc(activeTrade.pair)} · $\${activeTrade.stake}</span>
                <span style="padding:1px 6px;border-radius:4px;font-weight:900;background:\${isCall ? '#10b981' : '#ef4444'};color:#020617;">\${isCall ? 'صعود 🟢' : 'هبوط 🔴'}</span>
              </div>
              <div style="width:100%;height:4px;background:#0f172a;border-radius:999px;overflow:hidden;">
                <div style="width:\${pct}%;height:100%;background:\${isCall ? '#34d399' : '#f87171'};transition:width 0.18s linear;"></div>
              </div>
            </div>\`;
        } else {
          const recentRes = lastTradeResult && (Date.now() - lastTradeResult.atMs < 4500) ? lastTradeResult : null;
          const waitingForComp = compEnabled && compStep > 0 && pendingCompAtMs > 0;
          const compCoolingDown = waitingForComp && Date.now() < pendingCompAtMs;
          const dirBadge = lastSignalEval.direction === 'CALL'
            ? '<span style="padding:1px 5px;border-radius:4px;background:#10b981;color:#020617;font-weight:900;font-size:9px;">صعود 🟢 (' + lastSignalEval.confidence + '%)</span>'
            : lastSignalEval.direction === 'PUT'
            ? '<span style="padding:1px 5px;border-radius:4px;background:#ef4444;color:#020617;font-weight:900;font-size:9px;">هبوط 🔴 (' + lastSignalEval.confidence + '%)</span>'
            : waitingForComp
            ? '<span style="color:#fbbf24;font-size:8.5px;font-weight:800;">⏳ بانتظار إشارة...</span>'
            : '<span style="color:#94a3b8;font-size:8.5px;font-weight:700;">تحليل مباشر...</span>';
          centerHtml = \`
            <div style="padding:5px 6px;background:#090d16;border:1px solid \${waitingForComp ? 'rgba(245,158,11,0.55)' : '#1e293b'};border-radius:7px;display:flex;flex-direction:column;gap:3px;">
              \${waitingForComp ? \`
                <div style="padding:2.5px 5px;border-radius:4px;background:rgba(245,158,11,0.14);border:1px solid rgba(245,158,11,0.45);color:#fde68a;font-size:8px;font-weight:800;display:flex;justify-content:space-between;align-items:center;">
                  <span>⏳ تعويض مدروس ($\${nextStake})</span>
                  <span style="color:#fbbf24;font-family:monospace;">\${compCoolingDown ? 'تهدئة...' : 'بانتظار إشارة'}</span>
                </div>\` : ''}
              <div style="display:flex;justify-content:space-between;align-items:center;">
                <span style="color:#cbd5e1;font-weight:800;font-size:8.8px;">\${isRapidOtcActive() ? '⚡ قنص OTC (' + formatTfShort(timeframeSec) + ' متتابع):' : (timeframeSec >= 30 ? 'استراتيجية ' + formatTfShort(timeframeSec) + ' (اتجاه+تصحيح):' : 'التنبؤ اللحظي (سكالب):')}</span>
                \${dirBadge}
              </div>
              <div style="background:#050810;border:1px solid #1e293b;border-radius:5px;padding:2px 3px;">
                \${buildSparklineSvg()}
              </div>
              <div style="display:flex;justify-content:space-between;font-size:8.2px;color:#94a3b8;font-family:monospace;">
                <span>\${isRapidOtcActive() ? 'RSI6' : (timeframeSec >= 30 ? 'RSI9' : 'RSI7')}: <b style="color:#e2e8f0;">\${lastSignalEval.rsi7}</b></span>
                \${isRapidOtcActive()
                  ? \`<span>النمط: <b style="color:#fbbf24;">\${esc(lastSignalEval.trendLabel || 'متوازن')}</b></span><span>تيـك: <b style="color:#38bdf8;">\${tickHistory.length}</b></span>\`
                  : timeframeSec >= 30
                  ? \`<span>اتجاه: <b style="color:#fbbf24;">\${esc(lastSignalEval.trendLabel || 'محايد')}</b></span><span>شموع: <b style="color:#38bdf8;">\${microBars.length}</b></span>\`
                  : \`<span>زخم: <b style="color:\${lastSignalEval.momentumBias >= 0 ? '#34d399' : '#f87171'};">\${lastSignalEval.momentumBias >= 0 ? '+' + lastSignalEval.momentumBias : lastSignalEval.momentumBias}</b></span><span>تيـك: <b style="color:#38bdf8;">\${tickHistory.length}</b></span>\`}
              </div>
              <div style="font-size:8.2px;color:#cbd5e1;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;" title="\${esc(lastSignalEval.reason)}">\${esc(lastSignalEval.reason)}</div>
              \${recentRes ? \`
                <div style="padding:2.5px 5px;border-radius:4px;text-align:center;font-weight:800;font-size:8.5px;background:\${recentRes.status === 'WIN' ? 'rgba(16,185,129,0.18)' : recentRes.status === 'LOSS' ? 'rgba(239,68,68,0.18)' : 'rgba(148,163,184,0.18)'};color:\${recentRes.status === 'WIN' ? '#6ee7b7' : recentRes.status === 'LOSS' ? '#fca5a5' : '#cbd5e1'};">
                  \${recentRes.status === 'WIN' ? '✅ ربح ' : recentRes.status === 'LOSS' ? '❌ خسارة ' : '⚖️ تعادل '} \${esc(recentRes.pnlText)}
                </div>\` : ''}
            </div>\`;
        }

        const timing10s = getAligned10sTiming();
        const timingCountdownSec = (timing10s.msUntilNext / 1000).toFixed(1);
        const recentMinRes = !activeTrade && lastTradeResult && (Date.now() - lastTradeResult.atMs < 3200) ? lastTradeResult : null;
        const suitDotColor = pairSuitability.status === 'GOOD' ? '#10b981' : pairSuitability.status === 'BAD' ? '#ef4444' : '#f59e0b';
        const suitDotHtml = \`<span id="zad-10s-min-dot" title="\${esc(pairSuitability.badge)}" style="display:inline-block;width:8px;height:8px;border-radius:999px;flex-shrink:0;background:\${suitDotColor};box-shadow:0 0 6px \${suitDotColor};"></span>\`;
        const acctMeta = getAccountSummaryMeta();
        const onlineDisplayNum = getOnlineDisplayNum();
        const headerOnlineBadgeSmall = buildOnlineBadgeHtml(true);
        const headerOnlineBadgeFull = buildOnlineBadgeHtml(false);
        const minAccountTopRow = \`
          <div style="display:flex;justify-content:space-between;align-items:center;gap:4px;padding-bottom:3px;border-bottom:1px solid rgba(30,41,59,0.9);font-size:8px;">
            <span style="min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:#cbd5e1;">👤 <b style="color:#fbbf24;">\${esc(acctMeta.memberName)}</b></span>
            <div style="display:flex;align-items:center;gap:4px;flex-shrink:0;">
              <span style="color:\${acctMeta.daysColor};font-weight:900;white-space:nowrap;">\${esc(acctMeta.daysShort)}</span>
              <span style="padding:0 4px;border-radius:3px;background:rgba(16,185,129,0.18);border:1px solid rgba(52,211,153,0.45);color:#6ee7b7;font-family:monospace;font-weight:900;white-space:nowrap;">👥 \${onlineDisplayNum} متصل</span>
            </div>
          </div>\`;
        let minimizedBodyHtml = '';
        if (activeTrade) {
          const minRemMs = Math.max(0, activeTrade.endsAtMs - Date.now());
          const minTotalMs = Math.max(5000, (activeTrade.durationSec || timeframeSec) * 1000);
          const minRemSec = (minRemMs / 1000).toFixed(1);
          const minPct = Math.min(100, Math.max(4, Math.round(((minTotalMs - minRemMs) / minTotalMs) * 100)));
          const minIsCall = activeTrade.direction === 'CALL';
          minimizedBodyHtml = \`
            <div id="zad-10s-min-body" style="padding:5px 7px;display:flex;flex-direction:column;gap:4px;cursor:move;touch-action:none;">
              \${minAccountTopRow}
              <div style="display:flex;justify-content:space-between;align-items:center;font-size:9px;gap:4px;">
                <span style="font-weight:900;color:\${minIsCall ? '#34d399' : '#f87171'};white-space:nowrap;">\${minIsCall ? '🟢 صعود' : '🔴 هبوط'}</span>
                <span style="display:inline-flex;align-items:center;gap:4px;min-width:0;color:#38bdf8;font-family:monospace;font-weight:800;"><span style="display:inline-flex;align-items:center;">\${suitDotHtml}</span><span style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">\${esc(activeTrade.pair)} · $\${activeTrade.stake}</span></span>
                <span style="font-family:monospace;font-weight:900;color:#fbbf24;font-variant-numeric:tabular-nums;white-space:nowrap;">\${minRemSec}s</span>
              </div>
              <div style="width:100%;height:6px;background:#0f172a;border-radius:999px;overflow:hidden;border:1px solid #1e293b;">
                <div style="width:\${minPct}%;height:100%;background:\${minIsCall ? 'linear-gradient(90deg,#10b981,#34d399)' : 'linear-gradient(90deg,#ef4444,#f87171)'};transition:width 0.18s linear;"></div>
              </div>
            </div>\`;
        } else if (recentMinRes) {
          const isMinWin = recentMinRes.status === 'WIN';
          const isMinLoss = recentMinRes.status === 'LOSS';
          minimizedBodyHtml = \`
            <div id="zad-10s-min-body" style="padding:5px 7px;display:flex;flex-direction:column;gap:4px;cursor:move;touch-action:none;">
              \${minAccountTopRow}
              <div style="padding:5px 7px;border-radius:6px;display:flex;justify-content:space-between;align-items:center;gap:6px;background:\${isMinWin ? 'rgba(16,185,129,0.2)' : isMinLoss ? 'rgba(239,68,68,0.2)' : 'rgba(148,163,184,0.18)'};border:1.5px solid \${isMinWin ? '#10b981' : isMinLoss ? '#ef4444' : '#64748b'};">
                <span style="font-weight:900;font-size:10.5px;color:\${isMinWin ? '#6ee7b7' : isMinLoss ? '#fca5a5' : '#e2e8f0'};white-space:nowrap;">
                  \${isMinWin ? '✅ نجاح' : isMinLoss ? '❌ خسارة' : '⚖️ تعادل'}
                </span>
                <span style="font-family:monospace;font-weight:900;font-size:10px;color:#ffffff;font-variant-numeric:tabular-nums;white-space:nowrap;" dir="ltr">\${esc(recentMinRes.pnlText)}</span>
                <span style="display:inline-flex;align-items:center;gap:4px;min-width:0;font-size:8.5px;color:#cbd5e1;font-family:monospace;">\${suitDotHtml}<span style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">\${esc(recentMinRes.pair)}</span></span>
              </div>
            </div>\`;
        } else {
          minimizedBodyHtml = \`
            <div id="zad-10s-min-body" style="padding:5px 7px;display:flex;flex-direction:column;gap:4px;cursor:move;touch-action:none;">
              \${minAccountTopRow}
              <div style="display:flex;justify-content:space-between;align-items:center;font-size:9px;gap:4px;">
                <span style="display:inline-flex;align-items:center;gap:4px;min-width:0;color:#38bdf8;font-family:monospace;font-weight:800;">\${suitDotHtml}<span style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">\${esc(openPairName || 'الشارت')}</span></span>
                <span style="color:#fbbf24;font-family:monospace;font-weight:900;font-variant-numeric:tabular-nums;white-space:nowrap;">\${latestPrice !== null ? latestPrice : '...'}</span>
                <span style="font-size:8.5px;font-weight:800;color:\${autoArmChecked ? '#34d399' : '#94a3b8'};white-space:nowrap;" title="\${autoArmChecked ? 'التداول الآلي مفعّل' : 'قفل الأمان: معطل'}">\${autoArmChecked ? '⚡ مفعّل' : '🛡️ آمن'}</span>
              </div>
              <div style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:3px;text-align:center;font-size:8.5px;font-variant-numeric:tabular-nums;">
                <div style="padding:2px 3px;background:rgba(16,185,129,0.13);border:1px solid rgba(16,185,129,0.45);border-radius:4px;color:#a7f3d0;white-space:nowrap;">✅ <b style="font-family:monospace;color:#ffffff;">\${winsCount}</b></div>
                <div style="padding:2px 3px;background:rgba(239,68,68,0.13);border:1px solid rgba(239,68,68,0.45);border-radius:4px;color:#fecaca;white-space:nowrap;">❌ <b style="font-family:monospace;color:#ffffff;">\${lossesCount}</b></div>
                <div style="padding:2px 3px;background:rgba(245,158,11,0.13);border:1px solid rgba(245,158,11,0.45);border-radius:4px;color:#fde68a;white-space:nowrap;">🎯 <b style="font-family:monospace;color:#fbbf24;">\${winRate}%</b></div>
              </div>
            </div>\`;
        }

        if (licenseState.lockedOut && !isKernelLive()) {
          const lockWidth = minimized ? '228px' : '256px';
          if (root.style.width !== lockWidth) root.style.width = lockWidth;
          root.style.borderColor = '#38bdf8';
          detachedPanel.style.display = 'none';
          const nextLockKey = JSON.stringify([
            'LOCK',
            minimized,
            Boolean(licenseState.checking),
            getOnlineDisplayNum(),
            licenseKey
          ]);
          if (root.innerHTML && nextLockKey === lastStaticHudKey) {
            return;
          }
          lastStaticHudKey = nextLockKey;
          root.innerHTML = \`
            <div id="zad-10s-hdr" style="padding:7px 8px;background:linear-gradient(135deg,#072152 0%,#0d3a8a 100%);border-bottom:1px solid rgba(56,189,248,0.55);display:flex;justify-content:space-between;align-items:center;cursor:grab;touch-action:none;user-select:none;gap:4px;">
              <div style="display:flex;align-items:center;gap:4px;min-width:0;flex:1;" dir="ltr">
                <span style="color:#7dd3fc;font-size:11px;line-height:1;opacity:0.8;letter-spacing:-1px;flex-shrink:0;" title="اسحب لتحريك الروبوت">⠿</span>
                <a id="zad-10s-site-hdr-link" href="\${BRAND_SITE_URL}" target="_blank" rel="noopener noreferrer" draggable="false" style="font-size:8.2px;font-weight:900;color:#fbbf24;font-family:monospace;text-decoration:none;cursor:pointer;-webkit-user-drag:none;flex-shrink:0;">\${BRAND_SITE}</a>
                <span style="font-size:8px;font-weight:800;color:#bae6fd;font-family:monospace;white-space:nowrap;flex-shrink:0;">v\${BOT_VERSION}</span>
                \${headerOnlineBadgeSmall}
              </div>
              <button id="zad-10s-btn-min" style="padding:2px 7px;border-radius:4px;border:1px solid rgba(147,197,253,0.45);background:rgba(15,23,42,0.5);color:#e0f2fe;font-size:9px;font-weight:800;cursor:pointer;flex-shrink:0;touch-action:manipulation;">\${minimized ? '+' : '−'}</button>
            </div>
            \${minimized ? \`
              <div id="zad-10s-min-body" style="padding:6px 8px;background:linear-gradient(165deg,#071e4b 0%,#0d3a8a 100%);display:flex;flex-direction:column;gap:4px;font-size:9.5px;cursor:move;touch-action:none;">
                <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;">
                  <span style="font-weight:900;color:#ffffff;">\${BRAND_TITLE} <span style="color:#fbbf24;font-family:monospace;font-size:8.5px;">v\${BOT_VERSION}</span></span>
                  <span style="padding:2px 6px;border-radius:4px;background:rgba(56,189,248,0.22);border:1px solid #38bdf8;color:#e0f2fe;font-size:8px;font-weight:900;">🔒 مقفل</span>
                </div>
                <div style="font-size:8.2px;font-weight:800;color:#e0f2fe;text-align:center;line-height:1.35;">\${LOCKED_OUT_MSG}</div>
              </div>\` : \`
              <div id="zad-10s-lock-body" style="padding:14px 12px 12px;background:linear-gradient(165deg,#071e4b 0%,#0d3a8a 52%,#06183d 100%);display:flex;flex-direction:column;align-items:center;text-align:center;gap:8px;cursor:move;touch-action:none;">
                <div style="width:74px;height:74px;min-width:74px;min-height:74px;flex-shrink:0;border-radius:999px;padding:3px;box-sizing:border-box;background:linear-gradient(135deg,#38bdf8,#fbbf24);box-shadow:0 8px 22px rgba(0,0,0,0.45);">
                  <img id="zad-10s-avatar-img" src="\${ABU_SALIM_AVATAR_URI}" alt="\${BRAND_TITLE}" width="68" height="68" onerror="this.onerror=null;this.src='\${BRAND_AVATAR_FALLBACK}';" style="width:68px;height:68px;min-width:68px;min-height:68px;border-radius:999px;object-fit:cover;display:block;background:#071b3c;" />
                </div>
                <div style="display:flex;flex-direction:column;gap:2px;align-items:center;">
                  <div style="font-size:15px;font-weight:900;color:#ffffff;letter-spacing:0.2px;line-height:1.25;display:flex;align-items:center;gap:5px;flex-wrap:wrap;justify-content:center;">
                    <span>\${BRAND_TITLE}</span>
                    <span style="display:inline-block;padding:0.5px 5px;border-radius:4px;background:rgba(251,191,36,0.18);border:1px solid rgba(251,191,36,0.55);color:#fbbf24;font-family:monospace;font-size:10px;">v\${BOT_VERSION}</span>
                    \${headerOnlineBadgeFull}
                  </div>
                </div>
                <div style="width:100%;box-sizing:border-box;padding:10px 9px;border-radius:9px;background:rgba(12,74,110,0.62);border:1.5px solid #38bdf8;box-shadow:0 6px 18px rgba(2,132,199,0.28);display:flex;flex-direction:column;gap:6px;">
                  <div style="font-size:16px;line-height:1;">🔒</div>
                  <div style="font-size:11px;font-weight:900;color:#ffffff;line-height:1.55;">
                    \${LOCKED_OUT_MSG}
                  </div>
                </div>
                <div style="width:100%;box-sizing:border-box;padding:6px 7px;border-radius:7px;background:rgba(2,6,23,0.45);border:1px solid rgba(56,189,248,0.35);display:flex;flex-direction:column;gap:4px;">
                  <input id="zad-10s-lic-input" type="text" value="\${esc(licenseKey)}" placeholder="ZAD10S-XXXX-XXXX-XXXX" dir="ltr" style="width:100%;box-sizing:border-box;padding:4.5px 6px;border-radius:5px;border:1px solid #1e3a8a;background:#020617;color:#fbbf24;font-family:monospace;font-size:9.5px;font-weight:800;outline:none;text-align:center;" />
                  <button id="zad-10s-lic-activate" style="width:100%;padding:5px 8px;border-radius:5px;border:1px solid #38bdf8;background:linear-gradient(90deg,#0369a1,#0284c7);color:#ffffff;font-weight:900;font-size:9px;cursor:pointer;touch-action:manipulation;">
                    \${licenseState.checking ? '⏳ جاري التحقق...' : '🔄 إعادة فحص المفتاح'}
                  </button>
                </div>
              </div>\`}
          \`;
          const hdrLk = root.querySelector('#zad-10s-hdr');
          if (hdrLk) attachDrag(hdrLk);
          const bodyLk = root.querySelector('#zad-10s-lock-body') || root.querySelector('#zad-10s-min-body');
          if (bodyLk) attachDrag(bodyLk);
          const minLk = root.querySelector('#zad-10s-btn-min');
          if (minLk) minLk.onclick = () => { clearHudPointerDown(); lastHudTouchAtMs = 0; lastStaticHudKey = ''; minimized = !minimized; writeStore('minimized', minimized); renderHud(); applyDragTransform(); };
          const licInpLk = root.querySelector('#zad-10s-lic-input');
          if (licInpLk) {
            licInpLk.oninput = () => {
              licenseKey = cleanLicKey(licInpLk.value);
              writeStore('licenseKey', licenseKey);
            };
          }
          const licBtnLk = root.querySelector('#zad-10s-lic-activate');
          if (licBtnLk) {
            licBtnLk.onclick = () => {
              clearHudPointerDown();
              lastHudTouchAtMs = 0;
              lastStaticHudKey = '';
              if (licInpLk) {
                licenseKey = cleanLicKey(licInpLk.value);
                writeStore('licenseKey', licenseKey);
              }
              verifyLicenseNow(true).then((ok) => {
                lastStaticHudKey = '';
                if (ok) playBeep('open');
                renderHud();
                applyDragTransform();
              });
              renderHud();
            };
          }
          return;
        }

        if (showEntrySplash || !isKernelLive()) {
          const licOk = isKernelLive();
          const splashWidth = minimized ? '228px' : '256px';
          if (root.style.width !== splashWidth) root.style.width = splashWidth;
          root.style.borderColor = '#38bdf8';
          detachedPanel.style.display = 'none';
          const nextSplashKey = JSON.stringify([
            'SPLASH',
            minimized,
            licOk,
            Boolean(licenseState.checking),
            licenseState.reason || '',
            licenseState.memberLabel || '',
            licenseState.expiryDate || '',
            licenseState.daysLeft || 0,
            getOnlineDisplayNum(),
            licenseKey
          ]);
          if (root.innerHTML && nextSplashKey === lastStaticHudKey) {
            return;
          }
          lastStaticHudKey = nextSplashKey;
          const licStatusHtml = licOk
            ? \`<div style="width:100%;padding:5px 7px;border-radius:7px;background:rgba(16,185,129,0.16);border:1px solid rgba(52,211,153,0.6);color:#a7f3d0;font-size:9px;font-weight:800;line-height:1.35;">
                 ✅ مرخّص: <b style="color:#fff;">\${esc(licenseState.memberLabel || 'عضو معتمد')}</b><br/>
                 <span style="color:#6ee7b7;font-family:monospace;font-size:8.5px;">الصلاحية: \${esc(licenseState.expiryDate || 'مفتوح')} (متبقي \${licenseState.daysLeft} يوم)</span>
               </div>\`
            : \`<div style="width:100%;padding:6px 7px;border-radius:7px;background:rgba(15,23,42,0.82);border:1px solid rgba(251,191,36,0.55);display:flex;flex-direction:column;gap:5px;text-align:right;">
                 <div style="font-size:8.8px;font-weight:900;color:#fde68a;line-height:1.35;">
                   \${esc(licenseState.reason || 'أدخل مفتاح التفعيل الصادر من المشرف')}
                 </div>
                 <input id="zad-10s-lic-input" type="text" value="\${esc(licenseKey)}" placeholder="ZAD10S-XXXX-XXXX-XXXX" dir="ltr" style="width:100%;box-sizing:border-box;padding:5px 7px;border-radius:5px;border:1px solid #334155;background:#020617;color:#fbbf24;font-family:monospace;font-size:10px;font-weight:800;outline:none;text-align:center;" />
                 <button id="zad-10s-lic-activate" style="width:100%;padding:5.5px 8px;border-radius:5px;border:1px solid #38bdf8;background:linear-gradient(90deg,#0284c7,#0ea5e9);color:#ffffff;font-weight:900;font-size:9.5px;cursor:pointer;touch-action:manipulation;">
                   \${licenseState.checking ? '⏳ جاري التحقق...' : '🔑 تفعيل وفحص الصلاحية'}
                 </button>
               </div>\`;

          root.innerHTML = \`
            <div id="zad-10s-hdr" style="padding:7px 8px;background:linear-gradient(135deg,#092452 0%,#0f3575 100%);border-bottom:1px solid rgba(56,189,248,0.4);display:flex;justify-content:space-between;align-items:center;cursor:grab;touch-action:none;user-select:none;gap:4px;">
              <div style="display:flex;align-items:center;gap:4px;min-width:0;flex:1;" dir="ltr">
                <span style="color:#7dd3fc;font-size:11px;line-height:1;opacity:0.8;letter-spacing:-1px;flex-shrink:0;" title="اسحب لتحريك الروبوت">⠿</span>
                <a id="zad-10s-site-hdr-link" href="\${BRAND_SITE_URL}" target="_blank" rel="noopener noreferrer" draggable="false" style="font-size:8.2px;font-weight:900;color:#fbbf24;font-family:monospace;letter-spacing:0.3px;text-decoration:none;cursor:pointer;-webkit-user-drag:none;flex-shrink:0;">\${BRAND_SITE}</a>
                <span style="font-size:8px;font-weight:800;color:#bae6fd;font-family:monospace;white-space:nowrap;flex-shrink:0;">v\${BOT_VERSION}</span>
                \${headerOnlineBadgeSmall}
              </div>
              <button id="zad-10s-btn-min" style="padding:2px 7px;border-radius:4px;border:1px solid rgba(147,197,253,0.45);background:rgba(15,23,42,0.5);color:#e0f2fe;font-size:9px;font-weight:800;cursor:pointer;flex-shrink:0;touch-action:manipulation;">\${minimized ? '+' : '−'}</button>
            </div>
            \${minimized ? \`
              <div id="zad-10s-min-body" style="padding:5px 8px;background:#0a2657;display:flex;flex-direction:column;gap:4px;font-size:9.5px;cursor:move;touch-action:none;">
                <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;">
                  <span style="font-weight:900;color:#ffffff;display:inline-flex;align-items:center;gap:4px;">\${BRAND_TITLE} <span style="color:#fbbf24;font-family:monospace;font-size:8.5px;">v\${BOT_VERSION}</span></span>
                  \${licOk
                    ? '<button id="zad-10s-enter-btn" style="padding:3px 12px;border-radius:5px;border:1px solid #fde68a;background:#f59e0b;color:#020617;font-weight:900;font-size:9.5px;cursor:pointer;touch-action:manipulation;">دخول</button>'
                    : '<span style="padding:2px 6px;border-radius:4px;background:rgba(239,68,68,0.22);border:1px solid #ef4444;color:#fecaca;font-size:8px;font-weight:800;">🔒 مقفل</span>'}
                </div>
              </div>\` : \`
              <div id="zad-10s-splash-body" style="padding:12px 11px 12px;background:linear-gradient(165deg,#0b2a5b 0%,#12428f 50%,#071b3c 100%);display:flex;flex-direction:column;align-items:center;text-align:center;gap:7px;cursor:move;touch-action:none;">
                <div style="width:74px;height:74px;min-width:74px;min-height:74px;flex-shrink:0;border-radius:999px;padding:3px;box-sizing:border-box;background:linear-gradient(135deg,#fbbf24,#38bdf8);box-shadow:0 8px 22px rgba(0,0,0,0.5);">
                  <img id="zad-10s-avatar-img" src="\${ABU_SALIM_AVATAR_URI}" alt="\${BRAND_TITLE}" width="68" height="68" onerror="this.onerror=null;this.src='\${BRAND_AVATAR_FALLBACK}';" style="width:68px;height:68px;min-width:68px;min-height:68px;border-radius:999px;object-fit:cover;display:block;background:#071b3c;" />
                </div>
                <div style="display:flex;flex-direction:column;gap:2px;align-items:center;">
                  <div style="font-size:15px;font-weight:900;color:#ffffff;letter-spacing:0.2px;line-height:1.25;display:flex;align-items:center;gap:5px;flex-wrap:wrap;justify-content:center;">
                    <span>\${BRAND_TITLE}</span>
                    <span style="display:inline-block;padding:0.5px 5px;border-radius:4px;background:rgba(251,191,36,0.18);border:1px solid rgba(251,191,36,0.55);color:#fbbf24;font-family:monospace;font-size:10px;">v\${BOT_VERSION}</span>
                    \${headerOnlineBadgeFull}
                  </div>
                  <div style="font-size:11px;font-weight:800;color:#bae6fd;line-height:1.3;">تداول الي</div>
                  <div style="font-size:10px;font-weight:900;color:#fbbf24;line-height:1.3;">OTC و السوق العالمي</div>
                </div>
                \${licStatusHtml}
                \${licOk ? \`
                  <button id="zad-10s-enter-btn" style="margin-top:2px;width:100%;padding:9px 14px;border-radius:8px;border:1.5px solid #fde68a;background:linear-gradient(90deg,#f59e0b,#fbbf24);color:#020617;font-weight:900;font-size:13px;cursor:pointer;box-shadow:0 6px 18px rgba(245,158,11,0.38);touch-action:manipulation;">
                    دخول
                  </button>\` : ''}
              </div>\`}
          \`;
          const hdrSp = root.querySelector('#zad-10s-hdr');
          if (hdrSp) attachDrag(hdrSp);
          const bodySp = root.querySelector('#zad-10s-splash-body') || root.querySelector('#zad-10s-min-body');
          if (bodySp) attachDrag(bodySp);
          const minSp = root.querySelector('#zad-10s-btn-min');
          if (minSp) minSp.onclick = () => { clearHudPointerDown(); lastHudTouchAtMs = 0; lastStaticHudKey = ''; minimized = !minimized; writeStore('minimized', minimized); renderHud(); applyDragTransform(); };
          const licInp = root.querySelector('#zad-10s-lic-input');
          if (licInp) {
            licInp.oninput = () => {
              licenseKey = cleanLicKey(licInp.value);
              writeStore('licenseKey', licenseKey);
            };
          }
          const licBtn = root.querySelector('#zad-10s-lic-activate');
          if (licBtn) {
            licBtn.onclick = () => {
              clearHudPointerDown();
              lastHudTouchAtMs = 0;
              lastStaticHudKey = '';
              if (licInp) {
                licenseKey = cleanLicKey(licInp.value);
                writeStore('licenseKey', licenseKey);
              }
              verifyLicenseNow(true).then((ok) => {
                lastStaticHudKey = '';
                if (ok) playBeep('open');
                renderHud();
                applyDragTransform();
              });
              renderHud();
            };
          }
          const enterBtn = root.querySelector('#zad-10s-enter-btn');
          if (enterBtn) enterBtn.onclick = () => {
            clearHudPointerDown();
            lastHudTouchAtMs = 0;
            lastStaticHudKey = '';
            if (!isKernelLive()) {
              verifyLicenseNow(true).then((ok) => {
                if (ok) {
                  showEntrySplash = false;
                  lastStaticHudKey = '';
                  playBeep('open');
                }
                renderHud();
                applyDragTransform();
              });
              renderHud();
              return;
            }
            showEntrySplash = false;
            playBeep('open');
            renderHud();
            applyDragTransform();
            if (Date.now() - licenseState.lastVerifiedAtMs > 20000) {
              verifyLicenseNow(false);
            } else if (Date.now() - licenseState.lastPresenceAtMs > 10000) {
              sendPresenceHeartbeat(false);
            }
          };
          return;
        }
        lastStaticHudKey = '';
        root.style.borderColor = 'rgba(245,158,11,0.88)';

        root.innerHTML = \`
          <div id="zad-10s-hdr" style="padding:6px 7px;background:linear-gradient(135deg,#2d1202 0%,#0f172a 68%,#082f49 100%);border-bottom:1.5px solid rgba(251,191,36,0.55);display:flex;justify-content:space-between;align-items:center;cursor:grab;touch-action:none;user-select:none;gap:4px;">
            <div style="display:flex;align-items:center;gap:5px;min-width:0;flex:1;">
              <span style="color:#fbbf24;font-size:11px;line-height:1;opacity:0.78;flex-shrink:0;" title="اسحب لتحريك الروبوت">⠿</span>
              <span style="width:7px;height:7px;border-radius:999px;background:\${autoArmChecked && isRunning ? '#10b981' : '#f59e0b'};box-shadow:0 0 6px \${autoArmChecked && isRunning ? '#10b981' : '#f59e0b'};flex-shrink:0;"></span>
              <div style="min-width:0;flex:1;line-height:1.25;">
                <div style="font-size:10.5px;font-weight:900;color:#ffffff;letter-spacing:0.15px;display:flex;align-items:center;gap:4px;flex-wrap:nowrap;">
                  <span style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">\${BRAND_TITLE}</span>
                  <span style="padding:0 4px;border-radius:3px;background:rgba(251,191,36,0.18);border:1px solid rgba(251,191,36,0.45);color:#fbbf24;font-family:monospace;font-size:8px;font-weight:800;flex-shrink:0;">v\${BOT_VERSION}</span>
                </div>
                <div style="display:flex;align-items:center;gap:5px;margin-top:1.5px;">
                  <a id="zad-10s-site-hdr-link" href="\${BRAND_SITE_URL}" target="_blank" rel="noopener noreferrer" draggable="false" style="display:inline-block;font-size:8px;font-weight:900;color:#fbbf24;font-family:monospace;letter-spacing:0.3px;white-space:nowrap;text-decoration:none;cursor:pointer;-webkit-user-drag:none;flex-shrink:0;" dir="ltr">\${BRAND_SITE}</a>
                  \${headerOnlineBadgeSmall}
                </div>
              </div>
            </div>
            <div style="display:flex;align-items:center;gap:2.5px;flex-shrink:0;">
              <button id="zad-10s-btn-tools" style="padding:2.5px 4.5px;border-radius:4px;border:1px solid \${showTools ? '#38bdf8' : '#334155'};background:\${showTools ? '#0ea5e9' : '#1e293b'};color:\${showTools ? '#020617' : '#bae6fd'};font-size:8.5px;font-weight:700;cursor:pointer;touch-action:manipulation;">🛠️</button>
              <button id="zad-10s-btn-set" style="padding:2.5px 4.5px;border-radius:4px;border:1px solid \${showSettings ? '#fbbf24' : '#334155'};background:\${showSettings ? '#f59e0b' : '#1e293b'};color:\${showSettings ? '#020617' : '#fde68a'};font-size:8.5px;font-weight:700;cursor:pointer;touch-action:manipulation;">⚙️</button>
              <button id="zad-10s-btn-min" style="padding:2.5px 6px;border-radius:4px;border:1px solid #334155;background:#1e293b;color:#cbd5e1;font-size:8.5px;font-weight:800;cursor:pointer;touch-action:manipulation;">\${minimized ? '+' : '−'}</button>
            </div>
          </div>
          \${minimized ? minimizedBodyHtml : \`
            <div style="padding:4.5px 6px;display:flex;flex-direction:column;gap:3.5px;">
              <!-- Account Info Strip Directly Below Header: Member Name + Remaining Days + Live Connected Users -->
              <div id="zad-10s-account-strip" style="padding:4px 6px;background:linear-gradient(90deg,rgba(15,23,42,0.98),rgba(9,13,22,0.96));border:1px solid #1e293b;border-radius:6px;display:flex;flex-direction:column;gap:2.5px;font-size:8.6px;">
                <div style="display:flex;justify-content:space-between;align-items:center;gap:5px;">
                  <div style="min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;display:flex;align-items:center;gap:3px;">
                    <span style="color:#94a3b8;flex-shrink:0;">👤 العضو:</span>
                    <strong id="zad-10s-member-name" style="color:#fbbf24;">\${esc(acctMeta.memberName)}</strong>
                  </div>
                  <div style="display:flex;align-items:center;gap:3.5px;flex-shrink:0;">
                    <span id="zad-10s-days-badge" title="\${esc(acctMeta.expiryTooltip)}" style="padding:1px 5px;border-radius:4px;background:\${acctMeta.daysBg};border:1px solid \${acctMeta.daysBorder};color:\${acctMeta.daysColor};font-weight:900;font-size:7.8px;white-space:nowrap;">⏳ \${esc(acctMeta.daysLabel)}</span>
                    <button id="zad-10s-key-quick-btn" title="بيانات المفتاح والإعدادات" style="padding:1px 4px;border-radius:4px;border:1px solid #334155;background:#1e293b;color:#38bdf8;font-size:8px;font-weight:800;cursor:pointer;touch-action:manipulation;">🔑</button>
                  </div>
                </div>
                <div style="display:flex;justify-content:space-between;align-items:center;gap:4px;padding-top:2px;border-top:1px dashed rgba(51,65,85,0.65);font-size:8px;">
                  <span style="color:#94a3b8;display:inline-flex;align-items:center;gap:3.5px;">
                    <span style="width:6px;height:6px;border-radius:999px;background:#10b981;box-shadow:0 0 5px #10b981;display:inline-block;flex-shrink:0;"></span>
                    <span>عدد المتصلين الآن:</span>
                  </span>
                  <span id="zad-10s-online-pill" style="padding:0.5px 5.5px;border-radius:4px;background:rgba(16,185,129,0.18);border:1px solid rgba(52,211,153,0.5);color:#6ee7b7;font-weight:900;font-family:monospace;white-space:nowrap;">👥 \${onlineDisplayNum} متصل</span>
                </div>
              </div>

              <div style="background:#0f172a;border:1px solid #1e293b;border-radius:6px;padding:3.5px 6px;display:flex;flex-direction:column;gap:2.5px;">
                <div style="display:flex;justify-content:space-between;align-items:center;font-size:9px;">
                  <div style="min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">
                    <span style="color:#94a3b8;">الزوج: </span>
                    <strong style="color:#38bdf8;font-family:monospace;">\${esc(openPairName || 'غير محدد')}</strong>
                  </div>
                  <div style="font-family:monospace;font-weight:900;color:\${latestPrice !== null ? '#fbbf24' : '#f87171'};flex-shrink:0;">
                    \${latestPrice !== null ? latestPrice : 'بانتظار السعر'}
                  </div>
                </div>
                <div style="display:flex;justify-content:space-between;align-items:center;gap:4px;padding:2px 5px;border-radius:4px;background:\${pairSuitability.bg};border:1px solid \${pairSuitability.border};font-size:7.8px;">
                  <span style="font-weight:900;color:\${pairSuitability.color};white-space:nowrap;">\${esc(pairSuitability.badge)}</span>
                  <span style="color:#cbd5e1;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">\${esc(pairSuitability.detail)}</span>
                </div>
              </div>

              <!-- Side-by-Side Compact Dropdowns: Trade Amount + Timeframe -->
              <div style="display:grid;grid-template-columns:1fr 1fr;gap:4px;">
                <div style="background:#0f172a;border:1px solid #1e293b;border-radius:6px;padding:3px 5px;">
                  <div style="font-size:7.6px;color:#94a3b8;font-weight:700;margin-bottom:1.5px;">💵 مبلغ الصفقة</div>
                  <select id="zad-10s-hud-stake-sel" style="width:100%;background:#020617;color:#34d399;border:1px solid #334155;border-radius:4px;padding:2px 3px;font-size:9px;font-family:monospace;font-weight:900;cursor:pointer;outline:none;" dir="ltr">
                    \${stakeChoices.map(a => \`<option value="\${a}" \${baseStakeUsd === a ? 'selected' : ''}>$\${a}</option>\`).join('')}
                  </select>
                </div>
                <div style="background:#0f172a;border:1px solid #1e293b;border-radius:6px;padding:3px 5px;">
                  <div style="font-size:7.6px;color:#94a3b8;font-weight:700;margin-bottom:1.5px;">⏱️ وقت الصفقة</div>
                  <select id="zad-10s-hud-tf-sel" style="width:100%;background:#020617;color:#fbbf24;border:1px solid #334155;border-radius:4px;padding:2px 3px;font-size:9px;font-family:monospace;font-weight:900;cursor:pointer;outline:none;">
                    \${SUPPORTED_TF.map(tf => \`<option value="\${tf}" \${timeframeSec === tf ? 'selected' : ''}>\${formatTfShort(tf)} (\${formatTfClock(tf)})</option>\`).join('')}
                  </select>
                </div>
              </div>

              <!-- Luxury Session Safety Checkbox for Auto-Trading (Resets to OFF on every page refresh) -->
              <label id="zad-10s-arm-card" for="zad-10s-arm-chk" style="display:flex;align-items:center;justify-content:space-between;gap:6px;padding:4.5px 6px;border-radius:7px;cursor:pointer;background:\${autoArmChecked ? 'linear-gradient(135deg,rgba(6,78,59,0.92),rgba(15,23,42,0.98))' : 'linear-gradient(135deg,rgba(15,23,42,0.98),rgba(30,41,59,0.94))'};border:1.5px solid \${autoArmChecked ? '#10b981' : 'rgba(245,158,11,0.68)'};box-shadow:\${autoArmChecked ? '0 0 10px rgba(16,185,129,0.3)' : 'inset 0 1px 0 rgba(251,191,36,0.14)'};">
                <div style="display:flex;align-items:center;gap:5px;min-width:0;">
                  <input id="zad-10s-arm-chk" type="checkbox" \${autoArmChecked ? 'checked' : ''} style="position:absolute;opacity:0;width:1px;height:1px;pointer-events:none;" />
                  <span style="width:17px;height:17px;border-radius:4px;display:flex;align-items:center;justify-content:center;flex-shrink:0;font-size:11px;font-weight:900;border:1.5px solid \${autoArmChecked ? '#6ee7b7' : '#fbbf24'};background:\${autoArmChecked ? 'linear-gradient(135deg,#10b981,#fbbf24)' : '#020617'};color:#020617;">
                    \${autoArmChecked ? '✓' : ''}
                  </span>
                  <div style="min-width:0;line-height:1.18;">
                    <div style="font-weight:900;font-size:9px;color:\${autoArmChecked ? '#6ee7b7' : '#fde68a'};white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">
                      \${autoArmChecked ? 'التداول الآلي مفعّل ✓' : 'تفعيل التداول الآلي'}
                    </div>
                    <div style="font-size:7.4px;color:\${autoArmChecked ? '#a7f3d0' : '#94a3b8'};white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">
                      \${autoArmChecked ? 'الصفقات الآلية تعمل الآن' : 'قفل أمان: معطل عند التحديث'}
                    </div>
                  </div>
                </div>
                <span style="padding:1.5px 5px;border-radius:4px;font-size:7.6px;font-weight:900;flex-shrink:0;background:\${autoArmChecked ? '#10b981' : 'rgba(245,158,11,0.16)'};color:\${autoArmChecked ? '#020617' : '#fbbf24'};border:1px solid \${autoArmChecked ? '#34d399' : 'rgba(245,158,11,0.45)'};">
                  \${autoArmChecked ? 'مفعّل' : 'آمن 🛡️'}
                </span>
              </label>

              <!-- Quick Checkmark Row: Compensation Toggle + Frame Launch Entry Timing -->
              <div style="display:grid;grid-template-columns:1fr 1fr;gap:4px;">
                <label id="zad-10s-comp-card" for="zad-10s-comp-chk" title="تعويض مدروس: ينتظر إشارة مؤكدة بعد الخسارة" style="display:flex;align-items:center;gap:4px;padding:3.5px 5px;border-radius:6px;cursor:pointer;background:\${compEnabled ? 'rgba(245,158,11,0.12)' : '#0f172a'};border:1px solid \${compEnabled ? 'rgba(245,158,11,0.6)' : '#1e293b'};">
                  <input id="zad-10s-comp-chk" type="checkbox" \${compEnabled ? 'checked' : ''} style="position:absolute;opacity:0;width:1px;height:1px;pointer-events:none;" />
                  <span style="width:14px;height:14px;border-radius:3.5px;display:flex;align-items:center;justify-content:center;flex-shrink:0;font-size:9px;font-weight:900;border:1.5px solid \${compEnabled ? '#fbbf24' : '#475569'};background:\${compEnabled ? '#fbbf24' : '#020617'};color:#020617;">
                    \${compEnabled ? '✓' : ''}
                  </span>
                  <div style="min-width:0;line-height:1.12;">
                    <div style="font-weight:800;font-size:8px;color:\${compEnabled ? '#fde68a' : '#94a3b8'};white-space:nowrap;">المضاعفات (مدروس)</div>
                    <div style="font-size:7.2px;color:\${compEnabled ? '#fbbf24' : '#94a3b8'};font-family:monospace;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;" dir="ltr">\${compEnabled ? (compStep > 0 ? '⏳ $' + nextStake : ladderText) : 'مبلغ ثابت'}</div>
                  </div>
                </label>

                <button id="zad-10s-timing-btn" title="اضغط للتبديل: فوري ← 30ث (:00/:30) ← الدقيقة 00.00 ← انطلاق الفريم" style="display:flex;flex-direction:column;justify-content:center;align-items:flex-start;padding:3.5px 5px;border-radius:6px;cursor:pointer;text-align:right;background:\${entryTiming === 'ON_MINUTE_00' ? 'rgba(245,158,11,0.16)' : entryTiming !== 'INSTANT' ? 'rgba(14,165,233,0.14)' : '#0f172a'};border:1px solid \${entryTiming === 'ON_MINUTE_00' ? 'rgba(251,191,36,0.72)' : entryTiming !== 'INSTANT' ? 'rgba(56,189,248,0.65)' : '#1e293b'};">
                  <div style="font-weight:800;font-size:8px;color:\${entryTiming === 'ON_MINUTE_00' ? '#fde68a' : entryTiming !== 'INSTANT' ? '#7dd3fc' : '#cbd5e1'};white-space:nowrap;">
                    \${getTimingTitleLabel()}
                  </div>
                  <div style="font-size:7.2px;color:\${entryTiming === 'ON_MINUTE_00' ? '#fbbf24' : entryTiming !== 'INSTANT' ? '#38bdf8' : '#64748b'};font-family:monospace;white-space:nowrap;">
                    \${getTimingSubLabel(timing10s, timingCountdownSec)}
                  </div>
                </button>
              </div>

              <div style="display:grid;grid-template-columns:1fr auto auto;gap:3.5px;">
                <button id="zad-10s-rapid-btn" title="وضع القنص المتتابع السريع لـ OTC (5ث و 10ث): يقرأ الاتجاه السريع ويدخل صفقة تلو صفقة دون توقف" style="padding:3.5px 6px;border-radius:6px;border:1px solid \${isRapidOtcActive() ? '#10b981' : rapidOtcMode ? 'rgba(245,158,11,0.55)' : '#334155'};background:\${isRapidOtcActive() ? 'linear-gradient(90deg,rgba(16,185,129,0.24),rgba(14,165,233,0.18))' : '#0f172a'};color:\${isRapidOtcActive() ? '#6ee7b7' : rapidOtcMode ? '#fde68a' : '#94a3b8'};font-size:8px;font-weight:900;cursor:pointer;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;text-align:right;">
                  \${isRapidOtcActive() ? '⚡ قنص OTC متتابع: نشط ♾️' : rapidOtcMode ? '⚡ قنص OTC (فعّل 5ث/10ث)' : '⚡ قنص OTC متتابع: متوقف'}
                </button>
                <button id="zad-10s-q5" title="تشغيل سريع لفريم 5 ثوانٍ مع الدخول المتتابع" style="padding:3.5px 6px;border-radius:6px;border:1px solid \${timeframeSec === 5 ? '#fbbf24' : '#334155'};background:\${timeframeSec === 5 ? '#f59e0b' : '#1e293b'};color:\${timeframeSec === 5 ? '#020617' : '#e2e8f0'};font-size:8.5px;font-weight:900;font-family:monospace;cursor:pointer;">5ث</button>
                <button id="zad-10s-q10" title="تشغيل سريع لفريم 10 ثوانٍ مع الدخول المتتابع" style="padding:3.5px 6px;border-radius:6px;border:1px solid \${timeframeSec === 10 ? '#fbbf24' : '#334155'};background:\${timeframeSec === 10 ? '#f59e0b' : '#1e293b'};color:\${timeframeSec === 10 ? '#020617' : '#e2e8f0'};font-size:8.5px;font-weight:900;font-family:monospace;cursor:pointer;">10ث</button>
              </div>

              <div style="display:grid;grid-template-columns:1fr 1fr;gap:4px;">
                <button id="zad-10s-toggle-run" style="padding:3px 5px;border-radius:6px;border:1px solid \${isRunning ? 'rgba(16,185,129,0.55)' : '#334155'};font-weight:800;font-size:8px;cursor:pointer;background:\${isRunning ? 'rgba(16,185,129,0.14)' : '#1e293b'};color:\${isRunning ? '#6ee7b7' : '#cbd5e1'};white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">
                  \${isRunning ? '▶️ تحليل الشارت 24/7' : '⏸️ متوقف مؤقتاً'}
                </button>
                <button id="zad-10s-lock-cycle" title="\${profitLockMode === 'OFF' ? 'القفل ملغى (عمل مستمر بلا توقف) — اضغط لتفعيل قفل الأمان لفريم 5ث و 10ث وجميع الفريمات' : 'قفل الأمان والأرباح التلقائي (يعمل على 5ث و 10ث) — اضغط للتبديل أو إلغاء القفل'}" style="padding:3px 5px;border-radius:6px;cursor:pointer;background:\${profitLockMode === 'OFF' ? 'rgba(56,189,248,0.12)' : 'rgba(16,185,129,0.1)'};border:1px solid \${profitLockMode === 'OFF' ? 'rgba(56,189,248,0.45)' : 'rgba(16,185,129,0.45)'};font-size:8px;font-weight:800;color:\${profitLockMode === 'OFF' ? '#7dd3fc' : '#6ee7b7'};white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">
                  \${profitLockMode === 'OFF' ? '🔓 القفل ملغى (♾️)' : ('🔒 ' + PROFIT_LOCK_PRESETS[profitLockMode].short + ' (' + (sessionNetUnits > 0 ? '+' + sessionNetUnits : sessionNetUnits) + ')')}
                </button>
              </div>

              \${sessionLockNotice ? \`
                <div style="padding:5px 6px;border-radius:7px;background:\${sessionLockNotice.kind === 'STOPLOSS' ? 'rgba(127,29,29,0.58)' : 'rgba(6,78,59,0.65)'};border:1.5px solid \${sessionLockNotice.kind === 'STOPLOSS' ? '#ef4444' : '#10b981'};display:flex;flex-direction:column;gap:4px;">
                  <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:4px;">
                    <div style="min-width:0;line-height:1.2;">
                      <div style="font-weight:900;font-size:8.5px;color:\${sessionLockNotice.kind === 'STOPLOSS' ? '#fecaca' : '#6ee7b7'};">\${esc(sessionLockNotice.title)}</div>
                      <div style="font-size:7.6px;color:#e2e8f0;margin-top:1.5px;">\${esc(sessionLockNotice.detail)}</div>
                    </div>
                    <button id="zad-10s-dismiss-lock" title="إغلاق التنبيه" style="border:none;background:transparent;color:#cbd5e1;font-size:10px;cursor:pointer;padding:0 2px;flex-shrink:0;">✕</button>
                  </div>
                  <div style="display:grid;grid-template-columns:1fr 1fr;gap:4px;">
                    <button id="zad-10s-unlock-restart" style="width:100%;padding:4px 5px;border-radius:5px;border:1px solid #fbbf24;background:linear-gradient(90deg,#f59e0b,#eab308);color:#020617;font-weight:900;font-size:8px;cursor:pointer;">
                      🔓 فك القفل وإعادة العمل
                    </button>
                    <button id="zad-10s-disable-lock-resume" style="width:100%;padding:4px 5px;border-radius:5px;border:1px solid #38bdf8;background:rgba(14,165,233,0.22);color:#bae6fd;font-weight:900;font-size:8px;cursor:pointer;">
                      ♾️ إلغاء القفل والمواصلة
                    </button>
                  </div>
                </div>\` : ''}

              \${centerHtml}

              <div style="display:grid;grid-template-columns:1fr 1fr 1fr auto;gap:3.5px;text-align:center;font-size:8.8px;align-items:stretch;">
                <div style="padding:2.5px 4px;background:rgba(16,185,129,0.12);border:1px solid rgba(16,185,129,0.5);border-radius:5px;">✅ <b style="font-family:monospace;color:#fff;">\${winsCount}</b></div>
                <div style="padding:2.5px 4px;background:rgba(239,68,68,0.12);border:1px solid rgba(239,68,68,0.5);border-radius:5px;">❌ <b style="font-family:monospace;color:#fff;">\${lossesCount}</b></div>
                <div style="padding:2.5px 4px;background:rgba(245,158,11,0.12);border:1px solid rgba(245,158,11,0.5);border-radius:5px;">🎯 <b style="font-family:monospace;color:#fbbf24;">\${winRate}%</b></div>
                <button id="zad-10s-hud-reset" title="تصفير العداد والإحصائيات" style="padding:2.5px 7px;background:#1e293b;border:1px solid #334155;border-radius:5px;color:#e2e8f0;font-size:8px;font-weight:800;cursor:pointer;white-space:nowrap;">🔄 تصفير</button>
              </div>

              <div style="display:flex;justify-content:space-between;align-items:center;font-size:8px;color:#94a3b8;padding:0 2px;">
                <span>المبلغ: <b style="color:#34d399;font-family:monospace;">$\${nextStake}</b>\${compStep > 0 ? ' (تعويض ' + compStep + ')' : ''} \${sessionPeakNet > 0 ? ' · قمة +' + sessionPeakNet : ''}</span>
                <span style="color:\${expiryOk ? '#34d399' : '#fbbf24'};">\${expiryOk ? '⏱️ ' + formatTfShort(timeframeSec) + ' ✓' : '⏱️ تأكد من ' + formatTfShort(timeframeSec)}</span>
              </div>
            </div>\`}
        \`;

      if (showTools || showSettings) {
        const nextDetachedKey = JSON.stringify({
          showTools,
          showSettings,
          callFound,
          putFound,
          pinTargetMode,
          feedbackMsg,
          strategyStyle,
          entryTiming,
          timeframeSec,
          latestPriceSource,
          baseStakeUsd,
          compEnabled,
          compMultiplier,
          maxCompSteps,
          soundOn,
          profitLockMode,
          rapidOtcMode
        });
        detachedPanel.style.display = 'block';
        if (nextDetachedKey !== lastDetachedRenderKey) {
          lastDetachedRenderKey = nextDetachedKey;
          detachedPanel.innerHTML = \`
          <div style="padding:5px 8px;background:linear-gradient(90deg,#0c4a6e,#0f172a);border-bottom:1px solid #1e293b;display:flex;justify-content:space-between;align-items:center;">
            <span style="font-weight:800;color:#bae6fd;">\${showTools ? '🛠️ أدوات التثبيت والاختبار' : '⚙️ إعدادات ' + esc(BOT_NAME)}</span>
            <button id="zad-10s-det-close" style="border:none;background:transparent;color:#94a3b8;font-size:11px;cursor:pointer;">✕</button>
          </div>
          \${showTools ? \`
            <div style="padding:7px;display:flex;flex-direction:column;gap:5px;">
              <div style="display:flex;justify-content:space-between;font-size:8px;background:#050810;padding:4px 6px;border-radius:5px;border:1px solid #1e293b;color:#94a3b8;">
                <span>مصدر السعر: <b style="color:#38bdf8;">\${esc(latestPriceSource || 'جاري البحث...')}</b></span>
                <span style="font-family:monospace;color:#fbbf24;">تيك: \${tickHistory.length}</span>
              </div>
              <div style="display:flex;justify-content:space-around;font-size:8.5px;background:#090d16;padding:4px;border-radius:6px;border:1px solid #1e293b;">
                <span>🟢 CALL: <b style="color:\${callFound ? '#34d399' : '#fbbf24'};">\${callFound ? 'جاهز ✓' : 'ثبت يدوياً'}</b></span>
                <span>🔴 PUT: <b style="color:\${putFound ? '#34d399' : '#fbbf24'};">\${putFound ? 'جاهز ✓' : 'ثبت يدوياً'}</b></span>
              </div>
              <div style="display:grid;grid-template-columns:1fr 1fr;gap:4px;">
                <button id="zad-10s-pin-call" style="padding:4px;border-radius:5px;border:1px solid #10b981;background:#022c22;color:#6ee7b7;font-size:8.5px;font-weight:800;cursor:pointer;">📌 زر الشراء</button>
                <button id="zad-10s-pin-put" style="padding:4px;border-radius:5px;border:1px solid #ef4444;background:#450a0a;color:#fca5a5;font-size:8.5px;font-weight:800;cursor:pointer;">📌 زر البيع</button>
                <button id="zad-10s-pin-price" style="padding:4px;border-radius:5px;border:1px solid #38bdf8;background:#0c4a6e;color:#bae6fd;font-size:8.5px;font-weight:800;cursor:pointer;">📌 مؤشر السعر</button>
                <button id="zad-10s-pin-amt" style="padding:4px;border-radius:5px;border:1px solid #fbbf24;background:#451a03;color:#fde68a;font-size:8.5px;font-weight:800;cursor:pointer;">📌 حقل المبلغ</button>
              </div>
              <div style="display:grid;grid-template-columns:1fr 1fr;gap:4px;">
                <button id="zad-10s-test-call" style="padding:4px;border-radius:5px;border:1px solid #10b981;background:#064e3b;color:#fff;font-size:9px;font-weight:800;cursor:pointer;">🟢 اختبار CALL</button>
                <button id="zad-10s-test-put" style="padding:4px;border-radius:5px;border:1px solid #ef4444;background:#7f1d1d;color:#fff;font-size:9px;font-weight:800;cursor:pointer;">🔴 اختبار PUT</button>
              </div>
              <div style="display:grid;grid-template-columns:1fr 1fr;gap:4px;">
                <button id="zad-10s-reset-stats" style="padding:4px;border-radius:5px;border:1px solid #334155;background:#1e293b;color:#cbd5e1;font-size:8.5px;font-weight:700;cursor:pointer;">🔄 تصفير الإحصائيات</button>
                <button id="zad-10s-test-win" style="padding:4px;border-radius:5px;border:1px solid #10b981;background:#064e3b;color:#fde68a;font-size:8.5px;font-weight:800;cursor:pointer;">🏆 تجربة WIN 🎉</button>
              </div>
              \${pinTargetMode ? '<div style="padding:4px;background:rgba(245,158,11,0.18);border:1px solid #f59e0b;border-radius:5px;color:#fde68a;text-align:center;">⏳ اضغط الآن على العنصر المطلوب في كيوتكس...</div>' : ''}
              \${feedbackMsg ? '<div style="padding:4px;background:rgba(16,185,129,0.16);border:1px solid #10b981;border-radius:5px;color:#6ee7b7;text-align:center;">' + esc(feedbackMsg) + '</div>' : ''}
            </div>
          \` : \`
            <div style="padding:7px;display:flex;flex-direction:column;gap:5px;font-size:9px;">
              <div style="display:flex;justify-content:space-between;align-items:center;">
                <span style="color:#cbd5e1;">فريم التداول:</span>
                <select id="zad-10s-sel-tf" style="background:#020617;color:#fbbf24;border:1px solid #334155;border-radius:4px;padding:2px 4px;font-size:9px;font-family:monospace;">
                  \${SUPPORTED_TF.map(tf => \`<option value="\${tf}" \${timeframeSec === tf ? 'selected' : ''}>\${formatTfShort(tf)} (\${formatTfClock(tf)})</option>\`).join('')}
                </select>
              </div>
              <div style="display:flex;justify-content:space-between;align-items:center;">
                <span style="color:#cbd5e1;">الاستراتيجية:</span>
                <select id="zad-10s-sel-strat" style="background:#020617;color:#38bdf8;border:1px solid #334155;border-radius:4px;padding:2px 4px;font-size:9px;">
                  <option value="BALANCED" \${strategyStyle === 'BALANCED' ? 'selected' : ''}>توازن ذكي (زخم+ارتداد)</option>
                  <option value="MOMENTUM" \${strategyStyle === 'MOMENTUM' ? 'selected' : ''}>اندفاع وزخم سريع</option>
                  <option value="REVERSAL" \${strategyStyle === 'REVERSAL' ? 'selected' : ''}>ارتداد قمم وقيعان</option>
                </select>
              </div>
              <div style="display:flex;justify-content:space-between;align-items:center;">
                <span style="color:#cbd5e1;">توقيت الدخول:</span>
                <select id="zad-10s-sel-timing" style="background:#020617;color:#7dd3fc;border:1px solid #334155;border-radius:4px;padding:2px 4px;font-size:9px;">
                  <option value="INSTANT" \${entryTiming === 'INSTANT' ? 'selected' : ''}>فوري عند الإشارة ⚡</option>
                  <option value="ON_30S_MARK" \${entryTiming === 'ON_30S_MARK' ? 'selected' : ''}>أول / نهاية 30ث (:00 / :30) ⏱️</option>
                  <option value="ON_MINUTE_00" \${entryTiming === 'ON_MINUTE_00' ? 'selected' : ''}>الدقيقة مع 00.00 🎯</option>
                  <option value="ON_10S_MARK" \${entryTiming === 'ON_10S_MARK' ? 'selected' : ''}>مع انطلاق \${formatTfShort(timeframeSec)} 🕒</option>
                </select>
              </div>
              <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;">
                <span style="color:#cbd5e1;white-space:nowrap;">المبلغ ($):</span>
                <div style="display:flex;flex-wrap:wrap;justify-content:flex-end;gap:3px;">
                  \${[1, 2, 3, 4, 5, 10, 20, 50].map(a => \`<button class="zad-10s-stake" data-amt="\${a}" style="padding:2px 5px;border-radius:4px;border:none;font-family:monospace;font-weight:800;cursor:pointer;background:\${baseStakeUsd === a ? '#10b981' : '#1e293b'};color:\${baseStakeUsd === a ? '#020617' : '#cbd5e1'};">$\${a}</button>\`).join('')}
                </div>
              </div>
              <div style="display:flex;justify-content:space-between;align-items:center;">
                <span style="color:#cbd5e1;">تعويض مدروس عند الخسارة:</span>
                <button id="zad-10s-tog-comp" style="padding:2px 7px;border-radius:4px;border:none;font-weight:800;cursor:pointer;background:\${compEnabled ? '#10b981' : '#334155'};color:\${compEnabled ? '#020617' : '#cbd5e1'};">\${compEnabled ? 'مفعّل ✓' : 'معطّل'}</button>
              </div>
              <div style="display:flex;justify-content:space-between;align-items:center;">
                <span style="color:#cbd5e1;">معامل التعويض:</span>
                <div style="display:flex;gap:3px;">
                  \${[1, 1.5, 2, 2.2].map(m => \`<button class="zad-10s-mult" data-m="\${m}" style="padding:2px 5px;border-radius:4px;border:none;font-family:monospace;font-weight:800;cursor:pointer;background:\${compMultiplier === m ? '#fbbf24' : '#1e293b'};color:\${compMultiplier === m ? '#020617' : '#cbd5e1'};">×\${m}</button>\`).join('')}
                </div>
              </div>
              <div style="display:flex;justify-content:space-between;align-items:center;">
                <span style="color:#cbd5e1;">مراحل المضاعفة:</span>
                <div style="display:flex;gap:3px;">
                  \${[1, 2, 3, 4].map(st => \`<button class="zad-10s-steps" data-st="\${st}" style="padding:2px 6px;border-radius:4px;border:none;font-family:monospace;font-weight:800;cursor:pointer;background:\${maxCompSteps === st ? '#38bdf8' : '#1e293b'};color:\${maxCompSteps === st ? '#020617' : '#cbd5e1'};">\${st === 1 ? 'مضاعفتان' : (st + 1) + ' صفقات'}</button>\`).join('')}
                </div>
              </div>
              <div style="padding:3px 6px;border-radius:5px;background:#090d16;border:1px solid #1e293b;display:flex;justify-content:space-between;align-items:center;font-size:8.5px;">
                <span style="color:#94a3b8;">التسلسل الفعلي:</span>
                <span style="color:#fbbf24;font-family:monospace;font-weight:800;" dir="ltr">\${compEnabled ? ladderText : '$' + baseStakeUsd + ' (ثابت)'}</span>
              </div>
              <div style="display:flex;justify-content:space-between;align-items:center;">
                <span style="color:#cbd5e1;">قفل الأمان والأرباح (5ث/10ث+):</span>
                <select id="zad-10s-sel-lock" style="background:#020617;color:#6ee7b7;border:1px solid #334155;border-radius:4px;padding:2px 4px;font-size:9px;">
                  <option value="BALANCED" \${profitLockMode === 'BALANCED' ? 'selected' : ''}>🔒 متوازن (+5 صافي + قفل متحرك)</option>
                  <option value="FAST" \${profitLockMode === 'FAST' ? 'selected' : ''}>🔒 سريع (+3 صافي + قفل متحرك)</option>
                  <option value="TRAILING" \${profitLockMode === 'TRAILING' ? 'selected' : ''}>🔒 مفتوح بحماية القمة</option>
                  <option value="OFF" \${profitLockMode === 'OFF' ? 'selected' : ''}>🔓 إلغاء القفل (عمل مستمر بلا توقف)</option>
                </select>
              </div>
              <div style="display:flex;justify-content:space-between;align-items:center;">
                <span style="color:#cbd5e1;">قنص OTC متتابع (5ث/10ث):</span>
                <button id="zad-10s-tog-rapid" style="padding:2px 7px;border-radius:4px;border:none;font-weight:800;cursor:pointer;background:\${rapidOtcMode ? '#10b981' : '#334155'};color:\${rapidOtcMode ? '#020617' : '#cbd5e1'};">\${rapidOtcMode ? '⚡ مفعّل ✓' : 'معطّل'}</button>
              </div>
              <div style="display:flex;justify-content:space-between;align-items:center;">
                <span style="color:#cbd5e1;">التنبيه الصوتي:</span>
                <button id="zad-10s-tog-sound" style="padding:2px 7px;border-radius:4px;border:none;font-weight:800;cursor:pointer;background:#1e293b;color:\${soundOn ? '#38bdf8' : '#64748b'};">\${soundOn ? '🔔 مفعّل' : '🔕 صامت'}</button>
              </div>
              <div style="padding:4px 6px;border-radius:5px;background:#090d16;border:1px solid #1e293b;display:flex;justify-content:space-between;align-items:center;gap:6px;font-size:8.2px;">
                <span style="color:#6ee7b7;font-weight:800;">🔑 \${esc(licenseState.memberLabel || 'مرخّص')} (\${licenseState.daysLeft} يوم)</span>
                <div style="display:flex;gap:3px;">
                  <button id="zad-10s-recheck-lic" style="padding:2px 5px;border-radius:4px;border:1px solid #334155;background:#1e293b;color:#38bdf8;font-size:8px;font-weight:800;cursor:pointer;">🔄 فحص</button>
                  <button id="zad-10s-logout-lic" style="padding:2px 5px;border-radius:4px;border:1px solid rgba(239,68,68,0.45);background:rgba(127,29,29,0.35);color:#fca5a5;font-size:8px;font-weight:800;cursor:pointer;">🔒 قفل</button>
                </div>
              </div>
            </div>
          \`}
        \`;
          positionDetachedPanel();

          const bDetClose = detachedPanel.querySelector('#zad-10s-det-close');
          if (bDetClose) bDetClose.onclick = () => { showTools = false; showSettings = false; lastDetachedRenderKey = ''; renderHud(); };

          const pCall = detachedPanel.querySelector('#zad-10s-pin-call');
          if (pCall) pCall.onclick = () => { pinTargetMode = 'CALL'; renderHud(); };
          const pPut = detachedPanel.querySelector('#zad-10s-pin-put');
          if (pPut) pPut.onclick = () => { pinTargetMode = 'PUT'; renderHud(); };
          const pPrice = detachedPanel.querySelector('#zad-10s-pin-price');
          if (pPrice) pPrice.onclick = () => { pinTargetMode = 'PRICE'; renderHud(); };
          const pAmt = detachedPanel.querySelector('#zad-10s-pin-amt');
          if (pAmt) pAmt.onclick = () => { pinTargetMode = 'AMOUNT'; renderHud(); };
          const tCall = detachedPanel.querySelector('#zad-10s-test-call');
          if (tCall) tCall.onclick = () => {
            const ok = simulateRealClick(findTradeButton('CALL'));
            feedbackMsg = ok ? '✅ تم النقر على CALL بنجاح' : '⚠️ لم يتم العثور على زر CALL';
            renderHud();
          };
          const tPut = detachedPanel.querySelector('#zad-10s-test-put');
          if (tPut) tPut.onclick = () => {
            const ok = simulateRealClick(findTradeButton('PUT'));
            feedbackMsg = ok ? '✅ تم النقر على PUT بنجاح' : '⚠️ لم يتم العثور على زر PUT';
            renderHud();
          };
          const bRst = detachedPanel.querySelector('#zad-10s-reset-stats');
          if (bRst) bRst.onclick = () => {
            winsCount = 0; lossesCount = 0; drawsCount = 0; compStep = 0; pendingCompAtMs = 0;
            resetArmedSessionCounters();
            writeStore('winsCount', 0); writeStore('lossesCount', 0); writeStore('drawsCount', 0);
            applyStakeToQuotex(baseStakeUsd);
            feedbackMsg = '✅ تم تصفير الإحصائيات والعودة للمبلغ الأساسي';
            renderHud();
          };
          const bTestWin = detachedPanel.querySelector('#zad-10s-test-win');
          if (bTestWin) bTestWin.onclick = () => {
            playBeep('win');
            triggerWinBurstEffect('+$' + (Math.round(baseStakeUsd * 0.85 * 100) / 100));
          };

          const selTf = detachedPanel.querySelector('#zad-10s-sel-tf');
          if (selTf) selTf.onchange = () => {
            const nextTf = Math.round(Number(selTf.value) || 10);
            if (SUPPORTED_TF.includes(nextTf)) {
              timeframeSec = nextTf;
              lastEntered10sBucket = -1;
              writeStore('timeframeSec', timeframeSec);
              rebuildMicroBars();
              ensure10sExpiryOnQuotex();
              renderHud();
            }
          };
          const selStrat = detachedPanel.querySelector('#zad-10s-sel-strat');
          if (selStrat) selStrat.onchange = () => { strategyStyle = selStrat.value; writeStore('strategyStyle', strategyStyle); renderHud(); };
          const selTiming = detachedPanel.querySelector('#zad-10s-sel-timing');
          if (selTiming) selTiming.onchange = () => {
            entryTiming = VALID_ENTRY_TIMING_MODES.includes(selTiming.value) ? selTiming.value : 'INSTANT';
            lastEntered10sBucket = -1;
            writeStore('entryTiming', entryTiming);
            renderHud();
          };
          const selLock = detachedPanel.querySelector('#zad-10s-sel-lock');
          if (selLock) selLock.onchange = () => {
            profitLockMode = PROFIT_LOCK_PRESETS[selLock.value] ? selLock.value : 'BALANCED';
            writeStore('profitLockMode', profitLockMode);
            renderHud();
          };
          detachedPanel.querySelectorAll('.zad-10s-stake').forEach(btn => {
            btn.onclick = () => {
              baseStakeUsd = Math.max(1, Number(btn.getAttribute('data-amt')) || 1);
              compStep = 0;
              pendingCompAtMs = 0;
              writeStore('baseStakeUsd', baseStakeUsd);
              applyStakeToQuotex(baseStakeUsd);
              renderHud();
            };
          });
          const bComp = detachedPanel.querySelector('#zad-10s-tog-comp');
          if (bComp) bComp.onclick = () => { compEnabled = !compEnabled; writeStore('compEnabled', compEnabled); if (!compEnabled) { compStep = 0; pendingCompAtMs = 0; applyStakeToQuotex(baseStakeUsd); } renderHud(); };
          detachedPanel.querySelectorAll('.zad-10s-mult').forEach(btn => {
            btn.onclick = () => { compMultiplier = Number(btn.getAttribute('data-m')) || 2; writeStore('compMultiplier', compMultiplier); renderHud(); };
          });
          detachedPanel.querySelectorAll('.zad-10s-steps').forEach(btn => {
            btn.onclick = () => { maxCompSteps = Math.min(6, Math.max(1, Number(btn.getAttribute('data-st')) || 1)); writeStore('maxCompSteps', maxCompSteps); renderHud(); };
          });
          const bRapidSet = detachedPanel.querySelector('#zad-10s-tog-rapid');
          if (bRapidSet) bRapidSet.onclick = () => {
            rapidOtcMode = !rapidOtcMode;
            writeStore('rapidOtcMode', rapidOtcMode);
            if (rapidOtcMode) {
              if (timeframeSec > 10) {
                timeframeSec = 10;
                writeStore('timeframeSec', 10);
                rebuildMicroBars();
                ensure10sExpiryOnQuotex();
              }
              if (entryTiming !== 'INSTANT') {
                entryTiming = 'INSTANT';
                writeStore('entryTiming', 'INSTANT');
              }
              cooldownUntilMs = 0;
              if (pendingCompAtMs > Date.now() + 350) pendingCompAtMs = Date.now() + 320;
            }
            renderHud();
          };
          const bSound = detachedPanel.querySelector('#zad-10s-tog-sound');
          if (bSound) bSound.onclick = () => { soundOn = !soundOn; writeStore('soundOn', soundOn); renderHud(); };
          const bRecheckLic = detachedPanel.querySelector('#zad-10s-recheck-lic');
          if (bRecheckLic) bRecheckLic.onclick = () => { verifyLicenseNow(true).then(() => renderHud()); };
          const bLogoutLic = detachedPanel.querySelector('#zad-10s-logout-lic');
          if (bLogoutLic) bLogoutLic.onclick = () => {
            licenseKey = '';
            writeStore('licenseKey', '');
            showSettings = false;
            showEntrySplash = true;
            revokeLicenseLocally('تم تسجيل الخروج من المفتاح — أدخل مفتاح تفعيل جديد', false);
            renderHud();
          };
        }
      } else {
        lastDetachedRenderKey = '';
        detachedPanel.style.display = 'none';
      }

      const hdr = root.querySelector('#zad-10s-hdr');
      if (hdr) attachDrag(hdr);
      const minBody = root.querySelector('#zad-10s-min-body');
      if (minBody) attachDrag(minBody);
      const bMin = root.querySelector('#zad-10s-btn-min');
      if (bMin) bMin.onclick = () => { clearHudPointerDown(); lastHudTouchAtMs = 0; minimized = !minimized; writeStore('minimized', minimized); renderHud(); applyDragTransform(); positionDetachedPanel(); };
      const bTools = root.querySelector('#zad-10s-btn-tools');
      if (bTools) bTools.onclick = () => { clearHudPointerDown(); lastHudTouchAtMs = 0; showTools = !showTools; if (showTools) showSettings = false; renderHud(); };
      const bSet = root.querySelector('#zad-10s-btn-set');
      if (bSet) bSet.onclick = () => { clearHudPointerDown(); lastHudTouchAtMs = 0; showSettings = !showSettings; if (showSettings) showTools = false; renderHud(); };
      const bKeyQuick = root.querySelector('#zad-10s-key-quick-btn');
      if (bKeyQuick) bKeyQuick.onclick = () => { clearHudPointerDown(); lastHudTouchAtMs = 0; showSettings = !showSettings; if (showSettings) showTools = false; renderHud(); };
      const bRapid = root.querySelector('#zad-10s-rapid-btn');
      if (bRapid) bRapid.onclick = () => {
        lastHudTouchAtMs = 0;
        if (rapidOtcMode && timeframeSec > 10) {
          timeframeSec = 10;
          writeStore('timeframeSec', 10);
          rebuildMicroBars();
          ensure10sExpiryOnQuotex();
        } else {
          rapidOtcMode = !rapidOtcMode;
          writeStore('rapidOtcMode', rapidOtcMode);
        }
        if (rapidOtcMode) {
          entryTiming = 'INSTANT';
          writeStore('entryTiming', 'INSTANT');
          lastEntered10sBucket = -1;
          cooldownUntilMs = 0;
          if (pendingCompAtMs > Date.now() + 350) pendingCompAtMs = Date.now() + 320;
        }
        renderHud();
      };
      const switchQuickTf = (sec) => {
        lastHudTouchAtMs = 0;
        timeframeSec = sec;
        rapidOtcMode = true;
        entryTiming = 'INSTANT';
        lastEntered10sBucket = -1;
        cooldownUntilMs = 0;
        writeStore('timeframeSec', sec);
        writeStore('rapidOtcMode', true);
        writeStore('entryTiming', 'INSTANT');
        rebuildMicroBars();
        ensure10sExpiryOnQuotex();
        renderHud();
      };
      const bQ5 = root.querySelector('#zad-10s-q5');
      if (bQ5) bQ5.onclick = () => switchQuickTf(5);
      const bQ10 = root.querySelector('#zad-10s-q10');
      if (bQ10) bQ10.onclick = () => switchQuickTf(10);
      const bRun = root.querySelector('#zad-10s-toggle-run');
      if (bRun) bRun.onclick = () => { lastHudTouchAtMs = 0; isRunning = !isRunning; writeStore('isRunning', isRunning); renderHud(); };
      const bLockCycle = root.querySelector('#zad-10s-lock-cycle');
      if (bLockCycle) bLockCycle.onclick = () => {
        lastHudTouchAtMs = 0;
        const idx = PROFIT_LOCK_ORDER.indexOf(profitLockMode);
        profitLockMode = PROFIT_LOCK_ORDER[(idx + 1) % PROFIT_LOCK_ORDER.length];
        if (profitLockMode === 'OFF') sessionLockNotice = null;
        writeStore('profitLockMode', profitLockMode);
        renderHud();
      };
      const bDismissLock = root.querySelector('#zad-10s-dismiss-lock');
      if (bDismissLock) bDismissLock.onclick = () => {
        lastHudTouchAtMs = 0;
        sessionLockNotice = null;
        renderHud();
      };
      const bUnlockRestart = root.querySelector('#zad-10s-unlock-restart');
      if (bUnlockRestart) bUnlockRestart.onclick = (ev) => {
        lastHudTouchAtMs = 0;
        const trusted = !ev || ev.isTrusted !== false;
        if (!trusted) return;
        resetArmedSessionCounters();
        compStep = 0;
        compRetryCount = 0;
        pendingCompAtMs = 0;
        cooldownUntilMs = 0;
        isRunning = true;
        writeStore('isRunning', true);
        autoArmChecked = true;
        autoArmUserConfirmed = true;
        applyStakeToQuotex(baseStakeUsd);
        playBeep('open');
        renderHud();
      };
      const bDisableLockResume = root.querySelector('#zad-10s-disable-lock-resume');
      if (bDisableLockResume) bDisableLockResume.onclick = (ev) => {
        lastHudTouchAtMs = 0;
        const trusted = !ev || ev.isTrusted !== false;
        if (!trusted) return;
        profitLockMode = 'OFF';
        writeStore('profitLockMode', 'OFF');
        resetArmedSessionCounters();
        compStep = 0;
        compRetryCount = 0;
        pendingCompAtMs = 0;
        cooldownUntilMs = 0;
        isRunning = true;
        writeStore('isRunning', true);
        autoArmChecked = true;
        autoArmUserConfirmed = true;
        applyStakeToQuotex(baseStakeUsd);
        playBeep('open');
        renderHud();
      };
      const bHudReset = root.querySelector('#zad-10s-hud-reset');
      if (bHudReset) bHudReset.onclick = () => {
        lastHudTouchAtMs = 0;
        winsCount = 0; lossesCount = 0; drawsCount = 0;
        compStep = 0; compRetryCount = 0; pendingCompAtMs = 0;
        resetArmedSessionCounters();
        writeStore('winsCount', 0); writeStore('lossesCount', 0); writeStore('drawsCount', 0);
        applyStakeToQuotex(baseStakeUsd);
        renderHud();
      };
      const chkArm = root.querySelector('#zad-10s-arm-chk');
      if (chkArm) {
        chkArm.onchange = (ev) => {
          lastHudTouchAtMs = 0;
          try { if (typeof chkArm.blur === 'function') chkArm.blur(); } catch (_) {}
          const trusted = !ev || ev.isTrusted !== false;
          const nextChecked = Boolean(chkArm.checked && trusted);
          if (nextChecked && !isKernelLive()) {
            autoArmChecked = false;
            autoArmUserConfirmed = false;
            showEntrySplash = true;
            verifyLicenseNow(true);
            renderHud();
            return;
          }
          autoArmChecked = nextChecked;
          autoArmUserConfirmed = nextChecked;
          if (!autoArmChecked) {
            pendingCompAtMs = 0;
            compRetryCount = 0;
          } else {
            if (sessionLockNotice) {
              resetArmedSessionCounters();
            }
            playBeep('open');
            // Refresh license silently in background without blocking immediate toggle feedback
            if (Date.now() - licenseState.lastAttemptAtMs > 12000) {
              verifyLicenseNow(false);
            }
          }
          if (licenseState.verified) {
            setTimeout(() => { sendPresenceHeartbeat(false); }, 60);
          }
          renderHud();
        };
      }
      const hudTfSel = root.querySelector('#zad-10s-hud-tf-sel');
      if (hudTfSel) {
        const holdTfOpen = () => { hudSelectActiveUntilMs = Date.now() + 8000; };
        hudTfSel.onmousedown = holdTfOpen;
        hudTfSel.ontouchstart = holdTfOpen;
        hudTfSel.onfocus = holdTfOpen;
        hudTfSel.onblur = () => { hudSelectActiveUntilMs = 0; };
        hudTfSel.onchange = () => {
          hudSelectActiveUntilMs = 0;
          lastHudTouchAtMs = 0;
          const nextTf = Math.round(Number(hudTfSel.value) || 10);
          if (SUPPORTED_TF.includes(nextTf)) {
            timeframeSec = nextTf;
            lastEntered10sBucket = -1;
            writeStore('timeframeSec', timeframeSec);
            rebuildMicroBars();
            ensure10sExpiryOnQuotex();
            renderHud();
          }
        };
      }
      const hudStakeSel = root.querySelector('#zad-10s-hud-stake-sel');
      if (hudStakeSel) {
        const holdStakeOpen = () => { hudSelectActiveUntilMs = Date.now() + 8000; };
        hudStakeSel.onmousedown = holdStakeOpen;
        hudStakeSel.ontouchstart = holdStakeOpen;
        hudStakeSel.onfocus = holdStakeOpen;
        hudStakeSel.onblur = () => { hudSelectActiveUntilMs = 0; };
        hudStakeSel.onchange = () => {
          hudSelectActiveUntilMs = 0;
          lastHudTouchAtMs = 0;
          baseStakeUsd = Math.max(1, Number(hudStakeSel.value) || 1);
          compStep = 0;
          pendingCompAtMs = 0;
          writeStore('baseStakeUsd', baseStakeUsd);
          applyStakeToQuotex(baseStakeUsd);
          renderHud();
        };
      }
      const chkComp = root.querySelector('#zad-10s-comp-chk');
      if (chkComp) {
        chkComp.onchange = () => {
          lastHudTouchAtMs = 0;
          try { if (typeof chkComp.blur === 'function') chkComp.blur(); } catch (_) {}
          compEnabled = Boolean(chkComp.checked);
          writeStore('compEnabled', compEnabled);
          if (!compEnabled) {
            compStep = 0;
            pendingCompAtMs = 0;
            applyStakeToQuotex(baseStakeUsd);
          }
          renderHud();
        };
      }
      const bTiming = root.querySelector('#zad-10s-timing-btn');
      if (bTiming) {
        bTiming.onclick = () => {
          lastHudTouchAtMs = 0;
          const idx = VALID_ENTRY_TIMING_MODES.indexOf(entryTiming);
          entryTiming = VALID_ENTRY_TIMING_MODES[(idx + 1) % VALID_ENTRY_TIMING_MODES.length];
          lastEntered10sBucket = -1;
          writeStore('entryTiming', entryTiming);
          renderHud();
        };
      }
      } catch (_) {}
    }

    // Main High-Frequency 24/7 Open-Chart Reader & Continuous Multi-Frame Execution Loop
    let lastWorkerTickAt = 0;
    function run247Tick() {
      try {
        if (!root.isConnected && document.body) {
          document.body.appendChild(root);
          renderHud();
          applyDragTransform();
        }
        if (!detachedPanel.isConnected && document.body) document.body.appendChild(detachedPanel);

        // Background cloud/server license heartbeat (every 75s when armed, 4m when idle) + live presence heartbeat (every 45s)
        const nowCheckMs = Date.now();
        const licIntervalMs = autoArmChecked ? 75000 : 240000;
        if (licenseKey && !licenseState.checking && nowCheckMs - licenseState.lastAttemptAtMs >= licIntervalMs) {
          verifyLicenseNow(false);
        }
        if (licenseState.verified && nowCheckMs - licenseState.lastPresenceAtMs >= 45000) {
          sendPresenceHeartbeat(false);
        }
        if (!isBrandDomIntact()) {
          revokeLicenseLocally('⛔ تم اكتشاف تعديل في هوية أو صورة الروبوت — متوقف للحماية', false, true, false);
        }
        if (!isKernelLive()) {
          if (autoArmChecked) {
            autoArmChecked = false;
            autoArmUserConfirmed = false;
          }
          if (licenseState.lockedOut) {
            showEntrySplash = true;
          }
          if (!isDragging) renderHud();
          return;
        }

        const detectedPair = detectOpenPair();
        if (detectedPair && detectedPair !== openPairName) {
          const hadPrevPair = Boolean(openPairName && openPairName !== 'OPEN PAIR' && openPairName !== 'OTC OPEN PAIR');
          openPairName = detectedPair;
          pairSwitchedAtMs = Date.now();
          lastHydratedCandlesTs = 0;
          suitabilityLockedUntilMs = 0;
          suitabilityCandidateStatus = '';
          suitabilityCandidateStreak = 0;
          pairSuitability = {
            status: 'SCANNING',
            badge: '🔍 جاري فحص الزوج...',
            detail: 'قراءة نبض السعر السريع',
            color: '#38bdf8',
            bg: 'rgba(56,189,248,0.1)',
            border: 'rgba(56,189,248,0.35)'
          };
          if (hadPrevPair) {
            tickHistory = [];
            microBars = [];
            autoPriceEl = null;
            canvasLivePrice = null;
            canvasLiveAtMs = 0;
            domPriceTracker.clear();
            const switchDelay = isRapidOtcActive() ? 550 : 2500;
            cooldownUntilMs = Math.max(cooldownUntilMs, pairSwitchedAtMs + switchDelay);
            if (pendingCompAtMs > 0) pendingCompAtMs = Math.max(pendingCompAtMs, pairSwitchedAtMs + switchDelay);
          }
          hydratePairMemoryIfFresh(detectedPair, false);
        } else if (openPairName && openPairName !== 'OPEN PAIR' && openPairName !== 'OTC OPEN PAIR') {
          hydratePairMemoryIfFresh(openPairName, true);
        }

        const priceReading = readLivePrice(openPairName);
        const nowMs = Date.now();
        if (priceReading && Number.isFinite(priceReading.price)) {
          latestPrice = priceReading.price;
          latestPriceSource = priceReading.source;
          tickHistory.push({ price: latestPrice, ts: nowMs });
          if (tickHistory.length > 1200) tickHistory.shift();

          // Aggregate into timeframe-adaptive OHLC candles (long memory up to 120 bars for 1m–5m trend analysis)
          const bucketMs = getCandleBucketMs(timeframeSec);
          const bucketTs = Math.floor(nowMs / bucketMs) * bucketMs;
          const lastBar = microBars.length ? microBars[microBars.length - 1] : null;
          if (!lastBar || lastBar.bucketTs !== bucketTs) {
            microBars.push({
              bucketTs,
              open: latestPrice,
              high: latestPrice,
              low: latestPrice,
              close: latestPrice,
              ticks: 1
            });
            if (microBars.length > 120) microBars.shift();
          } else {
            if (latestPrice > lastBar.high) lastBar.high = latestPrice;
            if (latestPrice < lastBar.low) lastBar.low = latestPrice;
            lastBar.close = latestPrice;
            lastBar.ticks += 1;
          }
        }

        syncQuotexClockOffset();
        pairSuitability = evaluatePairSuitability();
        const rapidNow = isRapidOtcActive();
        const isPairBlockedBad = Boolean(!rapidNow && pairSuitability && pairSuitability.status === 'BAD');
        const isWaitingCompSignal = Boolean(compEnabled && compStep > 0 && pendingCompAtMs > 0);
        lastSignalEval = analyze10sStrategy(isWaitingCompSignal);
        if (isPairBlockedBad) {
          lastSignalEval = Object.assign({}, lastSignalEval, {
            direction: null,
            confidence: 0,
            reason: 'زوج أحمر 🔴 (عرضي ضيق) — تم منع الدخول لحمايتك، بدّل الزوج'
          });
        }

        // Update 2-tick anti-flicker confirmation streak for standard mode (instant in Rapid OTC 5s/10s)
        if (lastSignalEval && lastSignalEval.direction) {
          if (signalConfirmDir === lastSignalEval.direction) {
            signalConfirmStreak += 1;
          } else {
            signalConfirmDir = lastSignalEval.direction;
            signalConfirmStreak = 1;
          }
        } else {
          signalConfirmDir = null;
          signalConfirmStreak = 0;
        }

        // Safety watchdog + trade settlement once trade duration + settle buffer has elapsed
        const settleOffsetMs = rapidNow ? 550 : 700;
        if (activeTrade && nowMs >= activeTrade.endsAtMs + settleOffsetMs) {
          settleActiveTrade();
        }
        if (activeTrade && nowMs >= activeTrade.endsAtMs + Math.max(16000, Math.round((activeTrade.durationSec || 10) * 500))) {
          activeTrade = null;
        }

        if (!compEnabled) {
          compStep = 0;
          pendingCompAtMs = 0;
          compRetryCount = 0;
        }
        if (!activeTrade && compStep > 0 && pendingCompAtMs === 0) {
          compStep = 0;
          compRetryCount = 0;
        }
        if (!autoArmChecked && !activeTrade) {
          if (compStep > 0) {
            compStep = 0;
            applyStakeToQuotex(baseStakeUsd);
          }
          pendingCompAtMs = 0;
          compRetryCount = 0;
        }

        const fastTickConfirmReady = rapidNow || timeframeSec >= 30 || entryTiming !== 'INSTANT' || signalConfirmStreak >= 2;

        // Deliberate signal-confirmed compensation after loss (blocked on BAD pairs; waits for cooldown + confirmed signal)
        if (
          isRunning &&
          autoArmChecked &&
          autoArmUserConfirmed &&
          compEnabled &&
          !isPairBlockedBad &&
          !activeTrade &&
          compStep > 0 &&
          pendingCompAtMs > 0 &&
          nowMs >= pendingCompAtMs &&
          latestPrice !== null
        ) {
          const compEval = analyze10sStrategy(true);
          lastSignalEval = compEval;
          if (compEval.direction && fastTickConfirmReady) {
            const t10 = getAligned10sTiming();
            const timingReady =
              entryTiming === 'INSTANT' ||
              (t10.inLaunchWindow && t10.bucketId !== lastEntered10sBucket);
            if (timingReady) {
              if (execute10sTrade(compEval.direction, true, compEval.sigToken)) {
                lastEntered10sBucket = t10.bucketId;
                pendingCompAtMs = 0;
                compRetryCount = 0;
                signalConfirmDir = null;
                signalConfirmStreak = 0;
              } else {
                compRetryCount += 1;
                if (compRetryCount >= 3) {
                  pendingCompAtMs = 0;
                  compStep = 0;
                  compRetryCount = 0;
                  applyStakeToQuotex(baseStakeUsd);
                  cooldownUntilMs = nowMs + 1500;
                } else {
                  pendingCompAtMs = nowMs + 1000;
                }
              }
            }
          }
        } else if (
          isRunning &&
          autoArmChecked &&
          autoArmUserConfirmed &&
          !isPairBlockedBad &&
          !activeTrade &&
          compStep === 0 &&
          pendingCompAtMs === 0 &&
          nowMs >= cooldownUntilMs &&
          lastSignalEval.direction &&
          fastTickConfirmReady &&
          latestPrice !== null
        ) {
          const t10 = getAligned10sTiming();
          const timingReady =
            entryTiming === 'INSTANT' ||
            (t10.inLaunchWindow && t10.bucketId !== lastEntered10sBucket);
          if (timingReady && execute10sTrade(lastSignalEval.direction, false, lastSignalEval.sigToken)) {
            lastEntered10sBucket = t10.bucketId;
            signalConfirmDir = null;
            signalConfirmStreak = 0;
          }
        }

        if (!isDragging) renderHud();
      } catch (_) {}
    }

    // Use a background-resilient Web Worker timer (falls back cleanly to setInterval)
    let workerStarted = false;
    try {
      const workerBlob = new Blob(['setInterval(() => postMessage(1), 220);'], { type: 'text/javascript' });
      const workerUrl = URL.createObjectURL(workerBlob);
      const timerWorker = new Worker(workerUrl);
      timerWorker.onmessage = () => {
        lastWorkerTickAt = Date.now();
        run247Tick();
      };
      workerStarted = true;
    } catch (_) {}

    setInterval(() => {
      if (!workerStarted || Date.now() - lastWorkerTickAt > 600) {
        run247Tick();
      }
    }, 220);

    renderHud();
  });
})();
`;
}
