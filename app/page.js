'use client';

import { useEffect, useRef, useState } from 'react';

const number = new Intl.NumberFormat('id-ID', { maximumFractionDigits: 1, minimumFractionDigits: 1 });
const voltageNumber = new Intl.NumberFormat('id-ID', { maximumFractionDigits: 4, minimumFractionDigits: 4 });
const adcNumber = new Intl.NumberFormat('id-ID', { maximumFractionDigits: 2 });
const clock = new Intl.DateTimeFormat('id-ID', { timeZone: 'Asia/Jakarta', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });
const date = new Intl.DateTimeFormat('id-ID', { timeZone: 'Asia/Jakarta', day: '2-digit', month: 'short', year: 'numeric' });
const time = timestamp => clock.format(new Date(timestamp)).replaceAll('.', ':');
const format = (value, formatter = number) => Number.isFinite(value) ? formatter.format(value) : '—';

const PIN_STORAGE_KEY = 'roasterControlPin';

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

function Chart({ title, series, rows, unit, step, maximum = 0, primary = false }) {
  const values = rows.flatMap(row => series.map(({ key }) => row[key])).filter(Number.isFinite);
  const low = Math.floor(Math.min(0, ...values) / step) * step;
  const high = Math.max(maximum, low + step, Math.ceil(Math.max(0, ...values) / step) * step);
  const first = Date.parse(rows[0]?.timestamp);
  const last = Date.parse(rows.at(-1)?.timestamp);
  const ticks = [0, 0.25, 0.5, 0.75, 1];
  const x = timestamp => last > first ? (Date.parse(timestamp) - first) / (last - first) * 400 : 0;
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
          <svg className="plot" viewBox="0 0 400 160" preserveAspectRatio="none" role="img" aria-label={`${title} (${unit})`}>
            {ticks.slice(1, -1).map(fraction => <g key={fraction} className="plot-grid">
              <line x1="0" x2="400" y1={fraction * 160} y2={fraction * 160} />
              <line x1={fraction * 400} x2={fraction * 400} y1="0" y2="160" />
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
          <div className="axis-x" aria-hidden="true">
            {(last > first ? [0, 0.5, 1] : [0]).map(fraction => <span key={fraction}>{time(first + (last - first) * fraction)}</span>)}
          </div>
        </div>
      ) : <p className="empty">Menunggu pembacaan sensor.</p>}
    </article>
  );
}

export default function Dashboard() {
  const [readings, setReadings] = useState([]);
  const [connection, setConnection] = useState('Memeriksa server');
  const [system, setSystem] = useState(null);
  const [timer, setTimer] = useState(null);
  const [online, setOnline] = useState(false);
  const [startBlocker, setStartBlocker] = useState('Nyala menunggu telemetri terbaru dari ESP32.');
  const [speedInput, setSpeedInput] = useState(null);
  const [timerInput, setTimerInput] = useState(null);
  const [commandStatus, setCommandStatus] = useState('');
  const [sending, setSending] = useState(false);
  const [pin, setPin] = useState('');
  const controlRevision = useRef(0);
  const timerField = useRef(null);

  // PIN disimpan selama tab browser masih terbuka.
  useEffect(() => {
    try {
      const saved = sessionStorage.getItem(PIN_STORAGE_KEY);
      if (saved) setPin(saved);
    } catch {}
  }, []);

  function updatePin(value) {
    setPin(value);
    try {
      if (value) sessionStorage.setItem(PIN_STORAGE_KEY, value);
      else sessionStorage.removeItem(PIN_STORAGE_KEY);
    } catch {}
  }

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
        setOnline(online);
        setStartBlocker(data.startBlocker);
        if (reading) {
          setReadings(previous => previous.at(-1)?.timestamp >= reading.timestamp ? previous : [...previous.slice(-239), reading]);
        }
        setConnection(!reading ? 'Menunggu data ESP32' : online ? 'Telemetri ESP32 aktif' : 'Telemetri ESP32 lama');
      } catch (error) {
        if (!controller.signal.aborted && revision === controlRevision.current) {
          setOnline(false);
          setStartBlocker('Nyala terkunci karena telemetri Firebase tidak dapat dibaca.');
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

  const rows = readings.map((row, index) => ({ ...row, rate: rate(row, readings[index - 1]) }));
  const latest = rows.at(-1);
  const dcTarget = system?.dcMotorTargetSpeed;
  const dcOutput = latest?.dcMotorSpeed;
  const dcSupported = Number.isFinite(dcTarget);
  const timerDisabled = sending || !online || timer === null;
  const timerValue = timerInput ?? timer?.setMinutes ?? '';
  const startDisabled = sending || !online || !!startBlocker || system?.state === 'nyala' || system?.requestedState === 'nyala';

  function stepTimer(direction) {
    const input = timerField.current;
    if (direction > 0) input.stepUp();
    else input.stepDown();
    setTimerInput(input.value);
  }

  async function sendCommand(event, setting) {
    event.preventDefault();
    if (sending) return;
    const state = event.nativeEvent.submitter?.value;
    const fields = new FormData(event.currentTarget);
    if (setting ? !fields.has(setting) : !['nyala', 'stop'].includes(state)) return;
    if (!pin) {
      setCommandStatus('Isi PIN kontrol terlebih dahulu.');
      return;
    }
    let body = { state };
    if (setting) {
      body = { [setting]: Number(fields.get(setting)) };
    } else if (state === 'nyala') {
      if (startDisabled) return;
      const targetTemperature = Number(fields.get('target'));
      if (targetTemperature <= 0) {
        setCommandStatus('Untuk Nyala, isi target suhu di atas 0 °C.');
        return;
      }
      body = { state, targetTemperature };
    }
    setSending(true);
    setCommandStatus('Mengirim perintah…');
    try {
      const response = await fetch('/api/roaster', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Control-Pin': pin },
        body: JSON.stringify(body),
      });
      const result = await response.json();
      if (response.status === 401) updatePin('');
      if (!response.ok) throw new Error(result.error);
      if (setting === 'timerMinutes') {
        setCommandStatus(`Timer ${result.timerMinutes} menit tersimpan di Firebase. Cek setelan ESP32 untuk konfirmasi.`);
      } else if (setting === 'motorSpeed') {
        setCommandStatus(`Target ${format(result.motorSpeed, adcNumber)}% tersimpan di Firebase. Cek target di ESP32 untuk konfirmasi.`);
      } else if (state === 'stop') {
        setCommandStatus('Perintah Stop tersimpan di Firebase.');
      } else {
        setCommandStatus('Perintah Nyala terkirim. Menunggu konfirmasi ESP32…');
      }
    } catch (error) {
      setCommandStatus(error.message || 'Gagal mengirim perintah.');
    } finally {
      if (!setting) {
        controlRevision.current++;
        setStartBlocker('Nyala menunggu status terbaru dari ESP32.');
      }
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

        <div className="workbench" id="grafik">
          <Chart title="Profil suhu" series={metrics.slice(0, 2)} rows={rows} unit="°C" step={40} primary />

          <section className="panel control" aria-labelledby="control-title">
            <div className="section-head"><h2 id="control-title">Kontrol ESP32</h2><span>{online ? 'Terhubung' : 'Offline'}</span></div>
            <div className="control-body">
              <form className="control-form" onSubmit={event => event.preventDefault()} aria-describedby="pin-hint">
                <label>PIN kontrol
                  <input name="pin" type="password" autoComplete="current-password" value={pin}
                    onChange={event => updatePin(event.target.value)} />
                </label>
              </form>
              <p className="control-hint" id="pin-hint">PIN wajib diisi untuk mengirim perintah. Tersimpan selama tab ini terbuka.</p>

              <dl className="control-state">
                <div><dt>Status perangkat</dt><dd>{system?.state ?? '—'}</dd></div>
                <div><dt>Permintaan diterima</dt><dd>{system?.requestedState ?? '—'}</dd></div>
                <div><dt>Mode</dt><dd>{system?.mode ?? '—'}</dd></div>
                <div><dt>Target suhu aktif</dt><dd>{format(system?.target)} °C</dd></div>
              </dl>
              <form className="control-form" onSubmit={event => sendCommand(event)} aria-describedby={startBlocker ? 'start-hint' : undefined}>
                <label>Target suhu (°C)<input name="target" type="number" min="0" max="100" step="any" required /></label>
                <button type="submit" value="nyala" className="primary-action" disabled={startDisabled}>Nyala</button>
                <button type="submit" value="stop" formNoValidate disabled={sending}>Stop</button>
              </form>
              {startBlocker && <p className="control-hint" id="start-hint">{startBlocker}</p>}

              <div className="control-group">
                <h3>Timer</h3>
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
          <Chart title="Laju kenaikan suhu" series={metrics.slice(2)} rows={rows} unit="°C/mnt" step={5} />
          <Chart title="Posisi stepper dan PWM motor DC" series={[stepper, dcMotor]} rows={rows} unit="%" step={25} maximum={100} />
          <Chart title="Pembacaan raw ADS1115" series={[raw]} rows={rows} unit="count" step={2000} />
        </section>

        <section className="panel" id="logger" aria-labelledby="log-title">
          <div className="section-head"><h2 id="log-title">Log pembacaan</h2><span>{rows.length} pembacaan</span></div>
          <div className="table-wrap" tabIndex={0} role="region" aria-label="Riwayat pembacaan sensor">
            <table>
              <thead><tr><th scope="col">Waktu (WIB)</th><th scope="col">PID (°C)</th><th scope="col">Monitor (°C)</th><th scope="col">Laju (°C/mnt)</th>{logHardware.map(metric => <th key={metric.key} scope="col">{metric.name} ({metric.unit})</th>)}</tr></thead>
              <tbody>{rows.length ? rows.slice().reverse().map(row => <tr key={row.timestamp}>
                <td><time dateTime={row.timestamp}>{date.format(new Date(row.timestamp))} <strong>{time(row.timestamp)}</strong></time></td>
                <td>{format(row.beanTemp)}</td><td>{format(row.drumTemp)}</td><td>{format(row.rate)}</td>
                {logHardware.map(metric => <td key={metric.key}>{format(row[metric.key], metric.formatter)}</td>)}
              </tr>) : <tr><td colSpan={4 + logHardware.length}>Belum ada pembacaan ESP32.</td></tr>}</tbody>
            </table>
          </div>
        </section>
      </div>
    </main>
  );
}