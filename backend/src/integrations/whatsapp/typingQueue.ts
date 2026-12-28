/**
 * WhatsApp Human Typing Simulation (60-84 WPM), Safe URL Validation,
 * OTP Redaction, and Serialized FIFO Background Delivery Queue.
 */

import dns from 'dns/promises';
import net from 'net';
import { getErrorMessage } from '../../utils/errorUtils';

export const DEFAULT_TYPING_MIN_WPM = 60;
export const DEFAULT_TYPING_MAX_WPM = 84;
export const MIN_TYPING_SECONDS = 2;
export const MAX_OTP_TYPING_SECONDS = 45;
export const MAX_GENERAL_TYPING_SECONDS = 60;
export const DEFAULT_INTER_MESSAGE_MIN_MS = 2000;
export const DEFAULT_INTER_MESSAGE_MAX_MS = 4000;

export interface TypingPlan {
  wordCount: number;
  wpm: number;
  durationSeconds: number;
  durationMs: number;
}

/**
 * Count human-readable words in a WhatsApp message.
 * Falls back to character-based estimate (5 chars/word) if message has very few spaces.
 */
export function countMessageWords(text: string): number {
  const cleaned = String(text || '').trim();
  if (!cleaned) return 0;
  const whitespaceWords = cleaned.split(/\s+/).filter(Boolean).length;
  const charEstimate = Math.ceil(cleaned.length / 5);
  return Math.max(1, Math.min(Math.max(whitespaceWords, Math.round(charEstimate * 0.7)), Math.max(whitespaceWords, charEstimate)));
}

/**
 * Calculate realistic human typing duration at 60-84 words per minute (60-80+ WPM).
 */
export function calculateTypingSimulation(
  text: string,
  options?: {
    isOtp?: boolean;
    minWpm?: number;
    maxWpm?: number;
    maxDurationSeconds?: number;
    randomFn?: () => number;
  }
): TypingPlan {
  const rand = options?.randomFn ?? Math.random;
  const minWpm = options?.minWpm ?? DEFAULT_TYPING_MIN_WPM;
  const maxWpm = options?.maxWpm ?? DEFAULT_TYPING_MAX_WPM;
  const maxSeconds =
    options?.maxDurationSeconds ?? (options?.isOtp ? MAX_OTP_TYPING_SECONDS : MAX_GENERAL_TYPING_SECONDS);

  const wordCount = countMessageWords(text);
  const wpm = Math.round(minWpm + rand() * Math.max(0, maxWpm - minWpm));
  const rawSeconds = wordCount > 0 && wpm > 0 ? (wordCount / wpm) * 60 : MIN_TYPING_SECONDS;

  // Natural +/- 10% rhythm jitter
  const jitterFactor = 0.9 + rand() * 0.2;
  const clampedSeconds = Math.max(
    MIN_TYPING_SECONDS,
    Math.min(maxSeconds, Math.round(rawSeconds * jitterFactor))
  );

  return {
    wordCount,
    wpm,
    durationSeconds: clampedSeconds,
    durationMs: clampedSeconds * 1000
  };
}

/**
 * Redact 6-digit OTP verification codes before storing snippets in delivery logs.
 */
export function redactOtpInMessage(text: string): string {
  return String(text || '')
    .replace(/(Kode verifikasi Anda adalah:\s*\*?)\d{6}(\*?)/gi, '$1******$2')
    .replace(/(OTP[:\s]+\*?)\d{6}(\*?)/gi, '$1******$2');
}

function isPrivateOrLoopbackIpv4(host: string): boolean {
  const parts = host.split('.').map((p) => Number(p));
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return false;
  }
  const [a, b] = parts;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  return false;
}

function isPrivateOrLoopbackIpv6(rawHost: string): boolean {
  const normalized = rawHost.toLowerCase().replace(/^\[|\]$/g, '');
  if (net.isIP(normalized) !== 6) {
    return false;
  }

  // Handle IPv4-mapped IPv6 addresses (e.g. ::ffff:127.0.0.1 or ::ffff:7f00:1)
  const mappedDot = normalized.match(/^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/);
  if (mappedDot) {
    return isPrivateOrLoopbackIpv4(mappedDot[1]);
  }
  const mappedHex = normalized.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
  if (mappedHex) {
    const hi = parseInt(mappedHex[1], 16);
    const lo = parseInt(mappedHex[2], 16);
    const ipv4 = `${(hi >> 8) & 255}.${hi & 255}.${(lo >> 8) & 255}.${lo & 255}`;
    return isPrivateOrLoopbackIpv4(ipv4);
  }

  if (normalized === '::' || normalized === '::1') {
    return true;
  }

  // Unique local addresses fc00::/7 (fc00..fdff) & link-local fe80::/10 (fe80..febf)
  const firstGroup = normalized.split(':')[0] || '0';
  const firstVal = parseInt(firstGroup, 16);
  if (!Number.isNaN(firstVal)) {
    if ((firstVal & 0xfe00) === 0xfc00) return true; // fc00::/7
    if ((firstVal & 0xffc0) === 0xfe80) return true; // fe80::/10
  }

  return false;
}

export function isPrivateOrLoopbackIp(address: string): boolean {
  const normalized = String(address || '').trim().toLowerCase().replace(/^\[|\]$/g, '');
  const version = net.isIP(normalized);
  if (version === 4) return isPrivateOrLoopbackIpv4(normalized);
  if (version === 6) return isPrivateOrLoopbackIpv6(normalized);
  return false;
}

const PRIVATE_WEBHOOK_ERROR =
  'URL endpoint gateway tidak boleh mengarah ke alamat loopback, jaringan privat, atau metadata internal.';

/**
 * Validate outbound WhatsApp / Webhook URL syntactically to prevent requests to loopback,
 * private networks, metadata services, or non-HTTP(S) schemes.
 */
export function validateExternalWebhookUrl(rawUrl: string): { valid: boolean; reason?: string } {
  const trimmed = String(rawUrl || '').trim();
  if (!trimmed) {
    return { valid: false, reason: 'URL endpoint gateway belum diisi.' };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { valid: false, reason: 'Format URL endpoint gateway tidak valid.' };
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return { valid: false, reason: 'URL endpoint gateway hanya boleh menggunakan protokol http:// atau https://.' };
  }

  const hostname = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!hostname) {
    return { valid: false, reason: 'Hostname URL endpoint gateway tidak valid.' };
  }

  if (
    hostname === 'localhost' ||
    hostname.endsWith('.localhost') ||
    hostname.endsWith('.local') ||
    hostname.endsWith('.internal') ||
    hostname === 'metadata.google.internal' ||
    isPrivateOrLoopbackIp(hostname)
  ) {
    return { valid: false, reason: PRIVATE_WEBHOOK_ERROR };
  }

  return { valid: true };
}

export type WebhookDnsLookupFn = (hostname: string) => Promise<Array<{ address: string; family: number }>>;

const defaultWebhookDnsLookup: WebhookDnsLookupFn = async (hostname: string) => {
  const results = await dns.lookup(hostname, { all: true, verbatim: true });
  return results.map((r) => ({ address: r.address, family: r.family }));
};

/**
 * Validate outbound WhatsApp / Webhook URL including DNS resolution check so hostnames
 * resolving to loopback, private, link-local, or ULA IP addresses are rejected.
 */
export async function validateExternalWebhookUrlResolved(
  rawUrl: string,
  lookupFn: WebhookDnsLookupFn = defaultWebhookDnsLookup
): Promise<{ valid: boolean; reason?: string }> {
  const syntaxCheck = validateExternalWebhookUrl(rawUrl);
  if (!syntaxCheck.valid) {
    return syntaxCheck;
  }

  const hostname = new URL(String(rawUrl).trim()).hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (net.isIP(hostname) !== 0) {
    return isPrivateOrLoopbackIp(hostname)
      ? { valid: false, reason: PRIVATE_WEBHOOK_ERROR }
      : { valid: true };
  }

  try {
    const records = await lookupFn(hostname);
    if (!Array.isArray(records) || records.length === 0) {
      return { valid: false, reason: 'Hostname endpoint gateway tidak dapat diresolusi melalui DNS.' };
    }
    for (const record of records) {
      if (isPrivateOrLoopbackIp(record.address)) {
        return { valid: false, reason: PRIVATE_WEBHOOK_ERROR };
      }
    }
    return { valid: true };
  } catch {
    return { valid: false, reason: 'Gagal memverifikasi resolusi DNS untuk URL endpoint gateway.' };
  }
}

export function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, Math.max(0, ms)));
}

interface QueuedTask {
  id: string;
  label: string;
  run: () => Promise<void>;
}

/**
 * Serialized FIFO background queue to prevent burst messaging and simulate
 * natural human pacing between outgoing WhatsApp messages.
 */
export class WhatsAppTypingQueue {
  private tasks: QueuedTask[] = [];
  private isProcessing = false;
  private lastFinishedAtMs = 0;
  private sleepFn: (ms: number) => Promise<void>;
  private minGapMs: number;
  private maxGapMs: number;
  private randomFn: () => number;

  constructor(options?: {
    sleepFn?: (ms: number) => Promise<void>;
    minGapMs?: number;
    maxGapMs?: number;
    randomFn?: () => number;
  }) {
    this.sleepFn = options?.sleepFn ?? defaultSleep;
    this.minGapMs = options?.minGapMs ?? DEFAULT_INTER_MESSAGE_MIN_MS;
    this.maxGapMs = options?.maxGapMs ?? DEFAULT_INTER_MESSAGE_MAX_MS;
    this.randomFn = options?.randomFn ?? Math.random;
  }

  getPendingCount(): number {
    return this.tasks.length + (this.isProcessing ? 1 : 0);
  }

  enqueue(task: QueuedTask): number {
    this.tasks.push(task);
    const position = this.tasks.length + (this.isProcessing ? 1 : 0);
    if (!this.isProcessing) {
      void this.drain();
    }
    return position;
  }

  /**
   * Wait until all currently queued tasks finish (useful in tests).
   */
  async waitForIdle(): Promise<void> {
    while (this.isProcessing || this.tasks.length > 0) {
      await defaultSleep(15);
    }
  }

  private async drain(): Promise<void> {
    if (this.isProcessing) return;
    this.isProcessing = true;

    try {
      while (this.tasks.length > 0) {
        const next = this.tasks.shift();
        if (!next) continue;

        if (this.lastFinishedAtMs > 0 && this.maxGapMs > 0) {
          const gapMs = Math.round(
            this.minGapMs + this.randomFn() * Math.max(0, this.maxGapMs - this.minGapMs)
          );
          const elapsed = Date.now() - this.lastFinishedAtMs;
          if (elapsed < gapMs) {
            await this.sleepFn(gapMs - elapsed);
          }
        }

        try {
          await next.run();
        } catch (err: unknown) {
          console.warn(`[WhatsAppQueue] Gagal memproses tugas "${next.label}":`, getErrorMessage(err));
        } finally {
          this.lastFinishedAtMs = Date.now();
        }
      }
    } finally {
      this.isProcessing = false;
    }
  }
}

export const whatsappDeliveryQueue = new WhatsAppTypingQueue();
