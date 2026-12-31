import { Injectable } from '@nestjs/common';
import { Database } from '../../database/database';
import { IdempotencyStore } from '../application/transaction.ports';
import type { ReceiptCommand } from '../application/transaction.ports';
import type {
  IdempotencyRecord,
  TransactionAcceptedResponse,
} from '../domain/transaction';

interface TransferRow {
  fingerprint: string;
  operation_id: string;
  transaction_id: string;
  command_id: string;
  amount: string;
  currency: string;
  debtor_account: string | null;
  creditor_account: string | null;
  ledger_attempted_at: Date | null;
  ledger_entry_id: string | null;
  receipt_command: ReceiptCommand | null;
  accepted_response: TransactionAcceptedResponse | null;
}

@Injectable()
export class PostgresIdempotencyStore implements IdempotencyStore {
  constructor(
    private readonly database: Database,
    // Los asientos se informan a Tazama solo si el control está activo.
    private readonly reportHistory: boolean,
  ) {}

  async claim(
    idempotencyKey: string,
    candidate: IdempotencyRecord,
  ): Promise<IdempotencyRecord> {
    const inserted = await this.database.query<TransferRow>(
      `INSERT INTO transfers
         (idempotency_key, fingerprint, operation_id, transaction_id,
          command_id, amount, currency, debtor_account, creditor_account)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       ON CONFLICT (idempotency_key) DO NOTHING
       RETURNING *`,
      [
        idempotencyKey,
        candidate.fingerprint,
        candidate.operationId,
        candidate.transactionId,
        candidate.commandId,
        candidate.amount,
        candidate.currency,
        candidate.debtorAccount ?? null,
        candidate.creditorAccount ?? null,
      ],
    );
    if (inserted.rows[0]) {
      return toRecord(inserted.rows[0]);
    }

    const existing = await this.database.query<TransferRow>(
      'SELECT * FROM transfers WHERE idempotency_key = $1',
      [idempotencyKey],
    );
    return toRecord(existing.rows[0]);
  }

  // Dos réplicas pueden avanzar la misma operación a la vez. Gana el primer
  // valor de cada campo y las dos siguen con lo que quedó guardado.
  async save(
    idempotencyKey: string,
    record: IdempotencyRecord,
  ): Promise<IdempotencyRecord> {
    const { rows } = await this.database.query<TransferRow>(
      `UPDATE transfers SET
         ledger_attempted_at = COALESCE(ledger_attempted_at, $2),
         ledger_entry_id = COALESCE(ledger_entry_id, $3),
         ledger_posted_at = CASE
           WHEN ledger_entry_id IS NULL AND $3::text IS NOT NULL THEN now()
           ELSE ledger_posted_at END,
         history_status = CASE
           WHEN ledger_entry_id IS NULL AND $3::text IS NOT NULL AND $6
             AND debtor_account IS NOT NULL AND creditor_account IS NOT NULL
             THEN 'pending'
           ELSE history_status END,
         receipt_command = COALESCE(receipt_command, $4),
         accepted_response = COALESCE(accepted_response, $5)
       WHERE idempotency_key = $1
       RETURNING *`,
      [
        idempotencyKey,
        record.ledgerAttemptedAt ?? null,
        record.ledgerEntryId ?? null,
        record.receiptCommand ? JSON.stringify(record.receiptCommand) : null,
        record.acceptedResponse
          ? JSON.stringify(record.acceptedResponse)
          : null,
        this.reportHistory,
      ],
    );
    return toRecord(rows[0]);
  }
}

function toRecord(row: TransferRow): IdempotencyRecord {
  return {
    fingerprint: row.fingerprint,
    operationId: row.operation_id,
    transactionId: row.transaction_id,
    commandId: row.command_id,
    amount: Number(row.amount),
    currency: row.currency,
    debtorAccount: row.debtor_account ?? undefined,
    creditorAccount: row.creditor_account ?? undefined,
    ledgerAttemptedAt: row.ledger_attempted_at ?? undefined,
    ledgerEntryId: row.ledger_entry_id ?? undefined,
    receiptCommand: row.receipt_command ?? undefined,
    acceptedResponse: row.accepted_response ?? undefined,
  };
}
