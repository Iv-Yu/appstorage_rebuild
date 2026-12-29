/**
 * WhatsApp Gateway Provider Implementation (Fonnte, Wablas, & Custom Webhook)
 * FieldOps IT Inventory
 * - Strict JSON response parsing (prevents HTTP 200 status:false false positives)
 * - Native typing indicator & duration for Fonnte
 * - Flexible auth headers & typing metadata for Custom Webhooks
 * - Outbound URL safety validation
 */

import { getErrorMessage } from '../../utils/errorUtils';
import { formatWhatsAppPhoneForGateway, normalizeWaPhoneFormat, WaPhoneFormat } from '../../utils/phoneUtils';
import {
  ListGroupsResult,
  SendMediaOptions,
  SendMessageOptions,
  SendResult,
  WaGroupInfo,
  WaWebhookAuthMode,
  WhatsAppProvider
} from './provider';
import { validateExternalWebhookUrlResolved, WebhookDnsLookupFn } from './typingQueue';

export type WaGatewayProviderType = 'fonnte' | 'wablas' | 'webhook' | 'zidnz';

export const ZIDNZ_MIN_TIMEOUT_MS = 60_000;

export interface ProviderExtraConfig {
  webhookAuthMode?: WaWebhookAuthMode;
  webhookHeaderName?: string;
  phoneFormat?: WaPhoneFormat;
  dnsLookupFn?: WebhookDnsLookupFn;
  timeoutMs?: number;
}

interface ParsedGatewayBody {
  status?: unknown;
  success?: unknown;
  ok?: unknown;
  ack?: unknown;
  reason?: unknown;
  message?: unknown;
  message_id?: unknown;
  error?: unknown;
  groups?: unknown;
  data?: unknown;
}

function tryParseJson(raw: string): ParsedGatewayBody | null {
  const trimmed = raw.trim();
  if (!trimmed || (!trimmed.startsWith('{') && !trimmed.startsWith('['))) {
    return null;
  }
  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as ParsedGatewayBody;
    }
  } catch {
    return null;
  }
  return null;
}

function pickDetailReason(parsed: ParsedGatewayBody): string | null {
  for (const candidate of [parsed.reason, parsed.message, parsed.error]) {
    if (typeof candidate === 'string' && candidate.trim()) {
      return candidate.trim();
    }
  }
  return null;
}

function evaluateGatewayResponse(
  providerType: WaGatewayProviderType,
  httpOk: boolean,
  httpStatus: number,
  rawText: string
): { success: boolean; reasonSummary?: string } {
  const parsed = tryParseJson(rawText);

  if (!httpOk) {
    return {
      success: false,
      reasonSummary: parsed ? pickDetailReason(parsed) || `HTTP ${httpStatus}` : `HTTP ${httpStatus}`
    };
  }

  if (!parsed) {
    return { success: true };
  }

  if (providerType === 'fonnte' || providerType === 'wablas') {
    if (parsed.status === false || String(parsed.status).toLowerCase() === 'false') {
      return {
        success: false,
        reasonSummary: pickDetailReason(parsed) || `${providerType.toUpperCase()} mengembalikan status: false`
      };
    }
    return { success: true };
  }

  // Custom webhook JSON response evaluation
  if (
    parsed.status === false ||
    String(parsed.status).toLowerCase() === 'false' ||
    parsed.success === false ||
    parsed.ok === false
  ) {
    return {
      success: false,
      reasonSummary: pickDetailReason(parsed) || 'Webhook mengembalikan status gagal'
    };
  }

  if (typeof parsed.error === 'string' && parsed.error.trim() && parsed.success !== true && parsed.status !== true) {
    return {
      success: false,
      reasonSummary: parsed.error.trim()
    };
  }

  return { success: true };
}

export function normalizeZidnzBaseUrl(rawUrl: string): string {
  const trimmed = String(rawUrl || '').trim().replace(/\/+$/, '');
  if (!trimmed) return '';
  return trimmed.replace(/\/(send_message_group|send_message|send_image_group|send_image_url|groups)$/i, '');
}

export function isWhatsAppGroupTarget(target: string): boolean {
  return String(target || '').trim().toLowerCase().includes('@g.us');
}

function splitTargetList(rawTargets: string): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const part of String(rawTargets || '').split(',')) {
    const clean = part.trim();
    if (clean && !seen.has(clean)) {
      seen.add(clean);
      result.push(clean);
    }
  }
  return result;
}

function translateZidnzStatus(code: number, fallbackReason?: string | null): { reason: string; retryable: boolean } {
  const detail = fallbackReason && fallbackReason.trim() ? ` (${fallbackReason.trim()})` : '';
  switch (code) {
    case 400:
      return { reason: `Isian permintaan atau URL media tidak valid${detail}`, retryable: false };
    case 401:
      return { reason: `API key Zidnz tidak valid atau salah${detail}`, retryable: false };
    case 404:
      return { reason: `Nomor tidak terdaftar di WhatsApp — jangan diulang${detail}`, retryable: false };
    case 429:
      return { reason: `Antrean gateway Zidnz sedang penuh — coba lagi beberapa saat${detail}`, retryable: true };
    case 503:
      return { reason: `WhatsApp pada gateway Zidnz belum terhubung${detail}`, retryable: true };
    case 500:
      return { reason: `Kesalahan internal pada gateway Zidnz${detail}`, retryable: true };
    default:
      return { reason: fallbackReason?.trim() || `HTTP ${code}`, retryable: code >= 500 };
  }
}

function evaluateZidnzResponse(
  httpOk: boolean,
  httpStatus: number,
  rawText: string
): { success: boolean; statusCode: number; messageId?: string; reasonSummary?: string; retryable?: boolean } {
  const parsed = tryParseJson(rawText);
  const bodyStatusNum =
    parsed?.status !== undefined && parsed.status !== null && /^\d{3}$/.test(String(parsed.status).trim())
      ? Number(String(parsed.status).trim())
      : null;
  const effectiveStatus = !httpOk ? httpStatus : bodyStatusNum !== null ? bodyStatusNum : httpStatus;
  const messageId =
    parsed && typeof parsed.message_id === 'string' && parsed.message_id.trim()
      ? parsed.message_id.trim()
      : undefined;

  if (!httpOk || (bodyStatusNum !== null && (bodyStatusNum < 200 || bodyStatusNum >= 300))) {
    const mapped = translateZidnzStatus(effectiveStatus, parsed ? pickDetailReason(parsed) : null);
    return {
      success: false,
      statusCode: effectiveStatus,
      messageId,
      reasonSummary: mapped.reason,
      retryable: mapped.retryable
    };
  }

  if (
    parsed &&
    (parsed.status === false ||
      String(parsed.status).toLowerCase() === 'false' ||
      parsed.success === false ||
      parsed.ok === false)
  ) {
    return {
      success: false,
      statusCode: effectiveStatus,
      messageId,
      reasonSummary: pickDetailReason(parsed) || 'Gateway Zidnz mengembalikan status gagal',
      retryable: false
    };
  }

  return {
    success: true,
    statusCode: effectiveStatus,
    messageId
  };
}

function extractZidnzGroups(raw: unknown): WaGroupInfo[] {
  let list: unknown[] = [];
  if (Array.isArray(raw)) {
    list = raw;
  } else if (raw && typeof raw === 'object') {
    const obj = raw as Record<string, unknown>;
    if (Array.isArray(obj.groups)) list = obj.groups;
    else if (Array.isArray(obj.data)) list = obj.data;
    else if (obj.data && typeof obj.data === 'object' && Array.isArray((obj.data as Record<string, unknown>).groups)) {
      list = (obj.data as Record<string, unknown>).groups as unknown[];
    }
  }

  const seen = new Set<string>();
  const out: WaGroupInfo[] = [];
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const rawId = rec.group_id ?? rec.id ?? rec.jid;
    const id = typeof rawId === 'string' ? rawId.trim() : '';
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const rawName = rec.name ?? rec.subject ?? rec.title;
    const name = typeof rawName === 'string' && rawName.trim() ? rawName.trim() : id;
    const rawCount = rec.participants_count ?? rec.participantsCount ?? rec.size;
    const participantsCount =
      typeof rawCount === 'number' && Number.isFinite(rawCount)
        ? rawCount
        : Array.isArray(rec.participants)
          ? rec.participants.length
          : undefined;
    out.push({ id, name, participantsCount });
  }
  return out;
}

function sanitizeHeaderName(raw?: string): string {
  const cleaned = String(raw || '').trim();
  if (!cleaned) return 'X-API-Key';
  return /^[A-Za-z0-9-]+$/.test(cleaned) ? cleaned : 'X-API-Key';
}

export class FonnteProvider implements WhatsAppProvider {
  private apiUrl: string;
  private apiToken: string;
  private providerType: WaGatewayProviderType;
  private webhookAuthMode: WaWebhookAuthMode;
  private webhookHeaderName: string;
  private phoneFormat: WaPhoneFormat;
  private dnsLookupFn?: WebhookDnsLookupFn;
  private timeoutMsOverride?: number;

  constructor(
    apiUrl?: string,
    apiToken?: string,
    providerType: WaGatewayProviderType = 'fonnte',
    extra?: ProviderExtraConfig
  ) {
    this.apiUrl = (apiUrl || process.env.WHATSAPP_API_URL || 'https://api.fonnte.com/send').trim();
    this.apiToken = (apiToken !== undefined ? apiToken : process.env.WHATSAPP_API_TOKEN || '').trim();
    this.providerType = providerType;
    this.webhookAuthMode = extra?.webhookAuthMode || 'bearer';
    this.webhookHeaderName = sanitizeHeaderName(extra?.webhookHeaderName);
    this.phoneFormat =
      providerType === 'zidnz' ? '62' : normalizeWaPhoneFormat(extra?.phoneFormat);
    this.dnsLookupFn = extra?.dnsLookupFn;
    this.timeoutMsOverride =
      typeof extra?.timeoutMs === 'number' && extra.timeoutMs > 0 ? extra.timeoutMs : undefined;
  }

  private buildHeaders(): Record<string, string> {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json'
    };

    if (!this.apiToken) return headers;

    if (this.providerType === 'zidnz') {
      headers['x-api-key'] = this.apiToken;
      return headers;
    }

    if (this.providerType === 'webhook') {
      if (this.webhookAuthMode === 'none') {
        return headers;
      }
      if (this.webhookAuthMode === 'raw') {
        headers['Authorization'] = this.apiToken;
      } else if (this.webhookAuthMode === 'x-api-key') {
        headers[this.webhookHeaderName] = this.apiToken;
      } else {
        headers['Authorization'] = this.apiToken.toLowerCase().startsWith('bearer ')
          ? this.apiToken
          : `Bearer ${this.apiToken}`;
      }
      return headers;
    }

    headers['Authorization'] = this.apiToken;
    return headers;
  }

  private buildPayload(to: string, text: string, options?: SendMessageOptions): Record<string, unknown> {
    const typingEnabled = Boolean(options?.typing);
    const typingSeconds =
      typeof options?.typingDurationSeconds === 'number' && options.typingDurationSeconds > 0
        ? Math.round(options.typingDurationSeconds)
        : 0;
    const typingWpm =
      typeof options?.typingWpm === 'number' && options.typingWpm > 0
        ? Math.round(options.typingWpm)
        : undefined;

    if (this.providerType === 'wablas') {
      return {
        phone: to,
        message: text
      };
    }

    if (this.providerType === 'webhook') {
      return {
        to,
        target: to,
        phone: to,
        message: text,
        text,
        source: 'fieldops-it',
        typing: typingEnabled,
        typingDurationSeconds: typingEnabled ? typingSeconds : 0,
        typingWpm: typingEnabled ? typingWpm : undefined
      };
    }

    // Fonnte official API send payload with native typing indicator & duration
    const payload: Record<string, unknown> = {
      target: to,
      message: text
    };
    if (typingEnabled) {
      payload.typing = true;
      if (typingSeconds > 0) {
        payload.duration = typingSeconds;
      }
    }
    return payload;
  }

  private getZidnzTimeoutMs(): number {
    return this.timeoutMsOverride ?? ZIDNZ_MIN_TIMEOUT_MS;
  }

  private async postZidnzJson(
    endpointPath: '/send_message' | '/send_message_group' | '/send_image_url' | '/send_image_group',
    payload: Record<string, unknown>,
    targetMeta: string
  ): Promise<SendResult> {
    const baseUrl = normalizeZidnzBaseUrl(this.apiUrl);
    const fullUrl = `${baseUrl}${endpointPath}`;
    const urlCheck = await validateExternalWebhookUrlResolved(fullUrl, this.dnsLookupFn);
    if (!urlCheck.valid) {
      return {
        success: false,
        isConfigError: true,
        retryable: false,
        details: urlCheck.reason || 'URL endpoint gateway Zidnz tidak valid.'
      };
    }

    const timeoutMs = this.getZidnzTimeoutMs();
    const controller = new AbortController();
    const timeoutHandle = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const response = await fetch(fullUrl, {
        method: 'POST',
        headers: this.buildHeaders(),
        body: JSON.stringify(payload),
        redirect: 'manual',
        signal: controller.signal
      });

      if (response.status >= 300 && response.status < 400) {
        return {
          success: false,
          httpStatus: response.status,
          isConfigError: true,
          retryable: false,
          details: `ZIDNZ DITOLAK (${response.status}): Redirect HTTP tidak diizinkan demi keamanan.`
        };
      }

      const rawText = await response.text();
      const evaluated = evaluateZidnzResponse(response.ok, response.status, rawText);
      const compactBody = rawText.length > 350 ? `${rawText.slice(0, 350)}...` : rawText;
      const msgIdNote = evaluated.messageId ? `, message_id:${evaluated.messageId}` : '';

      return {
        success: evaluated.success,
        httpStatus: evaluated.statusCode,
        messageId: evaluated.messageId,
        usedNativeTyping: true,
        retryable: evaluated.retryable,
        details: evaluated.success
          ? `ZIDNZ OK (${evaluated.statusCode}, ${endpointPath}, ${targetMeta}${msgIdNote}): ${compactBody}`
          : `ZIDNZ GAGAL (${evaluated.statusCode}, ${endpointPath}, ${targetMeta}${evaluated.reasonSummary ? ` - ${evaluated.reasonSummary}` : ''}): ${compactBody}`
      };
    } catch (err: unknown) {
      const msg = getErrorMessage(err);
      const isTimeout = err instanceof Error && err.name === 'AbortError';
      return {
        success: false,
        isTimeout,
        retryable: false,
        details: isTimeout
          ? `Timeout menghubungi ZIDNZ API setelah ${Math.round(timeoutMs / 1000)} detik (${targetMeta}). Jangan kirim ulang otomatis karena pesan mungkin sudah terkirim.`
          : `HTTP Connection Error ke ZIDNZ API (${targetMeta}): ${msg}`
      };
    } finally {
      clearTimeout(timeoutHandle);
    }
  }

  private async sendZidnzMessage(to: string, text: string): Promise<SendResult> {
    if (!this.apiToken) {
      return {
        success: false,
        isConfigError: true,
        retryable: false,
        details: 'API key Zidnz belum dikonfigurasi di env/database.'
      };
    }

    const targets = splitTargetList(to);
    if (targets.length === 0) {
      return {
        success: false,
        isConfigError: true,
        retryable: false,
        details: 'Nomor tujuan atau ID grup Zidnz belum diisi.'
      };
    }

    const results: SendResult[] = [];
    for (const rawTarget of targets) {
      const isGroup = isWhatsAppGroupTarget(rawTarget);
      if (isGroup) {
        const res = await this.postZidnzJson(
          '/send_message_group',
          { group_id: rawTarget, message: text },
          `group:${rawTarget}`
        );
        results.push(res);
        if (res.isTimeout) break;
      } else {
        const formattedPhone = formatWhatsAppPhoneForGateway(rawTarget, '62');
        const res = await this.postZidnzJson(
          '/send_message',
          { phone_no: formattedPhone, message: text },
          `phone:${formattedPhone}`
        );
        results.push(res);
        if (res.isTimeout) break;
      }
    }

    if (results.length === 1) {
      return results[0];
    }

    const succeeded = results.filter((r) => r.success);
    const anyTimeout = results.some((r) => r.isTimeout);
    const anyNotRetryable = results.some((r) => r.retryable === false);
    const messageIds = succeeded.map((r) => r.messageId).filter((v): v is string => Boolean(v));
    return {
      success: succeeded.length === results.length,
      httpStatus: results.find((r) => !r.success)?.httpStatus ?? results[results.length - 1]?.httpStatus,
      messageId: messageIds[0],
      usedNativeTyping: true,
      isTimeout: anyTimeout,
      retryable: anyTimeout ? false : !anyNotRetryable,
      details: `${succeeded.length}/${results.length} target terkirim | ${results.map((r) => r.details).join(' | ')}`
    };
  }

  async sendImageUrl(to: string, imageUrl: string, options?: SendMediaOptions): Promise<SendResult> {
    if (this.providerType !== 'zidnz') {
      return {
        success: false,
        isConfigError: true,
        retryable: false,
        details: `Pengiriman gambar via URL hanya didukung oleh provider Zidnz saat ini (aktif: ${this.providerType}).`
      };
    }

    if (!this.apiToken) {
      return {
        success: false,
        isConfigError: true,
        retryable: false,
        details: 'API key Zidnz belum dikonfigurasi di env/database.'
      };
    }

    const cleanMediaUrl = String(imageUrl || '').trim();
    const mediaCheck = await validateExternalWebhookUrlResolved(cleanMediaUrl, this.dnsLookupFn);
    if (!mediaCheck.valid) {
      return {
        success: false,
        isConfigError: true,
        retryable: false,
        details: `URL gambar/berkas tidak valid: ${mediaCheck.reason || 'harus berupa URL publik http/https.'}`
      };
    }

    const targets = splitTargetList(to);
    if (targets.length === 0) {
      return {
        success: false,
        isConfigError: true,
        retryable: false,
        details: 'Nomor tujuan atau ID grup Zidnz belum diisi.'
      };
    }

    const caption = options?.caption?.trim();
    const results: SendResult[] = [];
    for (const rawTarget of targets) {
      const isGroup = isWhatsAppGroupTarget(rawTarget);
      const payload: Record<string, unknown> = isGroup
        ? { group_id: rawTarget, url: cleanMediaUrl }
        : { phone_no: formatWhatsAppPhoneForGateway(rawTarget, '62'), url: cleanMediaUrl };
      if (caption) payload.message = caption;

      const res = await this.postZidnzJson(
        isGroup ? '/send_image_group' : '/send_image_url',
        payload,
        isGroup ? `group:${rawTarget}` : `phone:${String(payload.phone_no)}`
      );
      results.push(res);
      if (res.isTimeout) break;
    }

    if (results.length === 1) {
      return results[0];
    }

    const succeeded = results.filter((r) => r.success);
    const anyTimeout = results.some((r) => r.isTimeout);
    return {
      success: succeeded.length === results.length,
      httpStatus: results.find((r) => !r.success)?.httpStatus ?? results[results.length - 1]?.httpStatus,
      messageId: succeeded.find((r) => r.messageId)?.messageId,
      usedNativeTyping: true,
      isTimeout: anyTimeout,
      retryable: anyTimeout ? false : undefined,
      details: `${succeeded.length}/${results.length} target media terkirim | ${results.map((r) => r.details).join(' | ')}`
    };
  }

  async listGroups(): Promise<ListGroupsResult> {
    if (this.providerType !== 'zidnz') {
      return {
        success: false,
        groups: [],
        isConfigError: true,
        details: `Pengambilan daftar grup hanya didukung oleh provider Zidnz (aktif: ${this.providerType}).`
      };
    }

    if (!this.apiToken) {
      return {
        success: false,
        groups: [],
        isConfigError: true,
        details: 'API key Zidnz belum dikonfigurasi di env/database.'
      };
    }

    const baseUrl = normalizeZidnzBaseUrl(this.apiUrl);
    const fullUrl = `${baseUrl}/groups`;
    const urlCheck = await validateExternalWebhookUrlResolved(fullUrl, this.dnsLookupFn);
    if (!urlCheck.valid) {
      return {
        success: false,
        groups: [],
        isConfigError: true,
        details: urlCheck.reason || 'URL endpoint gateway Zidnz tidak valid.'
      };
    }

    const timeoutMs = this.timeoutMsOverride ?? 30_000;
    const controller = new AbortController();
    const timeoutHandle = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const response = await fetch(fullUrl, {
        method: 'GET',
        headers: { 'x-api-key': this.apiToken },
        redirect: 'manual',
        signal: controller.signal
      });

      if (response.status >= 300 && response.status < 400) {
        return {
          success: false,
          groups: [],
          httpStatus: response.status,
          isConfigError: true,
          details: `ZIDNZ DITOLAK (${response.status}): Redirect HTTP tidak diizinkan demi keamanan.`
        };
      }

      const rawText = await response.text();
      if (!response.ok) {
        const parsed = tryParseJson(rawText);
        const mapped = translateZidnzStatus(response.status, parsed ? pickDetailReason(parsed) : null);
        return {
          success: false,
          groups: [],
          httpStatus: response.status,
          details: `ZIDNZ GAGAL mengambil grup (${response.status} - ${mapped.reason})`
        };
      }

      let parsedJson: unknown = null;
      try {
        parsedJson = rawText.trim() ? JSON.parse(rawText) : [];
      } catch {
        return {
          success: false,
          groups: [],
          httpStatus: response.status,
          details: 'Respons daftar grup Zidnz bukan JSON yang valid.'
        };
      }

      const groups = extractZidnzGroups(parsedJson);
      return {
        success: true,
        groups,
        httpStatus: response.status,
        details: `Berhasil memuat ${groups.length} grup WhatsApp dari Zidnz.`
      };
    } catch (err: unknown) {
      const isTimeout = err instanceof Error && err.name === 'AbortError';
      return {
        success: false,
        groups: [],
        details: isTimeout
          ? `Timeout mengambil daftar grup Zidnz setelah ${Math.round(timeoutMs / 1000)} detik.`
          : `Gagal mengambil daftar grup Zidnz: ${getErrorMessage(err)}`
      };
    } finally {
      clearTimeout(timeoutHandle);
    }
  }

  async sendMessage(to: string, text: string, options?: SendMessageOptions): Promise<SendResult> {
    if (this.providerType === 'zidnz') {
      return this.sendZidnzMessage(to, text);
    }

    if (!this.apiToken && this.providerType !== 'webhook') {
      return {
        success: false,
        isConfigError: true,
        details: `Token API ${this.providerType.toUpperCase()} belum dikonfigurasi di env/database.`
      };
    }

    const urlCheck = await validateExternalWebhookUrlResolved(this.apiUrl, this.dnsLookupFn);
    if (!urlCheck.valid) {
      return {
        success: false,
        isConfigError: true,
        details: urlCheck.reason || `URL endpoint gateway (${this.providerType}) tidak valid.`
      };
    }

    const controller = new AbortController();
    const typingWaitMs =
      this.providerType === 'fonnte' && options?.typing && options?.typingDurationSeconds
        ? Math.round(options.typingDurationSeconds * 1000)
        : 0;
    const timeoutMs = this.timeoutMsOverride ?? Math.max(25000, typingWaitMs + 20000);
    const timeoutHandle = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const formattedTarget = formatWhatsAppPhoneForGateway(to, this.phoneFormat);
      const headers = this.buildHeaders();
      const payload = this.buildPayload(formattedTarget, text, options);

      const response = await fetch(this.apiUrl, {
        method: 'POST',
        headers,
        body: JSON.stringify(payload),
        redirect: 'manual',
        signal: controller.signal
      });

      if (response.status >= 300 && response.status < 400) {
        return {
          success: false,
          httpStatus: response.status,
          isConfigError: true,
          details: `${this.providerType.toUpperCase()} DITOLAK (${response.status}): Redirect HTTP tidak diizinkan demi keamanan.`
        };
      }

      const rawText = await response.text();
      const evaluated = evaluateGatewayResponse(this.providerType, response.ok, response.status, rawText);
      const compactBody = rawText.length > 350 ? `${rawText.slice(0, 350)}...` : rawText;
      const usedNativeTyping = this.providerType === 'fonnte' && Boolean(options?.typing);
      const targetMeta = `target:${formattedTarget} (${this.phoneFormat})`;

      return {
        success: evaluated.success,
        httpStatus: response.status,
        usedNativeTyping,
        details: evaluated.success
          ? `${this.providerType.toUpperCase()} OK (${response.status}, ${targetMeta}): ${compactBody}`
          : `${this.providerType.toUpperCase()} GAGAL (${response.status}, ${targetMeta}${evaluated.reasonSummary ? ` - ${evaluated.reasonSummary}` : ''}): ${compactBody}`
      };
    } catch (err: unknown) {
      const msg = getErrorMessage(err);
      const isTimeout = err instanceof Error && err.name === 'AbortError';
      return {
        success: false,
        isTimeout,
        retryable: false,
        details: isTimeout
          ? `Timeout menghubungi ${this.providerType.toUpperCase()} API setelah ${Math.round(timeoutMs / 1000)} detik.`
          : `HTTP Connection Error ke ${this.providerType.toUpperCase()} API: ${msg}`
      };
    } finally {
      clearTimeout(timeoutHandle);
    }
  }
}
