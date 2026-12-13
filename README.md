<img src="app/icon.svg" width="40" height="40" align="left" alt="coffee bean icon" />

# Roasting Kopi — ESP32 Coffee Roaster Dashboard

Dashboard web (Next.js) untuk memantau dan mengendalikan mesin roasting kopi berbasis ESP32 secara real-time, dengan riwayat pembacaan sensor yang dipersist ke database Postgres (Neon) sehingga tetap ada walau halaman di-refresh atau server restart.

---

## Daftar isi

1. [Arsitektur](#arsitektur)
2. [Alur data](#alur-data)
3. [Fitur](#fitur)
4. [Tech stack](#tech-stack)
5. [Struktur proyek](#struktur-proyek)
6. [Environment variables](#environment-variables)
7. [Menjalankan secara lokal](#menjalankan-secara-lokal)
8. [Skema database (Neon/Postgres)](#skema-database-neonpostgres)
9. [API reference](#api-reference)
10. [Kontrak telemetri/kontrol Firebase](#kontrak-telemetrikontrol-firebase)
11. [Tampilan dashboard](#tampilan-dashboard)
12. [Catatan keamanan & operasional](#catatan-keamanan--operasional)

---

## Arsitektur

Sistem punya dua jalur penyimpanan yang sengaja dipisah sesuai sifat datanya:

- **Firebase Realtime Database** — state *live* yang berubah-ubah tiap detik (telemetri ESP32 & perintah kontrol). Dipilih karena ESP32 sudah punya SDK Firebase bawaan dan butuh latensi rendah dua arah (ESP32 ↔ dashboard).
- **Neon (Postgres serverless)** — riwayat pembacaan sensor (tabel log & grafik). Dipilih supaya data historis bisa di-query dengan SQL biasa (filter tanggal, hapus baris) tanpa kena batasan struktur/biaya Realtime Database, dan tidak hilang saat proses Next.js restart.

```mermaid
flowchart LR
    subgraph HW["Alat roasting"]
        ESP32["ESP32\n(PID suhu, stepper, motor DC, ADS1115)"]
    end

    subgraph FB["Firebase Realtime Database"]
        TEL["/roaster/telemetry"]
        CTRL["/roaster/control"]
    end

    subgraph NEXT["Next.js app (Vercel / lokal)"]
        ROASTER["/api/roaster\n(GET: baca telemetri, tulis riwayat\nPOST: kirim perintah)"]
        READINGS["/api/readings\n(GET: baca riwayat + filter tanggal\nDELETE: hapus baris)"]
        UI["Dashboard React\n(app/page.js)"]
    end

    subgraph DB["Neon Postgres"]
        TABLE[("readings")]
    end

    ESP32 -- "tulis tiap ~2 detik" --> TEL
    ESP32 -- "baca perintah" --> CTRL
    UI -- "polling tiap 3 detik" --> ROASTER
    ROASTER -- "baca" --> TEL
    ROASTER -- "tulis saat Nyala/Stop/ganti mode/speed/timer" --> CTRL
    ROASTER -. "insert reading baru\n(fire-and-forget, ON CONFLICT DO NOTHING)" .-> TABLE
    UI -- "polling tiap 3 detik + filter tanggal" --> READINGS
    READINGS -- "SELECT / DELETE" --> TABLE
    UI -- "render tabel log + grafik (scrollable)" --> UI
```

## Alur data

1. **Live control** (status alat, tombol Nyala/Stop, mode roasting, speed motor DC, timer) — `app/page.js` polling `GET /api/roaster` tiap 3 detik, lalu `app/api/roaster/route.js` membaca/menulis langsung ke Firebase Realtime Database (`app/api/roaster/route.js:56`, fungsi `database()`).
2. **Persistensi riwayat** — setiap kali `GET /api/roaster` menerima telemetri baru dan valid (`beanTemp`/`drumTemp` numerik), server memanggil `insertReading()` (`app/lib/readings.js`) untuk menyimpan baris baru ke tabel `readings` di Neon. Kolom `ts` unik, jadi reading dengan timestamp yang sama tidak akan dobel (`ON CONFLICT (ts) DO NOTHING`).
3. **Tabel log & grafik** — `app/page.js` **tidak** lagi mengandalkan state in-memory yang hilang saat refresh. Ia polling `GET /api/readings?from=...&to=...` tiap 3 detik, mengambil riwayat langsung dari Neon sesuai filter tanggal yang dipilih user, lalu merender tabel log dan tiga grafik (profil suhu, laju kenaikan, posisi stepper/motor DC, raw ADS1115) dari data yang sama.
4. **Hapus data** — tombol "Hapus" per baris atau checkbox massal pada tabel memanggil `DELETE /api/readings` dengan daftar `id`, yang menjalankan `DELETE FROM readings WHERE id = ANY(...)` di Neon, lalu dashboard refresh otomatis.

## Fitur

- Kontrol real-time: Nyala / Stop, pilih mode roasting (Light/Medium/Dark/Autotune/Custom + suhu target), atur speed motor DC, atur durasi timer.
- Guard rail di server: perintah ditolak dengan pesan jelas kalau telemetri basi, ESP32 sedang homing, fault, dll (lihat `startBlocker()` / `modeBlocker()` di `app/api/roaster/route.js`).
- **Riwayat tersimpan permanen di Neon** — tabel log dan grafik membaca dari database, bukan state browser, jadi tidak hilang saat reload.
- **Filter tanggal** pada tabel log (`Dari` / `Sampai`), dengan tombol reset — filter yang sama juga membatasi rentang data yang diambil dari database.
- **Hapus baris**: tombol "Hapus" per baris, atau checkbox untuk pilih beberapa baris sekaligus lalu "Hapus terpilih".
- **Grafik scrollable ke kanan**: lebar plot SVG tumbuh mengikuti jumlah titik data (±6px/titik), dibungkus container `overflow-x: auto`, sehingga data lama tetap bisa dilihat dengan scroll horizontal tanpa grafik jadi gepeng.
- Favicon biji kopi (`app/icon.svg`), otomatis dipasang Next.js lewat App Router file convention — tanpa kode tambahan.

## Tech stack

| Layer | Pilihan | Alasan |
|---|---|---|
| Framework | Next.js 16 (App Router, Turbopack) | API routes + React dalam satu app, cocok untuk dashboard kecil |
| UI | React 19, CSS murni (`app/globals.css`) | Tanpa dependency UI tambahan, styling tabular/industrial sederhana |
| Live state | Firebase Realtime Database (REST, via `fetch`) | ESP32-friendly, latensi rendah, tanpa SDK Node tambahan |
| Riwayat/histori | Neon Postgres via [`@neondatabase/serverless`](https://www.npmjs.com/package/@neondatabase/serverless) | Driver HTTP ringan, cocok serverless (Vercel), tanpa connection pool/native binding |
| Firmware | ESP32 (Arduino), lihat `programesp32.txt` | PID suhu, stepper (posisi via ADS1115), motor DC, auto-tuning |

## Struktur proyek

```
app/
├─ page.js                  # Dashboard React: polling, form kontrol, tabel log, grafik
├─ layout.js                # Root layout + metadata
├─ globals.css              # Semua styling (tanpa framework CSS)
├─ icon.svg                 # Favicon biji kopi (App Router convention)
├─ lib/
│  └─ readings.js           # Akses Neon: insertReading / listReadings / deleteReadings
└─ api/
   ├─ roaster/route.js      # GET: baca telemetri Firebase + simpan ke Neon · POST: kirim perintah
   └─ readings/route.js     # GET: baca riwayat dari Neon (+filter tanggal) · DELETE: hapus baris
```

## Environment variables

Diisi di `.env.local` (tidak di-commit, lihat `.gitignore`):

| Variabel | Dipakai di | Keterangan |
|---|---|---|
| `DATABASE_URL` | `app/lib/readings.js` | Connection string Neon (Postgres). Perlu `sslmode=require`. |
| `FIREBASE_API_KEY` | `app/api/roaster/route.js` | Web API key project Firebase. |
| `FIREBASE_DATABASE_URL` | `app/api/roaster/route.js` | URL Realtime Database, mis. `https://<project>-default-rtdb.<region>.firebasedatabase.app`. |
| `FIREBASE_USER_EMAIL` / `FIREBASE_USER_PASSWORD` | `app/api/roaster/route.js` | Kredensial akun service (Email/Password auth) yang punya akses baca-tulis path `/roaster`. |

> Tanpa `DATABASE_URL`, endpoint `/api/readings` membalas `503` (lihat `dbConfigured` di `app/lib/readings.js`) — kontrol live tetap jalan lewat Firebase, hanya riwayat tabel/grafik yang tidak tersedia.

## Menjalankan secara lokal

```bash
npm install
npm run dev     # http://127.0.0.1:3000, Turbopack dev server
npm run build   # production build
npm run start   # jalankan hasil build
```

Tabel `readings` dibuat otomatis (`CREATE TABLE IF NOT EXISTS`) saat request pertama ke Neon — tidak perlu migrasi manual.

## Skema database (Neon/Postgres)

```sql
CREATE TABLE IF NOT EXISTS readings (
  id              bigserial PRIMARY KEY,
  ts              timestamptz UNIQUE NOT NULL,  -- timestamp ISO dari telemetri ESP32
  bean_temp       double precision,             -- sensor 1 (dipakai PID)
  drum_temp       double precision,             -- sensor 2 (monitor)
  motor_position  double precision,             -- posisi stepper (%), perlu ADS1115 valid
  dc_motor_speed  double precision,             -- output PWM motor DC (%)
  ads_voltage     double precision,             -- tegangan ADS1115 (V)
  ads_raw         double precision              -- raw count ADS1115
);
```

`ts UNIQUE` mencegah duplikasi kalau polling `/api/roaster` membaca telemetri yang sama dua kali.

## API reference

### `GET /api/roaster`

Baca status terbaru alat dari Firebase, dan **efek samping**: simpan reading baru ke Neon kalau valid.

```jsonc
// 200 OK
{
  "reading": { "timestamp": "2026-12-13T10:00:00.000Z", "beanTemp": 182.4, "drumTemp": 171.1,
               "motorPosition": 42.0, "dcMotorSpeed": 60, "adsVoltage": 1.654, "adsRaw": 13241 },
  "system": { "state": "nyala", "requestedState": "nyala", "mode": "PID", "target": 200, "dcMotorTargetSpeed": 60 },
  "roast": { "mode": "medium", "modeTarget": 200, "locked": true, "presets": { "light": 180, "medium": 200, "dark": 215 }, "...": "..." },
  "timer": { "setMinutes": 12, "enabled": true, "active": true, "remainingSeconds": 410 },
  "online": true,
  "startBlocker": null,
  "modeBlocker": "Mode hanya bisa diganti saat Stop. Tekan Stop dan tunggu homing selesai."
}
```

### `POST /api/roaster`

Satu body = satu jenis perintah (hanya same-origin, dicek via header `Origin`/`Host`):

| Body | Efek |
|---|---|
| `{ "state": "nyala" }` | Mulai roasting dengan target suhu mode aktif |
| `{ "state": "stop" }` | Hentikan, set target 0 |
| `{ "roastMode": "custom", "modeTemperature": 205 }` | Ganti mode + suhu (untuk `custom`/`autotune`) |
| `{ "motorSpeed": 55 }` | Set target speed motor DC (0–100%) |
| `{ "timerMinutes": 15 }` | Set durasi timer (0–180, kelipatan bebas, UI pakai step 5) |

### `GET /api/readings?from=YYYY-MM-DD&to=YYYY-MM-DD`

Baca riwayat dari Neon, urut waktu naik. `from`/`to` opsional (filter tanggal di tabel log); tanpa parameter, mengambil hingga 1000 baris terbaru.

```jsonc
// 200 OK
{ "readings": [
  { "id": "42", "timestamp": "2026-12-13T10:00:00.000Z",
    "beanTemp": 182.4, "drumTemp": 171.1, "motorPosition": 42.0,
    "dcMotorSpeed": 60, "adsVoltage": 1.654, "adsRaw": 13241 }
] }
```

### `DELETE /api/readings`

```jsonc
// Request
{ "ids": [42, 43] }

// 200 OK
{ "deleted": 2 }
```

## Kontrak telemetri/kontrol Firebase

Firmware (`programesp32.txt`) menulis ke `/roaster/telemetry` tiap `FIREBASE_INTERVAL` (2 detik) dan membaca perintah dari `/roaster/control`. Field yang dipakai backend Next.js (lihat `parseRoast()`, `startBlocker()`, `modeBlocker()` di `app/api/roaster/route.js`):

- `telemetry.updatedAt`, `telemetry.system.{state,requestedState,mode,homing,fault}`
- `telemetry.temperature.{sensor1,sensor1Valid,sensor2,sensor2Valid}`
- `telemetry.ads1115.{valid,voltage,raw}`, `telemetry.motor.position`
- `telemetry.dcMotor.{speed,targetSpeed}`
- `telemetry.timer.{setMinutes,enabled,active,remainingSeconds}`
- `telemetry.roast.{mode,modeTarget,locked,customTarget,autotuneTarget,timerEnabled,tuneStatus,presets}`
- `control.{state,targetTemperature,roastMode,customTarget,autotuneTarget,motorSpeed,timerMinutes}`

## Tampilan dashboard

Dashboard (`app/page.js`) terdiri dari:

1. **Pembacaan terakhir** — ringkasan metrik live (suhu PID, suhu monitor, laju kenaikan, posisi stepper, tegangan & raw ADS1115) plus status koneksi.
2. **Grafik profil suhu** (utama, scrollable ke kanan) + **panel kontrol ESP32** (Nyala/Stop, mode roasting, timer/status tuning, motor DC) berdampingan.
3. **Tiga grafik tambahan**: laju kenaikan suhu, posisi stepper & PWM motor DC, raw ADS1115 — semuanya scrollable horizontal untuk menelusuri histori panjang.
4. **Log pembacaan** — tabel dengan toolbar filter tanggal (`Dari`/`Sampai` + reset), checkbox pilih-banyak, tombol hapus per baris dan hapus massal, bersumber dari Neon.

> Screenshot langsung belum disertakan di README ini (butuh ESP32 + Firebase aktif untuk render data asli). Favicon biji kopi yang dipakai dashboard ada di `app/icon.svg` dan ditampilkan di bagian atas README ini.

## Catatan keamanan & operasional

- `POST /api/roaster` hanya menerima request same-origin (dicek `Origin` vs `Host`) — mencegah situs lain mengirim perintah ke alat.
- Kredensial Firebase & Neon hanya hidup di server (Next.js API routes), tidak pernah dikirim ke browser.
- Insert ke Neon bersifat *best-effort*: kalau Neon down, `insertReading().catch(() => {})` tidak menggagalkan response telemetri live — kontrol alat tetap jalan, hanya riwayat yang sempat bolong.
- Endpoint `/api/readings` membalas `503` kalau `DATABASE_URL` tidak di-set, bukan crash.
