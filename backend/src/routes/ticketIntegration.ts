/**
 * Ticket Integration Router (v1.4.0 Produk-Only Contract)
 * - Auto-Deduct & Refund orchestrated via ./ticketIntegration/{shared,consumeService,refundService}
 * - Pure SHA-256 + crypto.timingSafeEqual API Key Auth, Expiry, Sliding Rate Limit (429)
 * - Tokenized Stock Search (including "modem/zte", SN, notes, boxes), Optional SN Listing, & Semantic Error Codes
 */

import express from 'express';
import crypto from 'crypto';
import { executeQuery, getDbRuntimeStatus } from '../db/database';
import { AuthenticatedRequest, requireAuth, requireFeature, requireRole } from '../middleware/authMiddleware';
import {
  getActiveDataSourceName,
  getRequestLogMeta,
  isDatabaseError,
  isLogDebugEnabled,
  type IntegrationLogLevel
} from '../services/integrationLogService';
import {
  EXTERNAL_STOCK_KNOWN_QUERY_KEYS,
  detectUnknownQueryParams,
  parseExternalStockLimit,
  queryExternalIntegrationStockWithTrace
} from '../services/ticketInventoryService';
import { getErrorMessage } from '../utils/errorUtils';
import { parseToDate, toMysqlUtcDatetime, toMysqlUtcSeconds } from '../utils/timezone';
import { demoModeSqlPredicate, getActiveDemoFlag, isDemoModeEnabled } from '../utils/demoMode';
import {
  type AllowedTicketAction,
  type ApiKeyRecord,
  type TicketErrorCode,
  type TicketIntegrationEventType,
  type TicketIntegrationSource,
  TicketApiError,
  VALID_ALLOWED_ACTIONS,
  apiKeyRateLimitBuckets,
  authenticateApiKey,
  parseAllowedActions,
  recordTicketIntegrationLog,
  sendTicketError,
  toTicketError
} from './ticketIntegration/shared';
import { executeTicketConsumption } from './ticketIntegration/consumeService';
import { executeTicketRefund } from './ticketIntegration/refundService';

export type { AllowedTicketAction, TicketErrorCode, TicketIntegrationEventType, TicketIntegrationSource };

const router = express.Router();

/**
 * GET /api/tickets/stock
 * Endpoint eksternal terautentikasi API Key untuk mengecek daftar SKU produk, sisa stok, tracking mode, dan opsional daftar Serial Number aktif.
 */
router.get('/stock', async (req: express.Request, res: express.Response) => {
  const reqMeta = () => getRequestLogMeta(req, res);
  try {
    const authRes = await authenticateApiKey(req, res, 'inventory.read');
    if (!authRes.valid) {
      const status = authRes.statusCode || 401;
      res.locals.integrationLogRecorded = true;
      await recordTicketIntegrationLog({
        ...reqMeta(),
        eventType: authRes.eventType || 'AUTH_FAILED',
        source: 'WEBHOOK',
        level: 'WARN',
        httpStatus: status,
        systemName: authRes.keyRecord?.system_name || null,
        apiKeyId: authRes.keyRecord?.id || null,
        apiKeyName: authRes.keyRecord?.name || null,
        message: `GET /api/tickets/stock ditolak: ${authRes.error || 'Otentikasi gagal'}`
      });
      return sendTicketError(
        res,
        new TicketApiError(
          status,
          authRes.errorCode || 'INVALID_KEY',
          authRes.error || 'Otentikasi API Key gagal.',
          { retryAfterSeconds: authRes.retryAfterSeconds }
        )
      );
    }

    const search = String(req.query.search ?? req.query.q ?? '').trim();
    const skuFilter = req.query.sku ? String(req.query.sku).trim() : '';
    const trackingParam =
      (req.query.tracking ?? req.query.modeStok ?? req.query.mode_stok ?? req.query.mode) as
        | string
        | string[]
        | undefined;
    const jenisIdRaw = req.query.jenisId ?? req.query.jenis_id ?? req.query.kategoriId;
    const jenisId = jenisIdRaw ? parseInt(String(jenisIdRaw), 10) : undefined;
    const kategori = req.query.kategori ? String(req.query.kategori).trim() : undefined;
    const kategoriBarang = req.query.kategoriBarang ? String(req.query.kategoriBarang).trim() : undefined;
    const stockStatus = req.query.stockStatus
      ? String(req.query.stockStatus).trim()
      : req.query.status
        ? String(req.query.status).trim()
        : undefined;
    const inStockRaw = String(req.query.inStockOnly ?? req.query.onlyAvailable ?? '').trim().toLowerCase();
    const inStockOnly = inStockRaw === 'true' || inStockRaw === '1';
    const includeSnRaw = String(req.query.includeSn || req.query.include_sn || '').trim().toLowerCase();
    const includeSn = includeSnRaw === 'true' || includeSnRaw === '1';
    const snLimitRaw = req.query.snLimit ? parseInt(String(req.query.snLimit), 10) : 100;
    const snLimit = Number.isFinite(snLimitRaw) ? Math.min(500, Math.max(1, snLimitRaw)) : 100;
    const limit = parseExternalStockLimit(req.query.limit, 200);
    const offsetRaw = req.query.offset ? parseInt(String(req.query.offset), 10) : 0;
    const offset = Number.isFinite(offsetRaw) ? Math.max(0, offsetRaw) : 0;

    const unknownParams = detectUnknownQueryParams(
      req.query as Record<string, unknown>,
      EXTERNAL_STOCK_KNOWN_QUERY_KEYS
    );

    const { result: stockResult, trace } = await queryExternalIntegrationStockWithTrace({
      search,
      sku: skuFilter,
      trackingRaw: trackingParam,
      jenisId: jenisId && Number.isFinite(jenisId) ? jenisId : undefined,
      rawJenisId: jenisIdRaw,
      unknownParams,
      kategori,
      kategoriBarang,
      stockStatus,
      inStockOnly,
      includeSn,
      snLimit,
      limit,
      offset
    });

    if (authRes.keyRecord?.id) {
      await executeQuery('UPDATE api_keys SET last_used_at = CURRENT_TIMESTAMP WHERE id = ?', [authRes.keyRecord.id]);
    }

    const hasWarnings = trace.warnings.length > 0;
    const isEmpty = stockResult.items.length === 0;
    const level: IntegrationLogLevel = hasWarnings || isEmpty ? 'WARN' : 'INFO';
    const warningSuffix = hasWarnings ? ` | WARN: ${trace.warnings.join('; ')}` : '';
    const emptySuffix = isEmpty && trace.emptyReason ? ` | Kosong: ${trace.emptyReason}` : '';

    res.locals.integrationLogRecorded = true;
    await recordTicketIntegrationLog({
      ...reqMeta(),
      eventType: 'STOCK_READ',
      source: 'WEBHOOK',
      level,
      httpStatus: 200,
      dataSource: trace.dataSource,
      emptyReason: trace.emptyReason,
      debugInfo: {
        resultCount: stockResult.items.length,
        totalCount: stockResult.total,
        effectiveFilters: trace.effectiveFilters,
        unknownParams,
        warnings: trace.warnings,
        responseFields: trace.responseFields,
        ...(trace.stageCounts ? { stageCounts: trace.stageCounts } : {}),
        ...(trace.sqlDebug ? { sqlDebug: trace.sqlDebug } : {})
      },
      systemName: authRes.keyRecord?.system_name || null,
      apiKeyId: authRes.keyRecord?.id || null,
      apiKeyName: authRes.keyRecord?.name || null,
      isDemo: Number(authRes.keyRecord?.is_demo || 0) === 1,
      message: `Query stok katalog (${stockResult.items.length} dari ${stockResult.total} produk${includeSn ? ', dengan SN' : ''}${skuFilter ? `, filter SKU: ${skuFilter.toUpperCase()}` : search ? `, pencarian: "${search.toLowerCase()}"` : ''})${warningSuffix}${emptySuffix}`
    });

    return res.json({
      ok: true,
      ...stockResult
    });
  } catch (err: unknown) {
    const dbErr = isDatabaseError(err);
    const errMsg = getErrorMessage(err, 'Gagal membaca stok katalog.');
    const errStack = err instanceof Error ? err.stack || err.message : String(err);
    res.locals.integrationLogRecorded = true;
    await recordTicketIntegrationLog({
      ...reqMeta(),
      eventType: dbErr ? 'DB_ERROR' : 'SERVER_ERROR',
      source: 'WEBHOOK',
      level: 'ERROR',
      httpStatus: 500,
      dataSource: getActiveDataSourceName(),
      errorStack: errStack,
      message: `GET /api/tickets/stock gagal (500): ${errMsg}`
    });
    return sendTicketError(res, toTicketError(err, 'Gagal membaca stok katalog.'));
  }
});

/**
 * POST /api/tickets/consume
 */
router.post('/consume', async (req: express.Request, res: express.Response) => {
  const { ticketId, ticketTitle, systemName, technicianName, boxKode, items: requestedItems } = req.body || {};

  const authRes = await authenticateApiKey(req, res, 'tickets.consume');
  if (!authRes.valid) {
    const status = authRes.statusCode || 401;
    await recordTicketIntegrationLog({
      eventType: authRes.eventType || 'AUTH_FAILED',
      source: 'WEBHOOK',
      httpStatus: status,
      ticketId: ticketId ? String(ticketId) : null,
      ticketTitle: ticketTitle ? String(ticketTitle) : null,
      systemName: systemName ? String(systemName) : authRes.keyRecord?.system_name || null,
      technicianName: technicianName ? String(technicianName) : null,
      apiKeyId: authRes.keyRecord?.id || null,
      apiKeyName: authRes.keyRecord?.name || null,
      message: `POST /api/tickets/consume ditolak: ${authRes.error || 'Otentikasi gagal'}`
    });
    return sendTicketError(
      res,
      new TicketApiError(
        status,
        authRes.errorCode || 'INVALID_KEY',
        authRes.error || 'Otentikasi API Key gagal.',
        { retryAfterSeconds: authRes.retryAfterSeconds }
      )
    );
  }

  try {
    const rawResult: any = await executeTicketConsumption(
      { ticketId, ticketTitle, systemName, technicianName, boxKode, items: requestedItems },
      { source: 'WEBHOOK', keyRecord: authRes.keyRecord }
    );

    const { _idempotentReplay, ...publicResult } = rawResult;

    await recordTicketIntegrationLog({
      eventType: _idempotentReplay ? 'CONSUME_IDEMPOTENT' : 'CONSUME_SUCCESS',
      source: 'WEBHOOK',
      httpStatus: 200,
      ticketId: publicResult.ticketId,
      ticketTitle: publicResult.ticketTitle,
      systemName: publicResult.systemName,
      technicianName: publicResult.technicianName,
      apiKeyId: authRes.keyRecord?.id || null,
      apiKeyName: authRes.keyRecord?.name || null,
      activityId: publicResult.activityIds?.[0] || null,
      isDemo: Number(authRes.keyRecord?.is_demo || 0) === 1,
      items: Array.isArray(publicResult.processedItems)
        ? publicResult.processedItems.map((p: any) => ({
            sku: p.sku,
            name: p.name,
            quantity: p.deductedQty,
            remainingQty: p.remainingQty,
            unit: p.unit,
            boxKode: p.boxKode || null
          }))
        : null,
      message: publicResult.message
    });

    return res.status(200).json(publicResult);
  } catch (err: unknown) {
    const apiErr = toTicketError(err, 'Gagal memproses pemotongan stok tiket.');
    await recordTicketIntegrationLog({
      eventType: 'CONSUME_FAILED',
      source: 'WEBHOOK',
      httpStatus: apiErr.status,
      ticketId: ticketId ? String(ticketId) : null,
      ticketTitle: ticketTitle ? String(ticketTitle) : null,
      systemName: systemName ? String(systemName) : authRes.keyRecord?.system_name || null,
      technicianName: technicianName ? String(technicianName) : null,
      apiKeyId: authRes.keyRecord?.id || null,
      apiKeyName: authRes.keyRecord?.name || null,
      items: Array.isArray(requestedItems)
        ? requestedItems.map((it: any) => ({
            sku: String(it?.sku || it?.kode_id || ''),
            name: String(it?.sku || it?.kode_id || ''),
            quantity: Number(it?.quantity ?? it?.qty ?? 1),
            boxKode: it?.boxKode || boxKode || null
          }))
        : null,
      message: apiErr.message
    });
    return sendTicketError(res, apiErr);
  }
});

/**
 * POST /api/tickets/refund
 */
router.post('/refund', async (req: express.Request, res: express.Response) => {
  const { ticketId, ticketTitle, reason, systemName, technicianName, boxKode, items: requestedItems } = req.body || {};

  const authRes = await authenticateApiKey(req, res, 'tickets.refund');
  if (!authRes.valid) {
    const status = authRes.statusCode || 401;
    await recordTicketIntegrationLog({
      eventType: authRes.eventType || 'AUTH_FAILED',
      source: 'WEBHOOK',
      httpStatus: status,
      ticketId: ticketId ? String(ticketId) : null,
      ticketTitle: reason || ticketTitle ? String(reason || ticketTitle) : null,
      systemName: systemName ? String(systemName) : authRes.keyRecord?.system_name || null,
      technicianName: technicianName ? String(technicianName) : null,
      apiKeyId: authRes.keyRecord?.id || null,
      apiKeyName: authRes.keyRecord?.name || null,
      message: `POST /api/tickets/refund ditolak: ${authRes.error || 'Otentikasi gagal'}`
    });
    return sendTicketError(
      res,
      new TicketApiError(
        status,
        authRes.errorCode || 'INVALID_KEY',
        authRes.error || 'Otentikasi API Key gagal.',
        { retryAfterSeconds: authRes.retryAfterSeconds }
      )
    );
  }

  try {
    const rawResult: any = await executeTicketRefund(
      { ticketId, ticketTitle, reason, systemName, technicianName, boxKode, items: requestedItems },
      { source: 'WEBHOOK', keyRecord: authRes.keyRecord }
    );

    const { _idempotentReplay, ...publicResult } = rawResult;

    await recordTicketIntegrationLog({
      eventType: _idempotentReplay ? 'REFUND_IDEMPOTENT' : 'REFUND_SUCCESS',
      source: 'WEBHOOK',
      httpStatus: 200,
      ticketId: publicResult.ticketId,
      ticketTitle: publicResult.reason || null,
      systemName: publicResult.systemName,
      technicianName: publicResult.technicianName,
      apiKeyId: authRes.keyRecord?.id || null,
      apiKeyName: authRes.keyRecord?.name || null,
      activityId: publicResult.activityIds?.[0] || null,
      isDemo: Number(authRes.keyRecord?.is_demo || 0) === 1,
      items: Array.isArray(publicResult.refundedItems)
        ? publicResult.refundedItems.map((r: any) => ({
            sku: r.sku,
            name: r.name,
            quantity: r.refundedQty,
            remainingQty: r.remainingQty,
            unit: r.unit,
            boxKode: r.boxKode || null
          }))
        : null,
      message: publicResult.message
    });

    return res.status(200).json(publicResult);
  } catch (err: unknown) {
    const apiErr = toTicketError(err, 'Gagal memproses pengembalian stok tiket.');
    await recordTicketIntegrationLog({
      eventType: 'REFUND_FAILED',
      source: 'WEBHOOK',
      httpStatus: apiErr.status,
      ticketId: ticketId ? String(ticketId) : null,
      ticketTitle: reason || ticketTitle ? String(reason || ticketTitle) : null,
      systemName: systemName ? String(systemName) : authRes.keyRecord?.system_name || null,
      technicianName: technicianName ? String(technicianName) : null,
      apiKeyId: authRes.keyRecord?.id || null,
      apiKeyName: authRes.keyRecord?.name || null,
      items: Array.isArray(requestedItems)
        ? requestedItems.map((it: any) => ({
            sku: String(it?.sku || it?.kode_id || ''),
            name: String(it?.sku || it?.kode_id || ''),
            quantity: Number(it?.quantity ?? it?.qty ?? 1),
            boxKode: it?.boxKode || boxKode || null
          }))
        : null,
      message: apiErr.message
    });
    return sendTicketError(res, apiErr);
  }
});

/**
 * POST /api/tickets/simulate
 */
router.post('/simulate', requireAuth, requireFeature('integration_tickets'), async (req: AuthenticatedRequest, res: express.Response) => {
  const { ticketId, ticketTitle, systemName, technicianName, boxKode, items: requestedItems } = req.body || {};
  try {
    const rawResult: any = await executeTicketConsumption(
      { ticketId, ticketTitle, systemName, technicianName, boxKode, items: requestedItems },
      {
        source: 'SIMULATOR',
        actorUser: { id: req.user!.id, name: req.user!.name }
      }
    );

    const { _idempotentReplay, ...publicResult } = rawResult;
    const isDemo = await isDemoModeEnabled();

    if (!_idempotentReplay) {
      await recordTicketIntegrationLog({
        eventType: 'CONSUME_SUCCESS',
        source: 'SIMULATOR',
        httpStatus: 200,
        ticketId: publicResult.ticketId,
        ticketTitle: publicResult.ticketTitle,
        systemName: publicResult.systemName,
        technicianName: publicResult.technicianName,
        actorName: req.user!.name,
        activityId: publicResult.activityIds?.[0] || null,
        isDemo,
        items: Array.isArray(publicResult.processedItems)
          ? publicResult.processedItems.map((p: any) => ({
              sku: p.sku,
              name: p.name,
              quantity: p.deductedQty,
              remainingQty: p.remainingQty,
              unit: p.unit,
              boxKode: p.boxKode || null
            }))
          : null,
        message: publicResult.message
      });
    }

    return res.status(200).json(publicResult);
  } catch (err: unknown) {
    const apiErr = toTicketError(err, 'Simulasi pemotongan stok tiket gagal.');
    const isDemo = await isDemoModeEnabled();
    await recordTicketIntegrationLog({
      eventType: 'CONSUME_FAILED',
      source: 'SIMULATOR',
      httpStatus: apiErr.status,
      ticketId: ticketId ? String(ticketId) : null,
      ticketTitle: ticketTitle ? String(ticketTitle) : null,
      systemName: systemName ? String(systemName) : 'Simulator Integrasi',
      technicianName: technicianName ? String(technicianName) : req.user!.name,
      actorName: req.user!.name,
      isDemo,
      items: Array.isArray(requestedItems)
        ? requestedItems.map((it: any) => ({
            sku: String(it?.sku || it?.kode_id || ''),
            name: String(it?.sku || it?.kode_id || ''),
            quantity: Number(it?.quantity ?? it?.qty ?? 1),
            boxKode: it?.boxKode || boxKode || null
          }))
        : null,
      message: apiErr.message
    });
    return sendTicketError(res, apiErr);
  }
});

/**
 * POST /api/tickets/simulate-refund
 */
router.post('/simulate-refund', requireAuth, requireFeature('integration_tickets'), async (req: AuthenticatedRequest, res: express.Response) => {
  const { ticketId, ticketTitle, reason, systemName, technicianName, boxKode, items: requestedItems } = req.body || {};
  try {
    const rawResult: any = await executeTicketRefund(
      { ticketId, ticketTitle, reason, systemName, technicianName, boxKode, items: requestedItems },
      {
        source: 'SIMULATOR',
        actorUser: { id: req.user!.id, name: req.user!.name }
      }
    );

    const { _idempotentReplay, ...publicResult } = rawResult;
    const isDemo = await isDemoModeEnabled();

    await recordTicketIntegrationLog({
      eventType: _idempotentReplay ? 'REFUND_IDEMPOTENT' : 'REFUND_SUCCESS',
      source: 'SIMULATOR',
      httpStatus: 200,
      ticketId: publicResult.ticketId,
      ticketTitle: publicResult.reason || null,
      systemName: publicResult.systemName,
      technicianName: publicResult.technicianName,
      actorName: req.user!.name,
      activityId: publicResult.activityIds?.[0] || null,
      isDemo,
      items: Array.isArray(publicResult.refundedItems)
        ? publicResult.refundedItems.map((r: any) => ({
            sku: r.sku,
            name: r.name,
            quantity: r.refundedQty,
            remainingQty: r.remainingQty,
            unit: r.unit,
            boxKode: r.boxKode || null
          }))
        : null,
      message: publicResult.message
    });

    return res.status(200).json(publicResult);
  } catch (err: unknown) {
    const apiErr = toTicketError(err, 'Simulasi pengembalian stok tiket gagal.');
    const isDemo = await isDemoModeEnabled();
    await recordTicketIntegrationLog({
      eventType: 'REFUND_FAILED',
      source: 'SIMULATOR',
      httpStatus: apiErr.status,
      ticketId: ticketId ? String(ticketId) : null,
      ticketTitle: reason || ticketTitle ? String(reason || ticketTitle) : null,
      systemName: systemName ? String(systemName) : 'Simulator Integrasi',
      technicianName: technicianName ? String(technicianName) : req.user!.name,
      actorName: req.user!.name,
      isDemo,
      items: Array.isArray(requestedItems)
        ? requestedItems.map((it: any) => ({
            sku: String(it?.sku || it?.kode_id || ''),
            name: String(it?.sku || it?.kode_id || ''),
            quantity: Number(it?.quantity ?? it?.qty ?? 1),
            boxKode: it?.boxKode || boxKode || null
          }))
        : null,
      message: apiErr.message
    });
    return sendTicketError(res, apiErr);
  }
});

// GET /api/tickets/keys
router.get('/keys', requireAuth, requireFeature('integration_tickets'), async (_req, res) => {
  try {
    const showDemo = await isDemoModeEnabled();
    const keys = await executeQuery<Omit<ApiKeyRecord, 'api_key_hash'>>(
      `SELECT id, name, system_name, allowed_actions, expires_at, rate_limit_per_min, is_active, is_demo, created_at, last_used_at
       FROM api_keys
       WHERE 1=1${demoModeSqlPredicate(undefined, showDemo)}
       ORDER BY created_at DESC`
    );
    const normalized = keys.map(k => ({
      id: k.id,
      name: k.name,
      system_name: k.system_name,
      allowed_actions: parseAllowedActions(k.allowed_actions),
      expires_at: k.expires_at ? (parseToDate(k.expires_at)?.toISOString() || null) : null,
      rate_limit_per_min: Number(k.rate_limit_per_min || 60),
      is_active: Boolean(k.is_active),
      is_demo: Boolean(k.is_demo),
      created_at: k.created_at,
      last_used_at: k.last_used_at || null
    }));
    res.json({ ok: true, keys: normalized });
  } catch (err: unknown) {
    sendTicketError(res, toTicketError(err, 'Gagal memuat daftar API Key.'));
  }
});

// POST /api/tickets/keys
router.post('/keys', requireAuth, requireFeature('integration_tickets'), async (req: AuthenticatedRequest, res) => {
  try {
    const { name, systemName, allowedActions, expiresAt, rateLimitPerMin } = req.body || {};
    const cleanName = String(name || '').trim();
    const cleanSystem = String(systemName || '').trim();
    if (!cleanName || !cleanSystem) {
      return sendTicketError(res, new TicketApiError(400, 'VALIDATION_ERROR', 'Nama dan Nama Sistem wajib diisi.'));
    }

    let sanitizedActions = ['tickets.consume', 'tickets.refund', 'inventory.read'];
    if (Array.isArray(allowedActions) && allowedActions.length > 0) {
      const filtered = allowedActions.map(String).filter(a => VALID_ALLOWED_ACTIONS.has(a));
      if (filtered.length === 0) {
        return sendTicketError(res, new TicketApiError(400, 'VALIDATION_ERROR', 'Minimal pilih 1 izin aksi API Key yang valid.'));
      }
      sanitizedActions = Array.from(new Set(filtered));
    }

    let parsedExpiresSql: string | null = null;
    let parsedExpiresIso: string | null = null;
    if (expiresAt !== undefined && expiresAt !== null && String(expiresAt).trim() !== '') {
      const expDate = parseToDate(String(expiresAt));
      if (!expDate) {
        return sendTicketError(res, new TicketApiError(400, 'VALIDATION_ERROR', 'Format tanggal kedaluwarsa API Key tidak valid.'));
      }
      parsedExpiresSql = toMysqlUtcSeconds(expDate);
      parsedExpiresIso = expDate.toISOString();
    }

    const rateNum = rateLimitPerMin !== undefined && rateLimitPerMin !== null
      ? Math.floor(Number(rateLimitPerMin))
      : 60;
    if (!Number.isFinite(rateNum) || rateNum < 1 || rateNum > 5000) {
      return sendTicketError(res, new TicketApiError(400, 'VALIDATION_ERROR', 'Rate limit per menit wajib bernilai antara 1 hingga 5000.'));
    }

    const rawKey = `fops_${crypto.randomBytes(24).toString('hex')}`;
    const keyHash = crypto.createHash('sha256').update(rawKey).digest('hex');
    const keyId = `key-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
    const demoFlag = await getActiveDemoFlag();

    await executeQuery(
      `INSERT INTO api_keys (id, name, api_key_hash, system_name, allowed_actions, expires_at, rate_limit_per_min, is_active, is_demo)
       VALUES (?, ?, ?, ?, ?, ?, ?, TRUE, ?)`,
      [keyId, cleanName, keyHash, cleanSystem, JSON.stringify(sanitizedActions), parsedExpiresSql, rateNum, demoFlag]
    );

    await recordTicketIntegrationLog({
      eventType: 'API_KEY_CREATED',
      source: 'ADMIN_UI',
      httpStatus: 201,
      systemName: cleanSystem,
      apiKeyId: keyId,
      apiKeyName: cleanName,
      actorName: req.user!.name,
      isDemo: demoFlag === 1,
      message: `API Key baru "${cleanName}" (${cleanSystem}) dibuat oleh ${req.user!.name} · Limit ${rateNum}/mnt${parsedExpiresIso ? ` · Exp ${parsedExpiresIso.slice(0, 10)}` : ''}.`
    });

    res.status(201).json({
      ok: true,
      message: 'API Key berhasil digenerate. Harap simpan key ini sekarang, karena tidak akan ditampilkan kembali.',
      apiKey: rawKey,
      keyId,
      name: cleanName,
      systemName: cleanSystem,
      allowedActions: sanitizedActions,
      expiresAt: parsedExpiresIso,
      rateLimitPerMin: rateNum,
      is_demo: demoFlag === 1
    });
  } catch (err: unknown) {
    sendTicketError(res, toTicketError(err, 'Gagal membuat API Key.'));
  }
});

// PATCH /api/tickets/keys/:id
router.patch('/keys/:id', requireAuth, requireFeature('integration_tickets'), async (req: AuthenticatedRequest, res) => {
  try {
    const keyId = String(req.params.id || '').trim();
    const showDemo = await isDemoModeEnabled();
    const existingRows = await executeQuery<ApiKeyRecord>(
      `SELECT * FROM api_keys WHERE id = ?${demoModeSqlPredicate(undefined, showDemo)}`,
      [keyId]
    );
    if (!existingRows || existingRows.length === 0) {
      return sendTicketError(res, new TicketApiError(404, 'NOT_FOUND', 'API Key tidak ditemukan.'));
    }
    const existing = existingRows[0];
    const requestedActive = req.body?.isActive ?? req.body?.is_active;
    const hasActiveUpdate = requestedActive !== undefined;
    const nextActive = hasActiveUpdate ? Boolean(requestedActive) : Boolean(existing.is_active);

    let nextExpiresSql: string | null = existing.expires_at ? toMysqlUtcSeconds(existing.expires_at) : null;
    let nextExpiresIso: string | null = existing.expires_at ? (parseToDate(existing.expires_at)?.toISOString() || null) : null;
    let hasConfigUpdate = false;

    if (req.body?.expiresAt !== undefined) {
      hasConfigUpdate = true;
      if (req.body.expiresAt === null || String(req.body.expiresAt).trim() === '') {
        nextExpiresSql = null;
        nextExpiresIso = null;
      } else {
        const expDate = parseToDate(String(req.body.expiresAt));
        if (!expDate) {
          return sendTicketError(res, new TicketApiError(400, 'VALIDATION_ERROR', 'Format tanggal kedaluwarsa tidak valid.'));
        }
        nextExpiresSql = toMysqlUtcSeconds(expDate);
        nextExpiresIso = expDate.toISOString();
      }
    }

    let nextRateLimit = Number(existing.rate_limit_per_min || 60);
    if (req.body?.rateLimitPerMin !== undefined) {
      hasConfigUpdate = true;
      const rl = Math.floor(Number(req.body.rateLimitPerMin));
      if (!Number.isFinite(rl) || rl < 1 || rl > 5000) {
        return sendTicketError(res, new TicketApiError(400, 'VALIDATION_ERROR', 'Rate limit per menit wajib antara 1 hingga 5000.'));
      }
      nextRateLimit = rl;
    }

    if (!hasActiveUpdate && !hasConfigUpdate) {
      const toggled = !Boolean(existing.is_active);
      await executeQuery(`UPDATE api_keys SET is_active = ? WHERE id = ?${demoModeSqlPredicate(undefined, showDemo)}`, [Boolean(toggled), keyId]);
      await recordTicketIntegrationLog({
        eventType: 'API_KEY_TOGGLED',
        source: 'ADMIN_UI',
        httpStatus: 200,
        systemName: existing.system_name,
        apiKeyId: existing.id,
        apiKeyName: existing.name,
        actorName: req.user!.name,
        isDemo: showDemo,
        message: `Status API Key "${existing.name}" diubah menjadi ${toggled ? 'AKTIF' : 'NONAKTIF'} oleh ${req.user!.name}.`
      });
      return res.json({
        ok: true,
        message: `API Key "${existing.name}" berhasil ${toggled ? 'diaktifkan' : 'dinonaktifkan'}.`,
        key: {
          id: existing.id,
          name: existing.name,
          system_name: existing.system_name,
          is_active: toggled,
          expires_at: nextExpiresIso,
          rate_limit_per_min: nextRateLimit,
          allowed_actions: parseAllowedActions(existing.allowed_actions),
          created_at: existing.created_at,
          last_used_at: existing.last_used_at || null
        }
      });
    }

    await executeQuery(
      `UPDATE api_keys SET is_active = ?, expires_at = ?, rate_limit_per_min = ? WHERE id = ?${demoModeSqlPredicate(undefined, showDemo)}`,
      [Boolean(nextActive), nextExpiresSql, nextRateLimit, keyId]
    );

    const statusChanged = hasActiveUpdate && nextActive !== Boolean(existing.is_active);
    await recordTicketIntegrationLog({
      eventType: statusChanged && !hasConfigUpdate ? 'API_KEY_TOGGLED' : 'API_KEY_UPDATED',
      source: 'ADMIN_UI',
      httpStatus: 200,
      systemName: existing.system_name,
      apiKeyId: existing.id,
      apiKeyName: existing.name,
      actorName: req.user!.name,
      isDemo: showDemo,
      message: statusChanged && !hasConfigUpdate
        ? `Status API Key "${existing.name}" diubah menjadi ${nextActive ? 'AKTIF' : 'NONAKTIF'} oleh ${req.user!.name}.`
        : `Pengaturan API Key "${existing.name}" diperbarui oleh ${req.user!.name} (Status: ${nextActive ? 'AKTIF' : 'NONAKTIF'}, Limit: ${nextRateLimit}/mnt${nextExpiresIso ? `, Exp: ${nextExpiresIso.slice(0, 10)}` : ''}).`
    });

    return res.json({
      ok: true,
      message: `API Key "${existing.name}" berhasil diperbarui.`,
      key: {
        id: existing.id,
        name: existing.name,
        system_name: existing.system_name,
        is_active: nextActive,
        expires_at: nextExpiresIso,
        rate_limit_per_min: nextRateLimit,
        allowed_actions: parseAllowedActions(existing.allowed_actions),
        created_at: existing.created_at,
        last_used_at: existing.last_used_at || null
      }
    });
  } catch (err: unknown) {
    return sendTicketError(res, toTicketError(err, 'Gagal memperbarui API Key.'));
  }
});

// DELETE /api/tickets/keys/:id
router.delete('/keys/:id', requireAuth, requireFeature('integration_tickets'), async (req: AuthenticatedRequest, res) => {
  try {
    const keyId = String(req.params.id || '').trim();
    const showDemo = await isDemoModeEnabled();
    const existingRows = await executeQuery<ApiKeyRecord>(
      `SELECT * FROM api_keys WHERE id = ?${demoModeSqlPredicate(undefined, showDemo)}`,
      [keyId]
    );
    if (!existingRows || existingRows.length === 0) {
      return sendTicketError(res, new TicketApiError(404, 'NOT_FOUND', 'API Key tidak ditemukan.'));
    }
    const existing = existingRows[0];

    await executeQuery(`DELETE FROM api_keys WHERE id = ?${demoModeSqlPredicate(undefined, showDemo)}`, [keyId]);
    apiKeyRateLimitBuckets.delete(keyId);

    await recordTicketIntegrationLog({
      eventType: 'API_KEY_DELETED',
      source: 'ADMIN_UI',
      httpStatus: 200,
      systemName: existing.system_name,
      apiKeyId: existing.id,
      apiKeyName: existing.name,
      actorName: req.user!.name,
      isDemo: showDemo,
      message: `API Key "${existing.name}" (${existing.system_name}) dihapus permanen oleh ${req.user!.name}.`
    });

    return res.json({
      ok: true,
      message: `API Key "${existing.name}" berhasil dihapus.`
    });
  } catch (err: unknown) {
    return sendTicketError(res, toTicketError(err, 'Gagal menghapus API Key.'));
  }
});

// GET /api/tickets/logs — Dapat diakses oleh developer & admin (izin kelola API Key tetap integration_tickets)
router.get('/logs', requireAuth, requireRole(['developer', 'admin']), async (req: AuthenticatedRequest, res: express.Response) => {
  try {
    const source = req.query.source ? String(req.query.source).trim().toUpperCase() : '';
    const eventType = req.query.eventType ? String(req.query.eventType).trim().toUpperCase() : '';
    const level = req.query.level ? String(req.query.level).trim().toUpperCase() : '';
    const pathFilter = req.query.path ? String(req.query.path).trim() : '';
    const requestIdFilter = req.query.requestId ? String(req.query.requestId).trim() : '';
    const dateFromRaw = req.query.dateFrom ? String(req.query.dateFrom).trim() : '';
    const dateToRaw = req.query.dateTo ? String(req.query.dateTo).trim() : '';
    const status = req.query.status ? String(req.query.status).trim().toLowerCase() : '';
    const search = req.query.search ? String(req.query.search).trim() : '';
    const limitRaw = req.query.limit ? parseInt(String(req.query.limit), 10) : 100;
    const offsetRaw = req.query.offset ? parseInt(String(req.query.offset), 10) : 0;
    const limit = Number.isFinite(limitRaw) ? Math.min(1000, Math.max(1, limitRaw)) : 100;
    const offset = Number.isFinite(offsetRaw) ? Math.max(0, offsetRaw) : 0;

    const showDemo = await isDemoModeEnabled();
    const conditions: string[] = [showDemo ? 'COALESCE(is_demo, 0) = 1' : 'COALESCE(is_demo, 0) = 0'];
    const params: unknown[] = [];

    if (source && source !== 'ALL') {
      conditions.push('source = ?');
      params.push(source);
    }
    if (eventType && eventType !== 'ALL') {
      conditions.push('event_type = ?');
      params.push(eventType);
    }
    if (level && level !== 'ALL' && (level === 'INFO' || level === 'WARN' || level === 'ERROR')) {
      conditions.push("COALESCE(level, 'INFO') = ?");
      params.push(level);
    }
    if (pathFilter) {
      conditions.push("LOWER(COALESCE(path, '')) LIKE ?");
      params.push(`%${pathFilter.toLowerCase()}%`);
    }
    if (requestIdFilter) {
      conditions.push("LOWER(COALESCE(request_id, '')) LIKE ?");
      params.push(`%${requestIdFilter.toLowerCase()}%`);
    }
    if (dateFromRaw) {
      const fromMatch = dateFromRaw.match(/^(\d{4})-(\d{2})-(\d{2})$/);
      const fromDate = fromMatch
        ? new Date(Date.UTC(Number(fromMatch[1]), Number(fromMatch[2]) - 1, Number(fromMatch[3]) - 1, 17, 0, 0, 0))
        : parseToDate(dateFromRaw);
      if (fromDate) {
        conditions.push('created_at >= ?');
        params.push(toMysqlUtcDatetime(fromDate));
      }
    }
    if (dateToRaw) {
      const toMatch = dateToRaw.match(/^(\d{4})-(\d{2})-(\d{2})$/);
      const toDate = toMatch
        ? new Date(Date.UTC(Number(toMatch[1]), Number(toMatch[2]) - 1, Number(toMatch[3]), 16, 59, 59, 999))
        : parseToDate(dateToRaw);
      if (toDate) {
        conditions.push('created_at <= ?');
        params.push(toMysqlUtcDatetime(toDate));
      }
    }
    if (status === 'success') {
      conditions.push('http_status < 400');
    } else if (status === 'failed') {
      conditions.push('http_status >= 400');
    }
    if (search) {
      const like = `%${search.toLowerCase()}%`;
      conditions.push(
        "(LOWER(COALESCE(ticket_id, '')) LIKE ? OR LOWER(COALESCE(ticket_title, '')) LIKE ? OR LOWER(COALESCE(system_name, '')) LIKE ? OR LOWER(COALESCE(technician_name, '')) LIKE ? OR LOWER(COALESCE(api_key_name, '')) LIKE ? OR LOWER(COALESCE(actor_name, '')) LIKE ? OR LOWER(COALESCE(activity_id, '')) LIKE ? OR LOWER(COALESCE(message, '')) LIKE ? OR LOWER(COALESCE(items_json, '')) LIKE ? OR LOWER(COALESCE(request_id, '')) LIKE ? OR LOWER(COALESCE(path, '')) LIKE ? OR LOWER(COALESCE(empty_reason, '')) LIKE ?)"
      );
      for (let i = 0; i < 12; i++) params.push(like);
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const countRows = await executeQuery<{ total: number | string }>(
      `SELECT COUNT(*) AS total FROM ticket_integration_logs ${whereClause}`,
      params
    );
    const total = Number(countRows?.[0]?.total || 0);

    interface TicketLogDbRow {
      id: string;
      event_type: string;
      source: string;
      http_status: number | string;
      request_id?: string | null;
      level?: string | null;
      method?: string | null;
      path?: string | null;
      query_json?: string | null;
      client_info?: string | null;
      duration_ms?: number | string | null;
      data_source?: string | null;
      empty_reason?: string | null;
      debug_json?: string | null;
      error_stack?: string | null;
      ticket_id?: string | null;
      ticket_title?: string | null;
      system_name?: string | null;
      technician_name?: string | null;
      api_key_id?: string | null;
      api_key_name?: string | null;
      actor_name?: string | null;
      activity_id?: string | null;
      items_json?: string | null;
      message?: string | null;
      created_at?: string;
    }

    const rows = await executeQuery<TicketLogDbRow>(
      `SELECT * FROM ticket_integration_logs ${whereClause} ORDER BY created_at DESC LIMIT ? OFFSET ?`,
      [...params, limit, offset]
    );

    const parseJsonObject = (raw?: string | null): Record<string, unknown> | null => {
      if (!raw) return null;
      try {
        const parsed: unknown = JSON.parse(raw);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          return parsed as Record<string, unknown>;
        }
        return null;
      } catch {
        return null;
      }
    };

    const logs = rows.map(row => {
      let items: Array<{
        sku?: string;
        name?: string;
        quantity: number;
        remainingQty?: number;
        unit?: string;
        boxKode?: string | null;
      }> = [];
      if (row.items_json) {
        try {
          const parsed: unknown = JSON.parse(row.items_json);
          if (Array.isArray(parsed)) items = parsed;
        } catch {
          items = [];
        }
      }
      const httpStatus = Number(row.http_status || 200);
      const normalizedLevel: IntegrationLogLevel =
        row.level === 'ERROR' || row.level === 'WARN' || row.level === 'INFO'
          ? row.level
          : httpStatus >= 500
            ? 'ERROR'
            : httpStatus >= 400
              ? 'WARN'
              : 'INFO';
      return {
        id: row.id,
        requestId: row.request_id || null,
        level: normalizedLevel,
        eventType: row.event_type,
        source: row.source,
        httpStatus,
        method: row.method || null,
        path: row.path || null,
        query: parseJsonObject(row.query_json),
        clientInfo: row.client_info || null,
        durationMs:
          row.duration_ms !== null && row.duration_ms !== undefined && Number.isFinite(Number(row.duration_ms))
            ? Number(row.duration_ms)
            : null,
        dataSource: row.data_source || null,
        emptyReason: row.empty_reason || null,
        debugInfo: parseJsonObject(row.debug_json),
        errorStack: row.error_stack || null,
        ticketId: row.ticket_id || null,
        ticketTitle: row.ticket_title || null,
        systemName: row.system_name || null,
        technicianName: row.technician_name || null,
        apiKeyId: row.api_key_id || null,
        apiKeyName: row.api_key_name || null,
        actorName: row.actor_name || null,
        activityId: row.activity_id || null,
        items,
        message: row.message || '',
        createdAt: row.created_at
      };
    });

    const dbRuntime = getDbRuntimeStatus();

    return res.json({
      ok: true,
      total,
      limit,
      offset,
      activeDataSource: dbRuntime.activeDriver,
      isConfiguredFallback: dbRuntime.isConfiguredFallback,
      fallbackReason: dbRuntime.fallbackReason || null,
      fallbackOccurredAt: dbRuntime.fallbackOccurredAt || null,
      logDebugEnabled: isLogDebugEnabled(),
      logs
    });
  } catch (err: unknown) {
    return sendTicketError(res, toTicketError(err, 'Gagal membaca log aktivitas integrasi tiket.'));
  }
});

export default router;

