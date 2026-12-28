import { AsyncLocalStorage } from "node:async_hooks";
import { Pool,type PoolClient } from "pg";
import "server-only";

export type LedgerRow = Record<string, string | number | null>;
let pool: Pool | undefined;

export function adsLedgerConfigured() {
  return Boolean(process.env.POSHAKH_ADS_DATABASE_URL?.trim());
}

function ledgerPool() {
  if (pool) return pool;
  const connectionString = process.env.POSHAKH_ADS_DATABASE_URL?.trim();
  if (!connectionString) throw new Error("The separate Ads approval database is not configured.");
  validateAdsDatabaseUrl(connectionString, process.env.POSHAKH_ADS_PROJECT_REF?.trim());
  pool = new Pool({ connectionString, ssl: {
    rejectUnauthorized: true,
    ...(process.env.POSHAKH_ADS_DATABASE_CA ? { ca: process.env.POSHAKH_ADS_DATABASE_CA.replace(/\\n/g, "\n") } : {}),
  }, max: 3,
    connectionTimeoutMillis: 10000, idleTimeoutMillis: 10000, allowExitOnIdle: true });
  return pool;
}

export function validateAdsDatabaseUrl(connectionString: string, project: string | undefined) {
  const url = new URL(connectionString);
  if (project !== "bmuhozscfoeqtmiojvdb"
    || !["postgres:", "postgresql:"].includes(url.protocol)
    || !(url.hostname === `db.${project}.supabase.co`
      || (url.hostname.endsWith(".pooler.supabase.com") && decodeURIComponent(url.username).endsWith(`.${project}`)))
    || url.search || url.hash || (url.port && url.port !== "5432")) {
    throw new Error("Ads storage must use the separate Ads project and a session-mode database connection.");
  }
}

export class AdsLedger {
  private closed = false;
  private queue: Promise<unknown> = Promise.resolve();
  private readonly transactionContext = new AsyncLocalStorage<boolean>();
  constructor(private readonly client: PoolClient) {}

  private execute<T>(operation: () => Promise<T>): Promise<T> {
    if (this.transactionContext.getStore()) return operation();
    const pending = this.queue.then(operation);
    this.queue = pending.then(() => undefined, () => undefined);
    return pending;
  }

  async transaction<T>(operation: () => Promise<T>): Promise<T> {
    if (this.transactionContext.getStore()) throw new Error("Nested Ads ledger transactions are not supported.");
    return this.execute(() => this.transactionContext.run(true, async () => {
      await this.exec("BEGIN");
      try {
        const result = await operation();
        await this.exec("COMMIT");
        return result;
      } catch (error) {
        await this.exec("ROLLBACK");
        throw error;
      }
    }));
  }

  async assertSchema() {
    const result = await this.execute(() => this.client.query("SELECT version FROM ads_control.migration_state WHERE id=1"));
    if (result.rows[0]?.version !== 1) throw new Error("Apply and verify the Ads approval-ledger migration first.");
  }

  async exec(sql: string) {
    if (this.closed) throw new Error("The Ads ledger connection is closed.");
    await this.execute(() => this.client.query(sql));
  }

  prepare(sql: string) {
    const execute = async (parameters: (string | number | null)[]) => {
      if (this.closed) throw new Error("The Ads ledger connection is closed.");
      const result = await this.execute(() => this.client.query<LedgerRow>(sql, parameters));
      for (const field of result.fields.filter(field => field.dataTypeID === 20)) {
        for (const row of result.rows) {
          if (row[field.name] === null) continue;
          const value = Number(row[field.name]);
          if (!Number.isSafeInteger(value)) throw new Error("Invalid integer in the Ads approval ledger.");
          row[field.name] = value;
        }
      }
      return result;
    };
    return {
      get: async (...parameters: (string | number | null)[]) => (await execute(parameters)).rows[0],
      all: async (...parameters: (string | number | null)[]) => (await execute(parameters)).rows,
      run: async (...parameters: (string | number | null)[]) => ({ changes: (await execute(parameters)).rowCount || 0 }),
    };
  }

  async close() {
    if (this.closed) return;
    this.closed = true;
    try {
      await this.client.query("ROLLBACK");
      await this.client.query("SELECT pg_advisory_unlock(731641930831)");
      this.client.release();
    } catch (error) {
      this.client.release(true);
      throw new Error("Ads ledger cleanup failed. A request may already have reached Meta; inspect the saved ledger and Ads Manager before retrying.", { cause: error });
    }
  }
}

export async function openAdsLedger() {
  const client = await ledgerPool().connect();
  try {
    await client.query("SET search_path=ads_control,pg_catalog; SET statement_timeout='15s'; SET lock_timeout='10s'; SET idle_session_timeout='75s'");
    // The shared approval ledger serialized writers. Preserve that invariant across all
    // hosted instances; pending requests are committed before contacting Meta.
    await client.query("SELECT pg_advisory_lock(731641930831)");
    const ledger = new AdsLedger(client);
    await ledger.assertSchema();
    return ledger;
  } catch (error) {
    client.release(true);
    throw error;
  }
}
