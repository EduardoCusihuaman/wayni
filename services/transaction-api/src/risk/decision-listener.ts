import {
  Injectable,
  OnApplicationShutdown,
  OnModuleInit,
} from '@nestjs/common';
import { Client } from 'pg';
import { StructuredLoggerService } from '../logging/structured-logger.service';
import { MetricsService } from '../metrics/metrics.service';
import {
  DECISION_CHANNEL,
  EvaluationStatus,
  RiskRepository,
} from './risk.repository';

const REREAD_INTERVAL_MS = 500;
const RECONNECT_MIN_MS = 50;
const RECONNECT_MAX_MS = 2_000;

type Resolve = (status: EvaluationStatus | undefined) => void;

/**
 * Espera decisiones que puede haber recibido cualquier réplica.
 *
 * NOTIFY no se guarda: lo que se avisa mientras la conexión está cortada se
 * pierde. Por eso, al conectarse, primero escucha y después relee lo que tiene
 * en espera, y además relee cada 500 ms.
 */
@Injectable()
export class DecisionListener implements OnModuleInit, OnApplicationShutdown {
  private readonly waiting = new Map<string, Set<Resolve>>();
  private client?: Client;
  private rereadTimer?: NodeJS.Timeout;
  private reconnectTimer?: NodeJS.Timeout;
  private reconnectDelayMs = RECONNECT_MIN_MS;
  private stopped = false;

  constructor(
    private readonly connectionString: string,
    private readonly repository: RiskRepository,
    private readonly metrics: MetricsService,
    private readonly logger: StructuredLoggerService,
  ) {}

  async onModuleInit(): Promise<void> {
    this.rereadTimer = setInterval(
      () => void this.reread(),
      REREAD_INTERVAL_MS,
    );
    await this.connect();
  }

  async onApplicationShutdown(): Promise<void> {
    this.stopped = true;
    clearInterval(this.rereadTimer);
    clearTimeout(this.reconnectTimer);
    await this.client?.end().catch(() => undefined);
  }

  /** Devuelve el estado final, o undefined si se cumple el plazo. */
  wait(
    evaluationId: string,
    timeoutMs: number,
  ): Promise<EvaluationStatus | undefined> {
    return new Promise((resolve) => {
      const waiters = this.waiting.get(evaluationId) ?? new Set<Resolve>();
      this.waiting.set(evaluationId, waiters);

      const finish: Resolve = (status) => {
        clearTimeout(timer);
        waiters.delete(finish);
        if (waiters.size === 0) {
          this.waiting.delete(evaluationId);
        }
        resolve(status);
      };
      const timer = setTimeout(() => {
        // Una última lectura: la decisión pudo llegar justo antes del plazo.
        void this.reread([evaluationId]).finally(() => finish(undefined));
      }, timeoutMs);
      waiters.add(finish);
    });
  }

  async reread(evaluationIds = [...this.waiting.keys()]): Promise<void> {
    if (evaluationIds.length === 0) {
      return;
    }

    try {
      const decided = await this.repository.findDecided(evaluationIds);
      for (const { evaluationId, status } of decided) {
        for (const resolve of [...(this.waiting.get(evaluationId) ?? [])]) {
          resolve(status);
        }
      }
    } catch (error) {
      // La próxima relectura lo vuelve a intentar.
      this.logger.error('risk_decision_read_failed', { detail: String(error) });
    }
  }

  private async connect(): Promise<void> {
    const client = new Client({
      connectionString: this.connectionString,
      connectionTimeoutMillis: 1_000,
      keepAlive: true,
    });
    this.client = client;
    let lost = false;
    const onLost = (reason: string) => {
      if (lost || this.stopped) {
        return;
      }
      lost = true;
      this.metrics.setRiskListenerConnected(false);
      this.logger.error('risk_listener_disconnected', { detail: reason });
      client.end().catch(() => undefined);
      this.reconnectTimer = setTimeout(
        () => void this.connect(),
        this.reconnectDelayMs,
      );
      this.reconnectDelayMs = Math.min(
        this.reconnectDelayMs * 2,
        RECONNECT_MAX_MS,
      );
    };

    client.on('error', (error) => onLost(error.message));
    client.on('end', () => onLost('connection closed'));
    client.on('notification', ({ payload }) => {
      if (payload && this.waiting.has(payload)) {
        void this.reread([payload]);
      }
    });

    try {
      await client.connect();
      await client.query(`LISTEN ${DECISION_CHANNEL}`);
    } catch (error) {
      onLost(String(error));
      return;
    }

    this.reconnectDelayMs = RECONNECT_MIN_MS;
    this.metrics.setRiskListenerConnected(true);
    await this.reread();
  }
}
