# SECURITY_CLEANUP_GUIDE.md

Panduan untuk agent AI: perbaikan keamanan dan perapian `appstorage_rebuild`.
Dasar: review pada commit `37f7515` (28/12/2026). Nomor baris bisa sudah bergeser, jadi cari berdasarkan nama fungsi.

## 0. Aturan kerja

1. Baca `AGENTS.md` dulu dan patuhi (tanpa `any`, query berparameter, paritas adapter memori, sinkronkan dokumentasi).
2. Kerjakan **satu tahap per sesi**, urut dari Tahap 1. Berhenti dan laporkan setelah tiap tahap.
3. Tiap perbaikan keamanan wajib punya test yang **gagal sebelum** dan **lulus sesudah** diperbaiki.
4. Verifikasi tiap tahap: `npm run lint`, `npm run build`, dan test terkait di `backend/src/tests/`. Jangan klaim lulus tanpa menjalankannya.
5. Perubahan skema hanya lewat migrasi baru. Jangan ubah migrasi lama.
6. Bila temuan tidak cocok dengan kode terbaru, atau perbaikan merusak fitur lain, **berhenti dan tanyakan**.
7. Jangan menulis hash, token, atau kata sandi ke laporan, log, atau commit.

## Dikerjakan pemilik proyek (bukan agent)

- [ ] Ganti kata sandi semua akun yang hash-nya pernah ada di `auth_seed.json`, terutama akun `developer`.
- [ ] Hapus `backend/src/db/seeds/auth_seed.json` dari riwayat Git (`git filter-repo`), lalu force push. Anggap hash lama sudah bocor walau riwayat sudah dibersihkan.
- [ ] Pertimbangkan menjadikan repo private.

## Tahap 1: Kritis

### 1.1 Hash diterima sebagai kata sandi
- File: `backend/src/services/authService.ts`, `verifyPassword`.
- Masalah: input yang sama persis dengan `password_hash` lolos login.
- Perbaikan: hanya PBKDF2 SHA-256 100.000 iterasi dengan `crypto.timingSafeEqual`. Tanpa salt atau hash berarti gagal. Hapus semua perbandingan plain-text.
- Catatan: akun yang diisi manual dengan kata sandi polos tidak bisa login lagi; reset lewat `npm run setup:admin`. Perbarui dokumentasi yang menyebut dukungan plain-text.
- Test: hash sebagai kata sandi ditolak; kata sandi benar diterima; akun tanpa salt ditolak.

### 1.2 Akun di file seed
- File: `backend/src/db/memorySeed.ts`, `db/seeds/auth_seed.json`, `.gitignore`.
- Perbaikan: hapus file dari repo, masukkan ke `.gitignore`, hapus `persistUsersToSeed` atau arahkan ke file di luar kode yang diabaikan Git. Akun test dibuat di dalam test.
- Periksa dulu semua pemakai file ini, termasuk inisialisasi "4 akun awal", agar instalasi baru tetap bisa membuat admin lewat `npm run setup:admin`.

### 1.3 Server jalan tanpa database
- File: `backend/src/db/database.ts`, `initDatabase`.
- Perbaikan: bila `NODE_ENV=production` dan koneksi MariaDB/PostgreSQL gagal, lempar error sehingga proses keluar. Mode memori hanya untuk development dan test.
- Test: production dengan `DB_PORT` salah membuat proses berhenti dengan kode bukan 0.

## Tahap 2: Tinggi

### 2.1 Rate limit bisa dilewati
- File: `middleware/rateLimitMiddleware.ts`.
- Masalah: kunci diambil dari nilai pertama `X-Forwarded-For`, yang bisa diisi klien.
- Perbaikan: pakai `req.ip`. Sesuaikan `trust proxy` agar hanya proxy tepercaya (cloudflared) yang dipercaya, bukan klien LAN langsung. Tambahkan batas gagal login per username.
- Test: 15 login gagal dengan `X-Forwarded-For` berganti harus mendapat HTTP 429.

### 2.2 Re-autentikasi bisa dilewati
- File: `services/confirmationService.ts`, `POST /api/auth/confirm-token`, dan pemanggilnya di frontend.
- Perbaikan: hapus `lastLoginTime` dari input klien. Ambil waktu login dari `sesi.dibuat_pada` berdasarkan `req.sessionId`.
- Test: sesi lebih tua dari `REAUTH_MENIT` tanpa kata sandi ditolak, walau klien mengirim `lastLoginTime` terbaru.

### 2.3 Dependensi rentan
- Jalankan `npm audit fix`. **Jangan** `--force` (menurunkan `exceljs` ke 1.7.0).
- Laporkan kerentanan yang masih tersisa (`vite`, `mysql2`, `exceljs`/`unzipper`, `uuid` terdeteksi saat review).

## Tahap 3: Sedang

Temuan ini dari pembacaan kode dan belum diuji. Buktikan dengan test lebih dulu.

| No | Masalah | Lokasi | Perbaikan |
|---|---|---|---|
| 3.1 | Teknisi bisa membaca semua log, termasuk log akun | `GET /api/auth/activity-logs` dan `/:id/details` | Cek pemakaian. Hapus bila tidak dipakai, kalau dipakai pasang `requireFeature('users_manage')` |
| 3.2 | Non-admin dengan fitur `users_manage` bisa mengelola akun Admin | `routes/auth.ts` | Cek hierarki peran di semua aksi akun |
| 3.3 | Teknisi bisa membaca log pengiriman WhatsApp | `GET /api/whatsapp/logs` | `requireFeature('wa_alert_recipients')` |

Pengerasan tambahan:
- `validateExternalWebhookUrl`: periksa IP hasil DNS, tolak redirect, dan jangan blokir domain sah berawalan `fc`/`fd`.
- Tambahkan header CSP dan HSTS (HSTS hanya saat HTTPS).
- Respons 500 cukup pesan umum; detail hanya di log server.

## Tahap 4: Perapian aman

Sebelum menghapus, cari referensinya (kode, skrip, Dockerfile, dokumentasi).

- [ ] Hapus folder `public/` di root (bukan `frontend/public/`).
- [ ] Hapus `bun.lock`, pakai `package-lock.json`; sesuaikan `Dockerfile`.
- [ ] Hapus `autoprefixer` dan `@types/qrcode-generator` bila terbukti tidak dipakai.
- [ ] **Jangan** hapus `react-is` (dibutuhkan `recharts`, `.npmrc` memakai `legacy-peer-deps`).
- [ ] Pindahkan `audit_warna.md`, `laporan_audit_log_integrasi.md`, `AUDIT_REPORT.md` ke `docs/arsip/`.
- [ ] Gabungkan dua `CHANGELOG.md` menjadi satu; perbarui aturan sinkronisasi di `AGENTS.md`.
- [ ] Hapus mount `migrations` ke `/docker-entrypoint-initdb.d` di `docker-compose.yml`. Uji instalasi dari volume kosong.

## Tahap 5: Refaktor

Satu butir per sesi, tanpa mengubah perilaku atau kontrak API.

1. Hapus sistem sesi lama (tabel `sessions`): `AuthService.login` tidak lagi menulis ke sana, hapus `validateSession` dan `logout` lama, sesuaikan diagnosa login dan reset sandi. Hapus tabel lewat migrasi baru.
2. Pindahkan `MobileAccessModal` ke `qrcode-generator`, lalu hapus `qrcode` dan `@types/qrcode`.
3. Gabungkan `excelExporter.ts` ke `multiFormatExporter.ts`. Pertahankan `sanitizeFormulaInput()`.
4. Satukan tiga blok respons 401 di `authMiddleware.ts`.
5. Pecah `ticketIntegration.ts` dan `CatalogV2Manager.tsx` per fungsi.

**Perlu keputusan pemilik dulu:** menghapus dukungan PostgreSQL dan mode memori. Ini bertentangan dengan aturan paritas di `AGENTS.md` dan banyak test bergantung padanya. Jangan dikerjakan tanpa persetujuan.

## Format laporan tiap tahap

- Yang diubah dan file yang disentuh
- Test yang ditambah dan hasil verifikasi
- Yang tidak dikerjakan beserta alasannya
- Risiko dan cara membatalkan
