/**
 * HTTP Security Headers Middleware (CSP, conditional HSTS, nosniff, frame & referrer policy)
 * FieldOps IT Inventory
 */

import type { NextFunction, Request, Response } from 'express';

function isPreviewOrEmbeddedHost(req: Request): boolean {
  if (process.env.NODE_ENV !== 'production') {
    return true;
  }
  const host = String(req.headers['x-forwarded-host'] || req.headers.host || '')
    .split(',')[0]
    .trim()
    .toLowerCase();
  return host.endsWith('.run.app');
}

function buildContentSecurityPolicy(frameAncestors: string): string {
  return [
    "default-src 'self'",
    "script-src 'self' 'unsafe-inline'",
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    "font-src 'self' https://fonts.gstatic.com data:",
    "img-src 'self' data: blob: https:",
    "connect-src 'self' https: wss: http://localhost:* http://127.0.0.1:* ws://localhost:* ws://127.0.0.1:*",
    "object-src 'none'",
    "base-uri 'self'",
    `frame-ancestors ${frameAncestors}`,
    "form-action 'self'"
  ].join('; ');
}

const PREVIEW_FRAME_ANCESTORS =
  "'self' https://aistudio.google.com https://*.google.com https://*.googleusercontent.com https://*.run.app";

export function applySecurityHeaders(req: Request, res: Response, next: NextFunction): void {
  const customAncestors = String(process.env.ALLOW_FRAME_ANCESTORS || '').trim();
  const allowPreviewEmbed = Boolean(customAncestors) || isPreviewOrEmbeddedHost(req);
  const frameAncestors = customAncestors || (allowPreviewEmbed ? PREVIEW_FRAME_ANCESTORS : "'self'");

  res.setHeader('X-Content-Type-Options', 'nosniff');
  if (!allowPreviewEmbed) {
    res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  }
  res.setHeader('X-XSS-Protection', '1; mode=block');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Content-Security-Policy', buildContentSecurityPolicy(frameAncestors));

  // HSTS hanya dikirim pada koneksi HTTPS (menghormati TRUST_PROXY Express via req.secure)
  if (req.secure) {
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  }

  next();
}
