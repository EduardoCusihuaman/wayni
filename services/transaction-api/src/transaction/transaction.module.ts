import { Module } from '@nestjs/common';
import { APP_FILTER } from '@nestjs/core';
import { ConfigService } from '@nestjs/config';
import { Database } from '../database/database';
import { DatabaseModule } from '../database/database.module';
import { LoggingModule } from '../logging/logging.module';
import { MetricsModule } from '../metrics/metrics.module';
import { riskMode } from '../risk/risk.config';
import { RiskModule } from '../risk/risk.module';
import { RiskPort } from '../risk/risk.port';
import { CreateTransactionUseCase } from './application/create-transaction.use-case';
import {
  IdempotencyStore,
  LedgerPort,
  ReceiptPublisherPort,
  TransactionEventSink,
} from './application/transaction.ports';
import { HttpLedgerClient } from './infrastructure/http-ledger.client';
import { InMemoryIdempotencyStore } from './infrastructure/in-memory-idempotency.store';
import { PostgresIdempotencyStore } from './infrastructure/postgres-idempotency.store';
import { SqsReceiptQueuePublisher } from './infrastructure/sqs-receipt-queue.publisher';
import { TransactionTelemetry } from './infrastructure/transaction-telemetry';
import { TransactionOutcomeFilter } from './infrastructure/transaction-outcome.filter';
import { TransactionController } from './transaction.controller';

@Module({
  imports: [DatabaseModule, LoggingModule, MetricsModule, RiskModule],
  controllers: [TransactionController],
  providers: [
    {
      provide: CreateTransactionUseCase,
      useFactory: (
        ledger: LedgerPort,
        receiptPublisher: ReceiptPublisherPort,
        idempotencyStore: IdempotencyStore,
        risk: RiskPort,
        events: TransactionEventSink,
      ) =>
        new CreateTransactionUseCase({
          ledger,
          receiptPublisher,
          idempotencyStore,
          risk,
          events,
        }),
      inject: [
        LedgerPort,
        ReceiptPublisherPort,
        IdempotencyStore,
        RiskPort,
        TransactionEventSink,
      ],
    },
    {
      provide: LedgerPort,
      useClass: HttpLedgerClient,
    },
    {
      provide: ReceiptPublisherPort,
      useClass: SqsReceiptQueuePublisher,
    },
    {
      provide: IdempotencyStore,
      useFactory: (database: Database | null, config: ConfigService) =>
        database
          ? new PostgresIdempotencyStore(database, riskMode(config) !== 'off')
          : new InMemoryIdempotencyStore(),
      inject: [Database, ConfigService],
    },
    {
      provide: TransactionEventSink,
      useClass: TransactionTelemetry,
    },
    {
      provide: APP_FILTER,
      useClass: TransactionOutcomeFilter,
    },
  ],
})
export class TransactionModule {}
