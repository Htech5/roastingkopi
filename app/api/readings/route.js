import { dbConfigured, deleteReadings, listReadings } from '../../lib/readings';
import { buildReadingsWorkbook } from '../../lib/export';

const headers = { 'Cache-Control': 'no-store' };

export async function GET(request) {
  if (!dbConfigured) return Response.json({ error: 'Konfigurasi database Neon belum tersedia.' }, { status: 503, headers });
  const { searchParams } = new URL(request.url);
  const from = searchParams.get('from') || undefined;
  const to = searchParams.get('to') || undefined;
  try {
    const readings = await listReadings({ from, to });
    if (searchParams.get('format') === 'xlsx') {
      const buffer = await buildReadingsWorkbook(readings);
      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      return new Response(buffer, {
        headers: {
          'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          'Content-Disposition': `attachment; filename="roasting-kopi-${stamp}.xlsx"`,
          'Cache-Control': 'no-store',
        },
      });
    }
    return Response.json({ readings }, { headers });
  } catch {
    return Response.json({ error: 'Gagal membaca data dari database.' }, { status: 502, headers });
  }
}

export async function DELETE(request) {
  if (!dbConfigured) return Response.json({ error: 'Konfigurasi database Neon belum tersedia.' }, { status: 503, headers });
  const body = await request.json().catch(() => null);
  const ids = Array.isArray(body?.ids) ? body.ids.map(Number).filter(Number.isFinite) : [];
  if (!ids.length) return Response.json({ error: 'Pilih minimal satu baris untuk dihapus.' }, { status: 400, headers });
  try {
    await deleteReadings(ids);
    return Response.json({ deleted: ids.length }, { headers });
  } catch {
    return Response.json({ error: 'Gagal menghapus data di database.' }, { status: 502, headers });
  }
}
