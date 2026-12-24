import { insertReading } from '../../lib/readings';

const headers = { 'Cache-Control': 'no-store' };
const config = {
  key: process.env.FIREBASE_API_KEY,
  database: process.env.FIREBASE_DATABASE_URL,
  email: process.env.FIREBASE_USER_EMAIL,
  password: process.env.FIREBASE_USER_PASSWORD,
};
const configured = Object.values(config).every(Boolean) && /^[^\s@]+@[^\s@]+$/.test(config.email);
let session;
let login;
let runCommandQueue = Promise.resolve();
let stopSentAt = 0;

// Batas suhu sama dengan MAX_TARGET_C di firmware.
const MAX_TARGET = 240;

// Nama mode di firmware (telemetri) -> nama mode di Firebase control.
const ROAST_MODES = ['warmup', 'light', 'medium', 'dark', 'autotune', 'custom'];
const FIRMWARE_MODE = { WARMUP: 'warmup', LIGHT: 'light', MEDIUM: 'medium', DARK: 'dark', AUTO: 'autotune', AUTOTUNE: 'autotune', CUSTOM: 'custom' };
const CHOOSE_TEMP = ['autotune', 'custom'];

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

function validTarget(value) {
  return Number.isFinite(value) && value > 0 && value <= MAX_TARGET;
}

function modeKey(name) {
  if (typeof name !== 'string') return null;
  return FIRMWARE_MODE[name.toUpperCase()] ?? null;
}

const numberOrNull = value => Number.isFinite(value) ? value : null;

// Data mode roasting dari telemetri ESP32.
function parseRoast(roast) {
  const mode = modeKey(roast?.mode);
  if (!mode) return null;
  return {
    mode,
    modeTarget: numberOrNull(roast.modeTarget),
    locked: roast.locked === true,
    customTarget: numberOrNull(roast.customTarget),
    autotuneTarget: numberOrNull(roast.autotuneTarget),
    timerEnabled: roast.timerEnabled !== false,
    tuneStatus: typeof roast.tuneStatus === 'string' ? roast.tuneStatus : null,
    presets: {
      warmup: numberOrNull(roast.presets?.warmup),
      light: numberOrNull(roast.presets?.light),
      medium: numberOrNull(roast.presets?.medium),
      dark: numberOrNull(roast.presets?.dark),
    },
  };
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
  if (!parseRoast(data.roast)) return 'Nyala menunggu firmware ESP32 melaporkan mode roasting.';
  try {
    const control = await database('control');
    if (control?.state === 'nyala') return 'Perintah Nyala menunggu tanggapan ESP32.';
  } catch {
    return 'Nyala menunggu status perintah dari Firebase.';
  }
  return null;
}

// Mode hanya boleh diganti saat Stop dan homing selesai.
function modeBlocker(data) {
  if (!fresh(data?.updatedAt)) return 'Ganti mode menunggu telemetri terbaru dari ESP32.';
  const roast = parseRoast(data.roast);
  if (!roast) return 'Firmware ESP32 belum melaporkan mode roasting.';
  if (data.system?.homing === true || data.system?.mode === 'HOMING') return 'Mode bisa diganti setelah homing selesai.';
  if (roast.locked || data.system?.state === 'nyala' || data.system?.requestedState === 'nyala') {
    return 'Mode hanya bisa diganti saat Stop. Tekan Stop dan tunggu homing selesai.';
  }
  if (data.updatedAt <= stopSentAt) return 'Ganti mode menunggu telemetri terbaru setelah perintah Stop.';
  return null;
}

// Target suhu untuk perintah Nyala, mengikuti mode di Firebase control
// (bisa lebih baru dari telemetri kalau mode baru saja diganti).
function modeTarget(control, roast) {
  const mode = ROAST_MODES.includes(control?.roastMode) ? control.roastMode : modeKey(control?.roastMode) ?? roast.mode;
  if (mode === 'custom') return control?.customTarget ?? roast.customTarget;
  if (mode === 'autotune') return control?.autotuneTarget ?? roast.autotuneTarget;
  return roast.presets[mode];
}

export async function GET() {
  if (!configured) return reply({ error: 'Konfigurasi Firebase belum tersedia.' }, 503);
  try {
    const data = await database('telemetry');
    if (!validTimestamp(data?.updatedAt)) {
      return reply({ reading: null, system: null, timer: null, roast: null, online: false, startBlocker: await startBlocker(data), modeBlocker: modeBlocker(data) });
    }
    const adsValid = data.ads1115?.valid === true;
    const roast = parseRoast(data.roast);
    const { setMinutes, active, remainingSeconds } = data.timer ?? {};
    const reading = {
      timestamp: new Date(data.updatedAt).toISOString(),
      beanTemp: data.temperature?.sensor1Valid === true && Number.isFinite(data.temperature.sensor1) ? data.temperature.sensor1 : null,
      drumTemp: data.temperature?.sensor2Valid === true && Number.isFinite(data.temperature.sensor2) ? data.temperature.sensor2 : null,
      motorPosition: adsValid && Number.isFinite(data.motor?.position) ? data.motor.position : null,
      dcMotorSpeed: validMotorSpeed(data.dcMotor?.speed) ? data.dcMotor.speed : null,
      adsVoltage: adsValid && Number.isFinite(data.ads1115.voltage) ? data.ads1115.voltage : null,
      adsRaw: adsValid && Number.isFinite(data.ads1115.raw) ? data.ads1115.raw : null,
    };
    // Simpan ke Neon hanya saat alat benar-benar jalan (bukan STOP / HOMING / READY).
    // Gagal simpan tidak boleh menggagalkan telemetri live.
    const running =
      data.system?.state === 'nyala' &&
      data.system?.homing !== true &&
      data.system?.mode !== 'HOMING';
    if (running && (Number.isFinite(reading.beanTemp) || Number.isFinite(reading.drumTemp))) {
      insertReading(reading).catch(() => {});
    }
    return reply({
      reading,
      system: {
        state: data.system?.state ?? null,
        requestedState: data.system?.requestedState ?? null,
        mode: data.system?.mode ?? null,
        target: data.settings?.targetTemperature ?? null,
        dcMotorTargetSpeed: validMotorSpeed(data.dcMotor?.targetSpeed) ? data.dcMotor.targetSpeed : null,
      },
      roast,
      timer: validTimerMinutes(setMinutes) ? {
        setMinutes,
        enabled: data.timer?.enabled !== false && roast?.timerEnabled !== false,
        active: active === true,
        remainingSeconds: Number.isInteger(remainingSeconds) && remainingSeconds >= 0 ? remainingSeconds : null,
      } : null,
      online: fresh(data.updatedAt),
      startBlocker: await startBlocker(data),
      modeBlocker: modeBlocker(data),
    });
  } catch {
    return reply({ error: 'Telemetri Firebase tidak dapat dibaca.' }, 502);
  }
}

export async function POST(request) {
  if (!sameOrigin(request)) {
    return reply({ error: 'Perintah hanya bisa dikirim dari halaman dashboard.' }, 403);
  }
  if (!configured) return reply({ error: 'Konfigurasi Firebase belum tersedia.' }, 503);
  if (request.headers.get('content-type')?.split(';')[0] !== 'application/json') {
    return reply({ error: 'Format perintah harus JSON.' }, 415);
  }
  const data = await request.json().catch(() => null);
  const { state, motorSpeed, timerMinutes, roastMode, modeTemperature } = data ?? {};
  const settingOnly = state === undefined && roastMode === undefined;
  const speedOnly = settingOnly && motorSpeed !== undefined && timerMinutes === undefined;
  const timerOnly = settingOnly && timerMinutes !== undefined && motorSpeed === undefined;
  const modeOnly = state === undefined && roastMode !== undefined && motorSpeed === undefined && timerMinutes === undefined;

  if (speedOnly && !validMotorSpeed(motorSpeed)) {
    return reply({ error: 'Speed motor DC harus 0–100% PWM.' }, 400);
  }
  if (timerOnly && !validTimerMinutes(timerMinutes)) {
    return reply({ error: 'Durasi timer harus bilangan bulat antara 0 dan 180 menit.' }, 400);
  }
  if (modeOnly) {
    if (!ROAST_MODES.includes(roastMode)) {
      return reply({ error: 'Pilih mode Warmup, Light, Medium, Dark, Autotune, atau Custom.' }, 400);
    }
    if (CHOOSE_TEMP.includes(roastMode) && !validTarget(modeTemperature)) {
      return reply({ error: `Suhu mode ${roastMode === 'custom' ? 'Custom' : 'Autotune'} harus di atas 0 °C dan maksimal ${MAX_TARGET} °C.` }, 400);
    }
  }
  if (!speedOnly && !timerOnly && !modeOnly && state !== 'stop' && state !== 'nyala') {
    return reply({ error: 'Pilih Nyala atau Stop.' }, 400);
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
      if (timerOnly && (telemetry.timer?.enabled === false || telemetry.roast?.timerEnabled === false)) {
        return reply({ error: 'Timer tidak dipakai di mode Autotune.' }, 409);
      }
      const setting = timerOnly ? { timerMinutes } : { motorSpeed };
      await database('control', setting);
      return reply(setting);
    }

    // Serialize perintah supaya urutan Stop / mode / Nyala tidak saling menyalip.
    const command = runCommandQueue.then(async () => {
      if (modeOnly) {
        const blocker = modeBlocker(await database('telemetry'));
        if (blocker) return reply({ error: blocker }, 409);
        const setting = { roastMode };
        if (roastMode === 'custom') Object.assign(setting, { customTarget: modeTemperature, targetTemperature: modeTemperature });
        if (roastMode === 'autotune') Object.assign(setting, { autotuneTarget: modeTemperature, targetTemperature: modeTemperature });
        await database('control', setting);
        return reply(setting);
      }
      if (state === 'nyala') {
        const telemetry = await database('telemetry');
        const blocker = await startBlocker(telemetry);
        if (blocker) return reply({ error: blocker }, 409);
        const control = await database('control');
        const targetTemperature = modeTarget(control, parseRoast(telemetry.roast));
        if (!validTarget(targetTemperature)) {
          return reply({ error: 'Target suhu mode belum valid. Pilih ulang modenya.' }, 409);
        }
        await database('control', { state, targetTemperature });
        return reply({ state, targetTemperature });
      }
      try {
        await database('control', { state, targetTemperature: 0 });
      } finally {
        stopSentAt = Date.now();
      }
      return reply({ state });
    });
    runCommandQueue = command.catch(() => {});
    return await command;
  } catch {
    return reply({ error: 'Firebase belum mengonfirmasi penyimpanan perintah. Periksa status perangkat.' }, 502);
  }
}