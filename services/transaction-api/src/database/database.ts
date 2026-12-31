import {
  Injectable,
  OnApplicationShutdown,
  OnModuleInit,
} from '@nestjs/common';
import { Pool, PoolClient, QueryResult, QueryResultRow } from 'pg';
import { MIGRATIONS } from './migrations';

const MIGRATION_LOCK = 720_401;

@Injectable()
export class Database implements OnModuleInit, OnApplicationShutdown {
  private readonly pool: Pool;

  constructor(connectionString: string) {
    this.pool = new Pool({
      connectionString,
      max: 10,
      connectionTimeoutMillis: 1_000,
      statement_timeout: 5_000,
      keepAlive: true,
    });
    // Sin este handler, una conexión ociosa que se corta termina el proceso.
    this.pool.on('error', () => undefined);
  }

  async onModuleInit(): Promise<void> {
    await this.transaction(async (client) => {
      // Las réplicas arrancan juntas: solo una crea las tablas.
      await client.query('SELECT pg_advisory_xact_lock($1)', [MIGRATION_LOCK]);
      await client.query(MIGRATIONS);
    });
  }

  // Corre después de cerrar el servidor HTTP, cuando ya no hay pedidos en curso.
  async onApplicationShutdown(): Promise<void> {
    await this.pool.end();
  }

  query<Row extends QueryResultRow>(
    text: string,
    values: unknown[] = [],
  ): Promise<QueryResult<Row>> {
    return this.pool.query<Row>(text, values);
  }

  async transaction<T>(work: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();

    try {
      await client.query('BEGIN');
      const result = await work(client);
      await client.query('COMMIT');
      client.release();
      return result;
    } catch (error) {
      await client.query('ROLLBACK').then(
        () => client.release(),
        (rollbackError: Error) => client.release(rollbackError),
      );
      throw error;
    }
  }

  async isReady(): Promise<boolean> {
    try {
      await this.pool.query('SELECT 1');
      return true;
    } catch {
      return false;
    }
  }
}
