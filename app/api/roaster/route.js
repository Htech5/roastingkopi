import { createHash, timingSafeEqual } from 'crypto';

const headers = { 'Cache-Control': 'no-store' };
const config = {
  key: process.env.FIREBASE_API_KEY,
  database: process.env.FIREBASE_DATABASE_URL,
  email: process.env.FIREBASE_USER_EMAIL,
  password: process.env.FIREBASE_USER_PASSWORD,
};
const configured = Object.values(config).every(Boolean) && /^[^\s@]+@[^\s@]+$/.test(config.email);
const controlPin = process.env.CONTROL_PIN;
let session;
let login;
let runCommandQueue = Promise.resolve();
let stopSentAt = 0;

// Batas salah PIN: 5x salah, terkunci 5 menit (per alamat IP).
const MAX_PIN_FAILURES = 5;
const PIN_LOCK_MS = 5 * 60 * 1000;
const pinFailures = new Map();

function reply(body, status = 200) {
  return Response.json(body, { status, headers });
}

// Perintah hanya diterima dari halaman dashboard di domain yang sama
// (localhost saat dev, atau domain Vercel saat online).
function sameOrigin(request) {
  const origin = request.headers.get('origin');
  const host = request.headers.get('host');
  if (!origin || !host) return false;
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

function clientId(request) {
  return request.headers.get('x-forwarded-for')?.split(',')[0].trim() || 'unknown';
}

function pinLocked(id) {
  const entry = pinFailures.get(id);
  return !!entry && entry.until > Date.now();
}

function recordPinFailure(id) {
  const entry = pinFailures.get(id) ?? { count: 0, until: 0 };
  entry.count++;
  if (entry.count >= MAX_PIN_FAILURES) {
    entry.count = 0;
    entry.until = Date.now() + PIN_LOCK_MS;
  }
  pinFailures.set(id, entry);
}

// Bandingkan PIN dengan waktu konstan.
function pinMatches(input) {
  if (!controlPin || typeof input !== 'string' || !input) return false;
  const given = createHash('sha256').update(input).digest();
  const expected = createHash('sha256').update(controlPin).digest();
  return timingSafeEqual(given, expected);
}

async function signIn() {
  const url = new URL('https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword');
  url.searchParams.set('key', config.key);
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: config.email, password: config.password, returnSecureToken: true }),
    cache: 'no-store',
    signal: AbortSignal.timeout(6000),
  });
  if (!response.ok) throw new Error('Firebase authentication failed');
  const { idToken, expiresIn } = await response.json();
  if (!idToken || !Number.isFinite(Number(expiresIn))) throw new Error('Invalid Firebase session');
  session = { idToken, expiresAt: Date.now() + Number(expiresIn) * 1000 - 60000 };
  return idToken;
}

async function database(path, command) {
  for (let attempt = 0; attempt < 2; attempt++) {
    const token = session?.expiresAt > Date.now()
      ? session.idToken
      : await (login ??= signIn().finally(() => { login = undefined; }));
    const url = new URL('/roaster/' + path + '.json', config.database);
    url.searchParams.set('auth', token);
    const response = await fetch(url, {
      ...(command ? {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(command),
      } : {}),
      cache: 'no-store',
      signal: AbortSignal.timeout(6000),
    });
    if (response.ok) return response.json();
    if (response.status !== 401) break;
    if (session?.idToken === token) session = undefined;
  }
  throw new Error('Firebase database request failed');
}

function validTimestamp(value) {
  return Number.isFinite(value) && value > 0 && Number.isFinite(new Date(value).getTime());
}

function fresh(timestamp) {
  return validTimestamp(timestamp) && Math.abs(Date.now() - timestamp) <= 15000;
}

function validMotorSpeed(value) {
  return Number.isFinite(value) && value >= 0 && value <= 100;
}

function validTimerMinutes(value) {
  return Number.isInteger(value) && value >= 0 && value <= 180;
}

async function startBlocker(data) {
  if (!fresh(data?.updatedAt)) return 'Nyala menunggu telemetri terbaru dari ESP32.';
  if (data.system?.fault === 'ADS1115 NOT FOUND') return 'Nyala terkunci karena ESP32 tidak mendeteksi ADS1115.';
  if (data.system?.mode === 'FAULT' || data.system?.fault) return 'Nyala terkunci karena ESP32 melaporkan gangguan.';
  if (data.system?.homing === true || data.system?.mode === 'HOMING') return 'Nyala terkunci sampai homing selesai.';
  if (data.system?.state === 'nyala') return 'ESP32 sedang nyala. Tekan Stop untuk menghentikan.';
  if (data.system?.requestedState === 'nyala') return 'ESP32 sedang memproses perintah Nyala.';
  if (data.updatedAt <= stopSentAt) return 'Nyala menunggu telemetri terbaru setelah perintah Stop.';
  if (data.temperature?.sensor1Valid !== true) return 'Nyala menunggu pembacaan sensor suhu PID yang valid.';
  if (data.ads1115?.valid !== true) return 'Nyala menunggu pembacaan ADS1115 yang valid.';
  try {
    const control = await database('control');
    if (control?.state === 'nyala') return 'Perintah Nyala menunggu tanggapan ESP32.';
  } catch {
    return 'Nyala menunggu status perintah dari Firebase.';
  }
  return null;
}

export async function GET() {
  if (!configured) return reply({ error: 'Konfigurasi Firebase belum tersedia.' }, 503);
  try {
    const data = await database('telemetry');
    if (!validTimestamp(data?.updatedAt)) return reply({ reading: null, system: null, timer: null, online: false, startBlocker: await startBlocker(data) });
    const adsValid = data.ads1115?.valid === true;
    const { setMinutes, active, remainingSeconds } = data.timer ?? {};
    return reply({
      reading: {
        timestamp: new Date(data.updatedAt).toISOString(),
        beanTemp: data.temperature?.sensor1Valid === true && Number.isFinite(data.temperature.sensor1) ? data.temperature.sensor1 : null,
        drumTemp: data.temperature?.sensor2Valid === true && Number.isFinite(data.temperature.sensor2) ? data.temperature.sensor2 : null,
        motorPosition: adsValid && Number.isFinite(data.motor?.position) ? data.motor.position : null,
        dcMotorSpeed: validMotorSpeed(data.dcMotor?.speed) ? data.dcMotor.speed : null,
        adsVoltage: adsValid && Number.isFinite(data.ads1115.voltage) ? data.ads1115.voltage : null,
        adsRaw: adsValid && Number.isFinite(data.ads1115.raw) ? data.ads1115.raw : null,
      },
      system: {
        state: data.system?.state ?? null,
        requestedState: data.system?.requestedState ?? null,
        mode: data.system?.mode ?? null,
        target: data.settings?.targetTemperature ?? null,
        dcMotorTargetSpeed: validMotorSpeed(data.dcMotor?.targetSpeed) ? data.dcMotor.targetSpeed : null,
      },
      timer: validTimerMinutes(setMinutes) ? {
        setMinutes,
        active: active === true,
        remainingSeconds: Number.isInteger(remainingSeconds) && remainingSeconds >= 0 ? remainingSeconds : null,
      } : null,
      online: fresh(data.updatedAt),
      startBlocker: await startBlocker(data),
    });
  } catch {
    return reply({ error: 'Telemetri Firebase tidak dapat dibaca.' }, 502);
  }
}

export async function POST(request) {
  if (!sameOrigin(request)) {
    return reply({ error: 'Perintah hanya bisa dikirim dari halaman dashboard.' }, 403);
  }
  if (!controlPin) {
    return reply({ error: 'PIN kontrol belum diatur di server (CONTROL_PIN).' }, 503);
  }
  const id = clientId(request);
  if (pinLocked(id)) {
    return reply({ error: 'Terlalu banyak PIN salah. Coba lagi dalam 5 menit.' }, 429);
  }
  if (!pinMatches(request.headers.get('x-control-pin'))) {
    recordPinFailure(id);
    return reply({ error: 'PIN kontrol salah.' }, 401);
  }
  pinFailures.delete(id);

  if (!configured) return reply({ error: 'Konfigurasi Firebase belum tersedia.' }, 503);
  if (request.headers.get('content-type')?.split(';')[0] !== 'application/json') {
    return reply({ error: 'Format perintah harus JSON.' }, 415);
  }
  const data = await request.json().catch(() => null);
  const { state, targetTemperature, motorSpeed, timerMinutes } = data ?? {};
  const settingOnly = state === undefined && targetTemperature === undefined;
  const speedOnly = settingOnly && motorSpeed !== undefined && timerMinutes === undefined;
  const timerOnly = settingOnly && timerMinutes !== undefined && motorSpeed === undefined;
  if (speedOnly && !validMotorSpeed(motorSpeed)) {
    return reply({ error: 'Speed motor DC harus 0–100% PWM.' }, 400);
  }
  if (timerOnly && !validTimerMinutes(timerMinutes)) {
    return reply({ error: 'Durasi timer harus bilangan bulat antara 0 dan 180 menit.' }, 400);
  }
  if (!speedOnly && !timerOnly && state !== 'stop' && (state !== 'nyala' || !Number.isFinite(targetTemperature) || targetTemperature <= 0 || targetTemperature > 100)) {
    return reply({ error: 'Pilih Nyala atau Stop. Target Nyala harus di atas 0 °C dan maksimal 100 °C.' }, 400);
  }
  try {
    if (speedOnly || timerOnly) {
      const telemetry = await database('telemetry');
      if (!fresh(telemetry?.updatedAt)) {
        return reply({ error: `Pengaturan ${timerOnly ? 'timer' : 'motor DC'} menunggu telemetri terbaru dari ESP32.` }, 409);
      }
      if (speedOnly && !validMotorSpeed(telemetry.dcMotor?.targetSpeed)) {
        return reply({ error: 'Firmware ESP32 belum melaporkan data motor DC.' }, 409);
      }
      if (timerOnly && !validTimerMinutes(telemetry.timer?.setMinutes)) {
        return reply({ error: 'Firmware ESP32 belum melaporkan data timer.' }, 409);
      }
      const setting = timerOnly ? { timerMinutes } : { motorSpeed };
      await database('control', setting);
      return reply(setting);
    }
    // Serialize run commands so a pending Nyala write cannot overtake a later Stop.
    const command = runCommandQueue.then(async () => {
      if (state === 'nyala') {
        const blocker = await startBlocker(await database('telemetry'));
        if (blocker) return reply({ error: blocker }, 409);
        await database('control', { state, targetTemperature });
      } else {
        try {
          await database('control', { state, targetTemperature: 0 });
        } finally {
          stopSentAt = Date.now();
        }
      }
      return reply({ state });
    });
    runCommandQueue = command.catch(() => {});
    return await command;
  } catch {
    return reply({ error: 'Firebase belum mengonfirmasi penyimpanan perintah. Periksa status perangkat.' }, 502);
  }
}