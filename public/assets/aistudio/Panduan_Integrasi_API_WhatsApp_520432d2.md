# Panduan Integrasi API WhatsApp

Untuk developer web yang akan mengirim pesan lewat Zidnz WhatsApp Gateway. Versi 28 Desember 2026.

## Yang perlu diterima dari pemilik gateway

| Data | Contoh | Keterangan |
| --- | --- | --- |
| Alamat API | `https://wa.domainanda.com/v1` | Ganti dengan alamat publik gateway yang sebenarnya |
| API key | `TOKEN_DEVICE` | Token satu device, dikirim lewat jalur pribadi |

API key adalah rahasia. Simpan di variabel lingkungan server (`.env`), jangan di JavaScript browser, aplikasi mobile, Git, atau log. Panggil API **dari server**, bukan dari browser.

## Cara mengirim permintaan

Semua pengiriman memakai `POST` dengan `Content-Type: application/json`. API key dikirim di header `x-api-key`, atau di body sebagai `api_key`.

Pesan baru terkirim setelah simulasi mengetik dan antrean, jadi atur batas waktu (timeout) minimal **60 detik**.

## Daftar endpoint

| Metode dan alamat | Isi wajib | Fungsi |
| --- | --- | --- |
| `POST /send_message` | `phone_no`, `message` | Teks ke nomor |
| `POST /send_message_group` | `group_id`, `message` | Teks ke grup |
| `POST /send_image_url` | `phone_no`, `url` | Gambar atau berkas ke nomor |
| `POST /send_image_group` | `group_id`, `url` | Gambar atau berkas ke grup |
| `GET /groups` | hanya API key | Daftar grup dan `group_id` |

Nomor ditulis `628xxxxxxxxxx`. Awalan `0` otomatis diubah menjadi `62`. Untuk gambar, `message` menjadi keterangan, `url` harus bisa diakses publik tanpa pengalihan, dan ukuran maksimal 10 MB.

## Contoh

### cURL

```bash
curl -X POST "$WA_API_URL/send_message" \
  -H "x-api-key: $WA_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"phone_no":"6281234567890","message":"Halo"}'
```

### Node.js

```js
async function kirimWA(phone, message) {
  const res = await fetch(`${process.env.WA_API_URL}/send_message`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-api-key': process.env.WA_API_KEY },
    body: JSON.stringify({ phone_no: phone, message }),
    signal: AbortSignal.timeout(60000),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.message);
  return data.message_id;
}
```

### PHP

```php
$ch = curl_init(getenv('WA_API_URL') . '/send_message');
curl_setopt_array($ch, [
    CURLOPT_POST => true,
    CURLOPT_RETURNTRANSFER => true,
    CURLOPT_TIMEOUT => 60,
    CURLOPT_HTTPHEADER => ['Content-Type: application/json', 'x-api-key: ' . getenv('WA_API_KEY')],
    CURLOPT_POSTFIELDS => json_encode(['phone_no' => '6281234567890', 'message' => 'Halo']),
]);
$hasil = json_decode(curl_exec($ch), true);
curl_close($ch);
```

## Balasan

Berhasil:

```json
{ "status": "200", "ack": "sent", "message": "Success", "message_id": "3EB0..." }
```

Gagal berisi `status` dan `message`:

| Kode | Arti | Tindakan |
| --- | --- | --- |
| 400 | Isian kurang atau URL tidak valid | Perbaiki permintaan |
| 401 | API key salah | Periksa kunci |
| 404 | Nomor tidak terdaftar di WhatsApp | Jangan diulang |
| 429 | Antrean penuh | Coba lagi beberapa saat |
| 503 | WhatsApp belum terhubung | Coba lagi, hubungi pemilik gateway |
| 500 | Kesalahan di gateway | Hubungi pemilik gateway |

Jangan mengirim ulang otomatis setelah timeout, karena pesan mungkin sudah terkirim dan penerima bisa mendapat dua kali.

## Aturan pemakaian

- Kirim hanya ke orang yang setuju menerima pesan.
- Jangan kirim massal. Gateway ini memakai jalur tidak resmi dan nomor bisa diblokir WhatsApp.
- Bila API key diduga bocor, segera minta kunci baru.
