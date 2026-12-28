/**
 * Authentication Service (Server-Authoritative)
 * FieldOps IT Inventory Rebuild
 */

import crypto from 'crypto';
import { executeQuery } from '../db/database';
import {
  CanonicalRole,
  FeaturePermissionsMap,
  normalizeRole,
  parseFeaturePermissions
} from '../utils/permissions';

export interface UserProfile {
  id: string;
  username: string;
  name: string;
  email: string;
  role: CanonicalRole;
  department: string;
  phone: string;
  status: string;
  feature_permissions?: FeaturePermissionsMap;
}

interface UserRecordRow {
  id: string;
  username: string;
  name: string;
  email: string;
  role: string;
  department: string;
  phone?: string | null;
  status: string;
  feature_permissions?: string | FeaturePermissionsMap | null;
  password_hash?: string | null;
  salt?: string | null;
}

export function normalizeUserRole(rawRole: UserRecordRow['role'] | string): CanonicalRole {
  return normalizeRole(rawRole);
}

export function sanitizeClientIp(rawIp?: string | null): string {
  const raw = String(rawIp || '').trim();
  if (!raw) return '127.0.0.1';
  const firstHop = raw.split(',')[0].trim();
  const clean = firstHop.startsWith('::ffff:') ? firstHop.slice(7) : firstHop;
  return (clean || '127.0.0.1').slice(0, 45);
}

export class AuthService {
  /**
   * Menghasilkan hash PBKDF2 SHA-256 100.000 iterasi + 16-byte random salt
   */
  static hashPassword(password: string, customSalt?: string): { hash: string; salt: string } {
    const salt = customSalt || crypto.randomBytes(16).toString('hex');
    const hash = crypto.pbkdf2Sync(password, salt, 100000, 32, 'sha256').toString('hex');
    return { hash, salt };
  }

  /**
   * Verifikasi kata sandi ketat: HANYA PBKDF2 SHA-256 (100.000 iterasi) + salt + crypto.timingSafeEqual.
   * Tanpa salt atau hash valid (hex 32-byte), verifikasi selalu ditolak (tanpa fallback plain-text).
   */
  static verifyPassword(passwordAttempt: string, salt: string | null | undefined, storedHash: string | null | undefined): boolean {
    if (typeof passwordAttempt !== 'string' || passwordAttempt.length === 0) return false;
    if (typeof salt !== 'string' || salt.trim().length === 0) return false;
    if (typeof storedHash !== 'string' || storedHash.trim().length === 0) return false;

    const cleanStored = storedHash.trim();
    // Digest SHA-256 (32 byte) wajib berformat hex tepat 64 karakter
    if (!/^[0-9a-fA-F]{64}$/.test(cleanStored)) {
      return false;
    }

    try {
      const storedBuffer = Buffer.from(cleanStored, 'hex');
      const attemptBuffer = crypto.pbkdf2Sync(passwordAttempt, salt, 100000, 32, 'sha256');
      if (attemptBuffer.length !== storedBuffer.length) {
        return false;
      }
      return crypto.timingSafeEqual(attemptBuffer, storedBuffer);
    } catch {
      return false;
    }
  }

  /**
   * Verifikasi kredensial akun (pembuatan sesi ditangani sepenuhnya oleh SessionService / tabel `sesi`).
   */
  static async login(
    username: string,
    passwordAttempt: string,
    _clientIp?: string,
    _userAgent?: string
  ): Promise<{ success: boolean; message: string; user?: UserProfile }> {
    const cleanUsername = String(username).trim();
    const cleanPassword = String(passwordAttempt).trim();

    // Ambil data user dari database (toleran huruf besar/kecil)
    let users = await executeQuery<UserRecordRow>('SELECT * FROM users WHERE LOWER(TRIM(username)) = LOWER(?)', [cleanUsername]);
    if (!users || users.length === 0) {
      users = await executeQuery<UserRecordRow>('SELECT * FROM users WHERE username = ?', [cleanUsername]);
    }
    const user = users && users[0];

    if (!user) {
      return { success: false, message: 'Username atau kata sandi tidak cocok.' };
    }

    // Periksa status akun (Persetujuan Admin, Suspended, Ditolak)
    if (user.status === 'PENDING_APPROVAL') {
      return { 
        success: false, 
        message: 'Akun Anda sedang menunggu persetujuan dari Admin sebelum dapat masuk.' 
      };
    }

    if (user.status === 'REJECTED') {
      return { 
        success: false, 
        message: 'Pendaftaran akun Anda ditolak oleh Admin. Hubungi tim IT.' 
      };
    }

    if (user.status === 'SUSPENDED') {
      return { 
        success: false, 
        message: 'Akun Anda dinonaktifkan (SUSPENDED). Hubungi Admin.' 
      };
    }

    if (user.status && user.status !== 'ACTIVE') {
      return { 
        success: false, 
        message: 'Akun belum aktif. Hubungi Admin.' 
      };
    }

    // Verifikasi kata sandi di server
    const isValid = this.verifyPassword(cleanPassword, user.salt, user.password_hash);
    if (!isValid) {
      return { success: false, message: 'Username atau kata sandi tidak cocok.' };
    }

    const profile: UserProfile = {
      id: user.id,
      username: user.username,
      name: user.name,
      email: user.email,
      role: normalizeUserRole(user.role),
      department: user.department,
      phone: user.phone || '',
      status: user.status,
      feature_permissions: parseFeaturePermissions(user.feature_permissions)
    };

    return {
      success: true,
      message: 'Login berhasil.',
      user: profile
    };
  }
}
