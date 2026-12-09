import { Pool, type PoolClient } from "pg";

export const localDatabaseUrl = "postgresql://lab:local-lab-only@127.0.0.1:55432/system_design_lab";

export type Queryable = Pick<Pool, "query">;
export type Database = Queryable & Partial<Pick<Pool, "connect">>;

export function openDatabase(
  connectionString = process.env.DATABASE_URL ?? localDatabaseUrl,
  options?: { max?: number; searchPath?: string },
) {
  if (options?.searchPath && !/^[a-z0-9_]+$/.test(options.searchPath)) {
    throw new Error(`Invalid searchPath identifier: ${options.searchPath}`);
  }
  return new Pool({
    connectionString,
    connectionTimeoutMillis: 5000,
    max: options?.max ?? 10,
    ...(options?.searchPath ? { options: `-c search_path=${options.searchPath}` } : {}),
  });
}

export type TransactionOptions = {
  isolationLevel?: "READ COMMITTED" | "REPEATABLE READ" | "SERIALIZABLE";
  maxRetries?: number;
};

const RETRYABLE_PG_CODES = new Set(["40001", "40P01"]);

function isPgErrorCode(error: unknown, codes: Set<string>): boolean {
  return typeof error === "object" && error !== null && "code" in error && typeof error.code === "string" && codes.has(error.code);
}

function isPool(database: Database): database is Pool {
  return database instanceof Pool || (typeof database.connect === "function" && "totalCount" in database);
}

export async function withTransaction<T>(
  database: Database,
  work: (client: Queryable) => Promise<T>,
  options: TransactionOptions = {},
): Promise<T> {
  const maxRetries = options.maxRetries ?? 3;
  const isolationClause = options.isolationLevel ? ` ISOLATION LEVEL ${options.isolationLevel}` : "";

  if (!isPool(database)) {
    // Already operating on a single transactional PoolClient (e.g., savepoint-isolated test).
    const savepoint = `sp_${Math.random().toString(36).slice(2, 10)}`;
    await database.query(`SAVEPOINT ${savepoint}`);
    try {
      const result = await work(database);
      await database.query(`RELEASE SAVEPOINT ${savepoint}`);
      return result;
    } catch (error) {
      await database.query(`ROLLBACK TO SAVEPOINT ${savepoint}`);
      await database.query(`RELEASE SAVEPOINT ${savepoint}`);
      throw error;
    }
  }

  for (let attempt = 1; ; attempt++) {
    const client: PoolClient = await database.connect();
    try {
      await client.query(`BEGIN${isolationClause}`);
      const result = await work(client);
      await client.query("COMMIT");
      return result;
    } catch (error) {
      try {
        await client.query("ROLLBACK");
      } catch {
        // Ignore rollback failure when connection itself is broken.
      }
      if (attempt <= maxRetries && isPgErrorCode(error, RETRYABLE_PG_CODES)) {
        const delayMs = Math.min(50 * attempt, 200) + Math.floor(Math.random() * 25);
        await new Promise((resolve) => setTimeout(resolve, delayMs));
        continue;
      }
      throw error;
    } finally {
      client.release();
    }
  }
}
