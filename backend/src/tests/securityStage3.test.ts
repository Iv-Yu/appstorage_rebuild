/**
 * Security Stage 3 (Medium + Hardening) Verification Tests
 * - 3.1: Deleted /api/auth/activity-logs & /:id/details return 404
 * - 3.2: Role hierarchy enforced on all /api/auth/users/* actions (non-admin with users_manage cannot manage/promote Admin)
 * - 3.3: GET /api/whatsapp/logs requires wa_alert_recipients feature (technician -> 403, admin -> 200)
 * - Hardening: validateExternalWebhookUrl allows legitimate fc-/fd- domains, blocks IPv6 ULA/mapped-IPv4,
 *              DNS resolution check blocks hostnames resolving to private/loopback IPs,
 *              FonnteProvider refuses redirects (redirect: 'manual' / rejects 3xx)
 * - Hardening: CSP header present; HSTS sent only on HTTPS
 * - Hardening: Generic HTTP 500 response does not leak internal error details
 */

import http from 'http';
import express from 'express';
import { initDatabase, executeQuery } from '../db/database';
import { AuthService } from '../services/authService';
import { SessionService } from '../services/sessionService';
import { authenticate } from '../middleware/authMiddleware';
import authRouter from '../routes/auth';
import whatsappRouter from '../routes/whatsapp';
import { validateExternalWebhookUrl } from '../integrations/whatsapp/typingQueue';
import * as typingQueueMod from '../integrations/whatsapp/typingQueue';
import { FonnteProvider } from '../integrations/whatsapp/fonnte';
import * as errorUtilsMod from '../utils/errorUtils';

let passed = 0;
let failed = 0;

function check(condition: boolean, label: string, detail?: string): void {
  if (condition) {
    console.log(`  [PASS] ${label}`);
    passed++;
  } else {
    console.error(`  [FAIL] ${label}${detail ? ` (${detail})` : ''}`);
    failed++;
  }
}

async function reqJson(
  baseUrl: string,
  method: string,
  path: string,
  cookie?: string,
  body?: unknown,
  extraHeaders?: Record<string, string>
): Promise<{ status: number; data: Record<string, unknown>; headers: Headers }> {
  const headers: Record<string, string> = { ...(extraHeaders || {}) };
  if (cookie) headers.Cookie = cookie;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined
  });
  const text = await res.text();
  let data: Record<string, unknown> = {};
  try {
    data = JSON.parse(text) as Record<string, unknown>;
  } catch {
    data = { raw: text };
  }
  return { status: res.status, data, headers: res.headers };
}

function cookieFor(sess: { accessToken: string; deviceId: string }): string {
  return `fieldops_access=${sess.accessToken}; fieldops_device=${sess.deviceId}`;
}

async function run(): Promise<void> {
  console.log('================================================================');
  console.log('  FIELDOPS IT - SECURITY STAGE 3 (MEDIUM + HARDENING) TESTS');
  console.log('================================================================\n');

  await initDatabase({ forceMemory: true });

  const app = express();
  app.set('trust proxy', 'loopback');
  let securityHeadersMod: { applySecurityHeaders?: express.RequestHandler } = {};
  try {
    securityHeadersMod = (await import('../middleware/securityHeaders')) as { applySecurityHeaders?: express.RequestHandler };
  } catch {
    securityHeadersMod = {};
  }
  if (typeof securityHeadersMod.applySecurityHeaders === 'function') {
    app.use(securityHeadersMod.applySecurityHeaders);
  }
  app.use(express.json());
  app.use(authenticate);
  app.use('/api/auth', authRouter);
  app.use('/api/whatsapp', whatsappRouter);
  app.get('/api/test-500', (_req, res) => {
    const fn = (errorUtilsMod as { sendInternalError?: (r: express.Response, e: unknown, ctx?: string) => express.Response }).sendInternalError;
    if (typeof fn === 'function') {
      fn(res, new Error('ER_BAD_FIELD_ERROR: secret_table.secret_col'), 'test-500');
      return;
    }
    res.status(500).json({ success: false, message: 'ER_BAD_FIELD_ERROR: secret_table.secret_col' });
  });

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  const suffix = Date.now().toString().slice(-6);
  const { hash, salt } = AuthService.hashPassword('Stage3Pass!#9');

  const seedUser = async (id: string, username: string, role: string, featurePerms?: Record<string, boolean>) => {
    await executeQuery(
      `INSERT INTO users (id, username, name, email, role, department, phone, password_hash, salt, status)
       VALUES (?, ?, ?, ?, ?, 'IT Ops', '081234567890', ?, ?, 'ACTIVE')`,
      [
        id,
        username,
        `Name ${username}`,
        `${username}@test.local`,
        role,
        hash,
        salt
      ]
    );
    if (featurePerms) {
      await executeQuery('UPDATE users SET feature_permissions = ? WHERE id = ?', [JSON.stringify(featurePerms), id]);
    }
    return SessionService.createSession(
      {
        id,
        username,
        name: `Name ${username}`,
        email: `${username}@test.local`,
        role: role as 'developer' | 'admin' | 'technician',
        department: 'IT Ops',
        phone: '081234567890',
        status: 'ACTIVE',
        feature_permissions: featurePerms
      },
      '127.0.0.1',
      'stage3-test'
    );
  };

  try {
    const adminId = `s3-adm-${suffix}`;
    const techMgrId = `s3-tmgr-${suffix}`;
    const techPlainId = `s3-tpln-${suffix}`;
    const techTargetId = `s3-ttgt-${suffix}`;

    const adminSess = await seedUser(adminId, `s3_adm_${suffix}`, 'admin');
    const techMgrSess = await seedUser(techMgrId, `s3_tmgr_${suffix}`, 'technician', { users_manage: true });
    const techPlainSess = await seedUser(techPlainId, `s3_tpln_${suffix}`, 'technician');
    await seedUser(techTargetId, `s3_ttgt_${suffix}`, 'technician');

    const adminCookie = cookieFor(adminSess);
    const techMgrCookie = cookieFor(techMgrSess);
    const techPlainCookie = cookieFor(techPlainSess);

    // ------------------------------------------------------------------
    // 3.1 Deleted /api/auth/activity-logs routes
    // ------------------------------------------------------------------
    console.log('3.1 Deleted /api/auth/activity-logs routes');
    const actList = await reqJson(baseUrl, 'GET', '/api/auth/activity-logs', techPlainCookie);
    check(actList.status === 404, 'GET /api/auth/activity-logs returns 404 (removed)', `got ${actList.status}`);
    const actDetail = await reqJson(baseUrl, 'GET', '/api/auth/activity-logs/AKT-20260101-0001/details', techPlainCookie);
    check(actDetail.status === 404, 'GET /api/auth/activity-logs/:id/details returns 404 (removed)', `got ${actDetail.status}`);

    // ------------------------------------------------------------------
    // 3.2 Role hierarchy on /api/auth/users/*
    // ------------------------------------------------------------------
    console.log('\n3.2 Role hierarchy on /api/auth/users/*');
    const techCreateAdmin = await reqJson(baseUrl, 'POST', '/api/auth/users', techMgrCookie, {
      username: `s3_newadm_${suffix}`,
      name: 'New Admin',
      email: `s3_newadm_${suffix}@test.local`,
      role: 'admin',
      phone: '081234567891',
      password: 'UserPass#12345'
    });
    check(techCreateAdmin.status === 403, 'Technician with users_manage blocked (403) from creating Admin', `got ${techCreateAdmin.status}`);

    const techApproveAdmin = await reqJson(baseUrl, 'POST', `/api/auth/users/${adminId}/approve`, techMgrCookie);
    check(techApproveAdmin.status === 403, 'Technician with users_manage blocked (403) from approving Admin account', `got ${techApproveAdmin.status}`);

    const techPromoteToAdmin = await reqJson(baseUrl, 'POST', `/api/auth/users/${techTargetId}/approve`, techMgrCookie, { role: 'admin' });
    check(techPromoteToAdmin.status === 403, 'Technician with users_manage blocked (403) from promoting Technician to Admin', `got ${techPromoteToAdmin.status}`);

    const techRejectAdmin = await reqJson(baseUrl, 'POST', `/api/auth/users/${adminId}/reject`, techMgrCookie);
    check(techRejectAdmin.status === 403, 'Technician with users_manage blocked (403) from rejecting Admin account', `got ${techRejectAdmin.status}`);

    const techStatusAdmin = await reqJson(baseUrl, 'POST', `/api/auth/users/${adminId}/status`, techMgrCookie, { status: 'SUSPENDED' });
    check(techStatusAdmin.status === 403, 'Technician with users_manage blocked (403) from changing Admin status', `got ${techStatusAdmin.status}`);

    const techPhoneAdmin = await reqJson(baseUrl, 'PATCH', `/api/auth/users/${adminId}/phone`, techMgrCookie, { phone: '081299998888' });
    check(techPhoneAdmin.status === 403, 'Technician with users_manage blocked (403) from editing Admin phone', `got ${techPhoneAdmin.status}`);

    const techResetAdmin = await reqJson(baseUrl, 'POST', `/api/auth/users/${adminId}/reset-password`, techMgrCookie, { newPassword: 'HijackedPassword#1' });
    check(techResetAdmin.status === 403, 'Technician with users_manage blocked (403) from resetting Admin password', `got ${techResetAdmin.status}`);

    const techSessionsAdmin = await reqJson(baseUrl, 'GET', `/api/auth/users/${adminId}/sessions`, techMgrCookie);
    check(techSessionsAdmin.status === 403, 'Technician with users_manage blocked (403) from listing Admin sessions', `got ${techSessionsAdmin.status}`);

    const techRevokeOneAdmin = await reqJson(baseUrl, 'DELETE', `/api/auth/users/${adminId}/sessions/${adminSess.sessionId}`, techMgrCookie);
    check(techRevokeOneAdmin.status === 403, 'Technician with users_manage blocked (403) from revoking one Admin session', `got ${techRevokeOneAdmin.status}`);

    const techRevokeAllAdmin = await reqJson(baseUrl, 'POST', `/api/auth/users/${adminId}/revoke-sessions`, techMgrCookie);
    check(techRevokeAllAdmin.status === 403, 'Technician with users_manage blocked (403) from revoking all Admin sessions', `got ${techRevokeAllAdmin.status}`);

    const techDeleteAdmin = await reqJson(baseUrl, 'DELETE', `/api/auth/users/${adminId}`, techMgrCookie);
    check(techDeleteAdmin.status === 403, 'Technician with users_manage blocked (403) from deleting Admin account', `got ${techDeleteAdmin.status}`);

    const techStatusPeer = await reqJson(baseUrl, 'POST', `/api/auth/users/${techTargetId}/status`, techMgrCookie, { status: 'ACTIVE' });
    check(techStatusPeer.status === 200, 'Technician with users_manage can still manage peer Technician account', `got ${techStatusPeer.status}`);

    // ------------------------------------------------------------------
    // 3.3 GET /api/whatsapp/logs requires wa_alert_recipients
    // ------------------------------------------------------------------
    console.log('\n3.3 GET /api/whatsapp/logs RBAC');
    const techWaLogs = await reqJson(baseUrl, 'GET', '/api/whatsapp/logs', techPlainCookie);
    check(techWaLogs.status === 403, 'Technician blocked (403) from GET /api/whatsapp/logs', `got ${techWaLogs.status}`);

    const adminWaLogs = await reqJson(baseUrl, 'GET', '/api/whatsapp/logs', adminCookie);
    check(adminWaLogs.status === 200 && adminWaLogs.data.success === true, 'Admin allowed (200) to read GET /api/whatsapp/logs', `got ${adminWaLogs.status}`);

    // ------------------------------------------------------------------
    // Hardening: SSRF webhook URL validation, DNS lookup & redirect rejection
    // ------------------------------------------------------------------
    console.log('\n3.4 Webhook SSRF & Redirect Hardening');
    const fcDomain = validateExternalWebhookUrl('https://fc-example.com/webhook');
    check(fcDomain.valid === true, 'Legitimate domain starting with "fc" is allowed', fcDomain.reason);
    const fdDomain = validateExternalWebhookUrl('https://fd-gateway.example.com/send');
    check(fdDomain.valid === true, 'Legitimate domain starting with "fd" is allowed', fdDomain.reason);

    const ipv6Ula = validateExternalWebhookUrl('http://[fd12:3456:789a::1]/webhook');
    check(ipv6Ula.valid === false, 'IPv6 ULA literal [fd12:...] is blocked');
    const ipv6Mapped = validateExternalWebhookUrl('http://[::ffff:127.0.0.1]/webhook');
    check(ipv6Mapped.valid === false, 'IPv4-mapped IPv6 loopback [::ffff:127.0.0.1] is blocked');

    const dnsValidator = (typingQueueMod as {
      validateExternalWebhookUrlResolved?: (
        rawUrl: string,
        lookupFn?: (hostname: string) => Promise<Array<{ address: string; family: number }>>
      ) => Promise<{ valid: boolean; reason?: string }>;
    }).validateExternalWebhookUrlResolved;
    check(typeof dnsValidator === 'function', 'validateExternalWebhookUrlResolved helper is exported');
    if (typeof dnsValidator === 'function') {
      const dnsLoopback = await dnsValidator('https://evil.example.com/hook', async () => [
        { address: '127.0.0.1', family: 4 }
      ]);
      check(dnsLoopback.valid === false, 'Hostname resolving to 127.0.0.1 via DNS is blocked');
      const dnsPrivate = await dnsValidator('https://internal.example.com/hook', async () => [
        { address: '10.0.0.8', family: 4 }
      ]);
      check(dnsPrivate.valid === false, 'Hostname resolving to 10.0.0.8 via DNS is blocked');
      const dnsIpv6Private = await dnsValidator('https://v6priv.example.com/hook', async () => [
        { address: 'fc00::1', family: 6 }
      ]);
      check(dnsIpv6Private.valid === false, 'Hostname resolving to fc00::1 via DNS is blocked');
      const dnsPublic = await dnsValidator('https://api.fonnte.com/send', async () => [
        { address: '104.21.10.20', family: 4 }
      ]);
      check(dnsPublic.valid === true, 'Hostname resolving to public IP passes DNS check', dnsPublic.reason);
    }

    // Check FonnteProvider rejects 3xx redirect and uses redirect: 'manual'
    const originalFetch = globalThis.fetch;
    let capturedRedirect: string | undefined;
    globalThis.fetch = (async (_url: string | URL | Request, init?: RequestInit) => {
      capturedRedirect = init?.redirect;
      return new Response('', { status: 302, headers: { Location: 'http://127.0.0.1:9999/secret' } });
    }) as typeof fetch;
    try {
      const provider = new FonnteProvider('https://fc-gateway.example.com/send', 'dummy-token', 'fonnte', {
        dnsLookupFn: async () => [{ address: '104.21.10.20', family: 4 }]
      });
      const result = await provider.sendMessage('081234567890', 'test');
      check(
        capturedRedirect === 'manual' && result.success === false,
        'FonnteProvider sets redirect="manual" and rejects 302 redirects',
        `redirect=${String(capturedRedirect)}, success=${String(result.success)}`
      );
    } finally {
      globalThis.fetch = originalFetch;
    }

    // ------------------------------------------------------------------
    // Hardening: CSP & conditional HSTS headers
    // ------------------------------------------------------------------
    console.log('\n3.5 Security Headers (CSP & Conditional HSTS)');
    const httpRes = await reqJson(baseUrl, 'GET', '/api/whatsapp/logs', adminCookie);
    const csp = httpRes.headers.get('content-security-policy') || '';
    const xfoHttp = httpRes.headers.get('x-frame-options');
    const hstsHttp = httpRes.headers.get('strict-transport-security');
    check(csp.includes("default-src 'self'"), 'Content-Security-Policy header is set with default-src self', `got "${csp}"`);
    check(
      csp.includes('https://aistudio.google.com') && !xfoHttp,
      'Dev/preview allows AI Studio iframe embedding without X-Frame-Options block',
      `csp="${csp}", xfo="${String(xfoHttp)}"`
    );
    check(!hstsHttp, 'Strict-Transport-Security is NOT set on plain HTTP requests', `got "${String(hstsHttp)}"`);

    const prevNodeEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    try {
      const prodRes = await reqJson(baseUrl, 'GET', '/api/whatsapp/logs', adminCookie, undefined, {
        Host: 'inventory.example.com'
      });
      const prodCsp = prodRes.headers.get('content-security-policy') || '';
      const prodXfo = prodRes.headers.get('x-frame-options') || '';
      check(
        prodCsp.includes("frame-ancestors 'self';") && prodXfo === 'SAMEORIGIN',
        'Self-hosted production enforces frame-ancestors self and X-Frame-Options SAMEORIGIN',
        `csp="${prodCsp}", xfo="${prodXfo}"`
      );
    } finally {
      process.env.NODE_ENV = prevNodeEnv;
    }

    const httpsRes = await reqJson(baseUrl, 'GET', '/api/whatsapp/logs', adminCookie, undefined, {
      'X-Forwarded-Proto': 'https'
    });
    const hstsHttps = httpsRes.headers.get('strict-transport-security') || '';
    check(hstsHttps.includes('max-age='), 'Strict-Transport-Security IS set on HTTPS requests', `got "${hstsHttps}"`);

    // ------------------------------------------------------------------
    // Hardening: Generic HTTP 500 response body
    // ------------------------------------------------------------------
    console.log('\n3.6 Generic HTTP 500 Error Response');
    const errRes = await reqJson(baseUrl, 'GET', '/api/test-500');
    const errMsg = String(errRes.data.message || '');
    check(
      errRes.status === 500 && !errMsg.includes('secret_table') && !errMsg.includes('ER_BAD_FIELD_ERROR'),
      'HTTP 500 response omits internal DB/error details',
      `got "${errMsg}"`
    );
  } finally {
    server.close();
  }

  console.log(`\nHasil: ${passed} PASS, ${failed} FAIL`);
  process.exit(failed > 0 ? 1 : 0);
}

run().catch((err) => {
  console.error('Fatal test error:', err);
  process.exit(1);
});
