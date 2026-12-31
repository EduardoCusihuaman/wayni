import {
  BeforeApplicationShutdown,
  Injectable,
  OnApplicationBootstrap,
} from '@nestjs/common';
import { StructuredLoggerService } from '../logging/structured-logger.service';
import { MetricsService } from '../metrics/metrics.service';
import { RiskRepository } from './risk.repository';
import { TazamaClient } from './tazama.client';

const INTERVAL_MS = 500;
const BATCH = 10;
// Tiene que alcanzar para enviar los dos mensajes de cada asiento del lote.
const LEASE_MS = 30_000;
const MAX_RETRY_MS = 30_000;

/** Informa a Tazama los asientos hechos, hasta que los acepta. */
@Injectable()
export class HistoryReporter
  implements OnApplicationBootstrap, BeforeApplicationShutdown
{
  private timer?: NodeJS.Timeout;
  private running?: Promise<void>;
  private stopped = false;

  constructor(
    private readonly repository: RiskRepository,
    private readonly client: TazamaClient,
    private readonly metrics: MetricsService,
    private readonly logger: StructuredLoggerService,
  ) {}

  onApplicationBootstrap(): void {
    this.schedule();
  }

  async beforeApplicationShutdown(): Promise<void> {
    this.stopped = true;
    clearTimeout(this.timer);
    await this.running;
  }

  async reportPending(): Promise<void> {
    const transfers = await this.repository.claimUnreported(BATCH, LEASE_MS);

    await Promise.all(
      transfers.map(async (transfer) => {
        try {
          await this.client.reportTransfer(transfer);
          await this.repository.markReported(transfer.operationId);
          this.metrics.recordRiskHistoryReport('success');
        } catch (error) {
          this.metrics.recordRiskHistoryReport('failure');
          this.logger.error('risk_history_report_failed', {
            operation_id: transfer.operationId,
            attempts: transfer.attempts,
            detail: String(error),
          });
          await this.repository.retryReport(
            transfer.operationId,
            Math.min(500 * 2 ** transfer.attempts, MAX_RETRY_MS),
          );
        }
      }),
    );
  }

  private schedule(): void {
    if (this.stopped) {
      return;
    }

    this.timer = setTimeout(() => {
      this.running = this.reportPending()
        .catch((error: unknown) => {
          this.logger.error('risk_history_poll_failed', {
            detail: String(error),
          });
        })
        .finally(() => this.schedule());
    }, INTERVAL_MS);
  }
}
