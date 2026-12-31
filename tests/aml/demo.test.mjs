// Los casos principales. "make aml-demo" los cuenta paso a paso (demo.mjs).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  evaluations, newAccount, operationOf, postings, receipts, receiveCredits,
  script, transfer, transferUntilSettled,
} from './lib.mjs';

async function assertStopped(response) {
  assert.equal(response.status, 403, JSON.stringify(response));
  assert.equal(response.code, 'TRANSFER_REJECTED');
  const id = await operationOf(response.key);
  assert.equal((await postings([id])).length, 0);
  assert.equal(await receipts(id, 0), 0);
  return evaluations([id]);
}

test('una cuenta sin historial paga: NALT, un asiento y un recibo', async () => {
  const response = await transferUntilSettled({ from: newAccount('ana'), to: newAccount('beto') });

  assert.equal(response.status, 202, JSON.stringify(response));
  const id = await operationOf(response.key);
  assert.equal((await postings([id])).length, 1);
  assert.equal(await receipts(id, 1), 1);

  const evaluation = (await evaluations([id])).at(-1);
  assert.equal(evaluation.status, 'approved');
  assert.equal(evaluation.decision.status, 'NALT');
  assert.equal(evaluation.decision.network_map, 'wallet-1.0.0');

  // Repetir el pedido no mueve nada más.
  assert.equal((await transfer({ key: response.key, from: 'x', to: 'y' })).status, 409);
});

test('recibe tres ingresos y quiere sacar fondos: ALRT, nada se mueve', async () => {
  const mule = newAccount('mula');
  await receiveCredits(mule, 3);

  const [evaluation] = await assertStopped(await transfer({ from: mule, to: newAccount('salida') }));
  const rule = evaluation.decision.rules.find(({ id }) => id === 'w01@1.0.0');
  assert.equal(rule.outcome, '.02');
});

test('un comercio legítimo con muchos ingresos también queda en ALRT (falso positivo)', async () => {
  // La regla no distingue un comercio de una mula. Es un límite conocido: sirve
  // para la demo y no para producción.
  const shop = newAccount('comercio');
  await receiveCredits(shop, 5);

  await assertStopped(await transfer({ from: shop, to: newAccount('proveedor') }));
});

test('una cuenta bloqueada por Fraude no paga ni cobra', async () => {
  const blocked = newAccount('bloqueada');
  await script('restrictions', 'block', blocked);

  await assertStopped(await transfer({ from: blocked, to: newAccount('salida') }));
  await assertStopped(await transfer({ from: newAccount('ana'), to: blocked }));
});
