export const TEN_SECONDS_BOT_VERSION = '2.9.0';
export const TEN_SECONDS_DEFAULT_MIN_VERSION = '2.9.0';
export const TEN_SECONDS_MASTER_GATE_KEY = 'ZAD_10S_MASTER_GATE_V1';
export const TEN_SECONDS_KEY_HASH_PREFIX = 'ZAD10S_KEY:';
export const TEN_SECONDS_LOCKED_OUT_MSG = 'صلاحية المفتاح منتهية أو هناك إصدار أحدث، راجع المشرف';

export type TenSecondsLicenseStatus = 'ACTIVE' | 'PENDING' | 'BANNED';

export interface TenSecondsRuntimeMatrix {
  permit: string;
  vrGain: number;
  bbScale: number;
  rsiScale: number;
  execMask: number;
  gateCheck: number;
}

export interface TenSecondsLicenseItem {
  id: string;
  key: string;
  label: string;
  active: boolean;
  status: TenSecondsLicenseStatus;
  expiryDate: string; // YYYY-MM-DD
  deviceLockEnabled: boolean;
  boundDeviceId?: string;
  boundDeviceSeenAt?: string;
  notes?: string;
  createdAt: string;
  updatedAt: string;
}

export interface TenSecondsDeletedKeyTombstone {
  key: string;
  deletedAt: string;
}

export interface TenSecondsLicenseStorePayload {
  globalEnabled: boolean;
  minBotVersion?: string;
  updatedAt: string;
  licenses: TenSecondsLicenseItem[];
  deletedKeys?: TenSecondsDeletedKeyTombstone[];
}

export interface TenSecondsTrialRequest {
  id: string;
  name: string;
  country: string;
  brokerType: string;
  telegramUsername: string;
  telegramDelivered: boolean;
  telegramError?: string;
  createdAt: string;
}

export function cleanTenSecondsLicenseKey(raw: string): string {
  return String(raw || '')
    .replace(/[\s\u200B-\u200F\u202A-\u202E\uFEFF]+/g, '')
    .trim()
    .toUpperCase();
}

export function generateTenSecondsLicenseKey(): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const pick = (len: number) => {
    let out = '';
    for (let i = 0; i < len; i++) {
      out += chars[Math.floor(Math.random() * chars.length)];
    }
    return out;
  };
  return `ZAD10S-${pick(4)}-${pick(4)}-${pick(4)}`;
}

export function addDaysIsoDate(days: number): string {
  const d = new Date(Date.now() + Math.max(1, days) * 86400_000);
  const yyyy = d.getUTCFullYear();
  const mm = String(d.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(d.getUTCDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

export function normalizeSemverString(raw: unknown, fallback = TEN_SECONDS_DEFAULT_MIN_VERSION): string {
  const clean = String(raw || '').trim().replace(/^v/i, '');
  return /^\d+\.\d+(?:\.\d+)?$/.test(clean) ? clean : fallback;
}

export function compareSemver(aRaw: string, bRaw: string): number {
  const parse = (v: string) =>
    String(v || '0.0.0')
      .trim()
      .replace(/^v/i, '')
      .split('.')
      .slice(0, 3)
      .map((n) => Math.max(0, parseInt(n, 10) || 0));
  const [a1 = 0, a2 = 0, a3 = 0] = parse(aRaw);
  const [b1 = 0, b2 = 0, b3 = 0] = parse(bRaw);
  if (a1 !== b1) return a1 > b1 ? 1 : -1;
  if (a2 !== b2) return a2 > b2 ? 1 : -1;
  if (a3 !== b3) return a3 > b3 ? 1 : -1;
  return 0;
}

export function isBotVersionOutdated(clientVersionRaw: unknown, minVersionRaw?: unknown): boolean {
  const minVer = normalizeSemverString(minVersionRaw || TEN_SECONDS_DEFAULT_MIN_VERSION, TEN_SECONDS_DEFAULT_MIN_VERSION);
  const clientVer = String(clientVersionRaw || '').trim().replace(/^v/i, '');
  if (!clientVer) return true;
  return compareSemver(clientVer, minVer) < 0;
}

export function mergeTenSecondsLicenseStores(
  primary?: Partial<TenSecondsLicenseStorePayload> | null,
  secondary?: Partial<TenSecondsLicenseStorePayload> | null
): TenSecondsLicenseStorePayload {
  const aUpdated = String(primary?.updatedAt || '');
  const bUpdated = String(secondary?.updatedAt || '');
  const aNewer = aUpdated >= bUpdated;

  const deletedMap = new Map<string, string>();
  const collectDeleted = (arr?: TenSecondsDeletedKeyTombstone[]) => {
    if (!Array.isArray(arr)) return;
    for (const d of arr) {
      if (!d || typeof d !== 'object') continue;
      const k = cleanTenSecondsLicenseKey(String(d.key || ''));
      const dt = String(d.deletedAt || '');
      if (!k || !dt) continue;
      const prev = deletedMap.get(k);
      if (!prev || dt > prev) deletedMap.set(k, dt);
    }
  };
  collectDeleted(primary?.deletedKeys);
  collectDeleted(secondary?.deletedKeys);

  const byKey = new Map<string, TenSecondsLicenseItem>();
  const ingest = (items?: TenSecondsLicenseItem[]) => {
    if (!Array.isArray(items)) return;
    for (const rawItem of items) {
      if (!rawItem || typeof rawItem !== 'object') continue;
      const k = cleanTenSecondsLicenseKey(String(rawItem.key || ''));
      if (!k || k.length < 4) continue;
      const itemUpdated = String(rawItem.updatedAt || rawItem.createdAt || '');
      const delAt = deletedMap.get(k);
      if (delAt && itemUpdated && delAt >= itemUpdated) continue;
      if (delAt && !itemUpdated) continue;

      const prev = byKey.get(k);
      if (!prev) {
        byKey.set(k, { ...rawItem, key: k });
      } else {
        const prevUpd = String(prev.updatedAt || prev.createdAt || '');
        const winner = itemUpdated >= prevUpd ? rawItem : prev;
        const loser = itemUpdated >= prevUpd ? prev : rawItem;
        byKey.set(k, {
          ...winner,
          key: k,
          boundDeviceId: winner.boundDeviceId || loser.boundDeviceId || '',
          boundDeviceSeenAt: winner.boundDeviceSeenAt || loser.boundDeviceSeenAt || ''
        });
      }
    }
  };
  ingest(secondary?.licenses);
  ingest(primary?.licenses);

  // Pick globalEnabled & minBotVersion from whichever store has the newer timestamp
  const newerStore = aNewer ? primary : secondary;
  const olderStore = aNewer ? secondary : primary;
  const globalEnabled =
    newerStore?.globalEnabled !== undefined
      ? newerStore.globalEnabled !== false
      : olderStore?.globalEnabled !== false;
  const minBotVersion = normalizeSemverString(
    newerStore?.minBotVersion || olderStore?.minBotVersion || TEN_SECONDS_DEFAULT_MIN_VERSION,
    TEN_SECONDS_DEFAULT_MIN_VERSION
  );

  // Prune tombstones older than 45 days to stay compact
  const cutoffIso = new Date(Date.now() - 45 * 86400_000).toISOString();
  const prunedDeleted = Array.from(deletedMap.entries())
    .filter(([, deletedAt]) => deletedAt >= cutoffIso)
    .map(([key, deletedAt]) => ({ key, deletedAt }))
    .slice(-200);

  return {
    globalEnabled,
    minBotVersion,
    updatedAt: [aUpdated, bUpdated].filter(Boolean).sort().pop() || new Date().toISOString(),
    licenses: Array.from(byKey.values())
      .sort((x, y) => new Date(y.createdAt || 0).getTime() - new Date(x.createdAt || 0).getTime())
      .slice(0, 200),
    deletedKeys: prunedDeleted
  };
}

