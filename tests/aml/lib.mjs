// Utilidades de los escenarios. Los resultados se leen de las bases y de los
// logs del worker, no de lo que dice la respuesta HTTP.
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const run = promisify(execFile);
const CONTEXT = process.env.KUBE_CONTEXT ?? 'kind-wayni-local';
const GATEWAY = process.env.ISTIO_GATEWAY_URL ?? 'http://127.0.0.1:8080';
const SCRIPTS = fileURLToPath(
  new URL('../../deploy/tazama/scripts/', import.meta.url),
);

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export async function kubectl(namespace, ...args) {
  const { stdout } = await run(
    'kubectl',
    ['--context', CONTEXT, '-n', namespace, ...args],
    { maxBuffer: 64 * 1024 * 1024 },
  );
  return stdout.trim();
}

export async function script(name, ...args) {
  const { stdout } = await run(`${SCRIPTS}${name}.sh`, args);
  return stdout;
}

export const newAccount = (name) => `${name}-${randomUUID().slice(0, 8)}`;

export async function waitFor(what, check, timeoutMs = 60_000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`timeout waiting for ${what}`);
    await sleep(300);
  }
}

export async function transfer({
  from,
  to,
  amount = 100,
  key = randomUUID(),
  timeoutMs = 10_000,
}) {
  const startedAt = performance.now();
  try {
    const response = await fetch(`${GATEWAY}/transactions`, {
      method: 'POST',
      signal: AbortSignal.timeout(timeoutMs),
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': key },
      body: JSON.stringify({
        amount,
        currency: 'ARS',
        description: 'aml scenario',
        debtor_account: from,
        creditor_account: to,
      }),
    });
    const body = await response.json().catch(() => ({}));
    return {
      key,
      status: response.status,
      code: body.code,
      operationId: body.operation_id,
      ms: performance.now() - startedAt,
    };
  } catch (error) {
    return { key, status: 0, code: String(error), ms: performance.now() - startedAt };
  }
}

// Como un cliente real: repite con la misma clave mientras no haya respuesta
// definitiva.
export async function transferUntilSettled(input, attempts = 40) {
  const key = input.key ?? randomUUID();
  const responses = [];
  // No enumerable: que un error no imprima todos los reintentos.
  const settle = (response) =>
    Object.defineProperty({ ...response }, 'responses', { value: responses });
  for (let i = 0; i < attempts; i++) {
    const response = await transfer({ ...input, key });
    responses.push(response);
    if (response.status === 202 || (response.status >= 400 && response.status < 500)) {
      return settle(response);
    }
    await sleep(500);
  }
  return settle(responses.at(-1));
}

async function sql(database, query) {
  const rows = await kubectl(
    'wayni', 'exec', 'wallet-postgres-0', '-c', 'postgres', '--',
    'psql', '-U', 'postgres', '-d', database, '-qAtc',
    `SELECT coalesce(json_agg(q), '[]') FROM (${query}) q`,
  );
  return JSON.parse(rows);
}

// Configuración que Tazama tiene cargada, no la de los archivos del repo.
async function tazamaConfig(query) {
  const rows = await kubectl(
    'tazama', 'exec', 'postgresql-0', '-c', 'tazama-schema', '--',
    'psql', '-h', '127.0.0.1', '-d', 'configuration', '-qAtc',
    `SELECT coalesce(json_agg(q), '[]') FROM (${query}) q`,
  );
  return JSON.parse(rows);
}

export async function activePackage() {
  const [map] = await tazamaConfig(`SELECT cfg FROM network_map
    WHERE active AND tenantid = 'DEFAULT' AND cfg LIKE 'wallet-%'`);
  return map.cfg.replace('wallet-', '');
}

export async function ruleBands({ id, cfg }) {
  const [rule] = await tazamaConfig(`SELECT configuration->'config'->'bands' AS bands
    FROM rule WHERE configuration->>'id' = ${list([id])} AND configuration->>'cfg' = ${list([cfg])}`);
  return rule?.bands ?? [];
}

const list = (values) =>
  values.map((value) => `'${String(value).replaceAll("'", "''")}'`).join(',') || 'NULL';

export const transfersByKey = (keys) =>
  sql('wallet', `SELECT * FROM transfers WHERE idempotency_key IN (${list(keys)})`);

export const evaluations = (operationIds) =>
  sql('wallet', `SELECT * FROM risk_evaluations
    WHERE operation_id IN (${list(operationIds)}) ORDER BY opened_at`);

export const postings = (operationIds) =>
  sql('ledger', `SELECT * FROM ledger_entries
    WHERE operation_id IN (${list(operationIds)})`);

export async function receipts(operationId, expected) {
  const count = async () => {
    const logs = await kubectl(
      'wayni', 'logs', 'deployment/receipt-worker', '-c', 'receipt-worker', '--tail=-1',
    );
    return logs
      .split('\n')
      .filter((line) => line.includes('"receipt_generated"') && line.includes(operationId))
      .length;
  };
  if (expected > 0) {
    await waitFor(`receipt of ${operationId}`, async () => (await count()) >= expected);
  } else {
    // No hay nada que esperar: se da tiempo a que aparezca uno de más.
    await sleep(2_000);
  }
  return count();
}

export async function operationOf(key) {
  const [row] = await transfersByKey([key]);
  return row.operation_id;
}

// Recibe N créditos por el camino normal y espera a que Tazama los conozca.
export async function receiveCredits(account, count) {
  const credits = await Promise.all(
    Array.from({ length: count }, () =>
      transferUntilSettled({ from: newAccount('payer'), to: account }),
    ),
  );
  const failed = credits.find(({ status }) => status !== 202);
  if (failed) throw new Error(`credit failed: ${JSON.stringify(failed)}`);
  await waitForHistory(credits.map(({ key }) => key));
}

export const waitForHistory = (keys) =>
  waitFor('history reports', async () =>
    (await transfersByKey(keys)).every(
      ({ history_status }) => history_status === 'reported',
    ),
  );

export async function pods() {
  const names = await kubectl(
    'wayni', 'get', 'pods', '-l', 'app.kubernetes.io/name=transaction-api',
    '--field-selector=status.phase=Running', '-o', 'name',
  );
  return names.split('\n').map((name) => name.replace('pod/', ''));
}

// Entrega un resultado con la identidad del relay, que es la única permitida.
export async function callbackAsRelay({ evaluationId, operationId, status }) {
  return postFrom('tazama', 'deployment/relay-service-ea', 'relay-service-ea', {
    transaction: {
      TxTp: 'wallet_transfer_v1',
      MsgId: evaluationId,
      Payload: { EndToEndId: operationId },
    },
    networkMap: { cfg: 'forged-by-test', messages: [] },
    report: {
      status,
      tadpResult: {
        typologyResult: [{
          cfg: 'forged-by-test',
          result: 0,
          ruleResults: [
            { id: 'w01@1.0.0', cfg: '1.0.0', subRuleRef: '.01' },
            { id: 'EFRuP@4.0.0', cfg: 'none', subRuleRef: 'none' },
          ],
        }],
      },
    },
  });
}

export async function postFrom(namespace, target, container, body, node = 'node') {
  const output = await kubectl(
    namespace, 'exec', target, '-c', container, '--', node, '-e',
    `fetch('http://transaction-api.wayni:3000/internal/tazama/results', {
       method: 'POST',
       headers: { 'content-type': 'application/json' },
       body: process.argv[1],
     }).then(async (r) => console.log(JSON.stringify({ status: r.status, body: await r.text() })))`,
    JSON.stringify(body),
  );
  const { status, body: text } = JSON.parse(output);
  return { status, result: status === 200 ? JSON.parse(text).result : undefined };
}

// Si Argo CD maneja Tazama, puede volver a prender lo que se apaga a propósito:
// sincroniza una vez por commit, aunque no tenga la corrección automática.
async function pauseArgo(paused) {
  const value = paused ? '=true' : '-';
  await kubectl('argocd', 'annotate', 'application', 'tazama', `argocd.argoproj.io/skip-reconcile${value}`, '--overwrite')
    .catch((error) => {
      if (!/not found|doesn't have a resource type/i.test(`${error.stderr ?? ''}${error.message}`)) throw error;
    });
}

// Apaga o prende un componente de Tazama y espera a que el cambio termine.
export async function scale(deployment, replicas) {
  if (replicas === 0) await pauseArgo(true);
  await kubectl('tazama', 'scale', `deployment/${deployment}`, `--replicas=${replicas}`);
  if (replicas > 0) {
    await kubectl('tazama', 'rollout', 'status', `deployment/${deployment}`, '--timeout=180s');
    await pauseArgo(false);
  } else {
    await waitFor(`${deployment} to stop`, async () =>
      !(await kubectl('tazama', 'get', 'pods', '-l', `app.kubernetes.io/name=${deployment}`, '-o', 'name')),
    );
  }
}

// Tráfico constante de cuentas sin historial hasta llamar a stop().
export function startTraffic({ everyMs = 200, input = () => ({ from: newAccount('client'), to: newAccount('shop') }) } = {}) {
  const running = [];
  const timer = setInterval(
    () => running.push(transferUntilSettled(input())),
    everyMs,
  );
  return {
    async stop() {
      clearInterval(timer);
      return Promise.all(running);
    },
  };
}

// Lo que tiene que valer siempre, pase lo que pase en el medio.
export async function audit(results) {
  const rows = await transfersByKey(results.map(({ key }) => key));
  const ids = rows.map(({ operation_id }) => operation_id);
  const [entries, decisions] = await Promise.all([postings(ids), evaluations(ids)]);
  const count = (id) => entries.filter((e) => e.operation_id === id).length;
  const byKey = new Map(rows.map((row) => [row.idempotency_key, row.operation_id]));

  return {
    transfers: results.length,
    settled: results.filter(({ status }) => status === 202).length,
    retried: results.filter(({ responses }) => responses.length > 1).length,
    doublePostings: ids.filter((id) => count(id) > 1).length,
    acceptedWithoutPosting: results.filter(
      ({ status, key }) => status === 202 && count(byKey.get(key)) !== 1,
    ).length,
    postingsWithoutApproval: entries.filter(
      (entry) =>
        !decisions.some(
          (d) =>
            d.operation_id === entry.operation_id &&
            d.status === 'approved' &&
            new Date(d.decided_at) <= new Date(entry.created_at),
        ),
    ).length,
    evaluations: decisions.length,
    lostDecisions: decisions.filter(({ status }) => status === 'expired').length,
    decisions,
  };
}

export function report(name, { decisions, ...numbers }) {
  console.log(`# ${name}: ${JSON.stringify(numbers)}`);
}
