/**
 * Rate Limiting Middleware (Zero External Dependency)
 * Melindungi endpoint berat PBKDF2 (Login & Reset Password) dari Brute Force / CPU Exhaustion
 * - Menggunakan req.ip (mengikuti konfigurasi Express `trust proxy`), bukan X-Forwarded-For mentah.
 * - Mendukung batas gagal login per username untuk mencegah brute-force lintas IP.
 */

import { Request, Response, NextFunction } from 'express';

interface RateLimitRecord {
  count: number;
  resetTime: number;
}

const memoryRateLimitStore = new Map<string, RateLimitRecord>();
const usernameFailureStore = new Map<string, RateLimitRecord>();

const DEFAULT_USERNAME_WINDOW_MS = 15 * 60 * 1000; // 15 menit
const DEFAULT_USERNAME_MAX_FAILURES = 5;

function normalizeRateLimitIp(req: Request): string {
  const raw = String(req.ip || req.socket.remoteAddress || '127.0.0.1').trim();
  const clean = raw.startsWith('::ffff:') ? raw.slice(7) : raw;
  return (clean || '127.0.0.1').slice(0, 45);
}

// Bersihkan data lama secara berkala setiap 5 menit (unref agar tidak menahan proses exit)
const cleanupTimer = setInterval(() => {
  const now = Date.now();
  for (const [key, record] of memoryRateLimitStore.entries()) {
    if (record.resetTime <= now) {
      memoryRateLimitStore.delete(key);
    }
  }
  for (const [key, record] of usernameFailureStore.entries()) {
    if (record.resetTime <= now) {
      usernameFailureStore.delete(key);
    }
  }
}, 5 * 60 * 1000);
if (typeof cleanupTimer.unref === 'function') {
  cleanupTimer.unref();
}

export interface RateLimitOptions {
  windowMs: number;
  maxRequests: number;
  message?: string;
  keyPrefix?: string;
}

export function createRateLimiter(options: RateLimitOptions) {
  const {
    windowMs,
    maxRequests,
    message = 'Terlalu banyak permintaan. Silakan coba beberapa saat lagi.',
    keyPrefix = 'rl'
  } = options;

  return (req: Request, res: Response, next: NextFunction) => {
    const clientIp = normalizeRateLimitIp(req);
    const storeKey = `${keyPrefix}:${clientIp}`;
    const now = Date.now();

    let record = memoryRateLimitStore.get(storeKey);

    if (!record || record.resetTime <= now) {
      record = {
        count: 1,
        resetTime: now + windowMs
      };
      memoryRateLimitStore.set(storeKey, record);
    } else {
      record.count += 1;
    }

    const remaining = Math.max(0, maxRequests - record.count);
    const retryAfterSec = Math.max(1, Math.ceil((record.resetTime - now) / 1000));

    res.setHeader('X-RateLimit-Limit', maxRequests);
    res.setHeader('X-RateLimit-Remaining', remaining);
    res.setHeader('X-RateLimit-Reset', Math.ceil(record.resetTime / 1000));

    if (record.count > maxRequests) {
      res.setHeader('Retry-After', retryAfterSec);
      return res.status(429).json({
        success: false,
        message,
        retryAfter: retryAfterSec
      });
    }

    next();
  };
}

function normalizeUsernameKey(username: string): string {
  return String(username || '').trim().toLowerCase().slice(0, 128);
}

/**
 * Periksa apakah username sedang dikunci akibat gagal login berulang.
 */
export function checkUsernameLoginLock(
  username: string,
  maxFailures = DEFAULT_USERNAME_MAX_FAILURES
): { locked: boolean; retryAfterSec: number } {
  const key = normalizeUsernameKey(username);
  if (!key) return { locked: false, retryAfterSec: 0 };

  const record = usernameFailureStore.get(key);
  const now = Date.now();
  if (!record || record.resetTime <= now) {
    if (record) usernameFailureStore.delete(key);
    return { locked: false, retryAfterSec: 0 };
  }

  if (record.count >= maxFailures) {
    return {
      locked: true,
      retryAfterSec: Math.max(1, Math.ceil((record.resetTime - now) / 1000))
    };
  }
  return { locked: false, retryAfterSec: 0 };
}

/**
 * Catat kegagalan login untuk username tertentu.
 */
export function recordUsernameLoginFailure(
  username: string,
  windowMs = DEFAULT_USERNAME_WINDOW_MS
): void {
  const key = normalizeUsernameKey(username);
  if (!key) return;

  const now = Date.now();
  const record = usernameFailureStore.get(key);
  if (!record || record.resetTime <= now) {
    usernameFailureStore.set(key, { count: 1, resetTime: now + windowMs });
  } else {
    record.count += 1;
  }
}

/**
 * Bersihkan penghitung gagal login saat pengguna berhasil masuk.
 */
export function clearUsernameLoginFailures(username: string): void {
  const key = normalizeUsernameKey(username);
  if (key) {
    usernameFailureStore.delete(key);
  }
}
