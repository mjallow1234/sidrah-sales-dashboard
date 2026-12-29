import { query } from '@/lib/db';

export async function GET() {
  const dbConfig = {
    MYSQL_HOST: process.env.MYSQL_HOST ?? null,
    MYSQL_PORT: process.env.MYSQL_PORT ?? null,
    MYSQL_USER: process.env.MYSQL_USER ?? null,
    MYSQL_DATABASE: process.env.MYSQL_DATABASE ?? null,
  };

  try {
    const [rows] = await query('SELECT DATABASE() AS db, @@version AS version');
    return Response.json({
      GAS_API_URL_EXISTS: !!process.env.GAS_API_URL,
      GAS_API_KEY_EXISTS: !!process.env.GAS_API_KEY,
      GAS_API_URL_LENGTH: process.env.GAS_API_URL?.length ?? 0,
      GAS_API_KEY_LENGTH: process.env.GAS_API_KEY?.length ?? 0,
      dbConfig,
      dbQueryResult: Array.isArray(rows) ? rows[0] : null,
      ok: true,
    });
  } catch (error) {
    return Response.json(
      {
        GAS_API_URL_EXISTS: !!process.env.GAS_API_URL,
        GAS_API_KEY_EXISTS: !!process.env.GAS_API_KEY,
        GAS_API_URL_LENGTH: process.env.GAS_API_URL?.length ?? 0,
        GAS_API_KEY_LENGTH: process.env.GAS_API_KEY?.length ?? 0,
        dbConfig,
        error: error instanceof Error ? error.message : String(error),
        ok: false,
      },
      { status: 500 }
    );
  }
}
