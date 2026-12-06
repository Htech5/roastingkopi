import { appendFile, mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';

const directory = join(process.cwd(), '.roast-data');
const log = join(directory, 'readings.jsonl');
const headers = { 'Cache-Control': 'no-store' };

export async function GET() {
  let contents;
  try {
    contents = await readFile(log, 'utf8');
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    contents = '';
  }

  const lines = contents.trimEnd().split('\n');
  const readings = lines.filter(Boolean).slice(-240).map(line => JSON.parse(line));
  return Response.json({ readings }, { headers });
}

export async function POST(request) {
  const data = await request.json().catch(() => null);
  if (!Number.isFinite(data?.beanTemp) || !Number.isFinite(data?.drumTemp)) {
    return Response.json({
      error: 'Kirim beanTemp dan drumTemp sebagai angka dalam derajat Celsius.',
    }, { status: 400 });
  }

  const entry = {
    timestamp: new Date().toISOString(),
    beanTemp: data.beanTemp,
    drumTemp: data.drumTemp,
  };
  await mkdir(directory, { recursive: true });
  await appendFile(log, JSON.stringify(entry) + '\n');
  return Response.json(entry, { status: 201 });
}