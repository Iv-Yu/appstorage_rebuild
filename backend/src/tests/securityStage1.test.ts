/**
 * Security Cleanup Stage 1 (Critical) Regression Tests
 * 1.1 AuthService.verifyPassword rejects hash-as-password, plain-text, and missing salt/hash
 * 1.2 Local dev auth file moved outside backend/src/db/seeds/auth_seed.json and gitignored
 * 1.3 initDatabase fails fast (non-zero exit) when NODE_ENV=production and SQL DB fails
 */

import fs from 'fs';
import path from 'path';
import { execFile } from 'child_process';
import { promisify } from 'util';
import { PROJECT_ROOT_DIR } from '../db/database';
import { AuthService } from '../services/authService';

const execFileAsync = promisify(execFile);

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

async function runSubprocessInit(envOverrides: Record<string, string>): Promise<{ code: number; stdout: string; stderr: string }> {
  const code = `
    import { initDatabase } from './backend/src/db/database';
    initDatabase()
      .then((res) => {
        console.log('INIT_RESULT:' + JSON.stringify(res));
        process.exit(0);
      })
      .catch((err) => {
        console.error('INIT_ERROR:' + (err instanceof Error ? err.message : String(err)));
        process.exit(1);
      });
  `;
  const tsxBin = path.resolve(PROJECT_ROOT_DIR, 'node_modules/.bin/tsx');
  try {
    const res = await execFileAsync(tsxBin, ['-e', code], {
      cwd: PROJECT_ROOT_DIR,
      env: { ...process.env, ...envOverrides },
      timeout: 15000
    });
    return { code: 0, stdout: res.stdout, stderr: res.stderr };
  } catch (err: unknown) {
    const execErr = err as { code?: number | string; stdout?: string; stderr?: string };
    return {
      code: typeof execErr.code === 'number' ? execErr.code : 1,
      stdout: String(execErr.stdout || ''),
      stderr: String(execErr.stderr || '')
    };
  }
}

async function runTests(): Promise<void> {
  console.log('================================================================');
  console.log('  FIELDOPS IT - SECURITY STAGE 1 (CRITICAL) VERIFICATION TESTS');
  console.log('================================================================\n');

  // --- 1.1 AuthService.verifyPassword ---
  console.log('1.1 Password Verification (PBKDF2 SHA-256 100k + timingSafeEqual only)');
  const { hash, salt } = AuthService.hashPassword('StrongSecret#2026!');

  assert(
    AuthService.verifyPassword('StrongSecret#2026!', salt, hash) === true,
    'Accepts correct password with valid salt and PBKDF2 hash'
  );
  assert(
    AuthService.verifyPassword('WrongPassword!', salt, hash) === false,
    'Rejects incorrect password'
  );
  assert(
    AuthService.verifyPassword(hash, salt, hash) === false,
    'Rejects stored password_hash submitted directly as password'
  );
  assert(
    AuthService.verifyPassword(hash.toUpperCase(), salt, hash) === false,
    'Rejects uppercase stored password_hash submitted as password'
  );
  assert(
    AuthService.verifyPassword('StrongSecret#2026!', null, hash) === false,
    'Rejects login when salt is null'
  );
  assert(
    AuthService.verifyPassword('StrongSecret#2026!', '', hash) === false,
    'Rejects login when salt is empty string'
  );
  assert(
    AuthService.verifyPassword('plaintext-stored', null, 'plaintext-stored') === false,
    'Rejects plain-text stored password without salt'
  );
  assert(
    AuthService.verifyPassword('plaintext-stored', salt, 'plaintext-stored') === false,
    'Rejects non-hex plain-text stored password even when salt exists'
  );
  assert(
    AuthService.verifyPassword('anything', salt, null) === false,
    'Rejects login when stored hash is null'
  );
  assert(
    AuthService.verifyPassword('anything', salt, '') === false,
    'Rejects login when stored hash is empty'
  );
  assert(
    AuthService.verifyPassword('', salt, hash) === false,
    'Rejects empty password attempt'
  );

  // --- 1.2 Seed file removed from repo & gitignored ---
  console.log('\n1.2 Auth Seed File Removal & Gitignore Boundary');
  const legacySeedPath = path.resolve(PROJECT_ROOT_DIR, 'backend/src/db/seeds/auth_seed.json');
  assert(
    !fs.existsSync(legacySeedPath),
    'Legacy backend/src/db/seeds/auth_seed.json does not exist in repo'
  );

  const gitignorePath = path.resolve(PROJECT_ROOT_DIR, '.gitignore');
  const gitignoreContent = fs.readFileSync(gitignorePath, 'utf-8');
  assert(
    gitignoreContent.includes('backend/src/db/seeds/auth_seed.json') && gitignoreContent.includes('.local/'),
    '.gitignore ignores legacy auth_seed.json and .local/ external dev auth directory'
  );

  const memorySeedSrc = fs.readFileSync(path.resolve(PROJECT_ROOT_DIR, 'backend/src/db/memorySeed.ts'), 'utf-8');
  assert(
    !memorySeedSrc.includes("path.join(seedsDir, 'auth_seed.json')"),
    'memorySeed.ts no longer reads or writes backend/src/db/seeds/auth_seed.json'
  );

  // --- 1.3 Production DB fail-fast ---
  console.log('\n1.3 Production Database Fail-Fast');
  const mariaRes = await runSubprocessInit({
    NODE_ENV: 'production',
    DB_CLIENT: 'mariadb',
    DB_HOST: '127.0.0.1',
    DB_PORT: '1',
    DB_USER: 'invalid_user',
    DB_PASSWORD: 'invalid_password',
    DB_NAME: 'nonexistent_db'
  });
  assert(
    mariaRes.code !== 0 && !mariaRes.stdout.includes('"activeDriver":"memory"'),
    `Production MariaDB failure exits non-zero (got code=${mariaRes.code})`
  );

  const pgRes = await runSubprocessInit({
    NODE_ENV: 'production',
    DB_CLIENT: 'postgres',
    DB_HOST: '127.0.0.1',
    DB_PORT: '1',
    DB_USER: 'invalid_user',
    DB_PASSWORD: 'invalid_password',
    DB_NAME: 'nonexistent_db'
  });
  assert(
    pgRes.code !== 0 && !pgRes.stdout.includes('"activeDriver":"memory"'),
    `Production PostgreSQL failure exits non-zero (got code=${pgRes.code})`
  );

  console.log(`\nHasil: ${passed} PASS, ${failed} FAIL`);
  if (failed > 0) process.exit(1);
  process.exit(0);
}

runTests().catch((err: unknown) => {
  console.error('Fatal error in securityStage1.test.ts:', err);
  process.exit(1);
});
