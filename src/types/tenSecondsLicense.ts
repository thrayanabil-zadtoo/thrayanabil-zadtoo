export const TEN_SECONDS_BOT_VERSION = '2.6.0';
export const TEN_SECONDS_MASTER_GATE_KEY = 'ZAD_10S_MASTER_GATE_V1';
export const TEN_SECONDS_KEY_HASH_PREFIX = 'ZAD10S_KEY:';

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

export interface TenSecondsLicenseStorePayload {
  globalEnabled: boolean;
  updatedAt: string;
  licenses: TenSecondsLicenseItem[];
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
