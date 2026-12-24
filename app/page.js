'use client';

import { useEffect, useRef, useState } from 'react';

const number = new Intl.NumberFormat('id-ID', { maximumFractionDigits: 1, minimumFractionDigits: 1 });
const voltageNumber = new Intl.NumberFormat('id-ID', { maximumFractionDigits: 4, minimumFractionDigits: 4 });
const adcNumber = new Intl.NumberFormat('id-ID', { maximumFractionDigits: 2 });
const clock = new Intl.DateTimeFormat('id-ID', { timeZone: 'Asia/Jakarta', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });
const date = new Intl.DateTimeFormat('id-ID', { timeZone: 'Asia/Jakarta', day: '2-digit', month: 'short', year: 'numeric' });
const time = timestamp => clock.format(new Date(timestamp)).replaceAll('.', ':');
const format = (value, formatter = number) => Number.isFinite(value) ? formatter.format(value) : '—';

// Sama dengan MAX_TARGET_C di firmware.
const MAX_TARGET = 250;

const roastModes = [
  { key: 'warmup', name: 'Warmup' },
  { key: 'light', name: 'Light roast' },
  { key: 'medium', name: 'Medium roast' },
  { key: 'dark', name: 'Dark roast' },
  { key: 'autotune', name: 'Autotune', chooseTemp: true },
  { key: 'custom', name: 'Custom', chooseTemp: true },
];
const roastModeName = key => roastModes.find(mode => mode.key === key)?.name ?? '—';
const tuneStatusName = {
  BELUM: 'Belum ter-tuning',
  WAIT: 'Menunggu suhu stabil',
  RUN: 'Sedang tuning',
  TUNED: 'Sudah ter-tuning',
};

// Input datetime-local tidak bawa zona waktu; anggap sebagai jam Jakarta (WIB, UTC+7)
// supaya sama dengan jam yang ditampilkan di seluruh dashboard.
function toJakartaIso(value) {
  if (!value) return '';
  return `${value.length === 16 ? `${value}:00` : value}+07:00`;
}

function formatCountdown(seconds) {
  const minutes = Math.floor(seconds / 60);
  return `${String(minutes).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`;
}

const metrics = [
  { name: 'Suhu PID (Sensor 1)', key: 'beanTemp', unit: '°C', color: '#35434c' },
  { name: 'Suhu monitor (Sensor 2)', key: 'drumTemp', unit: '°C', color: '#456b81', pattern: '6 4' },
  { name: 'Laju kenaikan', key: 'rate', unit: '°C/mnt', color: '#4b5e63' },
];
const stepper = { name: 'Posisi stepper', key: 'motorPosition', unit: '%', color: '#35434c' };
const dcMotor = { name: 'PWM motor DC', key: 'dcMotorSpeed', unit: '%', color: '#456b81', pattern: '6 4' };
const voltage = { name: 'Tegangan ADS1115', key: 'adsVoltage', unit: 'V', formatter: voltageNumber };
const raw = { name: 'Raw ADS1115', key: 'adsRaw', unit: 'count', color: '#4b5e63', formatter: adcNumber };
const hardware = [stepper, voltage, raw];
const logHardware = [stepper, dcMotor, voltage, raw];

function rate(current, previous) {
  if (!Number.isFinite(current.beanTemp) || !Number.isFinite(previous?.beanTemp)) return null;
  const minutes = (Date.parse(current.timestamp) - Date.parse(previous.timestamp)) / 60000;
  return minutes > 0 ? (current.beanTemp - previous.beanTemp) / minutes : null;
}

// Lebar plot tumbuh sesuai jumlah titik data supaya grafik lama tetap bisa di-scroll ke kanan.
// pxPerPoint diatur lewat slider "Skala grafik": makin besar, makin renggang titiknya (detail per detik kelihatan).
const MIN_PX_PER_POINT = 2;
const MAX_PX_PER_POINT = 40;

function Chart({ title, series, rows, unit, step, maximum = 0, primary = false, pxPerPoint }) {
  const values = rows.flatMap(row => series.map(({ key }) => row[key])).filter(Number.isFinite);
  const low = Math.floor(Math.min(0, ...values) / step) * step;
  const high = Math.max(maximum, low + step, Math.ceil(Math.max(0, ...values) / step) * step);
  const first = Date.parse(rows[0]?.timestamp);
  const last = Date.parse(rows.at(-1)?.timestamp);
  const width = Math.max(400, rows.length * pxPerPoint);
  const ticks = [0, 0.25, 0.5, 0.75, 1];
  const x = timestamp => last > first ? (Date.parse(timestamp) - first) / (last - first) * width : 0;
  const y = value => (high - value) / (high - low) * 160;

  return (
    <article className={`panel chart${primary ? ' chart-primary' : ''}`}>
      <div className="section-head"><h3>{title}</h3><span className="unit">{unit}</span></div>
      <div className="legend">
        {series.map(({ key, name, color, pattern }) => (
          <span key={key}><i style={{ borderColor: color, borderTopStyle: pattern ? 'dashed' : 'solid' }} />{name}</span>
        ))}
      </div>
      {values.length ? (
        <div className="chart-frame">
          <div className="axis-y" aria-hidden="true">
            {ticks.map(fraction => <span key={fraction}>{adcNumber.format(high - (high - low) * fraction)}</span>)}
          </div>
          <div className="chart-scroll">
            <svg className="plot" viewBox={`0 0 ${width} 160`} style={{ width }} preserveAspectRatio="none" role="img" aria-label={`${title} (${unit})`}>
              {ticks.slice(1, -1).map(fraction => <g key={fraction} className="plot-grid">
                <line x1="0" x2={width} y1={fraction * 160} y2={fraction * 160} />
                <line x1={fraction * width} x2={fraction * width} y1="0" y2="160" />
              </g>)}
              {series.map(({ key, color, formatter, pattern }) => {
                const points = rows.map(row => Number.isFinite(row[key]) ? [x(row.timestamp), y(row[key])] : null);
                const path = points.map((point, index) => point ? (points[index - 1] ? 'L' : 'M') + point.join(',') : '').join(' ');
                return <g key={key}>
                  <path d={path} fill="none" stroke={color} strokeWidth="2" strokeDasharray={pattern} vectorEffect="non-scaling-stroke" />
                  {points.map((point, index) => point && (
                    <circle key={index} className={!points[index - 1] && !points[index + 1] ? 'isolated' : undefined} cx={point[0]} cy={point[1]} r="3" fill={color}>
                      <title>{`${time(rows[index].timestamp)} · ${format(rows[index][key], formatter)} ${unit}`}</title>
                    </circle>
                  ))}
                </g>;
              })}
            </svg>
            <div className="axis-x" style={{ width }} aria-hidden="true">
              {(last > first ? [0, 0.5, 1] : [0]).map(fraction => <span key={fraction}>{time(first + (last - first) * fraction)}</span>)}
            </div>
          </div>
        </div>
      ) : <p className="empty">Menunggu pembacaan sensor.</p>}
    </article>
  );
}

export default function Dashboard() {
  const [liveReading, setLiveReading] = useState(null);
  const [readings, setReadings] = useState([]);
  const [filterFrom, setFilterFrom] = useState('');
  const [filterTo, setFilterTo] = useState('');
  const [pxPerPoint, setPxPerPoint] = useState(6);
  const [selected, setSelected] = useState(() => new Set());
  const [logStatus, setLogStatus] = useState('');
  const [connection, setConnection] = useState('Memeriksa server');
  const [system, setSystem] = useState(null);
  const [timer, setTimer] = useState(null);
  const [roast, setRoast] = useState(null);
  const [online, setOnline] = useState(false);
  const [startBlocker, setStartBlocker] = useState('Nyala menunggu telemetri terbaru dari ESP32.');
  const [modeBlocker, setModeBlocker] = useState('Ganti mode menunggu telemetri terbaru dari ESP32.');
  const [speedInput, setSpeedInput] = useState(null);
  const [timerInput, setTimerInput] = useState(null);
  const [modeInput, setModeInput] = useState(null);
  const [modeTempInput, setModeTempInput] = useState(null);
  const [commandStatus, setCommandStatus] = useState('');
  const [sending, setSending] = useState(false);
  const controlRevision = useRef(0);
  const timerField = useRef(null);

  useEffect(() => {
    const controller = new AbortController();
    let pending = false;
    async function refresh() {
      if (pending) return;
      pending = true;
      const revision = controlRevision.current;
      try {
        const response = await fetch('/api/roaster', { cache: 'no-store', signal: controller.signal });
        const data = await response.json();
        if (revision !== controlRevision.current) return;
        if (!response.ok) throw new Error(data.error);
        const { reading, system, online } = data;
        setSystem(system);
        setTimer(data.timer ?? null);
        setRoast(data.roast ?? null);
        setOnline(online);
        setStartBlocker(data.startBlocker);
        setModeBlocker(data.modeBlocker ?? null);
        if (reading) setLiveReading(reading);
        setConnection(!reading ? 'Menunggu data ESP32' : online ? 'Telemetri ESP32 aktif' : 'Telemetri ESP32 lama');
      } catch (error) {
        if (!controller.signal.aborted && revision === controlRevision.current) {
          setOnline(false);
          setStartBlocker('Nyala terkunci karena telemetri Firebase tidak dapat dibaca.');
          setModeBlocker('Ganti mode terkunci karena telemetri Firebase tidak dapat dibaca.');
          setConnection(error.message || 'Server tidak terjangkau');
        }
      } finally {
        pending = false;
      }
    }
    refresh();
    const poll = setInterval(refresh, 3000);
    return () => { clearInterval(poll); controller.abort(); };
  }, []);

  async function refreshReadings(signal) {
    const query = new URLSearchParams();
    if (filterFrom) query.set('from', toJakartaIso(filterFrom));
    if (filterTo) query.set('to', toJakartaIso(filterTo));
    try {
      const response = await fetch(`/api/readings?${query}`, { cache: 'no-store', signal });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error);
      setReadings(data.readings);
    } catch (error) {
      if (!signal?.aborted) setLogStatus(error.message || 'Gagal memuat riwayat dari database.');
    }
  }

  useEffect(() => {
    const controller = new AbortController();
    refreshReadings(controller.signal);
    const poll = setInterval(() => refreshReadings(controller.signal), 3000);
    return () => { clearInterval(poll); controller.abort(); };
  }, [filterFrom, filterTo]);

  async function deleteRows(ids) {
    setLogStatus('Menghapus…');
    try {
      const response = await fetch('/api/readings', {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ids }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error);
      setSelected(previous => { const next = new Set(previous); ids.forEach(id => next.delete(id)); return next; });
      setLogStatus(`${result.deleted} baris dihapus.`);
      await refreshReadings();
    } catch (error) {
      setLogStatus(error.message || 'Gagal menghapus data.');
    }
  }

  function toggleSelected(id) {
    setSelected(previous => {
      const next = new Set(previous);
      next.has(id) ? next.delete(id) : next.add(id);
      return next;
    });
  }

  const rows = readings.map((row, index) => ({ ...row, rate: rate(row, readings[index - 1]) }));
  const latest = liveReading;
  const dcTarget = system?.dcMotorTargetSpeed;
  const dcOutput = latest?.dcMotorSpeed;
  const dcSupported = Number.isFinite(dcTarget);
  const timerEnabled = timer?.enabled !== false && roast?.timerEnabled !== false;
  const timerDisabled = sending || !online || timer === null || !timerEnabled;
  const timerValue = timerInput ?? timer?.setMinutes ?? '';
  const startDisabled = sending || !online || !!startBlocker || system?.state === 'nyala' || system?.requestedState === 'nyala';

  // Pilihan mode di form (default: mode yang sedang dipakai ESP32).
  const selectedMode = modeInput ?? roast?.mode ?? 'medium';
  const selectedModeInfo = roastModes.find(mode => mode.key === selectedMode);
  const savedModeTemp = selectedMode === 'custom' ? roast?.customTarget : selectedMode === 'autotune' ? roast?.autotuneTarget : null;
  const modeTempValue = modeTempInput ?? savedModeTemp ?? '';
  const modeDisabled = sending || !online || !roast || !!modeBlocker;
  const presetTemp = key => roast?.presets?.[key];

  // Ikut rentang yang sedang difilter; kalau tidak ada filter, semua data ikut terdownload.
  function downloadUrl() {
    const query = new URLSearchParams({ format: 'xlsx' });
    if (filterFrom) query.set('from', toJakartaIso(filterFrom));
    if (filterTo) query.set('to', toJakartaIso(filterTo));
    return `/api/readings?${query}`;
  }

  function stepTimer(direction) {
    const input = timerField.current;
    if (direction > 0) input.stepUp();
    else input.stepDown();
    setTimerInput(input.value);
  }

  async function post(body) {
    const response = await fetch('/api/roaster', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error);
    return result;
  }

  async function sendCommand(event, setting) {
    event.preventDefault();
    if (sending) return;
    const state = event.nativeEvent.submitter?.value;
    const fields = new FormData(event.currentTarget);
    if (setting ? !fields.has(setting) : !['nyala', 'stop'].includes(state)) return;
    let body = { state };
    if (setting) {
      body = { [setting]: Number(fields.get(setting)) };
    } else if (state === 'nyala' && startDisabled) {
      return;
    }
    setSending(true);
    setCommandStatus('Mengirim perintah…');
    try {
      const result = await post(body);
      if (setting === 'timerMinutes') {
        setCommandStatus(`Timer ${result.timerMinutes} menit tersimpan di Firebase. Cek setelan ESP32 untuk konfirmasi.`);
      } else if (setting === 'motorSpeed') {
        setCommandStatus(`Target ${format(result.motorSpeed, adcNumber)}% tersimpan di Firebase. Cek target di ESP32 untuk konfirmasi.`);
      } else if (state === 'stop') {
        setCommandStatus('Perintah Stop tersimpan di Firebase. Mode bisa diganti setelah homing selesai.');
      } else {
        setCommandStatus(`Perintah Nyala terkirim dengan target ${format(result.targetTemperature)} °C. Menunggu konfirmasi ESP32…`);
      }
    } catch (error) {
      setCommandStatus(error.message || 'Gagal mengirim perintah.');
    } finally {
      if (!setting) {
        controlRevision.current++;
        setStartBlocker('Nyala menunggu status terbaru dari ESP32.');
        setModeBlocker('Ganti mode menunggu status terbaru dari ESP32.');
      }
      setSending(false);
    }
  }

  async function sendMode(event) {
    event.preventDefault();
    if (modeDisabled) return;
    const body = { roastMode: selectedMode };
    if (selectedModeInfo?.chooseTemp) {
      const temperature = Number(modeTempValue);
      if (!Number.isFinite(temperature) || temperature <= 0 || temperature > MAX_TARGET) {
        setCommandStatus(`Isi suhu ${selectedModeInfo.name} antara 1 dan ${MAX_TARGET} °C.`);
        return;
      }
      body.modeTemperature = temperature;
    }
    setSending(true);
    setCommandStatus('Mengirim mode…');
    try {
      await post(body);
      setModeInput(null);
      setModeTempInput(null);
      setCommandStatus(`Mode ${selectedModeInfo?.name} tersimpan di Firebase. Cek mode di ESP32 untuk konfirmasi, lalu tekan Nyala.`);
    } catch (error) {
      setCommandStatus(error.message || 'Gagal mengirim mode.');
    } finally {
      controlRevision.current++;
      setSending(false);
    }
  }

  return (
    <main className="dashboard">
      <div className="workspace">
        <section className="panel" aria-labelledby="ringkasan">
          <div className="section-head">
            <h1 id="ringkasan">Pembacaan terakhir</h1>
            <div className="reading-status">
              <span className="connection" role="status"><i aria-hidden="true" className={online ? 'connected' : undefined} />{connection}</span>
              {latest && <time dateTime={latest.timestamp}>{time(latest.timestamp)} WIB</time>}
            </div>
          </div>
          <dl className="metrics">{[...metrics, ...hardware].map(metric => <div key={metric.key} className="metric">
            <dt>{metric.name}</dt><dd>{format(latest?.[metric.key], metric.formatter)} <small>{metric.unit}</small></dd>
          </div>)}</dl>
        </section>

        <div className="log-toolbar" role="group" aria-label="Skala grafik">
          <span>Skala grafik</span>
          <button type="button" onClick={() => setPxPerPoint(value => Math.max(MIN_PX_PER_POINT, value - 2))} disabled={pxPerPoint <= MIN_PX_PER_POINT} aria-label="Perkecil grafik">−</button>
          <input type="range" min={MIN_PX_PER_POINT} max={MAX_PX_PER_POINT} step="2" value={pxPerPoint}
            onChange={event => setPxPerPoint(Number(event.target.value))} aria-label="Skala grafik" />
          <button type="button" onClick={() => setPxPerPoint(value => Math.min(MAX_PX_PER_POINT, value + 2))} disabled={pxPerPoint >= MAX_PX_PER_POINT} aria-label="Perbesar grafik">+</button>
          <span>{pxPerPoint}px/titik</span>
        </div>

        <div className="workbench" id="grafik">
          <Chart title="Profil suhu" series={metrics.slice(0, 2)} rows={rows} unit="°C" step={40} pxPerPoint={pxPerPoint} primary />

          <section className="panel control" aria-labelledby="control-title">
            <div className="section-head"><h2 id="control-title">Kontrol ESP32</h2><span>{online ? 'Terhubung' : 'Offline'}</span></div>
            <div className="control-body">
              <dl className="control-state">
                <div><dt>Status perangkat</dt><dd>{system?.state ?? '—'}</dd></div>
                <div><dt>Permintaan diterima</dt><dd>{system?.requestedState ?? '—'}</dd></div>
                <div><dt>Status kontrol</dt><dd>{system?.mode ?? '—'}</dd></div>
                <div><dt>Mode roasting</dt><dd>{roastModeName(roast?.mode)}</dd></div>
                <div><dt>Target mode</dt><dd>{format(roast?.modeTarget)} °C</dd></div>
                <div><dt>Target suhu aktif</dt><dd>{format(system?.target)} °C</dd></div>
              </dl>
              <form className="control-form" onSubmit={event => sendCommand(event)} aria-describedby={startBlocker ? 'start-hint' : undefined}>
                <button type="submit" value="nyala" className="primary-action" disabled={startDisabled}>Nyala</button>
                <button type="submit" value="stop" disabled={sending}>Stop</button>
              </form>
              {startBlocker && <p className="control-hint" id="start-hint">{startBlocker}</p>}

              <div className="control-group">
                <h3>Mode roasting</h3>
                <form className="control-form" onSubmit={sendMode} aria-describedby="mode-hint">
                  <label>Mode
                    <select name="roastMode" value={selectedMode} disabled={modeDisabled}
                      onChange={event => { setModeInput(event.target.value); setModeTempInput(null); }}>
                      {roastModes.map(mode => (
                        <option key={mode.key} value={mode.key}>
                          {mode.name}{Number.isFinite(presetTemp(mode.key)) ? ` (${format(presetTemp(mode.key))} °C)` : ''}
                        </option>
                      ))}
                    </select>
                  </label>
                  {selectedModeInfo?.chooseTemp && (
                    <label>Suhu (°C)
                      <input name="modeTemperature" type="number" min="1" max={MAX_TARGET} step="any" required
                        value={modeTempValue} onChange={event => setModeTempInput(event.target.value)} disabled={modeDisabled} />
                    </label>
                  )}
                  <button type="submit" disabled={modeDisabled}>Terapkan mode</button>
                </form>
                <p className="control-hint" id="mode-hint">
                  {modeBlocker ?? 'Warmup, Light, Medium, dan Dark memakai suhu preset. Autotune dan Custom memakai suhu yang kamu isi. Mode hanya bisa diganti saat Stop dan homing selesai.'}
                </p>
              </div>

              <div className="control-group">
                <h3>{timerEnabled ? 'Timer' : 'Status tuning'}</h3>
                {timerEnabled ? <>
                  <dl className="control-state">
                    <div><dt>Setelan di ESP32</dt><dd>{timer ? `${timer.setMinutes} mnt` : '—'}</dd></div>
                    <div><dt>Sisa waktu</dt><dd>{online && timer?.active && Number.isInteger(timer.remainingSeconds) ? formatCountdown(timer.remainingSeconds) : '—'}</dd></div>
                  </dl>
                  <form className="control-form" onSubmit={event => sendCommand(event, 'timerMinutes')} aria-describedby="timer-hint">
                    <div className="timer-field">
                      <label htmlFor="timer-minutes">Durasi (menit)</label>
                      <div className="timer-input">
                        <input id="timer-minutes" ref={timerField} name="timerMinutes" type="number" min="0" max="180" step="5" required
                          value={timerValue} onChange={event => setTimerInput(event.target.value)} disabled={timerDisabled} />
                        <div className="timer-arrows">
                          <button type="button" aria-label="Tambah lima menit" disabled={timerDisabled || Number(timerValue) >= 180} onClick={() => stepTimer(1)} />
                          <button type="button" aria-label="Kurangi lima menit" disabled={timerDisabled || Number(timerValue) <= 0} onClick={() => stepTimer(-1)} />
                        </div>
                      </div>
                    </div>
                    <button type="submit" disabled={timerDisabled}>Terapkan timer</button>
                  </form>
                  <p className="control-hint" id="timer-hint">
                    {online && !timer ? 'Firmware ESP32 belum melaporkan data timer.' : '0–180 menit, naik-turun per 5 menit. 0 menonaktifkan timer. Mengubah durasi saat Nyala memulai ulang hitung mundur.'}
                  </p>
                </> : <>
                  <dl className="control-state">
                    <div><dt>Status</dt><dd>{tuneStatusName[roast?.tuneStatus] ?? roast?.tuneStatus ?? '—'}</dd></div>
                  </dl>
                  <p className="control-hint">Mode Autotune tidak memakai timer. Auto-tuning mulai setelah suhu stabil di target.</p>
                </>}
              </div>

              <div className="control-group">
                <h3>Motor DC</h3>
                <dl className="control-state">
                  <div><dt>Target di ESP32</dt><dd>{format(dcTarget)} %</dd></div>
                  <div><dt>Output PWM</dt><dd>{format(dcOutput)} %</dd></div>
                </dl>
                <form className="control-form" onSubmit={event => sendCommand(event, 'motorSpeed')} aria-describedby={online && !dcSupported ? 'speed-hint' : undefined}>
                  <label>Speed (0–100% PWM)
                    <input name="motorSpeed" type="number" min="0" max="100" step="any" required
                      value={speedInput ?? dcTarget ?? ''} onChange={event => setSpeedInput(event.target.value)} disabled={!online || !dcSupported} />
                  </label>
                  <button type="submit" disabled={sending || !online || !dcSupported}>Terapkan speed</button>
                </form>
                {online && !dcSupported && <p className="control-hint" id="speed-hint">Firmware ESP32 belum melaporkan data motor DC.</p>}
              </div>
              {commandStatus && <p className="control-result" role="status">{commandStatus}</p>}
            </div>
          </section>
        </div>

        <section className="charts" aria-label="Grafik sensor tambahan">
          <Chart title="Laju kenaikan suhu" series={metrics.slice(2)} rows={rows} unit="°C/mnt" step={5} pxPerPoint={pxPerPoint} />
          <Chart title="Posisi stepper dan PWM motor DC" series={[stepper, dcMotor]} rows={rows} unit="%" step={25} maximum={100} pxPerPoint={pxPerPoint} />
          <Chart title="Pembacaan raw ADS1115" series={[raw]} rows={rows} unit="count" step={2000} pxPerPoint={pxPerPoint} />
        </section>

        <section className="panel" id="logger" aria-labelledby="log-title">
          <div className="section-head"><h2 id="log-title">Log pembacaan</h2><span>{rows.length} pembacaan</span></div>
          <div className="log-toolbar">
            <label>Dari <input type="datetime-local" step="1" value={filterFrom} onChange={event => setFilterFrom(event.target.value)} /></label>
            <label>Sampai <input type="datetime-local" step="1" value={filterTo} onChange={event => setFilterTo(event.target.value)} /></label>
            {(filterFrom || filterTo) && <button type="button" onClick={() => { setFilterFrom(''); setFilterTo(''); }}>Reset filter</button>}
            <button type="button" disabled={!selected.size} onClick={() => deleteRows([...selected])}>Hapus terpilih ({selected.size})</button>
            <button type="button" disabled={!rows.length} onClick={() => { if (confirm(`Hapus semua ${rows.length} pembacaan yang tampil?`)) deleteRows(rows.map(row => row.id)); }}>Hapus semua ({rows.length})</button>
            <a aria-disabled={!rows.length} href={rows.length ? downloadUrl() : undefined}>Download Excel</a>
            {logStatus && <span className="control-result" role="status">{logStatus}</span>}
          </div>
          <div className="table-wrap" tabIndex={0} role="region" aria-label="Riwayat pembacaan sensor">
            <table>
              <thead><tr>
                <th scope="col" />
                <th scope="col">Waktu (WIB)</th><th scope="col">PID (°C)</th><th scope="col">Monitor (°C)</th><th scope="col">Laju (°C/mnt)</th>
                {logHardware.map(metric => <th key={metric.key} scope="col">{metric.name} ({metric.unit})</th>)}
                <th scope="col" />
              </tr></thead>
              <tbody>{rows.length ? rows.slice().reverse().map(row => <tr key={row.id}>
                <td><input type="checkbox" checked={selected.has(row.id)} onChange={() => toggleSelected(row.id)} aria-label="Pilih baris" /></td>
                <td><time dateTime={row.timestamp}>{date.format(new Date(row.timestamp))} <strong>{time(row.timestamp)}</strong></time></td>
                <td>{format(row.beanTemp)}</td><td>{format(row.drumTemp)}</td><td>{format(row.rate)}</td>
                {logHardware.map(metric => <td key={metric.key}>{format(row[metric.key], metric.formatter)}</td>)}
                <td><button type="button" onClick={() => deleteRows([row.id])}>Hapus</button></td>
              </tr>) : <tr><td colSpan={6 + logHardware.length}>Belum ada pembacaan ESP32.</td></tr>}</tbody>
            </table>
          </div>
        </section>
      </div>
    </main>
  );
}
