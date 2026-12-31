import { newTransactionRecord } from '../domain/transaction';
import { InMemoryIdempotencyStore } from './in-memory-idempotency.store';

describe('InMemoryIdempotencyStore', () => {
  const body = { amount: 100, currency: 'ARS', description: 'demo' };

  it('keeps the first record claimed for a key', async () => {
    const store = new InMemoryIdempotencyStore();
    const first = newTransactionRecord(body);

    await expect(store.claim('key-1', first)).resolves.toBe(first);
    await expect(
      store.claim('key-1', newTransactionRecord(body)),
    ).resolves.toBe(first);
  });

  it('returns what was saved', async () => {
    const store = new InMemoryIdempotencyStore();
    const record = await store.claim('key-1', newTransactionRecord(body));

    await store.save('key-1', { ...record, ledgerEntryId: 'led_1' });

    await expect(store.claim('key-1', record)).resolves.toMatchObject({
      ledgerEntryId: 'led_1',
    });
  });
});
