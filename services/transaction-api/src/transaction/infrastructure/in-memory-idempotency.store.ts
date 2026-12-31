import { Injectable } from '@nestjs/common';
import { IdempotencyStore } from '../application/transaction.ports';
import type { IdempotencyRecord } from '../domain/transaction';

@Injectable()
export class InMemoryIdempotencyStore implements IdempotencyStore {
  private readonly records = new Map<string, IdempotencyRecord>();

  claim(
    idempotencyKey: string,
    candidate: IdempotencyRecord,
  ): Promise<IdempotencyRecord> {
    const existing = this.records.get(idempotencyKey);
    if (existing) {
      return Promise.resolve(existing);
    }

    this.records.set(idempotencyKey, candidate);
    return Promise.resolve(candidate);
  }

  save(
    idempotencyKey: string,
    record: IdempotencyRecord,
  ): Promise<IdempotencyRecord> {
    this.records.set(idempotencyKey, record);
    return Promise.resolve(record);
  }
}
