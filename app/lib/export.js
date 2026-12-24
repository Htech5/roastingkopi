import ExcelJS from 'exceljs';
import sharp from 'sharp';

const clock = new Intl.DateTimeFormat('id-ID', { timeZone: 'Asia/Jakarta', day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });
const formatTimestamp = iso => clock.format(new Date(iso)).replaceAll('.', ':');

const COLUMNS = [
  { header: 'Waktu (WIB)', key: 'timestamp', width: 24 },
  { header: 'PID (°C)', key: 'beanTemp', width: 12 },
  { header: 'Monitor (°C)', key: 'drumTemp', width: 12 },
  { header: 'Posisi stepper (%)', key: 'motorPosition', width: 16 },
  { header: 'PWM motor DC (%)', key: 'dcMotorSpeed', width: 16 },
  { header: 'Tegangan ADS1115 (V)', key: 'adsVoltage', width: 18 },
  { header: 'Raw ADS1115 (count)', key: 'adsRaw', width: 16 },
];

// Grafik profil suhu (PID + monitor) sebagai gambar statis, dirender manual
// lewat SVG supaya tidak perlu library chart tambahan di server.
function temperatureChartSvg(readings) {
  const width = 900;
  const height = 360;
  const padding = { left: 50, right: 20, top: 30, bottom: 30 };
  const plotWidth = width - padding.left - padding.right;
  const plotHeight = height - padding.top - padding.bottom;

  const values = readings.flatMap(row => [row.beanTemp, row.drumTemp]).filter(Number.isFinite);
  const step = 40;
  const low = Math.floor(Math.min(0, ...values) / step) * step;
  const high = Math.max(step, Math.ceil(Math.max(0, ...values) / step) * step);

  const first = Date.parse(readings[0]?.timestamp);
  const last = Date.parse(readings.at(-1)?.timestamp);
  const x = timestamp => padding.left + (last > first ? (Date.parse(timestamp) - first) / (last - first) * plotWidth : 0);
  const y = value => padding.top + (high - value) / (high - low) * plotHeight;

  const linePath = key => {
    const points = readings.map(row => Number.isFinite(row[key]) ? [x(row.timestamp), y(row[key])] : null);
    return points.map((point, index) => point ? (points[index - 1] ? 'L' : 'M') + point.join(',') : '').join(' ');
  };

  const ticks = [0, 0.25, 0.5, 0.75, 1];
  const gridAndLabels = ticks.map(fraction => {
    const ty = padding.top + fraction * plotHeight;
    const label = Math.round(high - (high - low) * fraction);
    return `<line x1="${padding.left}" x2="${width - padding.right}" y1="${ty}" y2="${ty}" stroke="#d6dcde" />` +
      `<text x="${padding.left - 8}" y="${ty + 4}" font-size="11" text-anchor="end" font-family="Consolas, monospace" fill="#4c5861">${label}</text>`;
  }).join('');

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">` +
    `<rect width="${width}" height="${height}" fill="#fdfdfb" />` +
    `<text x="${padding.left}" y="18" font-size="13" font-family="Segoe UI, sans-serif" fill="#25313a">Profil suhu (°C) — garis: Suhu PID, putus-putus: Suhu monitor</text>` +
    gridAndLabels +
    `<path d="${linePath('beanTemp')}" fill="none" stroke="#35434c" stroke-width="2" />` +
    `<path d="${linePath('drumTemp')}" fill="none" stroke="#456b81" stroke-width="2" stroke-dasharray="6 4" />` +
    `</svg>`;
}

export async function buildReadingsWorkbook(readings) {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'Roasting Kopi';
  workbook.created = new Date();

  const dataSheet = workbook.addWorksheet('Data');
  dataSheet.columns = COLUMNS;
  dataSheet.getRow(1).font = { bold: true };
  readings.forEach(row => dataSheet.addRow({ ...row, timestamp: formatTimestamp(row.timestamp) }));

  const chartSheet = workbook.addWorksheet('Grafik');
  const plottable = readings.filter(row => Number.isFinite(row.beanTemp) || Number.isFinite(row.drumTemp));
  if (plottable.length) {
    const png = await sharp(Buffer.from(temperatureChartSvg(plottable))).png().toBuffer();
    const imageId = workbook.addImage({ buffer: png, extension: 'png' });
    chartSheet.addImage(imageId, { tl: { col: 0, row: 0 }, ext: { width: 900, height: 360 } });
  } else {
    chartSheet.getCell('A1').value = 'Belum ada pembacaan suhu untuk digrafikkan.';
  }

  return workbook.xlsx.writeBuffer();
}
