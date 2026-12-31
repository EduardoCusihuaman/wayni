import { Injectable, OnApplicationShutdown } from '@nestjs/common';
import Redis from 'ioredis';

// La escribe deploy/tazama/scripts/restrictions.sh cuando termina de cargar las
// cuentas, con el run_id de la instancia de Valkey que las recibió.
export const RESTRICTIONS_KEY = 'aml:restrictions-loaded';

/**
 * Event Flow solo mira Valkey: si está vacío, deja pasar a una cuenta bloqueada.
 *
 * Devuelve la generación de la carga vigente, o undefined si no se puede
 * asegurar que esté completa. Un reinicio cambia el run_id, así que la marca
 * deja de valer aunque Valkey la recupere de un snapshot viejo.
 */
@Injectable()
export class RestrictionsGuard implements OnApplicationShutdown {
  private readonly redis: Redis;

  constructor(url: string) {
    this.redis = new Redis(url, {
      connectTimeout: 1_000,
      commandTimeout: 500,
      maxRetriesPerRequest: 0,
      enableOfflineQueue: true,
      retryStrategy: (attempt) => Math.min(attempt * 100, 2_000),
    });
    // Los errores se informan en cada consulta.
    this.redis.on('error', () => undefined);
  }

  async currentGeneration(): Promise<string | undefined> {
    try {
      const [marker, info] = await Promise.all([
        this.redis.get(RESTRICTIONS_KEY),
        this.redis.info('server'),
      ]);
      const runId = /^run_id:(\S+)/m.exec(info)?.[1];

      return marker && runId && marker.startsWith(`${runId}:`)
        ? marker
        : undefined;
    } catch {
      return undefined;
    }
  }

  onApplicationShutdown(): void {
    this.redis.disconnect();
  }
}
