const STORAGE_KEY = 'zd_privacy_lock_config_v1';
const SESSION_LOCKED_KEY = 'zd_privacy_is_locked_v1';

export interface PrivacyLockConfig {
  enabled: boolean;
  passwordHash: string;
  timeoutMinutes: number;
}

export const DEFAULT_PRIVACY_CONFIG: PrivacyLockConfig = {
  enabled: false,
  passwordHash: '',
  timeoutMinutes: 5,
};

export async function hashPrivacyPassword(password: string): Promise<string> {
  const enc = new TextEncoder();
  const salt = 'zidong_direct_privacy_salt_2026_';
  const data = enc.encode(salt + password);
  if (window.crypto?.subtle) {
    const buf = await window.crypto.subtle.digest('SHA-256', data);
    return Array.from(new Uint8Array(buf))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
  }
  let hash = 5381;
  for (let i = 0; i < password.length; i++) {
    hash = (hash * 33) ^ password.charCodeAt(i);
  }
  return String(hash >>> 0);
}

export function readPrivacyLockConfig(): PrivacyLockConfig {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULT_PRIVACY_CONFIG;
    const parsed = JSON.parse(raw) as Partial<PrivacyLockConfig>;
    return {
      enabled: Boolean(parsed.enabled),
      passwordHash: String(parsed.passwordHash || ''),
      timeoutMinutes: typeof parsed.timeoutMinutes === 'number' && parsed.timeoutMinutes > 0 ? parsed.timeoutMinutes : 5,
    };
  } catch {
    return DEFAULT_PRIVACY_CONFIG;
  }
}

export function savePrivacyLockConfig(config: PrivacyLockConfig): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(config));
  } catch {
    // localStorage optional
  }
}

export function isSessionLocked(): boolean {
  try {
    return sessionStorage.getItem(SESSION_LOCKED_KEY) === 'true';
  } catch {
    return false;
  }
}

export function setSessionLocked(locked: boolean): void {
  try {
    if (locked) {
      sessionStorage.setItem(SESSION_LOCKED_KEY, 'true');
    } else {
      sessionStorage.removeItem(SESSION_LOCKED_KEY);
    }
  } catch {
    // sessionStorage optional
  }
}
