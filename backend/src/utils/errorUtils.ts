/**
 * Error handling utilities (Backend)
 */

import type { Response } from 'express';

export const GENERIC_INTERNAL_ERROR_MESSAGE = 'Terjadi kesalahan internal pada server.';

export function getErrorMessage(err: unknown, fallback: string = 'Terjadi kesalahan pada server.'): string {
  if (err instanceof Error && err.message) {
    return err.message;
  }
  if (typeof err === 'string' && err.trim().length > 0) {
    return err;
  }
  if (err && typeof err === 'object' && 'message' in err) {
    const msg = (err as { message?: unknown }).message;
    if (typeof msg === 'string' && msg.trim().length > 0) {
      return msg;
    }
  }
  return fallback;
}

/**
 * Mencatat detail error asli hanya di log server dan mengirim pesan umum pada HTTP 500.
 */
export function sendInternalError(
  res: Response,
  err: unknown,
  context: string = 'API',
  options?: { useOkField?: boolean; code?: string }
): Response {
  const requestId = typeof res.locals?.requestId === 'string' ? res.locals.requestId : undefined;
  const rawMessage = getErrorMessage(err);
  console.error(`[${context}]${requestId ? ` [req=${requestId}]` : ''} Internal Error:`, rawMessage);

  if (options?.useOkField) {
    return res.status(500).json({
      ok: false,
      code: options.code || 'INTERNAL_ERROR',
      message: GENERIC_INTERNAL_ERROR_MESSAGE,
      ...(requestId ? { requestId } : {})
    });
  }

  return res.status(500).json({
    success: false,
    ...(options?.code ? { code: options.code } : {}),
    message: GENERIC_INTERNAL_ERROR_MESSAGE,
    ...(requestId ? { requestId } : {})
  });
}
