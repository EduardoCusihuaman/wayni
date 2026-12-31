import { randomUUID } from 'node:crypto';
import { Database } from '../database/database';
import type { StructuredLoggerService } from '../logging/structured-logger.service';
import { MetricsService } from '../metrics/metrics.service';
import { newTransactionRecord } from '../transaction/domain/transaction';
import { PostgresIdempotencyStore } from '../transaction/infrastructure/postgres-idempotency.store';
import { DecisionListener } from './decision-listener';
import type { RestrictionsGuard } from './restrictions.guard';
import type { RiskConfig } from './risk.config';
import { RiskRepository } from './risk.repository';
import type { Verdict } from './tazama-result';
import type { TazamaClient } from './tazama.client';
import { TazamaRisk } from './tazama-risk';

// Usa un PostgreSQL real, porque lo que se prueba es la coordinación entre
// réplicas. Se corre con "make test-postgres".
const url = process.env.TEST_DATABASE_URL!;
const logger = {
  info: jest.fn(),
  error: jest.fn(),
} as unknown as StructuredLoggerService;

type SendRequest = (
  input: { evaluationId: string },
  timeoutMs: number,
) => Promise<void>;

describe('risk control across replicas', () => {
  const generation = { current: 'run-1:load-1' as string | undefined };
  const send = jest.fn<Promise<void>, Parameters<SendRequest>>();
  let replicas: Awaited<ReturnType<typeof startReplica>>[];

  async function startReplica(
    pod: string,
    mode: RiskConfig['mode'] = 'prevent',
  ) {
    const database = new Database(url);
    const repository = new RiskRepository(database, pod);
    const metrics = new MetricsService();
    const listener = new DecisionListener(url, repository, metrics, logger);
    const risk = new TazamaRisk(
      {
        mode,
        decisionTimeoutMs: 1_500,
        approvalTtlMs: 60_000,
      } as RiskConfig,
      repository,
      listener,
      { requestEvaluation: send } as unknown as TazamaClient,
      {
        currentGeneration: () => Promise.resolve(generation.current),
      } as unknown as RestrictionsGuard,
      metrics,
      logger,
    );
    await database.onModuleInit();
    await listener.onModuleInit();
    return {
      database,
      repository,
      listener,
      risk,
      store: new PostgresIdempotencyStore(database, true),
    };
  }

  beforeAll(async () => {
    // Arrancan juntas: también prueba que las migraciones no choquen.
    replicas = await Promise.all(
      ['pod-a', 'pod-b', 'pod-c'].map((pod) => startReplica(pod)),
    );
  });

  afterAll(async () => {
    for (const { listener, database } of replicas) {
      await listener.onApplicationShutdown();
      await database.onApplicationShutdown();
    }
  });

  beforeEach(() => {
    generation.current = 'run-1:load-1';
    send.mockReset().mockResolvedValue();
  });

  async function newTransfer() {
    const key = randomUUID();
    const record = await replicas[0].store.claim(
      key,
      newTransactionRecord({
        amount: 100.25,
        currency: 'ARS',
        description: 'demo',
        debtor_account: 'alice',
        creditor_account: 'bob',
      }),
    );
    return {
      key,
      record,
      transfer: {
        operationId: record.operationId,
        amount: record.amount,
        currency: record.currency,
        debtorAccount: 'alice',
        creditorAccount: 'bob',
      },
    };
  }

  function decide(
    replica: number,
    operationId: string,
    evaluationId: string,
    verdict: Verdict,
  ) {
    return replicas[replica].repository.recordDecision({
      evaluationId,
      operationId,
      verdict,
      decision: {
        status: verdict === 'rejected' ? 'ALRT' : 'NALT',
        network_map: 'wallet-1.0.0',
        typologies: [],
        rules: [],
      },
    });
  }

  // La respuesta entra por la réplica indicada, después de una demora.
  function answerThrough(
    replica: number,
    operationId: string,
    verdict: Verdict,
    delayMs = 20,
  ) {
    send.mockImplementation(({ evaluationId }) => {
      setTimeout(
        () => void decide(replica, operationId, evaluationId, verdict),
        delayMs,
      );
      return Promise.resolve();
    });
  }

  it.each([
    ['approved', 'approved'],
    ['rejected', 'rejected'],
    ['invalid', 'unavailable'],
  ] as const)(
    'one replica waits and another receives %s',
    async (verdict, outcome) => {
      const { transfer } = await newTransfer();
      answerThrough(1, transfer.operationId, verdict);

      const startedAt = Date.now();
      await expect(replicas[0].risk.authorize(transfer)).resolves.toBe(outcome);
      // Llegó por NOTIFY y no por la relectura de cada 500 ms.
      expect(Date.now() - startedAt).toBeLessThan(400);
    },
  );

  it('finds the decision by rereading when the notification is lost', async () => {
    const { transfer } = await newTransfer();
    send.mockImplementation(async ({ evaluationId }) => {
      // Escribe la decisión sin avisar.
      await replicas[1].database.query(
        `UPDATE risk_evaluations
         SET status = 'approved', decided_at = clock_timestamp()
         WHERE evaluation_id = $1`,
        [evaluationId],
      );
    });

    await expect(replicas[0].risk.authorize(transfer)).resolves.toBe(
      'approved',
    );
  });

  it('listens again after losing the connection', async () => {
    await replicas[1].database.query(
      `SELECT pg_terminate_backend(pid) FROM pg_stat_activity
       WHERE query LIKE 'LISTEN%' AND datname = current_database()`,
    );
    await new Promise((resolve) => setTimeout(resolve, 400));

    const { transfer } = await newTransfer();
    answerThrough(2, transfer.operationId, 'approved');
    const startedAt = Date.now();
    await expect(replicas[0].risk.authorize(transfer)).resolves.toBe(
      'approved',
    );
    expect(Date.now() - startedAt).toBeLessThan(400);
  });

  it('asks Tazama once when several replicas get the same retry', async () => {
    const { transfer } = await newTransfer();
    answerThrough(1, transfer.operationId, 'approved', 100);

    const outcomes = await Promise.all(
      [0, 1, 2, 0, 1, 2].map((replica) =>
        replicas[replica].risk.authorize(transfer),
      ),
    );

    expect(new Set(outcomes)).toEqual(new Set(['approved']));
    expect(send).toHaveBeenCalledTimes(1);
    // AbortSignal.timeout solo acepta enteros.
    expect(Number.isInteger(send.mock.calls[0][1])).toBe(true);
  });

  it('expires without an answer, ignores the late one, and asks again', async () => {
    const { transfer } = await newTransfer();

    await expect(replicas[0].risk.authorize(transfer)).resolves.toBe(
      'unavailable',
    );
    const [[{ evaluationId }]] = send.mock.calls;
    await expect(
      decide(1, transfer.operationId, evaluationId, 'approved'),
    ).resolves.toBe('late');

    answerThrough(1, transfer.operationId, 'approved');
    await expect(replicas[2].risk.authorize(transfer)).resolves.toBe(
      'approved',
    );
    expect(send.mock.calls[1][0].evaluationId).not.toBe(evaluationId);
  });

  it('keeps the first decision', async () => {
    const { transfer } = await newTransfer();
    answerThrough(1, transfer.operationId, 'rejected');
    await replicas[0].risk.authorize(transfer);
    const [[{ evaluationId }]] = send.mock.calls;
    const { operationId } = transfer;

    await expect(
      decide(2, operationId, evaluationId, 'rejected'),
    ).resolves.toBe('duplicate');
    await expect(
      decide(2, operationId, evaluationId, 'approved'),
    ).resolves.toBe('contradictory');
    await expect(decide(2, 'op_x', evaluationId, 'approved')).resolves.toBe(
      'unknown',
    );
    await expect(replicas[0].risk.authorize(transfer)).resolves.toBe(
      'rejected',
    );
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('answers right away when Tazama cannot be reached', async () => {
    const { transfer } = await newTransfer();
    send.mockRejectedValue(new Error('connection refused'));

    const startedAt = Date.now();
    await expect(replicas[0].risk.authorize(transfer)).resolves.toBe(
      'unavailable',
    );
    expect(Date.now() - startedAt).toBeLessThan(1_000);
  });

  it('does not pay without restrictions, or if they are lost meanwhile', async () => {
    const { transfer } = await newTransfer();
    generation.current = undefined;
    await expect(replicas[0].risk.authorize(transfer)).resolves.toBe(
      'unavailable',
    );
    expect(send).not.toHaveBeenCalled();

    generation.current = 'run-1:load-1';
    send.mockImplementation(async ({ evaluationId }) => {
      generation.current = 'run-2:load-1';
      await decide(1, transfer.operationId, evaluationId, 'approved');
    });
    await expect(replicas[0].risk.authorize(transfer)).resolves.toBe(
      'unavailable',
    );
  });

  it('observe records the decision without holding the payment', async () => {
    const observer = await startReplica('observer', 'observe');
    replicas.push(observer);
    const { transfer } = await newTransfer();
    answerThrough(1, transfer.operationId, 'rejected');

    await expect(observer.risk.authorize(transfer)).resolves.toBe(
      'not_required',
    );
    const saved = async () => {
      const { rows } = await observer.database.query<{ status: string }>(
        'SELECT status FROM risk_evaluations WHERE operation_id = $1',
        [transfer.operationId],
      );
      return rows[0]?.status;
    };
    while ((await saved()) !== 'rejected') {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  });

  it('claims a key once across replicas', async () => {
    const key = randomUUID();
    const body = { amount: 1, currency: 'ARS', description: 'demo' };
    const claimed = await Promise.all(
      Array.from({ length: 12 }, (_, i) =>
        replicas[i % 3].store.claim(key, newTransactionRecord(body)),
      ),
    );

    expect(new Set(claimed.map((r) => r.operationId)).size).toBe(1);
  });

  it('hands each posting to one replica until it is reported', async () => {
    const { key, record } = await newTransfer();
    record.ledgerEntryId = 'led_1';
    await replicas[0].store.save(key, record);
    // Un reintento no vuelve a abrir el informe ni cambia el asiento.
    await replicas[1].store.save(key, { ...record, ledgerEntryId: 'led_2' });

    const claim = async (replica: number, leaseMs: number) =>
      (await replicas[replica].repository.claimUnreported(100, leaseMs)).filter(
        ({ operationId }) => operationId === record.operationId,
      );
    const claimed = await Promise.all([0, 1, 2].map((r) => claim(r, 100)));
    expect(claimed.flat()).toHaveLength(1);
    expect(claimed.flat()[0]).toMatchObject({
      amount: 100.25,
      debtorAccount: 'alice',
      creditorAccount: 'bob',
    });

    // La réplica que lo tomó se cayó: otra lo retoma.
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(await claim(2, 100)).toHaveLength(1);

    await replicas[2].repository.markReported(record.operationId);
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(await claim(1, 100)).toHaveLength(0);
  });
});
