import {
  idempotencyKeyHash,
  newTransactionRecord,
  transactionFingerprint,
} from '../domain/transaction';
import type {
  CreateTransactionInput,
  IdempotencyRecord,
  TransactionAcceptedResponse,
} from '../domain/transaction';
import type { RiskPort } from '../../risk/risk.port';
import { invalidIdempotencyKey, TransactionError } from './transaction.errors';
import {
  IdempotencyStore,
  LedgerPort,
  LedgerPortError,
  ReceiptCommand,
  ReceiptPublisherPort,
  TransactionEventSink,
} from './transaction.ports';

export interface CreateTransactionCommand {
  body: CreateTransactionInput;
  idempotencyKey: string | undefined;
  requestId: string;
  version: string;
}

export interface CreateTransactionUseCaseDeps {
  ledger: LedgerPort;
  receiptPublisher: ReceiptPublisherPort;
  idempotencyStore: IdempotencyStore;
  risk: RiskPort;
  events: TransactionEventSink;
}

export class CreateTransactionUseCase {
  constructor(private readonly deps: CreateTransactionUseCaseDeps) {}

  async execute(
    command: CreateTransactionCommand,
  ): Promise<TransactionAcceptedResponse> {
    const idempotencyKey = this.validIdempotencyKey(command.idempotencyKey);
    this.validateAccounts(command);
    const fingerprint = transactionFingerprint(command.body);
    const candidate = newTransactionRecord(command.body);
    let record = await this.deps.idempotencyStore.claim(
      idempotencyKey,
      candidate,
    );

    if (record.operationId !== candidate.operationId) {
      if (record.fingerprint !== fingerprint) {
        throw new TransactionError(
          409,
          'IDEMPOTENCY_CONFLICT',
          'Idempotency-Key already used with a different payload',
          command.requestId,
          record.operationId,
        );
      }

      if (record.acceptedResponse) {
        this.deps.events.publish({
          type: 'idempotency_replay',
          requestId: command.requestId,
          response: record.acceptedResponse,
        });
        return record.acceptedResponse;
      }
    } else {
      this.deps.events.publish({
        type: 'transaction_received',
        requestId: command.requestId,
        operationId: record.operationId,
        transactionId: record.transactionId,
        idempotencyKeyHash: idempotencyKeyHash(idempotencyKey),
      });
    }

    if (!record.ledgerEntryId) {
      // Si ya se llamó al ledger, el asiento puede existir: hay que terminar con
      // la misma operación y no volver a preguntar si se puede pagar.
      if (!record.ledgerAttemptedAt) {
        await this.authorize(command, record);
        record.ledgerAttemptedAt = new Date();
        record = await this.save(idempotencyKey, record);
      }

      await this.createLedgerEntry(command, idempotencyKey, record);
      record = await this.save(idempotencyKey, record);
    }

    const ledgerEntryId = record.ledgerEntryId;
    if (!ledgerEntryId) {
      throw new Error('Ledger entry must exist before accepting transaction');
    }

    if (!record.receiptCommand) {
      record.receiptCommand = this.receiptCommand(
        command,
        idempotencyKey,
        record,
        ledgerEntryId,
      );
      record = await this.save(idempotencyKey, record);
    }
    await this.publishReceiptCommand(command, record);

    const response: TransactionAcceptedResponse = {
      operation_id: record.operationId,
      transaction_id: record.transactionId,
      ledger_entry_id: ledgerEntryId,
      receipt_status: 'queued',
      version: command.version,
    };

    record.acceptedResponse = response;
    record = await this.save(idempotencyKey, record);
    this.deps.events.publish({
      type: 'transaction_accepted',
      version: command.version,
    });

    return record.acceptedResponse ?? response;
  }

  private save(
    idempotencyKey: string,
    record: IdempotencyRecord,
  ): Promise<IdempotencyRecord> {
    return this.deps.idempotencyStore.save(idempotencyKey, record);
  }

  private async authorize(
    command: CreateTransactionCommand,
    record: IdempotencyRecord,
  ): Promise<void> {
    const outcome = await this.deps.risk.authorize({
      operationId: record.operationId,
      amount: record.amount,
      currency: record.currency,
      debtorAccount: record.debtorAccount,
      creditorAccount: record.creditorAccount,
    });
    if (outcome === 'approved' || outcome === 'not_required') {
      return;
    }

    const rejected = outcome === 'rejected';
    this.deps.events.publish({
      type: 'transfer_stopped',
      requestId: command.requestId,
      operationId: record.operationId,
      reason: rejected ? 'risk_rejected' : 'risk_unavailable',
      version: command.version,
    });
    throw rejected
      ? new TransactionError(
          403,
          'TRANSFER_REJECTED',
          'transfer was rejected by the risk control',
          command.requestId,
          record.operationId,
        )
      : new TransactionError(
          503,
          'RISK_UNAVAILABLE',
          'transfer could not be evaluated; retry with the same Idempotency-Key',
          command.requestId,
          record.operationId,
        );
  }

  private validateAccounts({
    body,
    requestId,
  }: CreateTransactionCommand): void {
    const { debtor_account: debtor, creditor_account: creditor } = body;
    const complete = Boolean(debtor && creditor);

    if (this.deps.risk.accountsRequired && !complete) {
      throw new TransactionError(
        400,
        'INVALID_REQUEST',
        'debtor_account and creditor_account are required',
        requestId,
      );
    }
    if (complete && debtor === creditor) {
      throw new TransactionError(
        400,
        'INVALID_REQUEST',
        'debtor_account and creditor_account must be different',
        requestId,
      );
    }
  }

  private async createLedgerEntry(
    command: CreateTransactionCommand,
    idempotencyKey: string,
    record: IdempotencyRecord,
  ): Promise<void> {
    try {
      const ledgerStartedAt = performance.now();
      this.deps.events.publish({
        type: 'ledger_attempt',
        version: command.version,
      });
      const ledgerResponse = await this.deps.ledger.createEntry({
        operationId: record.operationId,
        amount: command.body.amount,
        currency: command.body.currency,
        idempotencyKey,
        requestId: command.requestId,
      });
      record.ledgerEntryId = ledgerResponse.ledgerEntryId;
      this.deps.events.publish({
        type: 'ledger_created',
        requestId: command.requestId,
        operationId: record.operationId,
        ledgerEntryId: record.ledgerEntryId,
        durationMs: Math.round(performance.now() - ledgerStartedAt),
        version: command.version,
      });
    } catch (error) {
      if (error instanceof LedgerPortError && error.kind === 'timeout') {
        this.deps.events.publish({
          type: 'ledger_failed',
          requestId: command.requestId,
          operationId: record.operationId,
          status: 504,
          errorType: 'ledger_timeout',
          version: command.version,
        });
        throw new TransactionError(
          504,
          'LEDGER_TIMEOUT',
          'ledger-service timed out',
          command.requestId,
          record.operationId,
        );
      }

      this.deps.events.publish({
        type: 'ledger_failed',
        requestId: command.requestId,
        operationId: record.operationId,
        status: 502,
        errorType: 'ledger_failed',
        version: command.version,
      });
      throw new TransactionError(
        502,
        'LEDGER_FAILED',
        'ledger-service returned an error',
        command.requestId,
        record.operationId,
      );
    }
  }

  private async publishReceiptCommand(
    command: CreateTransactionCommand,
    record: IdempotencyRecord,
  ): Promise<void> {
    try {
      await this.deps.receiptPublisher.publish(record.receiptCommand!);
      this.deps.events.publish({
        type: 'receipt_command_published',
        requestId: command.requestId,
        operationId: record.operationId,
        transactionId: record.transactionId,
        commandId: record.commandId,
        version: command.version,
      });
    } catch {
      this.deps.events.publish({
        type: 'receipt_queue_failed',
        requestId: command.requestId,
        operationId: record.operationId,
        version: command.version,
      });
      throw new TransactionError(
        503,
        'RECEIPT_QUEUE_FAILED',
        'Transaction could not be accepted because receipt command was not queued',
        command.requestId,
        record.operationId,
      );
    }
  }

  private receiptCommand(
    command: CreateTransactionCommand,
    idempotencyKey: string,
    record: IdempotencyRecord,
    ledgerEntryId: string,
  ): ReceiptCommand {
    return {
      type: 'GenerateReceiptCommand',
      schema_version: '1',
      command_id: record.commandId,
      operation_id: record.operationId,
      transaction_id: record.transactionId,
      ledger_entry_id: ledgerEntryId,
      amount: command.body.amount,
      currency: command.body.currency,
      request_id: command.requestId,
      idempotency_key_hash: idempotencyKeyHash(idempotencyKey),
      producer_service: 'transaction-api',
      producer_version: command.version,
      created_at: new Date().toISOString(),
    };
  }

  private validIdempotencyKey(idempotencyKey: string | undefined): string {
    if (!idempotencyKey || idempotencyKey.trim().length === 0) {
      throw invalidIdempotencyKey();
    }

    return idempotencyKey;
  }
}
