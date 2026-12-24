import ExcelJS from 'exceljs';
import JSZip from 'jszip';

const clock = new Intl.DateTimeFormat('id-ID', { timeZone: 'Asia/Jakarta', day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });
const formatTimestamp = iso => clock.format(new Date(iso)).replaceAll('.', ':');

// Sama seperti rate() di dashboard: laju kenaikan suhu per menit, dari pembacaan sebelumnya.
function rate(current, previous) {
  if (!Number.isFinite(current.beanTemp) || !Number.isFinite(previous?.beanTemp)) return null;
  const minutes = (Date.parse(current.timestamp) - Date.parse(previous.timestamp)) / 60000;
  return minutes > 0 ? (current.beanTemp - previous.beanTemp) / minutes : null;
}

const COLUMNS = [
  { header: 'Waktu (WIB)', key: 'timestamp', width: 24 },
  { header: 'PID (°C)', key: 'beanTemp', width: 12 },
  { header: 'Monitor (°C)', key: 'drumTemp', width: 12 },
  { header: 'Posisi stepper (%)', key: 'motorPosition', width: 16 },
  { header: 'PWM motor DC (%)', key: 'dcMotorSpeed', width: 16 },
  { header: 'Tegangan ADS1115 (V)', key: 'adsVoltage', width: 18 },
  { header: 'Raw ADS1115 (count)', key: 'adsRaw', width: 16 },
  { header: 'Laju (°C/mnt)', key: 'rate', width: 14 },
];

// Sama persis dengan grup grafik di dashboard: Profil suhu, Laju kenaikan,
// Posisi stepper + PWM motor DC, Pembacaan raw ADS1115.
const CHARTS = [
  { title: 'Profil suhu', series: [['B', 'PID (°C)'], ['C', 'Monitor (°C)']] },
  { title: 'Laju kenaikan suhu', series: [['H', 'Laju (°C/mnt)']] },
  { title: 'Posisi stepper dan PWM motor DC', series: [['D', 'Posisi stepper (%)'], ['E', 'PWM motor DC (%)']] },
  { title: 'Pembacaan raw ADS1115', series: [['G', 'Raw ADS1115 (count)']] },
];

const ANCHOR_ROWS = 20;
const ANCHOR_GAP = 2;

const escapeXml = value => String(value).replace(/[<>&'"]/g, char => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&apos;', '"': '&quot;' }[char]));

// XML dari satu chart garis Excel asli (bukan gambar): tiap seri mengambil
// nilainya langsung dari sel-sel sheet "Data", sama seperti kalau orang
// bikin chart manual lewat menu Insert > Chart di Excel.
function chartXml({ title, series }, rowCount) {
  const last = rowCount + 1;
  const ser = (col, name, idx) => `
    <c:ser>
      <c:idx val="${idx}"/>
      <c:order val="${idx}"/>
      <c:tx><c:strRef><c:f>Data!$${col}$1</c:f><c:strCache><c:ptCount val="1"/><c:pt idx="0"><c:v>${escapeXml(name)}</c:v></c:pt></c:strCache></c:strRef></c:tx>
      <c:cat><c:strRef><c:f>Data!$A$2:$A$${last}</c:f></c:strRef></c:cat>
      <c:val><c:numRef><c:f>Data!$${col}$2:$${col}$${last}</c:f></c:numRef></c:val>
      <c:smooth val="0"/>
    </c:ser>`;

  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <c:chart>
    <c:title><c:tx><c:rich><a:bodyPr/><a:p><a:r><a:t>${escapeXml(title)}</a:t></a:r></a:p></c:rich></c:tx></c:title>
    <c:autoTitleDeleted val="0"/>
    <c:plotArea>
      <c:layout/>
      <c:lineChart>
        <c:grouping val="standard"/>
        <c:varyColors val="0"/>
        ${series.map(([col, name], idx) => ser(col, name, idx)).join('')}
        <c:marker val="0"/>
        <c:axId val="111111111"/>
        <c:axId val="222222222"/>
      </c:lineChart>
      <c:catAx>
        <c:axId val="111111111"/>
        <c:scaling><c:orientation val="minMax"/></c:scaling>
        <c:delete val="0"/>
        <c:axPos val="b"/>
        <c:crossAx val="222222222"/>
      </c:catAx>
      <c:valAx>
        <c:axId val="222222222"/>
        <c:scaling><c:orientation val="minMax"/></c:scaling>
        <c:delete val="0"/>
        <c:axPos val="l"/>
        <c:crossAx val="111111111"/>
      </c:valAx>
    </c:plotArea>
    <c:legend><c:legendPos val="b"/></c:legend>
    <c:plotVisOnly val="1"/>
  </c:chart>
</c:chartSpace>`;
}

function anchorXml(index, title) {
  const chartNum = index + 1;
  const rowStart = index * (ANCHOR_ROWS + ANCHOR_GAP);
  const rowEnd = rowStart + ANCHOR_ROWS;
  return `
  <xdr:twoCellAnchor>
    <xdr:from><xdr:col>0</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>${rowStart}</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:from>
    <xdr:to><xdr:col>12</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>${rowEnd}</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:to>
    <xdr:graphicFrame macro="">
      <xdr:nvGraphicFramePr>
        <xdr:cNvPr id="${chartNum + 1}" name="${escapeXml(title)}"/>
        <xdr:cNvGraphicFramePr/>
      </xdr:nvGraphicFramePr>
      <xdr:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/></xdr:xfrm>
      <a:graphic>
        <a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart">
          <c:chart xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" r:id="rId${chartNum}"/>
        </a:graphicData>
      </a:graphic>
    </xdr:graphicFrame>
    <xdr:clientData/>
  </xdr:twoCellAnchor>`;
}

const drawingXml = () => `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<xdr:wsDr xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">${CHARTS.map((chart, index) => anchorXml(index, chart.title)).join('')}
</xdr:wsDr>`;

const drawingRels = () => `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
${CHARTS.map((_, index) => `  <Relationship Id="rId${index + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/chart" Target="../charts/chart${index + 1}.xml"/>`).join('\n')}
</Relationships>`;

const sheetRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/drawing" Target="../drawings/drawing1.xml"/>
</Relationships>`;

// ExcelJS tidak bisa menulis chart object Excel, jadi workbook dasarnya
// (sheet "Data" + "Grafik" kosong) dibikin ExcelJS dulu, lalu zip-nya
// dibuka lagi untuk disisipi chart{n}.xml + drawing1.xml secara manual
// (ini juga format asli yang dipakai Excel sendiri saat insert chart).
async function attachNativeCharts(buffer, rowCount) {
  const zip = await JSZip.loadAsync(buffer);

  CHARTS.forEach((chart, index) => zip.file(`xl/charts/chart${index + 1}.xml`, chartXml(chart, rowCount)));
  zip.file('xl/drawings/drawing1.xml', drawingXml());
  zip.file('xl/drawings/_rels/drawing1.xml.rels', drawingRels());
  zip.file('xl/worksheets/_rels/sheet2.xml.rels', sheetRels);

  const sheet2Path = 'xl/worksheets/sheet2.xml';
  const sheet2 = await zip.file(sheet2Path).async('string');
  zip.file(sheet2Path, sheet2.replace('</worksheet>', '<drawing r:id="rId1"/></worksheet>'));

  const chartOverrides = CHARTS.map((_, index) =>
    `<Override PartName="/xl/charts/chart${index + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.drawingml.chart+xml"/>`).join('');

  const contentTypesPath = '[Content_Types].xml';
  const contentTypes = await zip.file(contentTypesPath).async('string');
  zip.file(contentTypesPath, contentTypes.replace('</Types>',
    '<Override PartName="/xl/drawings/drawing1.xml" ContentType="application/vnd.openxmlformats-officedocument.drawing+xml"/>' +
    chartOverrides +
    '</Types>'));

  return zip.generateAsync({ type: 'nodebuffer' });
}

export async function buildReadingsWorkbook(readings) {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'Roasting Kopi';
  workbook.created = new Date();

  const dataSheet = workbook.addWorksheet('Data');
  dataSheet.columns = COLUMNS;
  dataSheet.getRow(1).font = { bold: true };
  readings.forEach((row, index) => dataSheet.addRow({
    ...row,
    timestamp: formatTimestamp(row.timestamp),
    rate: rate(row, readings[index - 1]),
  }));

  workbook.addWorksheet('Grafik');

  const buffer = await workbook.xlsx.writeBuffer();
  return readings.length ? attachNativeCharts(buffer, readings.length) : buffer;
}
