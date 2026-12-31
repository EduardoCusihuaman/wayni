import { Injectable } from '@nestjs/common';
import { StructuredLoggerService } from '../logging/structured-logger.service';
import { MetricsService } from '../metrics/metrics.service';
import { DecisionListener } from './decision-listener';
import { RestrictionsGuard } from './restrictions.guard';
import type { RiskConfig } from './risk.config';
import type { RiskOutcome, RiskPort, RiskTransfer } from './risk.port';
import { EvaluationStatus, RiskRepository } from './risk.repository';
import { TazamaClient } from './tazama.client';

type EvaluatedTransfer = Required<RiskTransfer>;

@Injectable()
export class TazamaRisk implements RiskPort {
  readonly accountsRequired: boolean;

  constructor(
    private readonly config: RiskConfig,
    private readonly repository: RiskRepository,
    private readonly listener: DecisionListener,
    private readonly client: TazamaClient,
    private readonly restrictions: RestrictionsGuard,
    private readonly metrics: MetricsService,
    private readonly logger: StructuredLoggerService,
  ) {
    this.accountsRequired = config.mode === 'prevent';
  }

  async authorize(transfer: RiskTransfer): Promise<RiskOutcome> {
    if (this.config.mode === 'prevent') {
      return hasAccounts(transfer) ? this.evaluate(transfer) : 'unavailable';
    }

    // observe: se registra la decisión, pero el pago no la espera.
    if (hasAccounts(transfer)) {
      void this.evaluate(transfer);
    }
    return 'not_required';
  }

  private async evaluate(transfer: EvaluatedTransfer): Promise<RiskOutcome> {
    const startedAt = performance.now();
    let result: { outcome: RiskOutcome; reason: string };

    try {
      result = await this.decide(transfer);
    } catch (error) {
      result = { outcome: 'unavailable', reason: 'error' };
      this.logger.error('risk_evaluation_error', {
        operation_id: transfer.operationId,
        detail: String(error),
      });
    }

    const seconds = (performance.now() - startedAt) / 1_000;
    this.metrics.recordRiskEvaluation(result.outcome, result.reason, seconds);
    this.logger.info('risk_evaluated', {
      operation_id: transfer.operationId,
      mode: this.config.mode,
      outcome: result.outcome,
      reason: result.reason,
      duration_ms: Math.round(seconds * 1_000),
    });
    return result.outcome;
  }

  private async decide(
    transfer: EvaluatedTransfer,
  ): Promise<{ outcome: RiskOutcome; reason: string }> {
    const generation = await this.restrictions.currentGeneration();
    if (!generation) {
      return unavailable('restrictions_not_loaded');
    }

    const { evaluation, opened } = await this.repository.openEvaluation({
      operationId: transfer.operationId,
      timeoutMs: this.config.decisionTimeoutMs,
      approvalTtlMs: this.config.approvalTtlMs,
      restrictionsGeneration: generation,
    });
    const { evaluationId } = evaluation;
    let status: EvaluationStatus | undefined = evaluation.status;

    if (status === 'pending') {
      // Se anota en la espera antes de enviar: la respuesta puede ser inmediata.
      const decision = this.listener.wait(evaluationId, evaluation.remainingMs);

      if (opened) {
        const request = this.client.requestEvaluation(
          { ...transfer, evaluationId, createdAt: evaluation.openedAt },
          Math.max(1, evaluation.remainingMs),
        );
        // La decisión puede llegar antes de que DEMS termine de responder.
        const failure = request.then(
          () => decision,
          async (error: unknown) => {
            this.logger.error('risk_request_failed', {
              operation_id: transfer.operationId,
              evaluation_id: evaluationId,
              detail: String(error),
            });
            await this.repository.expire(evaluationId);
            // Si la decisión ya estaba guardada, expire() no la cambió.
            const [saved] = await this.repository.findDecided([evaluationId]);
            return saved?.status;
          },
        );
        status = await Promise.race([decision, failure]);
      } else {
        // Un reintento se suma a una espera en curso: el aviso pudo pasar ya.
        void this.listener.reread([evaluationId]);
        status = await decision;
      }
    }

    switch (status) {
      case 'approved':
        // Si Valkey se vació mientras se evaluaba, Event Flow pudo no ver un
        // bloqueo.
        return (await this.restrictions.currentGeneration()) === generation
          ? { outcome: 'approved', reason: 'approved' }
          : unavailable('restrictions_changed');
      case 'rejected':
        return { outcome: 'rejected', reason: 'alert' };
      case 'invalid':
        return unavailable('incomplete_result');
      case 'expired':
        return unavailable('request_failed');
      default:
        await this.repository.expire(evaluationId);
        return unavailable('timeout');
    }
  }
}

function hasAccounts(transfer: RiskTransfer): transfer is EvaluatedTransfer {
  return Boolean(transfer.debtorAccount && transfer.creditorAccount);
}

function unavailable(reason: string): { outcome: RiskOutcome; reason: string } {
  return { outcome: 'unavailable', reason };
}
