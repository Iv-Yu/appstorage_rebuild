/**
 * Security Cleanup Stage 2 (High) Regression Tests
 * 2.1 Rate limiter uses req.ip (ignores spoofed X-Forwarded-For from untrusted clients) + per-username failed-login limit
 * 2.2 ConfirmationService.requestConfirmationToken ignores client lastLoginTime and reads sesi.dibuat_pada via sessionId
 */

import http from 'http';
import express from 'express';
import { executeQuery, initDatabase, memoryStore } from '../db/database';
import { AuthService } from '../services/authService';
import { SessionService } from '../services/sessionService';
import { ConfirmationService } from '../services/confirmationService';
import { authenticate } from '../middleware/authMiddleware';
import authRoutes from '../routes/auth';

let passed = 0;
let failed = 0;

function assert(condition: boolean, desc: string): void {
  if (condition) {
    console.log(`  [PASS] ${desc}`);
    passed++;
  } else {
    console.error(`  [FAIL] ${desc}`);
    failed++;
  }
}

async function httpPost(
  baseUrl: string,
  path: string,
  body: unknown,
  headers: Record<string, string> = {}
): Promise<{ status: number; data: Record<string, unknown>; headers: Headers }> {
  const res = await fetch(`${baseUrl}${path}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...headers
    },
    body: JSON.stringify(body)
  });
  let data: Record<string, unknown> = {};
  try {
    data = (await res.json()) as Record<string, unknown>;
  } catch {
    data = {};
  }
  return { status: res.status, data, headers: res.headers };
}

async function runTests(): Promise<void> {
  console.log('================================================================');
  console.log('  FIELDOPS IT - SECURITY STAGE 2 (HIGH) VERIFICATION TESTS');
  console.log('================================================================\n');

  await initDatabase({ forceMemory: true });

  // Create test user directly inside test
  const userId = `usr-sec2-${Date.now()}`;
  const username = `sec2_user_${Date.now()}`;
  const password = 'CorrectPassword#2026!';
  const { hash, salt } = AuthService.hashPassword(password);

  await executeQuery(
    `INSERT INTO users (id, username, name, email, role, department, phone, password_hash, salt, status)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [userId, username, 'Sec2 Tester', `${username}@fieldops.local`, 'developer', 'Security', '', hash, salt, 'ACTIVE']
  );

  // Build test Express app WITHOUT blindly trusting arbitrary proxies (uses false to simulate direct LAN client)
  const app = express();
  app.set('trust proxy', false);
  app.use(express.json());
  app.use(authenticate);
  app.use('/api/auth', authRoutes);

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  try {
    // --- 2.1 Rate limit bypass via spoofed X-Forwarded-For ---
    console.log('2.1 Rate Limiter & Spoofed X-Forwarded-For Protection');
    const statuses: number[] = [];
    for (let i = 1; i <= 15; i++) {
      const resp = await httpPost(
        baseUrl,
        '/api/auth/login',
        { username: `nonexistent_user_${i}`, password: 'wrong-password' },
        { 'X-Forwarded-For': `203.0.113.${i}` }
      );
      statuses.push(resp.status);
    }
    const got429 = statuses.includes(429);
    assert(
      got429,
      `15 failed logins with rotating X-Forwarded-For hit HTTP 429 (statuses=${statuses.join(',')})`
    );

    // Check per-username failed-login limit even when IP changes via trusted proxy
    const proxyApp = express();
    proxyApp.set('trust proxy', 'loopback');
    proxyApp.use(express.json());
    proxyApp.use('/api/auth', authRoutes);
    const proxyServer = http.createServer(proxyApp);
    await new Promise<void>((resolve) => proxyServer.listen(0, '127.0.0.1', resolve));
    const proxyAddr = proxyServer.address() as { port: number };
    const proxyUrl = `http://127.0.0.1:${proxyAddr.port}`;
    try {
      const targetUser = `victim_${Date.now()}`;
      const userStatuses: number[] = [];
      for (let i = 1; i <= 8; i++) {
        const resp = await httpPost(
          proxyUrl,
          '/api/auth/login',
          { username: targetUser, password: 'wrong-password' },
          { 'X-Forwarded-For': `198.51.100.${i}` }
        );
        userStatuses.push(resp.status);
      }
      assert(
        userStatuses.includes(429),
        `Repeated failed logins for same username across different proxied IPs hit HTTP 429 (statuses=${userStatuses.join(',')})`
      );
    } finally {
      await new Promise<void>((resolve) => proxyServer.close(() => resolve()));
    }

    // --- 2.2 Re-auth bypass via spoofed lastLoginTime ---
    console.log('\n2.2 Server-Authoritative Re-Authentication (sesi.dibuat_pada)');
    const userProfile = {
      id: userId,
      username,
      name: 'Sec2 Tester',
      email: `${username}@fieldops.local`,
      role: 'developer' as const,
      department: 'Security',
      phone: '',
      status: 'ACTIVE'
    };
    const sess = await SessionService.createSession(userProfile, '127.0.0.1', 'Sec2Agent');
    // Backdate sesi.dibuat_pada to 30 minutes ago (> default REAUTH_MENIT = 15)
    const memSess = memoryStore.sesi.get(sess.sessionId);
    if (memSess) {
      memSess.dibuat_pada = new Date(Date.now() - 30 * 60 * 1000).toISOString();
    }

    // Attempt Tier 3 confirmation token WITHOUT password while spoofing fresh lastLoginTime
    const spoofedRes = await httpPost(
      baseUrl,
      '/api/auth/confirm-token',
      {
        actionType: 'change_role',
        targetId: 'target-user-1',
        targetName: 'Budi',
        objectNameTyped: 'Budi',
        lastLoginTime: Date.now()
      },
      {
        Authorization: `Bearer ${sess.accessToken}`,
        Cookie: `fieldops_device=${sess.deviceId}`
      }
    );

    assert(
      spoofedRes.data.success === false && spoofedRes.data.requiresReauth === true,
      `Old session (> REAUTH_MENIT) without password is rejected even with spoofed fresh lastLoginTime (got ${JSON.stringify(spoofedRes.data)})`
    );

    // Same old session WITH correct password MUST succeed
    const reauthOkRes = await httpPost(
      baseUrl,
      '/api/auth/confirm-token',
      {
        actionType: 'change_role',
        targetId: 'target-user-1',
        targetName: 'Budi',
        objectNameTyped: 'Budi',
        reauthPassword: password
      },
      {
        Authorization: `Bearer ${sess.accessToken}`,
        Cookie: `fieldops_device=${sess.deviceId}`
      }
    );
    assert(
      reauthOkRes.data.success === true && typeof reauthOkRes.data.token === 'string',
      'Old session WITH correct reauthPassword succeeds'
    );

    // Fresh session (< REAUTH_MENIT) without password MUST succeed
    const freshSess = await SessionService.createSession(userProfile, '127.0.0.1', 'Sec2FreshAgent');
    const freshSvcRes = await ConfirmationService.requestConfirmationToken({
      userId,
      sessionId: freshSess.sessionId,
      actionType: 'change_role',
      targetId: 'target-user-2',
      targetName: 'Siti',
      objectNameTyped: 'Siti'
    });
    assert(
      freshSvcRes.success === true && typeof freshSvcRes.token === 'string',
      'Fresh session (< REAUTH_MENIT) without password succeeds via sesi.dibuat_pada'
    );

    // Missing sessionId for Tier 3 without password MUST fail closed (requiresReauth=true)
    const noSessRes = await ConfirmationService.requestConfirmationToken({
      userId,
      actionType: 'change_role',
      targetId: 'target-user-3',
      targetName: 'Ani',
      objectNameTyped: 'Ani'
    });
    assert(
      noSessRes.success === false && noSessRes.requiresReauth === true,
      'Missing sessionId fails closed and requires re-authentication password'
    );
  } finally {
    await executeQuery('DELETE FROM users WHERE id = ?', [userId]).catch(() => {});
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }

  console.log(`\nHasil: ${passed} PASS, ${failed} FAIL`);
  if (failed > 0) process.exit(1);
  process.exit(0);
}

runTests().catch((err: unknown) => {
  console.error('Fatal error in securityStage2.test.ts:', err);
  process.exit(1);
});
