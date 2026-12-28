/**
 * Ticket Integration Shared Types, Errors, Auth, Rate Limiting, Logging & Tx Helpers
 * Extracted from routes/ticketIntegration.ts (Tahap 5.5)
 */

import express from 'express';
import crypto from 'crypto';
import { DbTxConnection, executeQuery } from '../../db/database';
import {
  getActiveDataSourceName,
  isDatabaseError,
  isLogDebugEnabled,
  recordIntegrationLog,
  type IntegrationLogEventType,
  type IntegrationLogLevel
} from '../../services/integrationLogService';
import { getErrorMessage } from '../../utils/errorUtils';
import { parseToDate } from '../../utils/timezone';
import { demoModeSqlPredicate, getActiveDemoFlag, isDemoModeEnabled } from '../../utils/demoMode';
import { StockService } from '../../services/stockService';

export type TicketErrorCode =
  | 'INVALID_KEY'
  | 'FORBIDDEN'
  | 'RATE_LIMITED'
  | 'SKU_NOT_FOUND'
  | 'OUT_OF_STOCK'
  | 'SERIAL_REQUIRED'
  | 'SERIAL_QUANTITY_INVALID'
  | 'VALIDATION_ERROR'
  | 'NOT_FOUND'
  | 'INTERNAL_ERROR';

export class TicketApiError extends Error {
  status: number;
  code: TicketErrorCode;
  retryable: boolean;
  retryAfterSeconds?: number;

  constructor(
    status: number,
    code: TicketErrorCode,
    message: string,
    options?: { retryable?: boolean; retryAfterSeconds?: number }
  ) {
    super(message);
    this.name = 'TicketApiError';
    this.status = status;
    this.code = code;
    this.retryable = options?.retryable ?? (status === 429 || status >= 500);
    this.retryAfterSeconds = options?.retryAfterSeconds;
  }
}

export function toTicketError(err: unknown, fallbackMessage: string): TicketApiError {
  if (err instanceof TicketApiError) return err;
  return new TicketApiError(500, 'INTERNAL_ERROR', getErrorMessage(err, fallbackMessage), {
    retryable: true
  });
}

export function sendTicketError(res: express.Response, err: TicketApiError) {
  return res.status(err.status).json({
    ok: false,
    code: err.code,
    message: err.message,
    retryable: err.retryable,
    ...(err.retryAfterSeconds ? { retryAfterSeconds: err.retryAfterSeconds } : {})
  });
}

export function isDuplicateEntryError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const e = err as { code?: string; errno?: number; message?: string };
  return (
    e.code === 'ER_DUP_ENTRY' ||
    e.errno === 1062 ||
    String(e.message || '').includes('Duplicate entry')
  );
}

export interface ApiKeyRecord {
  id: string;
  name: string;
  api_key_hash: string;
  system_name: string;
  allowed_actions?: string | string[] | null;
  expires_at?: string | null;
  rate_limit_per_min?: number | null;
  is_active: boolean | number;
  is_demo?: boolean | number;
  created_at?: string;
  last_used_at?: string | null;
}

export interface TicketConsumptionRow {
  ticket_id: string;
  source: string;
  system_name?: string | null;
  technician_name?: string | null;
  activity_ids_json?: string | null;
  response_json: string;
  created_at?: string;
}

export interface TicketIdempotencyRow {
  id: string;
  action_type: string;
  ticket_id: string;
  system_name?: string | null;
  api_key_id?: string | null;
  activity_ids_json?: string | null;
  response_json: string;
  created_at?: string;
}

export type TicketIntegrationEventType =
  | 'CONSUME_SUCCESS'
  | 'CONSUME_FAILED'
  | 'CONSUME_IDEMPOTENT'
  | 'REFUND_SUCCESS'
  | 'REFUND_FAILED'
  | 'REFUND_IDEMPOTENT'
  | 'STOCK_READ'
  | 'API_KEY_CREATED'
  | 'API_KEY_TOGGLED'
  | 'API_KEY_UPDATED'
  | 'API_KEY_DELETED'
  | 'AUTH_FAILED'
  | 'RATE_LIMITED';

export type TicketIntegrationSource = 'WEBHOOK' | 'SIMULATOR' | 'ADMIN_UI';
export type AllowedTicketAction = 'tickets.consume' | 'tickets.refund' | 'inventory.read';

export interface RecordTicketLogInput {
  eventType: TicketIntegrationEventType | IntegrationLogEventType;
  source: TicketIntegrationSource;
  level?: IntegrationLogLevel;
  httpStatus: number;
  requestId?: string | null;
  method?: string | null;
  path?: string | null;
  query?: Record<string, unknown> | null;
  clientInfo?: string | null;
  durationMs?: number | null;
  dataSource?: string | null;
  emptyReason?: string | null;
  debugInfo?: Record<string, unknown> | null;
  errorStack?: string | null;
  ticketId?: string | null;
  ticketTitle?: string | null;
  systemName?: string | null;
  technicianName?: string | null;
  apiKeyId?: string | null;
  apiKeyName?: string | null;
  actorName?: string | null;
  activityId?: string | null;
  items?: Array<{
    sku?: string;
    name?: string;
    quantity: number;
    remainingQty?: number;
    unit?: string;
    boxKode?: string | null;
  }> | null;
  message: string;
  isDemo?: boolean | number;
}

export const VALID_ALLOWED_ACTIONS = new Set<string>(['tickets.consume', 'tickets.refund', 'inventory.read']);
export const VALID_ITEM_CONDITIONS = new Set<string>(['Baru', 'Baik', 'Perlu Perbaikan', 'Rusak']);

// Per-ticket in-process mutex to serialize concurrent retries for the same ticketId
const ticketLocks = new Map<string, Promise<void>>();

export async function withTicketLock<T>(lockKey: string, fn: () => Promise<T>): Promise<T> {
  const prev = ticketLocks.get(lockKey) || Promise.resolve();
  let release!: () => void;
  const next = new Promise<void>((resolve) => {
    release = resolve;
  });
  const chained = prev.then(() => next);
  ticketLocks.set(lockKey, chained);
  await prev;
  try {
    return await fn();
  } finally {
    release();
    if (ticketLocks.get(lockKey) === chained) {
      ticketLocks.delete(lockKey);
    }
  }
}

// Sliding 60-second rate limiter per API key ID
export const apiKeyRateLimitBuckets = new Map<string, number[]>();

export function checkApiKeyRateLimit(
  keyId: string,
  limitPerMin: number
): { allowed: boolean; limit: number; remaining: number; retryAfterSeconds: number } {
  const safeLimit = Math.max(1, Math.min(5000, Math.floor(Number(limitPerMin) || 60)));
  const now = Date.now();
  const cutoff = now - 60_000;
  const existing = apiKeyRateLimitBuckets.get(keyId) || [];
  const recent = existing.filter(ts => ts > cutoff);

  if (recent.length >= safeLimit) {
    const oldest = recent[0] || now;
    const retryAfterSeconds = Math.max(1, Math.ceil((oldest + 60_000 - now) / 1000));
    apiKeyRateLimitBuckets.set(keyId, recent);
    return {
      allowed: false,
      limit: safeLimit,
      remaining: 0,
      retryAfterSeconds
    };
  }

  recent.push(now);
  apiKeyRateLimitBuckets.set(keyId, recent);
  return {
    allowed: true,
    limit: safeLimit,
    remaining: Math.max(0, safeLimit - recent.length),
    retryAfterSeconds: 0
  };
}


export function parseAllowedActions(raw: string | string[] | null | undefined): string[] {
  if (Array.isArray(raw)) {
    return raw.map(v => String(v));
  }
  if (typeof raw === 'string' && raw.trim()) {
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) return parsed.map(v => String(v));
    } catch {
      return ['tickets.consume', 'inventory.read'];
    }
  }
  return ['tickets.consume', 'inventory.read'];
}

export async function recordTicketIntegrationLog(input: RecordTicketLogInput): Promise<void> {
  await recordIntegrationLog({
    eventType: input.eventType,
    source: input.source,
    level: input.level,
    httpStatus: input.httpStatus,
    requestId: input.requestId,
    method: input.method,
    path: input.path,
    query: input.query,
    clientInfo: input.clientInfo,
    durationMs: input.durationMs,
    dataSource: input.dataSource,
    emptyReason: input.emptyReason,
    debugInfo: input.debugInfo,
    errorStack: input.errorStack,
    ticketId: input.ticketId,
    ticketTitle: input.ticketTitle,
    systemName: input.systemName,
    technicianName: input.technicianName,
    apiKeyId: input.apiKeyId,
    apiKeyName: input.apiKeyName,
    actorName: input.actorName ?? (input.source === 'WEBHOOK' ? input.apiKeyName : null),
    activityId: input.activityId,
    items: input.items,
    message: input.message,
    isDemo: input.isDemo
  });
}

export async function authenticateApiKey(
  req: express.Request,
  res: express.Response,
  requiredAction?: AllowedTicketAction
): Promise<{
  valid: boolean;
  statusCode?: number;
  errorCode?: TicketErrorCode;
  eventType?: 'AUTH_FAILED' | 'RATE_LIMITED';
  retryAfterSeconds?: number;
  keyRecord?: ApiKeyRecord;
  error?: string;
}> {
  const apiKeyHeader = req.headers['x-api-key'] || req.headers['x-app-api-key'];
  const authHeader = req.headers['authorization'];
  const bearerKey = typeof authHeader === 'string' && authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : null;
  const rawKey = String((Array.isArray(apiKeyHeader) ? apiKeyHeader[0] : apiKeyHeader) || bearerKey || '').trim();

  if (!rawKey) {
    return {
      valid: false,
      statusCode: 401,
      errorCode: 'INVALID_KEY',
      eventType: 'AUTH_FAILED',
      error: 'API Key wajib disertakan pada header X-API-Key atau Authorization: Bearer <token>.'
    };
  }

  const keyDigest = crypto.createHash('sha256').update(rawKey).digest();
  const keyHashHex = keyDigest.toString('hex');

  const rows = await executeQuery<ApiKeyRecord>(
    'SELECT * FROM api_keys WHERE api_key_hash = ?',
    [keyHashHex]
  );

  const candidate = rows?.[0];
  let matched: ApiKeyRecord | undefined;

  if (candidate && /^[a-f0-9]{64}$/i.test(String(candidate.api_key_hash || '').trim())) {
    const storedDigest = Buffer.from(String(candidate.api_key_hash).trim().toLowerCase(), 'hex');
    if (storedDigest.length === keyDigest.length && crypto.timingSafeEqual(storedDigest, keyDigest)) {
      matched = candidate;
    }
  }

  if (!matched) {
    return {
      valid: false,
      statusCode: 401,
      errorCode: 'INVALID_KEY',
      eventType: 'AUTH_FAILED',
      error: 'API Key tidak valid atau telah dicabut.'
    };
  }

  res.locals.integrationActorName = matched.name || matched.system_name || null;

  const demoEnabled = await isDemoModeEnabled();
  if (Number(matched.is_demo || 0) !== (demoEnabled ? 1 : 0)) {
    return {
      valid: false,
      statusCode: 401,
      errorCode: 'INVALID_KEY',
      eventType: 'AUTH_FAILED',
      keyRecord: matched,
      error: demoEnabled
        ? 'API Key produksi tidak aktif saat Mode Demo Sandbox menyala.'
        : 'API Key demo sedang disembunyikan karena DEMO_MODE nonaktif.'
    };
  }

  if (!matched.is_active) {
    return {
      valid: false,
      statusCode: 401,
      errorCode: 'INVALID_KEY',
      eventType: 'AUTH_FAILED',
      keyRecord: matched,
      error: 'API Key sedang dinonaktifkan.'
    };
  }

  if (matched.expires_at) {
    const expDate = parseToDate(matched.expires_at);
    if (expDate && expDate.getTime() <= Date.now()) {
      return {
        valid: false,
        statusCode: 401,
        errorCode: 'INVALID_KEY',
        eventType: 'AUTH_FAILED',
        keyRecord: matched,
        error: 'API Key telah kedaluwarsa. Perpanjang atau buat kunci baru di menu API Keys.'
      };
    }
  }

  const rateLimitPerMin = Number(matched.rate_limit_per_min || 60);
  const rl = checkApiKeyRateLimit(matched.id, rateLimitPerMin);
  res.setHeader('X-RateLimit-Limit', String(rl.limit));
  res.setHeader('X-RateLimit-Remaining', String(rl.remaining));

  if (!rl.allowed) {
    res.setHeader('Retry-After', String(rl.retryAfterSeconds));
    return {
      valid: false,
      statusCode: 429,
      errorCode: 'RATE_LIMITED',
      eventType: 'RATE_LIMITED',
      retryAfterSeconds: rl.retryAfterSeconds,
      keyRecord: matched,
      error: `Batas rate limit (${rl.limit} permintaan/menit) terlampaui. Coba lagi dalam ${rl.retryAfterSeconds} detik.`
    };
  }

  if (requiredAction) {
    const allowed = parseAllowedActions(matched.allowed_actions);
    if (!allowed.includes(requiredAction)) {
      return {
        valid: false,
        statusCode: 403,
        errorCode: 'FORBIDDEN',
        eventType: 'AUTH_FAILED',
        keyRecord: matched,
        error: `API Key tidak memiliki izin "${requiredAction}".`
      };
    }
  }

  return { valid: true, keyRecord: matched };
}

export async function getStockInTx(conn: DbTxConnection, produkId: number): Promise<number> {
  const showDemo = await isDemoModeEnabled();
  const demoFilter = demoModeSqlPredicate(undefined, showDemo);
  const sjRows = (await conn.query(
    `SELECT COALESCE(SUM(GREATEST(0, jumlah - COALESCE(reserved_qty, 0))), 0) as total FROM stok_jumlah WHERE produk_id = ?${demoFilter}`,
    [produkId]
  )) as Array<{ total?: number | string }>;
  const itemRows = (await conn.query(
    `SELECT COUNT(*) as total FROM item WHERE produk_id = ? AND status = 'aktif' AND (kondisi IS NULL OR kondisi != 'Rusak')${demoFilter}`,
    [produkId]
  )) as Array<{ total?: number | string }>;
  return Number(sjRows?.[0]?.total || 0) + Number(itemRows?.[0]?.total || 0);
}

export async function resolveActiveBoxInTx(
  conn: DbTxConnection,
  boxKodeOrId: string
): Promise<{ id: string; kode: string }> {
  const clean = String(boxKodeOrId || '').trim();
  if (!clean) {
    throw new TicketApiError(400, 'VALIDATION_ERROR', 'Kode Storage Box tidak boleh kosong.');
  }

  const showDemo = await isDemoModeEnabled();
  const demoFilter = demoModeSqlPredicate(undefined, showDemo);
  const byKode = (await conn.query(`SELECT * FROM box WHERE UPPER(kode) = ?${demoFilter}`, [clean.toUpperCase()])) as Array<{
    id: string;
    kode: string;
    aktif: number | boolean;
  }>;
  let found = byKode?.[0];
  if (!found) {
    const byId = (await conn.query(`SELECT * FROM box WHERE id = ?${demoFilter}`, [clean])) as Array<{
      id: string;
      kode: string;
      aktif: number | boolean;
    }>;
    found = byId?.[0];
  }

  if (!found || (found.aktif !== 1 && found.aktif !== true)) {
    throw new TicketApiError(400, 'VALIDATION_ERROR', `Storage Box "${clean}" tidak ditemukan atau tidak aktif.`);
  }
  return { id: found.id, kode: found.kode };
}

export async function resolveDefaultActiveBoxInTx(conn: DbTxConnection): Promise<{ id: string; kode: string }> {
  const showDemo = await isDemoModeEnabled();
  const defaultBox = (await conn.query(
    `SELECT id FROM box WHERE kode = 'BOX-A-01'${demoModeSqlPredicate(undefined, showDemo)} LIMIT 1`
  )) as Array<{ id: string }>;
  if (defaultBox?.[0]?.id) {
    return { id: defaultBox[0].id, kode: 'BOX-A-01' };
  }
  const boxes = await StockService.listBoxes();
  const active = boxes.find(b => b.aktif === 1 || b.aktif === true);
  if (!active) {
    throw new TicketApiError(400, 'VALIDATION_ERROR', 'Belum ada Storage Box aktif di sistem untuk menampung pengembalian stok.');
  }
  return { id: active.id, kode: active.kode };
}

export async function findConsumptionIdempotencyInTx(
  conn: DbTxConnection,
  ticketId: string
): Promise<TicketConsumptionRow | null> {
  const showDemo = await isDemoModeEnabled();
  const rows = (await conn.query(
    `SELECT * FROM ticket_consumptions WHERE UPPER(ticket_id) = UPPER(?)${demoModeSqlPredicate(undefined, showDemo)} LIMIT 1 FOR UPDATE`,
    [ticketId]
  )) as TicketConsumptionRow[];
  return rows?.[0] || null;
}

export async function findIdempotencyRecord(
  actionType: 'CONSUME' | 'REFUND',
  ticketId: string,
  conn?: DbTxConnection
): Promise<TicketIdempotencyRow | null> {
  const showDemo = await isDemoModeEnabled();
  const demoFilter = demoModeSqlPredicate(undefined, showDemo);
  const sql = conn
    ? `SELECT * FROM ticket_idempotency WHERE action_type = ? AND UPPER(ticket_id) = UPPER(?)${demoFilter} LIMIT 1 FOR UPDATE`
    : `SELECT * FROM ticket_idempotency WHERE action_type = ? AND UPPER(ticket_id) = UPPER(?)${demoFilter} LIMIT 1`;
  const rows = conn
    ? ((await conn.query(sql, [actionType, ticketId])) as TicketIdempotencyRow[])
    : await executeQuery<TicketIdempotencyRow>(sql, [actionType, ticketId]);
  return rows?.[0] || null;
}
