// Varias réplicas, respuestas fuera de orden y cambios con tráfico.
import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import {
  activePackage, audit, callbackAsRelay, evaluations, kubectl, newAccount, operationOf, pods,
  postFrom, postings, receiveCredits, report, script, sleep, startTraffic, transfer,
  transferUntilSettled, waitFor,
} from './lib.mjs';

function assertSafe(result) {
  assert.equal(result.settled, result.transfers, 'quedaron pagos sin terminar');
  assert.equal(result.doublePostings, 0);
  assert.equal(result.acceptedWithoutPosting, 0);
  assert.equal(result.postingsWithoutApproval, 0);
}

// Que una prueba no deje otro paquete en uso, aunque falle.
let previousPackage;
afterEach(async () => {
  if (previousPackage) await script('activate-package', previousPackage);
  previousPackage = undefined;
});

test('espera un pod y responde otro: un asiento', async () => {
  const results = await Promise.all(
    Array.from({ length: 30 }, () =>
      transferUntilSettled({ from: newAccount('ana'), to: newAccount('beto') }),
    ),
  );
  const result = await audit(results);
  report('concurrencia', result);
  assertSafe(result);
  const crossed = result.decisions.filter(
    (d) => d.status === 'approved' && d.decided_by !== d.opened_by,
  );
  assert.ok(crossed.length > 0, 'ninguna decisión cruzó de réplica');
});

test('se borran pods con tráfico y el cliente reintenta: un asiento', async () => {
  const traffic = startTraffic({ everyMs: 20 });
  for (let i = 0; i < 2; i++) {
    await sleep(1_500);
    const [victim] = await pods();
    await kubectl('wayni', 'delete', 'pod', victim, '--grace-period=0', '--force');
  }
  await sleep(3_000);

  const result = await audit(await traffic.stop());
  report('pods borrados', result);
  await kubectl('wayni', 'rollout', 'status', 'deployment/transaction-api', '--timeout=180s');
  assertSafe(result);
});

test('se reinicia el relay con tráfico: lo que se pierde vence y se reintenta', async () => {
  // El relay entrega una sola vez. Esta prueba mide cuántas decisiones se pierden.
  const traffic = startTraffic({ everyMs: 50 });
  await sleep(1_000);
  await kubectl('tazama', 'rollout', 'restart', 'deployment/relay-service-ea');
  await kubectl('tazama', 'rollout', 'status', 'deployment/relay-service-ea', '--timeout=180s');
  await sleep(2_000);

  const result = await audit(await traffic.stop());
  report('reinicio del relay', result);
  assertSafe(result);
});

test('una respuesta repetida, contradictoria o tardía no cambia lo resuelto', async () => {
  const mule = newAccount('mula');
  await receiveCredits(mule, 3);
  const rejected = await transfer({ from: mule, to: newAccount('salida') });
  assert.equal(rejected.status, 403);
  const operationId = await operationOf(rejected.key);
  const [{ evaluation_id: evaluationId }] = await evaluations([operationId]);
  const answer = (status) => callbackAsRelay({ evaluationId, operationId, status });

  assert.deepEqual(await answer('ALRT'), { status: 200, result: 'duplicate' });
  assert.deepEqual(await answer('NALT'), { status: 200, result: 'contradictory' });
  assert.equal((await evaluations([operationId]))[0].status, 'rejected');
  // Reintentar con la misma clave tampoco lo da vuelta.
  assert.equal((await transfer({ key: rejected.key, from: mule, to: 'x' })).status, 409);
  assert.equal((await postings([operationId])).length, 0);
  // La respuesta tardía se prueba en failures.test.mjs, con la regla caída.
});

test('solo el relay puede entregar una decisión', async () => {
  const [pod] = await pods();
  const fromApp = await postFrom('wayni', `pod/${pod}`, 'transaction-api', {});
  assert.equal(fromApp.status, 403);

  // Un pod de Tazama sin sidecar no tiene identidad.
  const fromTazama = await postFrom('tazama', 'deployment/admin-service', 'admin-service', {}, '/nodejs/bin/node')
    .catch(() => ({ status: 'connection rejected' }));
  assert.notEqual(fromTazama.status, 200);

  for (const path of ['/internal/tazama/results', '/INTERNAL/tazama/results']) {
    const response = await fetch(`http://127.0.0.1:8080${path}`, { method: 'POST' });
    assert.ok([403, 404].includes(response.status), `${path}: ${response.status}`);
  }
});

test('actualización progresiva con tráfico', async () => {
  const traffic = startTraffic();
  await kubectl('wayni', 'rollout', 'restart', 'deployment/transaction-api');
  await kubectl('wayni', 'rollout', 'status', 'deployment/transaction-api', '--timeout=300s');

  const result = await audit(await traffic.stop());
  report('actualización progresiva', result);
  assertSafe(result);
});

test('cambia el umbral con tráfico y se vuelve atrás', async () => {
  previousPackage = await activePackage();
  const account = newAccount('umbral');
  await receiveCredits(account, 3);
  const withdraw = async (version) => {
    const response = await transferUntilSettled({ from: account, to: newAccount('salida') });
    const evaluation = (await evaluations([await operationOf(response.key)])).at(-1);
    return { status: response.status, map: evaluation.decision.network_map, version };
  };

  assert.equal((await withdraw()).status, 403);

  const traffic = startTraffic({ everyMs: 25 });
  await sleep(2_000);
  await script('activate-package', '1.1.0');
  const changed = await waitFor('package 1.1.0', async () => {
    const attempt = await withdraw();
    return attempt.map === 'wallet-1.1.0' && attempt;
  });
  assert.equal(changed.status, 202);
  await sleep(2_000);

  await script('activate-package', '1.0.0');
  const restored = await waitFor('package 1.0.0', async () => {
    const attempt = await withdraw();
    return attempt.map === 'wallet-1.0.0' && attempt;
  });
  assert.equal(restored.status, 403);
  await sleep(2_000);

  const result = await audit(await traffic.stop());
  report('cambio de umbral', result);
  assertSafe(result);
  // Cada decisión dice con qué paquete se tomó, sin mezclar versiones.
  const packages = result.decisions
    .filter(({ decision }) => decision)
    .map(({ decision }) => [
      decision.network_map.replace('wallet-', ''),
      decision.typologies[0].cfg.replace('wallet-w01@', ''),
      decision.rules.find(({ id }) => id === 'w01@1.0.0').cfg,
    ]);
  for (const versions of packages) {
    assert.equal(new Set(versions).size, 1, `paquetes mezclados: ${versions}`);
  }
  assert.deepEqual(new Set(packages.map(([map]) => map)), new Set(['1.0.0', '1.1.0']));
});
