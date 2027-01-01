// La historia completa: Fraude cambia una regla en GitLab y se nota en la
// billetera. Usa los tokens de Caro y de su jefe, con sus permisos reales, y
// termina con error si un paso no da lo esperado. Tarda unos 15 minutos.
import { readFile } from 'node:fs/promises';
import http from 'node:http';
import { promisify } from 'node:util';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  activePackage, kubectl, newAccount, operationOf, postings, sleep, transferUntilSettled,
} from './lib.mjs';

const color = (code) => (text) => (process.env.NO_COLOR ? text : `\x1b[${code}m${text}\x1b[0m`);
const [bold, red, green, dim] = ['1', '31', '32', '2'].map(color);
const row = (label, value) => console.log(`   ${label.padEnd(14)} ${value}`);
const startedAt = Date.now();
let steps = 0;
let problems = 0;
const title = (text) => console.log(`\n${bold(`${++steps}. ${text}`)}  ${dim(`${Math.round((Date.now() - startedAt) / 1000)} s`)}\n`);
function check(ok, message) {
  if (!ok) problems += 1;
  console.log(`   ${ok ? green('✔') : red('✘')} ${message}`);
}

const stateDir = process.env.GITOPS_STATE_DIR ?? fileURLToPath(new URL('../../.gitops', import.meta.url));
const tokens = Object.fromEntries(
  (await readFile(`${stateDir}/tokens.env`, 'utf8')).trim().split('\n').map((line) => line.split(/=(.*)/s)),
);
const CARO = tokens.CARO_TOKEN;
const BOSS = tokens.JEFE_TOKEN;

// Por 127.0.0.1 con el nombre en la cabecera: no depende de /etc/hosts.
function gitlab(token, method, path, body) {
  return new Promise((resolve, reject) => {
    const request = http.request({
      host: '127.0.0.1', port: 8080, method, path: `/api/v4/projects/fraude%2Ftazama-reglas${path}`,
      headers: { host: 'gitlab.wayni.127.0.0.1.nip.io:8080', 'private-token': token, 'content-type': 'application/json' },
    }, (response) => {
      let text = '';
      response.on('data', (chunk) => (text += chunk)).on('end', () => {
        let data = text;
        try { data = JSON.parse(text); } catch { /* no era JSON */ }
        resolve({ status: response.statusCode, data });
      });
    });
    request.on('error', reject).end(body && JSON.stringify(body));
  });
}
async function must(token, method, path, body) {
  const { status, data } = await gitlab(token, method, path, body);
  if (status >= 300) throw new Error(`${method} ${path}: HTTP ${status} ${JSON.stringify(data)}`);
  return data;
}
async function until(what, get, timeoutMs = 600_000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await get();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`no llegó a tiempo: ${what}`);
    await sleep(3_000);
  }
}
const finished = ({ status }) => ['success', 'failed', 'canceled'].includes(status);

const pipelineOfMr = (iid, sha) => until(`pipeline del MR !${iid}`, async () => {
  const pipelines = await must(CARO, 'GET', `/merge_requests/${iid}/pipelines`);
  const pipeline = pipelines.find((p) => p.sha === sha);
  return pipeline && finished(pipeline) && pipeline;
});
const simulation = async (iid) =>
  (await must(CARO, 'GET', `/merge_requests/${iid}/notes?per_page=100`))
    .find(({ body }) => body.startsWith('<!-- simulacion -->'))?.body ?? '\n(sin comentario)';
const indent = (text) => console.log(text.split('\n').slice(1).map((line) => `   ${dim('│')} ${line}`).join('\n'));

async function merge(iid, sha) {
  await until(`MR !${iid} listo para merge`, async () => {
    const mr = await must(BOSS, 'GET', `/merge_requests/${iid}`);
    return mr.detailed_merge_status === 'mergeable';
  }, 120_000);
  return must(BOSS, 'PUT', `/merge_requests/${iid}/merge`, { sha });
}
const waitForPackage = (version) =>
  until(`paquete ${version}`, async () => (await activePackage()) === version);

const ruleFile = async () => JSON.parse(
  Buffer.from((await must(CARO, 'GET', '/repository/files/rules%2Fw01.json?ref=main')).content, 'base64').toString(),
);
function withLimits(rule, limit, hours, period) {
  const changed = structuredClone(rule);
  changed.config.parameters.maxQueryRange = hours * 3_600_000;
  const [below, above] = changed.config.bands;
  below.upperLimit = above.lowerLimit = limit;
  below.reason = `Menos de ${limit} ingresos en ${period}`;
  above.reason = `${limit} ingresos o más en ${period}`;
  return changed;
}
const commit = (branch, rule, message, start) => must(CARO, 'POST', '/repository/commits', {
  branch, ...(start && { start_branch: start }), commit_message: message,
  actions: [{ action: 'update', file_path: 'rules/w01.json', content: `${JSON.stringify(rule, null, 2)}\n` }],
});

const merchant = newAccount('comercio');
async function pay() {
  const response = await transferUntilSettled({ from: merchant, to: newAccount('proveedor') });
  const posted = (await postings([await operationOf(response.key)])).length;
  row('Pago', `${merchant} → proveedor: ${response.status} ${response.code ?? 'aceptada'}, ${posted} asientos`);
  return { status: response.status, posted };
}
// Sin los pods de Jobs: el que publica las reglas se crea en cada entrega.
const pods = async () => (await Promise.all(['tazama', 'wayni'].map((namespace) =>
  kubectl(namespace, 'get', 'pods', '-l', '!batch.kubernetes.io/job-name', '--field-selector=status.phase=Running', '-o',
    'jsonpath={range .items[*]}{.metadata.uid} {.status.containerStatuses[*].restartCount}{"\\n"}{end}'),
))).join('\n').split('\n').sort().join('\n');

const initial = await activePackage();
if (initial !== '1.0.0') throw new Error(`la demo empieza con el 1.0.0 y está activo el ${initial}`);

title('El comercio paga');
await promisify(execFile)('node', [
  fileURLToPath(new URL('./history.mjs', import.meta.url)), merchant, '10h', '8h', '5h', '3h', '90m',
]);
row('Historial', '5 ingresos repartidos en el día');
const first = await pay();
check(first.status === 403 && first.posted === 0, 'Frenado: es un falso positivo.');

title('Caro pide alertar desde 6 ingresos en vez de 3');
const original = await ruleFile();
const branch = `caro/comercios-${Date.now()}`;
let change = await commit(branch, withLimits(original, 6, 24, 'el último día'), 'Alertar desde 6 ingresos', 'main');
const mr = await must(CARO, 'POST', '/merge_requests', {
  source_branch: branch, target_branch: 'main', title: 'Dejar pagar a los comercios con muchos ingresos',
  description: 'Un comercio legítimo que recibe muchos ingresos en el día no puede pagar.',
});
row('MR', `!${mr.iid} ${mr.web_url}`);
const rejected = await pipelineOfMr(mr.iid, change.id);
const failure = await simulation(mr.iid);
indent(failure);
check(rejected.status === 'failed' && /Empeora:\*\*.*Mula: recibe 3 en 10 minutos/.test(failure),
  'MR en rojo: pasa el comercio, pero también la mula.');

title('Caro vuelve a 3 ingresos y mira solo la última hora');
change = await commit(branch, withLimits(original, 3, 1, 'la última hora'), 'Mirar solo la última hora');
const accepted = await pipelineOfMr(mr.iid, change.id);
const summary = await simulation(mr.iid);
indent(summary);
check(accepted.status === 'success', 'MR en verde.');
check(/Empeora:\*\* Mula lenta/.test(summary), 'El resumen avisa que se deja de frenar a la mula lenta.');

title('El jefe acepta esa pérdida y hace merge');
const attempt = await gitlab(CARO, 'PUT', `/merge_requests/${mr.iid}/merge`);
check([401, 403, 405].includes(attempt.status), `Caro no puede hacer merge: HTTP ${attempt.status}.`);
const before = await pods();
const merged = await merge(mr.iid, change.id);
check(merged.state === 'merged', `Merge hecho por ${merged.merge_user.name}.`);

title('Se publica el paquete');
await waitForPackage('1.2.0');
row('Tazama usa', '1.2.0');
check((await pods()) === before, 'Ningún pod de Tazama ni de la billetera se reinició.');

title('El comercio hace otro pago');
const second = await pay();
check(second.status === 202 && second.posted === 1, 'Ahora paga, con un solo asiento.');

title('El jefe revierte el cambio');
const revertBranch = `revertir-${mr.iid}`;
await must(BOSS, 'POST', '/repository/branches', { branch: revertBranch, ref: 'main' });
const reverted = await must(BOSS, 'POST', `/repository/commits/${merged.merge_commit_sha}/revert`, { branch: revertBranch });
const undo = await must(BOSS, 'POST', '/merge_requests', {
  source_branch: revertBranch, target_branch: 'main', title: `Revertir !${mr.iid}`,
});
row('MR', `!${undo.iid} ${undo.web_url}`);
const undoPipeline = await pipelineOfMr(undo.iid, reverted.id);
check(undoPipeline.status === 'success', 'MR en verde.');
await merge(undo.iid, reverted.id);
await waitForPackage('1.0.0');
row('Tazama usa', '1.0.0');
const third = await pay();
check(third.status === 403 && third.posted === 0, 'Volvió a frenarse, sin crear un paquete nuevo.');

console.log(`\n${problems ? red(`✘ ${problems} pasos no dieron lo esperado`) : green('✔ La historia completa funcionó')}  ${dim(`${Math.round((Date.now() - startedAt) / 60_000)} min`)}\n`);
process.exitCode = problems ? 1 : 0;
