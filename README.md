# Mature Studio Fullstack Starter

Ini project siap coba untuk:
- Frontend
- Backend Express
- Login Discord OAuth
- Payment Midtrans Snap / QRIS
- Database sederhana `data/db.json`
- Audio convert memakai FFmpeg
- Mode demo untuk pemula

## 1. Install

Pastikan sudah install Node.js LTS.

Buka terminal di folder ini, lalu jalankan:

```bash
copy .env.example .env
npm install
npm start
```

Kalau pakai Mac/Linux:

```bash
cp .env.example .env
npm install
npm start
```

Buka:

```txt
http://localhost:4000
```

## 2. Coba tanpa setting apa pun

Karena `DEMO_MODE=true`, kamu bisa buka:

```txt
http://localhost:4000/api/demo-login
```

Setelah itu buka dashboard.

Payment juga akan jalan secara demo kalau `MIDTRANS_SERVER_KEY` masih kosong.

## 3. Setting Discord Login

1. Buka Discord Developer Portal.
2. Buat New Application.
3. Masuk OAuth2.
4. Tambahkan Redirect URL:

```txt
http://localhost:4000/auth/discord/callback
```

5. Copy Client ID dan Client Secret.
6. Isi file `.env`:

```env
DISCORD_CLIENT_ID=isi_client_id
DISCORD_CLIENT_SECRET=isi_client_secret
DISCORD_REDIRECT_URI=http://localhost:4000/auth/discord/callback
```

7. Restart server:

```bash
npm start
```

## 4. Setting Midtrans

1. Buka dashboard Midtrans Sandbox.
2. Ambil Server Key.
3. Isi `.env`:

```env
MIDTRANS_IS_PRODUCTION=false
MIDTRANS_SERVER_KEY=isi_server_key
```

4. Restart server:

```bash
npm start
```

## 5. Webhook Midtrans saat lokal

Untuk webhook lokal, pakai ngrok:

```bash
ngrok http 4000
```

Masukkan URL ini di Midtrans:

```txt
https://URL-NGROK-KAMU/api/payments/midtrans-webhook
```

## 6. Convert Audio

Install FFmpeg agar convert asli jalan.

Cek:

```bash
ffmpeg -version
```

Kalau belum install FFmpeg, sistem tetap membuat file demo `.txt` agar alur dashboard bisa dicoba.

## 7. Penting untuk produksi

Sebelum online:
- Ganti `SESSION_SECRET`.
- Matikan `DEMO_MODE=false`.
- Pakai database asli seperti Supabase PostgreSQL.
- Pakai HTTPS.
- Jangan simpan cookie sensitif user.
- Pakai queue worker untuk FFmpeg kalau user sudah banyak.
