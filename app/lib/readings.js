import { neon } from '@neondatabase/serverless';

const sql = process.env.DATABASE_URL ? neon(process.env.DATABASE_URL) : null;
let ready;

function ensureSchema() {
  return ready ??= sql`
    CREATE TABLE IF NOT EXISTS readings (
      id bigserial PRIMARY KEY,
      ts timestamptz UNIQUE NOT NULL,
      bean_temp double precision,
      drum_temp double precision,
      motor_position double precision,
      dc_motor_speed double precision,
      ads_voltage double precision,
      ads_raw double precision
    )
  `;
}

const toRow = row => ({
  id: row.id,
  timestamp: row.ts.toISOString(),
  beanTemp: row.bean_temp,
  drumTemp: row.drum_temp,
  motorPosition: row.motor_position,
  dcMotorSpeed: row.dc_motor_speed,
  adsVoltage: row.ads_voltage,
  adsRaw: row.ads_raw,
});

export const dbConfigured = Boolean(sql);

export async function insertReading(reading) {
  await ensureSchema();
  await sql`
    INSERT INTO readings (ts, bean_temp, drum_temp, motor_position, dc_motor_speed, ads_voltage, ads_raw)
    VALUES (${reading.timestamp}, ${reading.beanTemp}, ${reading.drumTemp}, ${reading.motorPosition}, ${reading.dcMotorSpeed}, ${reading.adsVoltage}, ${reading.adsRaw})
    ON CONFLICT (ts) DO NOTHING
  `;
}

// `from`/`to` ialah timestamp ISO (dengan offset waktu) dari filter di dashboard, opsional.
export async function listReadings({ from, to, limit = 1000 } = {}) {
  await ensureSchema();
  const rows = await sql`
    SELECT * FROM readings
    WHERE (${from ?? null}::timestamptz IS NULL OR ts >= ${from ?? null}::timestamptz)
      AND (${to ?? null}::timestamptz IS NULL OR ts <= ${to ?? null}::timestamptz)
    ORDER BY ts DESC
    LIMIT ${limit}
  `;
  return rows.map(toRow).reverse();
}

export async function deleteReadings(ids) {
  await ensureSchema();
  await sql`DELETE FROM readings WHERE id = ANY(${ids})`;
}
