import { Pool } from "pg";

export const localDatabaseUrl = "postgresql://lab:local-lab-only@127.0.0.1:55432/system_design_lab";

export function openDatabase(connectionString = process.env.DATABASE_URL ?? localDatabaseUrl) {
  return new Pool({ connectionString, connectionTimeoutMillis: 5000 });
}
