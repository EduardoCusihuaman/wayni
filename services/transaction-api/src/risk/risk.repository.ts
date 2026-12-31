import { Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { Database } from '../database/database';
import type { PostedTransfer } from './tazama-messages';
import type { TazamaResult } from './tazama-result';

export const DECISION_CHANNEL = 'risk_decisions';

export type EvaluationStatus =
  | 'pending'
  | 'approved'
  | 'rejected'
  | 'invalid'
  | 'expired';

export interface Evaluation {
  evaluationId: string;
  status: EvaluationStatus;
  openedAt: Date;
  remainingMs: number;
}

export type RecordOutcome =
  | 'recorded'
  // Mismo veredicto que ya estaba guardado.
  | 'duplicate'
  // Otro veredicto para una evaluación ya resuelta: vale el primero.
  | 'contradictory'
  | 'late'
  | 'unknown';

interface EvaluationRow {
  evaluation_id: string;
  status: EvaluationStatus;
  opened_at: Date;
  remaining_ms: number;
}

const EVALUATION_COLUMNS = `evaluation_id, status, opened_at,
  (extract(epoch FROM expires_at - clock_timestamp()) * 1000)::float8 AS remaining_ms`;

@Injectable()
export class RiskRepository {
  constructor(
    private readonly database: Database,
    private readonly pod: string,
  ) {}

  /**
   * Devuelve la evaluación vigente de la operación, o abre una nueva si no hay.
   * Queda confirmada antes de llamar a Tazama: así la respuesta siempre
   * encuentra la fila.
   */
  async openEvaluation(input: {
    operationId: string;
    timeoutMs: number;
    approvalTtlMs: number;
    restrictionsGeneration: string;
  }): Promise<{ evaluation: Evaluation; opened: boolean }> {
    return this.database.transaction(async (client) => {
      // Serializa los reintentos simultáneos de la misma operación.
      await client.query(
        'SELECT 1 FROM transfers WHERE operation_id = $1 FOR UPDATE',
        [input.operationId],
      );

      const latest = await client.query<EvaluationRow & { usable: boolean }>(
        `SELECT ${EVALUATION_COLUMNS},
           CASE status
             WHEN 'rejected' THEN true
             WHEN 'pending' THEN expires_at > clock_timestamp()
             WHEN 'approved' THEN
               decided_at > clock_timestamp() - $2 * interval '1 millisecond'
               AND restrictions_generation = $3
             ELSE false
           END AS usable
         FROM risk_evaluations
         WHERE operation_id = $1
         ORDER BY opened_at DESC LIMIT 1`,
        [input.operationId, input.approvalTtlMs, input.restrictionsGeneration],
      );
      if (latest.rows[0]?.usable) {
        return { evaluation: toEvaluation(latest.rows[0]), opened: false };
      }

      await client.query(
        `UPDATE risk_evaluations SET status = 'expired'
         WHERE operation_id = $1 AND status = 'pending'`,
        [input.operationId],
      );
      const created = await client.query<EvaluationRow>(
        `INSERT INTO risk_evaluations
           (evaluation_id, operation_id, restrictions_generation, opened_by,
            opened_at, expires_at)
         VALUES ($1, $2, $3, $4, clock_timestamp(),
           clock_timestamp() + $5 * interval '1 millisecond')
         RETURNING ${EVALUATION_COLUMNS}`,
        [
          `eval_${randomUUID().replaceAll('-', '')}`,
          input.operationId,
          input.restrictionsGeneration,
          this.pod,
          input.timeoutMs,
        ],
      );
      return { evaluation: toEvaluation(created.rows[0]), opened: true };
    });
  }

  /** Guarda la decisión y avisa a las réplicas en la misma transacción. */
  async recordDecision(result: TazamaResult): Promise<RecordOutcome> {
    const recorded = await this.database.query(
      `WITH decided AS (
         UPDATE risk_evaluations
         SET status = $3, decision = $4, decided_by = $5,
             decided_at = clock_timestamp()
         WHERE evaluation_id = $1 AND operation_id = $2
           AND status = 'pending' AND expires_at > clock_timestamp()
         RETURNING evaluation_id
       )
       SELECT pg_notify('${DECISION_CHANNEL}', evaluation_id) FROM decided`,
      [
        result.evaluationId,
        result.operationId,
        result.verdict,
        JSON.stringify(result.decision),
        this.pod,
      ],
    );
    if (recorded.rowCount === 1) {
      return 'recorded';
    }

    const existing = await this.database.query<{ status: EvaluationStatus }>(
      `SELECT status FROM risk_evaluations
       WHERE evaluation_id = $1 AND operation_id = $2`,
      [result.evaluationId, result.operationId],
    );
    const status = existing.rows[0]?.status;
    if (!status) {
      return 'unknown';
    }
    if (status === 'pending' || status === 'expired') {
      return 'late';
    }
    return status === result.verdict ? 'duplicate' : 'contradictory';
  }

  /** Cierra una evaluación sin respuesta. No pisa una decisión ya guardada. */
  async expire(evaluationId: string): Promise<void> {
    await this.database.query(
      `UPDATE risk_evaluations SET status = 'expired'
       WHERE evaluation_id = $1 AND status = 'pending'`,
      [evaluationId],
    );
  }

  async findDecided(
    evaluationIds: string[],
  ): Promise<{ evaluationId: string; status: EvaluationStatus }[]> {
    const { rows } = await this.database.query<{
      evaluation_id: string;
      status: EvaluationStatus;
    }>(
      `SELECT evaluation_id, status FROM risk_evaluations
       WHERE evaluation_id = ANY($1) AND status <> 'pending'`,
      [evaluationIds],
    );
    return rows.map((row) => ({
      evaluationId: row.evaluation_id,
      status: row.status,
    }));
  }

  /**
   * Toma asientos que falta informar. Si el pod se cae antes de confirmar, la
   * reserva vence y otro los vuelve a tomar.
   */
  async claimUnreported(
    limit: number,
    leaseMs: number,
  ): Promise<(PostedTransfer & { attempts: number })[]> {
    const { rows } = await this.database.query<{
      operation_id: string;
      ledger_posted_at: Date;
      amount: string;
      currency: string;
      debtor_account: string;
      creditor_account: string;
      history_attempts: number;
    }>(
      `UPDATE transfers
       SET history_attempts = history_attempts + 1,
           history_retry_at = now() + $2 * interval '1 millisecond'
       WHERE operation_id IN (
         SELECT operation_id FROM transfers
         WHERE history_status = 'pending'
           AND (history_retry_at IS NULL OR history_retry_at <= now())
         ORDER BY ledger_posted_at LIMIT $1
         FOR UPDATE SKIP LOCKED
       )
       RETURNING operation_id, ledger_posted_at, amount, currency,
         debtor_account, creditor_account, history_attempts`,
      [limit, leaseMs],
    );

    return rows.map((row) => ({
      operationId: row.operation_id,
      postedAt: row.ledger_posted_at,
      amount: Number(row.amount),
      currency: row.currency,
      debtorAccount: row.debtor_account,
      creditorAccount: row.creditor_account,
      attempts: row.history_attempts,
    }));
  }

  async markReported(operationId: string): Promise<void> {
    await this.database.query(
      `UPDATE transfers SET history_status = 'reported', history_retry_at = NULL
       WHERE operation_id = $1`,
      [operationId],
    );
  }

  async retryReport(operationId: string, delayMs: number): Promise<void> {
    await this.database.query(
      `UPDATE transfers
       SET history_retry_at = now() + $2 * interval '1 millisecond'
       WHERE operation_id = $1 AND history_status = 'pending'`,
      [operationId, delayMs],
    );
  }
}

function toEvaluation(row: EvaluationRow): Evaluation {
  return {
    evaluationId: row.evaluation_id,
    status: row.status,
    openedAt: row.opened_at,
    // Entero: AbortSignal.timeout no acepta decimales.
    remainingMs: Math.max(0, Math.floor(row.remaining_ms)),
  };
}
