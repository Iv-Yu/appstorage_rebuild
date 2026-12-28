-- Migration 26: Remove legacy `sessions` table
-- All authentication sessions are now managed exclusively by the canonical `sesi` table (SessionService).
DROP TABLE IF EXISTS sessions;
