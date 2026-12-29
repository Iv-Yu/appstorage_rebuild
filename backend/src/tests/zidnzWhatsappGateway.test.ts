/**
 * Unit & integration tests for Zidnz WhatsApp Gateway provider,
 * WhatsappAlertService failover/no-retry guards, and Express route RBAC.
 * Run with: npx tsx backend/src/tests/zidnzWhatsappGateway.test.ts
 */

import assert from 'node:assert/strict';
import express, { NextFunction, Response } from 'express';
import http from 'node:http';
import {
  FonnteProvider,
  isWhatsAppGroupTarget,
  normalizeZidnzBaseUrl,
  ZIDNZ_MIN_TIMEOUT_MS
} from '../integrations/whatsapp/fonnte';
import { SendResult } from '../integrations/whatsapp/provider';
import { WaGatewayConfig, WhatsappAlertService } from '../services/whatsappAlertService';
import whatsappRouter from '../routes/whatsapp';
import { AuthenticatedRequest } from '../middleware/authMiddleware';
import { UserProfile } from '../services/authService';

let passed = 0;
let failed = 0;

async function runTest(name: string, fn: () => Promise<void> | void): Promise<void> {
  try {
    await fn();
    passed++;
    console.log(`  PASS  ${name}`);
  } catch (err) {
    failed++;
    console.error(`  FAIL  ${name}`);
    console.error(`        ${err instanceof Error ? err.stack || err.message : String(err)}`);
  }
}

const publicDns = async () => [{ address: '203.0.113.10', family: 4 }];
const privateDns = async () => [{ address: '127.0.0.1', family: 4 }];

interface CapturedCall {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: string;
  redirect?: string;
}

function makeMockFetch(
  handler: (call: CapturedCall, init?: RequestInit) => Promise<Response | globalThis.Response>
): { calls: CapturedCall[]; restore: () => void } {
  const originalFetch = globalThis.fetch;
  const calls: CapturedCall[] = [];
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const rawHeaders = init?.headers;
    const headers: Record<string, string> = {};
    if (rawHeaders instanceof Headers) {
      rawHeaders.forEach((v, k) => {
        headers[k.toLowerCase()] = v;
      });
    } else if (Array.isArray(rawHeaders)) {
      for (const [k, v] of rawHeaders) {
        headers[k.toLowerCase()] = v;
      }
    } else if (rawHeaders && typeof rawHeaders === 'object') {
      for (const [k, v] of Object.entries(rawHeaders)) {
        headers[k.toLowerCase()] = String(v);
      }
    }
    const call: CapturedCall = {
      url,
      method: String(init?.method || 'GET').toUpperCase(),
      headers,
      body: typeof init?.body === 'string' ? init.body : '',
      redirect: init?.redirect
    };
    calls.push(call);
    return (await handler(call, init)) as globalThis.Response;
  }) as typeof fetch;

  return {
    calls,
    restore: () => {
      globalThis.fetch = originalFetch;
    }
  };
}

function jsonResponse(status: number, body: unknown): globalThis.Response {
  return new globalThis.Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' }
  });
}

async function main(): Promise<void> {
  console.log('\n=== Zidnz WhatsApp Gateway Tests ===');

  await runTest('ZIDNZ_MIN_TIMEOUT_MS is at least 60 seconds', () => {
    assert.ok(ZIDNZ_MIN_TIMEOUT_MS >= 60_000, `Expected >= 60000, got ${ZIDNZ_MIN_TIMEOUT_MS}`);
  });

  await runTest('normalizeZidnzBaseUrl strips trailing slashes and known endpoint suffixes', () => {
    assert.equal(normalizeZidnzBaseUrl('https://wa.domainanda.com/v1/'), 'https://wa.domainanda.com/v1');
    assert.equal(normalizeZidnzBaseUrl('https://wa.domainanda.com/v1/send_message'), 'https://wa.domainanda.com/v1');
    assert.equal(normalizeZidnzBaseUrl('https://wa.domainanda.com/v1/send_message_group/'), 'https://wa.domainanda.com/v1');
    assert.equal(normalizeZidnzBaseUrl('https://wa.domainanda.com/v1/send_image_url'), 'https://wa.domainanda.com/v1');
    assert.equal(normalizeZidnzBaseUrl('https://wa.domainanda.com/v1/send_image_group'), 'https://wa.domainanda.com/v1');
    assert.equal(normalizeZidnzBaseUrl('https://wa.domainanda.com/v1/groups'), 'https://wa.domainanda.com/v1');
    assert.equal(isWhatsAppGroupTarget('120363042345678901@g.us'), true);
    assert.equal(isWhatsAppGroupTarget('081234567890'), false);
  });

  await runTest('sendMessage sends x-api-key, converts 08 to 62, parses message_id', async () => {
    const mock = makeMockFetch(async () =>
      jsonResponse(200, { status: '200', ack: 'sent', message: 'Success', message_id: '3EB0ABC123' })
    );
    try {
      const provider = new FonnteProvider('https://wa.example.com/v1/send_message', 'secret-zidnz-key', 'zidnz', {
        dnsLookupFn: publicDns,
        phoneFormat: '08' // must still force 62 for zidnz
      });
      const res = await provider.sendMessage('081234567890', 'Halo tes Zidnz');
      assert.equal(res.success, true);
      assert.equal(res.httpStatus, 200);
      assert.equal(res.messageId, '3EB0ABC123');
      assert.equal(res.usedNativeTyping, true);
      assert.equal(mock.calls.length, 1);
      assert.equal(mock.calls[0].url, 'https://wa.example.com/v1/send_message');
      assert.equal(mock.calls[0].headers['x-api-key'], 'secret-zidnz-key');
      assert.equal(mock.calls[0].redirect, 'manual');
      const body = JSON.parse(mock.calls[0].body);
      assert.deepEqual(body, { phone_no: '6281234567890', message: 'Halo tes Zidnz' });
    } finally {
      mock.restore();
    }
  });

  await runTest('sendMessage routes @g.us group targets to /send_message_group with group_id', async () => {
    const mock = makeMockFetch(async () =>
      jsonResponse(200, { status: '200', ack: 'sent', message: 'Success', message_id: '3EB0GRP01' })
    );
    try {
      const provider = new FonnteProvider('https://wa.example.com/v1', 'secret-zidnz-key', 'zidnz', {
        dnsLookupFn: publicDns
      });
      const res = await provider.sendMessage('120363042345678901@g.us', 'Info grup');
      assert.equal(res.success, true);
      assert.equal(mock.calls.length, 1);
      assert.equal(mock.calls[0].url, 'https://wa.example.com/v1/send_message_group');
      assert.deepEqual(JSON.parse(mock.calls[0].body), {
        group_id: '120363042345678901@g.us',
        message: 'Info grup'
      });
    } finally {
      mock.restore();
    }
  });

  await runTest('sendMessage splits mixed phone + group comma list sequentially', async () => {
    const mock = makeMockFetch(async (call) =>
      jsonResponse(200, {
        status: '200',
        ack: 'sent',
        message: 'Success',
        message_id: call.url.endsWith('_group') ? 'MSG_GRP' : 'MSG_PH'
      })
    );
    try {
      const provider = new FonnteProvider('https://wa.example.com/v1', 'secret-zidnz-key', 'zidnz', {
        dnsLookupFn: publicDns
      });
      const res = await provider.sendMessage('081200001111, 1203630999@g.us', 'Ringkasan stok');
      assert.equal(res.success, true);
      assert.equal(mock.calls.length, 2);
      assert.equal(mock.calls[0].url, 'https://wa.example.com/v1/send_message');
      assert.equal(mock.calls[1].url, 'https://wa.example.com/v1/send_message_group');
    } finally {
      mock.restore();
    }
  });

  await runTest('sendMessage maps HTTP 400/401/404/429/503/500 and HTTP 200 with status:"400"', async () => {
    const cases: Array<{ http: number; body: unknown; expectedSuccess: boolean; expectedRetryable: boolean }> = [
      { http: 400, body: { status: '400', message: 'Invalid phone_no' }, expectedSuccess: false, expectedRetryable: false },
      { http: 401, body: { status: '401', message: 'Unauthorized' }, expectedSuccess: false, expectedRetryable: false },
      { http: 404, body: { status: '404', message: 'Not on WhatsApp' }, expectedSuccess: false, expectedRetryable: false },
      { http: 429, body: { status: '429', message: 'Queue full' }, expectedSuccess: false, expectedRetryable: true },
      { http: 503, body: { status: '503', message: 'WA disconnected' }, expectedSuccess: false, expectedRetryable: true },
      { http: 500, body: { status: '500', message: 'Gateway error' }, expectedSuccess: false, expectedRetryable: true },
      { http: 200, body: { status: '400', message: 'Bad payload' }, expectedSuccess: false, expectedRetryable: false }
    ];

    for (const tc of cases) {
      const mock = makeMockFetch(async () => jsonResponse(tc.http, tc.body));
      try {
        const provider = new FonnteProvider('https://wa.example.com/v1', 'secret-zidnz-key', 'zidnz', {
          dnsLookupFn: publicDns
        });
        const res = await provider.sendMessage('081234567890', 'Cek status');
        assert.equal(res.success, tc.expectedSuccess, `HTTP ${tc.http} success mismatch`);
        assert.equal(res.retryable, tc.expectedRetryable, `HTTP ${tc.http} retryable mismatch`);
      } finally {
        mock.restore();
      }
    }
  });

  await runTest('sendMessage timeout sets isTimeout=true, retryable=false, and stops next targets', async () => {
    const mock = makeMockFetch(async (_call, init) => {
      return await new Promise<globalThis.Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          const err = new Error('The operation was aborted.');
          err.name = 'AbortError';
          reject(err);
        });
      });
    });
    try {
      const provider = new FonnteProvider('https://wa.example.com/v1', 'secret-zidnz-key', 'zidnz', {
        dnsLookupFn: publicDns,
        timeoutMs: 40
      });
      const res = await provider.sendMessage('081200001111, 081200002222', 'Tes timeout');
      assert.equal(res.success, false);
      assert.equal(res.isTimeout, true);
      assert.equal(res.retryable, false);
      assert.equal(mock.calls.length, 1, 'Must stop immediately after timeout without sending next target');
    } finally {
      mock.restore();
    }
  });

  await runTest('sendImageUrl supports phone + group and blocks SSRF media URL and 302 redirects', async () => {
    const mock = makeMockFetch(async (call) => {
      if (call.url.includes('redirect.example')) {
        return new globalThis.Response('', { status: 302, headers: { location: 'https://evil.example' } });
      }
      return jsonResponse(200, { status: '200', ack: 'sent', message: 'Success', message_id: 'IMG_1' });
    });
    try {
      const provider = new FonnteProvider('https://wa.example.com/v1', 'secret-zidnz-key', 'zidnz', {
        dnsLookupFn: publicDns
      });
      const phoneRes = await provider.sendImageUrl('081234567890', 'https://cdn.example.com/foto.png', {
        caption: 'Bukti stok'
      });
      assert.equal(phoneRes.success, true);
      assert.equal(mock.calls[0].url, 'https://wa.example.com/v1/send_image_url');
      assert.deepEqual(JSON.parse(mock.calls[0].body), {
        phone_no: '6281234567890',
        url: 'https://cdn.example.com/foto.png',
        message: 'Bukti stok'
      });

      const grpRes = await provider.sendImageUrl('1203630423@g.us', 'https://cdn.example.com/foto.png');
      assert.equal(grpRes.success, true);
      assert.equal(mock.calls[1].url, 'https://wa.example.com/v1/send_image_group');
      assert.deepEqual(JSON.parse(mock.calls[1].body), {
        group_id: '1203630423@g.us',
        url: 'https://cdn.example.com/foto.png'
      });

      const ssrfRes = await provider.sendImageUrl('081234567890', 'http://127.0.0.1:8080/internal.png');
      assert.equal(ssrfRes.success, false);
      assert.equal(ssrfRes.isConfigError, true);
      assert.equal(mock.calls.length, 2, 'Must block loopback media URL before fetching');

      const redirProvider = new FonnteProvider('https://redirect.example/v1', 'secret-zidnz-key', 'zidnz', {
        dnsLookupFn: publicDns
      });
      const redirRes = await redirProvider.sendImageUrl('081234567890', 'https://cdn.example.com/foto.png');
      assert.equal(redirRes.success, false);
      assert.equal(redirRes.httpStatus, 302);
    } finally {
      mock.restore();
    }
  });

  await runTest('listGroups parses groups/data/array formats and rejects redirects & private DNS', async () => {
    const payloads: unknown[] = [
      { groups: [{ group_id: '12036301@g.us', name: 'Tim IT', participants_count: 12 }] },
      { data: [{ id: '12036302@g.us', subject: 'Gudang', participants: ['a', 'b'] }] },
      [{ jid: '12036303@g.us', title: 'Purchasing' }]
    ];
    for (const payload of payloads) {
      const mock = makeMockFetch(async () => jsonResponse(200, payload));
      try {
        const provider = new FonnteProvider('https://wa.example.com/v1', 'secret-zidnz-key', 'zidnz', {
          dnsLookupFn: publicDns
        });
        const res = await provider.listGroups();
        assert.equal(res.success, true);
        assert.equal(res.groups.length, 1);
        assert.equal(mock.calls[0].method, 'GET');
        assert.equal(mock.calls[0].url, 'https://wa.example.com/v1/groups');
        assert.equal(mock.calls[0].headers['x-api-key'], 'secret-zidnz-key');
        assert.equal(mock.calls[0].redirect, 'manual');
      } finally {
        mock.restore();
      }
    }

    const privateProvider = new FonnteProvider('https://internal.example/v1', 'secret-zidnz-key', 'zidnz', {
      dnsLookupFn: privateDns
    });
    const privRes = await privateProvider.listGroups();
    assert.equal(privRes.success, false);
    assert.equal(privRes.isConfigError, true);

    const mockRedir = makeMockFetch(async () => new globalThis.Response('', { status: 302, headers: { location: 'https://other.example' } }));
    try {
      const provider = new FonnteProvider('https://wa.example.com/v1', 'secret-zidnz-key', 'zidnz', {
        dnsLookupFn: publicDns
      });
      const res = await provider.listGroups();
      assert.equal(res.success, false);
      assert.equal(res.httpStatus, 302);
    } finally {
      mockRedir.restore();
    }
  });

  await runTest('dispatchThroughGateways skips double typing sleep and does NOT failover on Zidnz timeout or 404, but fails over on 503', async () => {
    const gw1: WaGatewayConfig = {
      id: 'gateway1',
      label: 'Zidnz Primary',
      name: 'Zidnz Primary',
      enabled: true,
      provider: 'zidnz',
      apiUrl: 'https://wa.example.com/v1',
      apiToken: 'k1',
      phoneFormat: '62'
    };
    const gw2: WaGatewayConfig = {
      id: 'gateway2',
      label: 'Fonnte Backup',
      name: 'Fonnte Backup',
      enabled: true,
      provider: 'fonnte',
      apiUrl: 'https://api.fonnte.com/send',
      apiToken: 'k2',
      phoneFormat: '08'
    };

    const svc = WhatsappAlertService as unknown as {
      createProviderForGateway: (gw: WaGatewayConfig) => { sendMessage: (to: string, text: string) => Promise<SendResult> };
    };
    const origCreate = svc.createProviderForGateway.bind(WhatsappAlertService);

    try {
      // 1. Timeout -> must stop (no failover to gw2) and must NOT sleep for non-native typing
      let gw2Called = false;
      let sleptMs = 0;
      svc.createProviderForGateway = (gw) => ({
        sendMessage: async () => {
          if (gw.id === 'gateway2') gw2Called = true;
          return { success: false, isTimeout: true, retryable: false, details: 'timeout' };
        }
      });
      const timeoutRes = await WhatsappAlertService.dispatchThroughGateways(
        '081234567890',
        'Halo',
        { gatewayMode: 'failover', gateways: { gateway1: gw1, gateway2: gw2 } },
        undefined,
        { waitNonNativeTypingMs: 5000, sleepFn: async (ms) => { sleptMs += ms; } }
      );
      assert.equal(timeoutRes.success, false);
      assert.equal(timeoutRes.isTimeout, true);
      assert.equal(gw2Called, false, 'Must NOT fail over after Zidnz timeout');
      assert.equal(sleptMs, 0, 'Must NOT add duplicate typing sleep for Zidnz');

      // 2. HTTP 404 -> must stop (number not registered on WA)
      gw2Called = false;
      svc.createProviderForGateway = (gw) => ({
        sendMessage: async () => {
          if (gw.id === 'gateway2') gw2Called = true;
          return { success: false, httpStatus: 404, retryable: false, details: 'not registered' };
        }
      });
      const notFoundRes = await WhatsappAlertService.dispatchThroughGateways(
        '081234567890',
        'Halo',
        { gatewayMode: 'failover', gateways: { gateway1: gw1, gateway2: gw2 } }
      );
      assert.equal(notFoundRes.success, false);
      assert.equal(notFoundRes.httpStatus, 404);
      assert.equal(gw2Called, false, 'Must NOT fail over after Zidnz 404');

      // 3. HTTP 503 -> allowed to failover to gw2
      gw2Called = false;
      svc.createProviderForGateway = (gw) => ({
        sendMessage: async () => {
          if (gw.id === 'gateway1') {
            return { success: false, httpStatus: 503, retryable: true, details: 'WA disconnected' };
          }
          gw2Called = true;
          return { success: true, httpStatus: 200, details: 'Fonnte OK' };
        }
      });
      const failoverRes = await WhatsappAlertService.dispatchThroughGateways(
        '081234567890',
        'Halo',
        { gatewayMode: 'failover', gateways: { gateway1: gw1, gateway2: gw2 } }
      );
      assert.equal(failoverRes.success, true);
      assert.equal(gw2Called, true, 'Should fail over to gw2 when Zidnz returns 503');
      assert.equal(failoverRes.usedGateway, 'gateway2');
    } finally {
      svc.createProviderForGateway = origCreate;
    }
  });

  await runTest('Express RBAC: /api/whatsapp/groups is Developer-only & /send-media enforces wa_alert_recipients + URL validation', async () => {
    const origListGroups = WhatsappAlertService.listGroups;
    const origSendMedia = WhatsappAlertService.sendMediaAlert;

    const users = new Map<string, UserProfile>([
      ['developer', { id: 'u_dev', username: 'dev', name: 'Dev', email: 'dev@example.com', role: 'developer', department: 'IT', phone: '', status: 'AKTIF', feature_permissions: {} }],
      ['admin', { id: 'u_adm', username: 'adm', name: 'Admin', email: 'adm@example.com', role: 'admin', department: 'IT', phone: '', status: 'AKTIF', feature_permissions: {} }],
      ['technician', { id: 'u_tec', username: 'tec', name: 'Tech', email: 'tec@example.com', role: 'technician', department: 'IT', phone: '', status: 'AKTIF', feature_permissions: {} }]
    ]);

    WhatsappAlertService.listGroups = async (gatewayId) => ({
      success: true,
      gatewayId,
      groups: [{ id: '12036301@g.us', name: 'Tim IT' }],
      details: 'ok',
      message: 'Berhasil memuat 1 grup.'
    });

    WhatsappAlertService.sendMediaAlert = async (params) => {
      if (params.imageUrl.includes('127.0.0.1')) {
        throw new Error('URL gambar tidak valid atau diblokir');
      }
      return {
        success: true,
        usedGateway: 'gateway1',
        message: 'Media WhatsApp berhasil dikirim ke 1 penerima.',
        details: 'ZIDNZ OK',
        messageId: 'IMG_OK_1'
      };
    };

    const app = express();
    app.use(express.json());
    app.use((req: AuthenticatedRequest, _res: Response, next: NextFunction) => {
      const roleHeader = typeof req.headers['x-test-role'] === 'string' ? req.headers['x-test-role'] : '';
      const user = users.get(roleHeader);
      if (user) req.user = user;
      next();
    });
    app.use('/api/whatsapp', whatsappRouter);

    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;
    const base = `http://127.0.0.1:${port}`;

    try {
      const rUnauth = await fetch(`${base}/api/whatsapp/groups`);
      assert.equal(rUnauth.status, 401);

      const rTec = await fetch(`${base}/api/whatsapp/groups`, { headers: { 'x-test-role': 'technician' } });
      assert.equal(rTec.status, 403);

      const rAdm = await fetch(`${base}/api/whatsapp/groups`, { headers: { 'x-test-role': 'admin' } });
      assert.equal(rAdm.status, 403);

      const rDev = await fetch(`${base}/api/whatsapp/groups?gatewayId=gateway1`, {
        headers: { 'x-test-role': 'developer' }
      });
      assert.equal(rDev.status, 200);
      const devJson = (await rDev.json()) as { success: boolean; groups: Array<{ id: string }> };
      assert.equal(devJson.success, true);
      assert.equal(devJson.groups[0].id, '12036301@g.us');

      const rMediaUnauth = await fetch(`${base}/api/whatsapp/send-media`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ target: '081234567890', imageUrl: 'https://cdn.example.com/a.png' })
      });
      assert.equal(rMediaUnauth.status, 401);

      const rMediaTec = await fetch(`${base}/api/whatsapp/send-media`, {
        method: 'POST',
        headers: { 'x-test-role': 'technician', 'Content-Type': 'application/json' },
        body: JSON.stringify({ target: '081234567890', imageUrl: 'https://cdn.example.com/a.png' })
      });
      assert.equal(rMediaTec.status, 403);

      const rMediaSsrf = await fetch(`${base}/api/whatsapp/send-media`, {
        method: 'POST',
        headers: { 'x-test-role': 'admin', 'Content-Type': 'application/json' },
        body: JSON.stringify({ target: '081234567890', imageUrl: 'http://127.0.0.1/secret.png' })
      });
      assert.equal(rMediaSsrf.status, 400);

      const rMediaOk = await fetch(`${base}/api/whatsapp/send-media`, {
        method: 'POST',
        headers: { 'x-test-role': 'admin', 'Content-Type': 'application/json' },
        body: JSON.stringify({ target: '081234567890', imageUrl: 'https://cdn.example.com/a.png', message: 'Bukti' })
      });
      assert.equal(rMediaOk.status, 200);
      const mediaJson = (await rMediaOk.json()) as { success: boolean; messageId?: string };
      assert.equal(mediaJson.success, true);
      assert.equal(mediaJson.messageId, 'IMG_OK_1');
    } finally {
      server.close();
      WhatsappAlertService.listGroups = origListGroups;
      WhatsappAlertService.sendMediaAlert = origSendMedia;
    }
  });

  console.log(`\nSummary: ${passed} passed, ${failed} failed\n`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
