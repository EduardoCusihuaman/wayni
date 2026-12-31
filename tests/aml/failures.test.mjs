// Fallas provocadas. Se corren fuera de un canary: Flagger cuenta los 503 como
// errores y volvería atrás.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { afterEach, test } from 'node:test';
import {
  callbackAsRelay, evaluations, kubectl, newAccount, operationOf, postings,
  receipts, script, transfer, transferUntilSettled, transfersByKey, waitFor,
  waitForHistory,
} from './lib.mjs';

const pay = () => ({ from: newAccount('ana'), to: newAccount('beto') });

async function scale(deployment, replicas) {
  await kubectl('tazama', 'scale', `deployment/${deployment}`, `--replicas=${replicas}`);
  if (replicas > 0) {
    await kubectl('tazama', 'rollout', 'status', `deployment/${deployment}`, '--timeout=180s');
  } else {
    await waitFor(`${deployment} to stop`, async () =>
      !(await kubectl('tazama', 'get', 'pods', '-l', `app.kubernetes.io/name=${deployment}`, '-o', 'name')),
    );
  }
}

async function assertUnavailable(response) {
  assert.equal(response.status, 503, JSON.stringify(response));
  assert.equal(response.code, 'RISK_UNAVAILABLE');
  const id = await operationOf(response.key);
  assert.equal((await postings([id])).length, 0);
  return id;
}

// Que una prueba fallida no deje a las siguientes con algo apagado.
afterEach(async () => {
  await scale('rule-w01', 1);
  await scale('tms-service', 1);
});

test('regla caída: vence, no paga, y una respuesta tardía no cambia nada', async () => {
  await scale('rule-w01', 0);
  const input = pay();
  const response = await transfer(input);
  const operationId = await assertUnavailable(response);
  assert.ok(response.ms >= 1_400 && response.ms < 4_000, `tardó ${response.ms} ms`);

  const [evaluation] = await evaluations([operationId]);
  assert.equal(evaluation.status, 'expired');
  const late = await callbackAsRelay({
    evaluationId: evaluation.evaluation_id, operationId, status: 'NALT',
  });
  assert.deepEqual(late, { status: 200, result: 'late' });
  assert.equal((await postings([operationId])).length, 0);

  // Cuando la regla vuelve, el mismo pedido se completa una sola vez.
  await scale('rule-w01', 1);
  const settled = await transferUntilSettled({ ...input, key: response.key });
  assert.equal(settled.status, 202);
  assert.equal((await postings([operationId])).length, 1);
  assert.equal(await receipts(operationId, 1), 1);
});

test('se borra el pod que está esperando y el cliente reintenta: un asiento', async () => {
  await scale('rule-w01', 0);
  const input = { ...pay(), key: randomUUID() };
  const interrupted = transfer(input);
  const waiting = await waitFor('an open evaluation', async () => {
    const [row] = await transfersByKey([input.key]);
    return row && (await evaluations([row.operation_id]))[0];
  });
  await kubectl('wayni', 'delete', 'pod', waiting.opened_by, '--grace-period=0', '--force');
  assert.notEqual((await interrupted).status, 202);

  await scale('rule-w01', 1);
  const settled = await transferUntilSettled(input);
  assert.equal(settled.status, 202);
  const history = await evaluations([waiting.operation_id]);
  assert.equal(history[0].status, 'expired');
  assert.notEqual(history.at(-1).opened_by, waiting.opened_by);
  assert.equal((await postings([waiting.operation_id])).length, 1);
  assert.equal(await receipts(waiting.operation_id, 1), 1);
  await kubectl('wayni', 'rollout', 'status', 'deployment/transaction-api', '--timeout=180s');
});

test('TMS caído: el pago sale y el historial se informa después', async () => {
  await scale('tms-service', 0);
  const response = await transferUntilSettled(pay());
  assert.equal(response.status, 202);
  const [row] = await transfersByKey([response.key]);
  assert.equal(row.history_status, 'pending');

  await scale('tms-service', 1);
  await waitForHistory([response.key]);
});

test('Valkey se reinicia: nadie paga hasta volver a cargar los bloqueos', async () => {
  const blocked = newAccount('bloqueada');
  await script('restrictions', 'block', blocked);

  await kubectl('tazama', 'rollout', 'restart', 'deployment/valkey');
  await kubectl('tazama', 'rollout', 'status', 'deployment/valkey', '--timeout=180s');
  await assertUnavailable(await transfer({ from: blocked, to: newAccount('salida') }));
  await assertUnavailable(await transfer(pay()));

  await script('restrictions', 'reload');
  const settled = await transferUntilSettled(pay());
  assert.equal(settled.status, 202, JSON.stringify(settled));
  const stopped = await transferUntilSettled({ from: blocked, to: newAccount('salida') });
  assert.equal(stopped.status, 403);
});
