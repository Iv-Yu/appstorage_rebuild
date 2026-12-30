/**
 * Regression tests for PostgreSQL pool hardening, sequence sync cleanup,
 * WA test cooldown guard, and Zidnz 404 OTP outage-lock prevention.
 * Run with: npx tsx backend/src/tests/pgPoolAndWaFixes.test.ts
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import type { Pool as PgPool } from 'pg';
import {
  closeDatabase,
  initDatabase,
  PG_SERIAL_TABLES,
  PROJECT_ROOT_DIR,
  syncPostgresSequences
} from '../db/database';
import { WhatsAppProvider, SendResult } from '../integrations/whatsapp/provider';
import { WaGatewayConfig, WhatsappAlertService } from '../services/whatsappAlertService';

let passed = 0;
let failed = 0;

async function runTest(name: string, fn: () => Promise<void> | void): Promise<void> {
  try {
    await fn();
    passed++;
    console.log(`  PASS  ${name}`);
  } catch (err: unknown) {
    failed++;
    console.error(`  FAIL  ${name}`);
    console.error(`        ${err instanceof Error ? err.stack || err.message : String(err)}`);
  }
}

function makeGateway(overrides?: Partial<WaGatewayConfig>): WaGatewayConfig {
  return {
    id: 'gateway1',
    label: 'Gateway 1',
    enabled: true,
    provider: 'zidnz',
    apiUrl: 'https://203.0.113.10/v1',
    apiToken: 'test-token-value',
    phoneFormat: '62',
    ...overrides
  };
}

async function main(): Promise<void> {
  console.log('=== Regression Tests: PG Pool & WA/OTP Fixes ===');
  await initDatabase({ forceMemory: true });
  await WhatsappAlertService.updateConfig(
    {
      gatewayMode: 'failover',
      gateways: {
        gateway1: makeGateway({ id: 'gateway1', enabled: true }),
        gateway2: makeGateway({ id: 'gateway2', enabled: false })
      }
    },
    { id: 'dev-test', name: 'Developer' },
    { allowGatewayEdit: true }
  );

  await runTest('PG_SERIAL_TABLES excludes stale tables transaksi_audit_trail & wa_alert_logs', () => {
    const tables: readonly string[] = PG_SERIAL_TABLES;
    assert.ok(!tables.includes('transaksi_audit_trail'), 'transaksi_audit_trail must be removed');
    assert.ok(!tables.includes('wa_alert_logs'), 'wa_alert_logs must be removed');
    assert.ok(!tables.includes('wa_delivery_logs'), 'wa_delivery_logs uses VARCHAR PK, not serial');
    assert.ok(tables.includes('jenis'));
    assert.ok(tables.includes('produk'));
    assert.ok(tables.includes('transaksi_detail'));
  });

  await runTest('syncPostgresSequences queries only valid PG_SERIAL_TABLES', async () => {
    const queriedTables: string[] = [];
    const mockPool = {
      query: async (_sql: string, params?: unknown[]) => {
        if (Array.isArray(params) && typeof params[0] === 'string') {
          queriedTables.push(params[0]);
        }
        return { rows: [], rowCount: 0 };
      }
    } as unknown as PgPool;

    await syncPostgresSequences(mockPool);
    assert.deepEqual(queriedTables, [...PG_SERIAL_TABLES]);
  });

  await runTest('database.ts attaches error listener, keepAlive, idleTimeoutMillis, TimeZone=UTC without overlapping on(connect) query', () => {
    const dbSource = fs.readFileSync(path.resolve(PROJECT_ROOT_DIR, 'backend/src/db/database.ts'), 'utf-8');
    assert.ok(dbSource.includes("testPgPool.on('error'"), 'Must attach error listener on PG pool');
    assert.ok(dbSource.includes('idleTimeoutMillis: 30000'), 'Must set idleTimeoutMillis');
    assert.ok(dbSource.includes('keepAlive: true'), 'Must enable TCP keepAlive');
    assert.ok(dbSource.includes("options: '-c TimeZone=UTC'"), 'Must configure UTC via PG startup option');
    assert.ok(!dbSource.includes("testPgPool.on('connect'"), 'Must not run overlapping query inside on(connect)');
  });

  await runTest('server.ts registers SIGTERM and SIGINT graceful shutdown handlers', () => {
    const serverSource = fs.readFileSync(path.resolve(PROJECT_ROOT_DIR, 'backend/src/server.ts'), 'utf-8');
    assert.ok(serverSource.includes("process.once('SIGTERM'"), 'Must handle SIGTERM');
    assert.ok(serverSource.includes("process.once('SIGINT'"), 'Must handle SIGINT');
    assert.ok(serverSource.includes('closeDatabase()'), 'Must close DB pool on shutdown');
  });

  await runTest('dispatchThroughGateways does NOT trip 5-min OTP outage lock on Zidnz HTTP 404 (invalid target)', async () => {
    WhatsappAlertService.clearRecentGatewayFailure();
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async () =>
      new Response(JSON.stringify({ message: 'Nomor tidak terdaftar di WhatsApp' }), {
        status: 404,
        headers: { 'content-type': 'application/json' }
      });

    try {
      const cfg = {
        gatewayMode: 'failover' as const,
        gateways: {
          gateway1: makeGateway({ id: 'gateway1', enabled: true }),
          gateway2: makeGateway({ id: 'gateway2', enabled: false })
        }
      };

      const res = await WhatsappAlertService.dispatchThroughGateways('6281234567890', 'Halo', cfg, undefined, {
        typing: false
      });
      assert.equal(res.success, false);
      assert.equal(res.httpStatus, 404);

      const readiness = await WhatsappAlertService.checkGatewayReadiness();
      assert.equal(readiness.ready, true, 'Zidnz 404 must not mark gateway unavailable for OTP');
    } finally {
      globalThis.fetch = originalFetch;
      WhatsappAlertService.clearRecentGatewayFailure();
    }
  });

  await runTest('dispatchThroughGateways DOES trip OTP outage lock on non-404 gateway failure (HTTP 500)', async () => {
    WhatsappAlertService.clearRecentGatewayFailure();
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async () =>
      new Response(JSON.stringify({ message: 'Internal gateway error' }), {
        status: 500,
        headers: { 'content-type': 'application/json' }
      });

    try {
      const cfg = {
        gatewayMode: 'failover' as const,
        gateways: {
          gateway1: makeGateway({ id: 'gateway1', enabled: true }),
          gateway2: makeGateway({ id: 'gateway2', enabled: false })
        }
      };

      const res = await WhatsappAlertService.dispatchThroughGateways('6281234567890', 'Halo', cfg, undefined, {
        typing: false
      });
      assert.equal(res.success, false);
      assert.equal(res.httpStatus, 500);

      const readiness = await WhatsappAlertService.checkGatewayReadiness();
      assert.equal(readiness.ready, false);
      assert.equal(readiness.reason, 'RECENT_OUTAGE');
    } finally {
      globalThis.fetch = originalFetch;
      WhatsappAlertService.clearRecentGatewayFailure();
    }
  });

  await runTest('sendTestMessage does NOT lock cooldown when send fails, and DOES lock when send succeeds', async () => {
    WhatsappAlertService.clearRecentGatewayFailure();
    const failingProvider: WhatsAppProvider = {
      sendMessage: async (): Promise<SendResult> => ({
        success: false,
        details: 'Simulated gateway failure',
        httpStatus: 500
      })
    };
    const succeedingProvider: WhatsAppProvider = {
      sendMessage: async (): Promise<SendResult> => ({
        success: true,
        details: 'OK',
        httpStatus: 200
      })
    };

    const op = { id: 'dev-test', name: 'Developer' };
    const failRes = await WhatsappAlertService.sendTestMessage('081290008888', op, failingProvider);
    assert.equal(failRes.success, false);

    // Retry immediately: must NOT throw cooldown error because previous test failed
    const okRes = await WhatsappAlertService.sendTestMessage('081290008888', op, succeedingProvider);
    assert.equal(okRes.success, true);

    // Subsequent call immediately after success MUST hit cooldown
    await assert.rejects(
      () => WhatsappAlertService.sendTestMessage('081290008888', op, succeedingProvider),
      /masih aktif/
    );
  });

  await runTest('closeDatabase resolves cleanly in memory mode', async () => {
    await closeDatabase();
  });

  console.log(`\nSummary: ${passed} passed, ${failed} failed`);
  if (failed > 0) {
    process.exit(1);
  }
}

main().catch((err: unknown) => {
  console.error(err);
  process.exit(1);
});
