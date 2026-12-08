/**
 * Hard guard for destructive integration tests. It rejects anything that is
 * not an explicitly addressed loopback test database before a connection is
 * opened, then re-checks the live server identity before resetting objects.
 */
const testDatabase = "dsh_admin_test";
const stage3Database = "dsh_stage3_test";
const forbiddenPorts = new Set(["55432"]);
const loopback = new Set(["127.0.0.1", "localhost", "[::1]"]);

export type SafeTestDatabase = {
  url: URL;
  host: string;
  port: string;
  database: string;
};

export function assertSafeTestDatabaseUrl(raw: string | undefined): SafeTestDatabase {
  if (!raw) throw new Error("需要 ADMIN_TEST_DATABASE_URL");
  const url = new URL(raw);
  if (url.protocol !== "postgresql:" && url.protocol !== "postgres:") throw new Error("测试数据库必须使用 PostgreSQL URL");
  if (!loopback.has(url.hostname)) throw new Error("测试数据库必须位于回环地址");
  if (!url.port) throw new Error("测试数据库 URL 必须显式写出端口");
  if (forbiddenPorts.has(url.port)) throw new Error("拒绝使用项目主库端口 55432");
  if (url.search || url.hash) throw new Error("测试数据库 URL 不能包含查询参数或片段");
  const database = decodeURIComponent(url.pathname.replace(/^\//, ""));
  if (database !== testDatabase) throw new Error(`测试数据库名必须是 ${testDatabase}`);
  if (process.env.ADMIN_TEST_ALLOW_RESET !== "1") throw new Error("需要 ADMIN_TEST_ALLOW_RESET=1");
  return { url, host: url.hostname, port: url.port, database };
}

/**
 * Stage 3 exercises the community tables as well, so it has its own dedicated
 * database and reset flag. It never shares the stage 1/2 test database and the
 * same loopback/explicit-port/name rules apply.
 */
export function assertSafeStage3TestDatabaseUrl(raw: string | undefined): SafeTestDatabase {
  if (!raw) throw new Error("需要 STAGE3_TEST_DATABASE_URL");
  const url = new URL(raw);
  if (url.protocol !== "postgresql:" && url.protocol !== "postgres:") throw new Error("测试数据库必须使用 PostgreSQL URL");
  if (!loopback.has(url.hostname)) throw new Error("测试数据库必须位于回环地址");
  if (!url.port) throw new Error("测试数据库 URL 必须显式写出端口");
  if (forbiddenPorts.has(url.port)) throw new Error("拒绝使用项目主库端口 55432");
  if (url.search || url.hash) throw new Error("测试数据库 URL 不能包含查询参数或片段");
  const database = decodeURIComponent(url.pathname.replace(/^\//, ""));
  if (database !== stage3Database) throw new Error(`测试数据库名必须是 ${stage3Database}`);
  if (process.env.STAGE3_TEST_ALLOW_RESET !== "1") throw new Error("需要 STAGE3_TEST_ALLOW_RESET=1");
  return { url, host: url.hostname, port: url.port, database };
}

/**
 * Docker publishes 55443 on the host but PostgreSQL sees 5432 and its own
 * container interface, so only the database name is verified after connect.
 */
export async function assertConnectedTestDatabase(client: {
  query: (text: string, values?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }>;
}, safe: SafeTestDatabase) {
  const result = await client.query("select current_database() as db");
  const row = result.rows[0] ?? {};
  if (row.db !== safe.database) throw new Error("当前连接的数据库不是专用测试库");
  return row;
}
