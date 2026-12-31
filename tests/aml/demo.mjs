// Demo contada: "make aml-demo" y "make aml-demo-failure". Hace los pedidos por
// el gateway y muestra lo que quedó guardado. Termina con error si un caso no da
// lo esperado.
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import {
  evaluations, newAccount, operationOf, postings, receipts, receiveCredits,
  scale, script, transfer, transferUntilSettled, waitFor,
} from './lib.mjs';

const color = (code) => (text) =>
  process.env.NO_COLOR ? text : `\x1b[${code}m${text}\x1b[0m`;
const [bold, red, green, yellow, dim] = ['1', '31', '32', '33', '2'].map(color);
const row = (label, value) => console.log(`   ${label.padEnd(14)} ${value}`);
const summary = [];

function title(text) {
  console.log(`\n${bold(`${summary.length + 1}. ${text}`)}\n`);
}

function close(name, ok, message) {
  summary.push({ name, ok });
  console.log(`\n   ${ok ? green('✔') : red('✘')} ${message}`);
}

async function reason({ status, decision }) {
  if (!decision) return 'Tazama no respondió a tiempo';
  if (decision.problem) return decision.problem;
  const restriction = decision.rules.find(({ id }) => id.startsWith('EFRuP'));
  if (status === 'rejected' && !['none', 'override'].includes(restriction?.outcome)) {
    return 'cuenta bloqueada por Fraude';
  }
  // El texto sale del paquete con el que se decidió.
  const version = decision.network_map.replace('wallet-', '');
  const file = new URL(`../../deploy/tazama/config/packages/${version}.json`, import.meta.url);
  const { rule } = JSON.parse(await readFile(file, 'utf8'));
  const result = decision.rules.find(({ id }) => id === rule.id);
  const band = rule.config.bands.find(({ subRuleRef }) => subRuleRef === result?.outcome);
  return `${rule.id}: ${band?.reason ?? result?.outcome}`;
}

// Muestra un intento y devuelve lo que pasó en realidad.
async function show(input, response, expectedPostings) {
  const id = await operationOf(response.key);
  const evaluation = (await evaluations([id])).at(-1);
  const { decision, opened_by: waited, decided_by: answered } = evaluation;
  const posted = (await postings([id])).length;
  const issued = await receipts(id, expectedPostings);

  row('Pedido', `${input.from} → ${input.to}   ARS 100`);
  row('Esperó', waited);
  row('Respondió', answered
    ? `${answered}   ${dim(answered === waited ? '(la misma réplica)' : '(otra réplica)')}`
    : yellow('nadie'));
  if (decision) {
    const ms = new Date(evaluation.decided_at) - new Date(evaluation.opened_at);
    const paint = decision.status === 'ALRT' ? red : green;
    row('Decisión', `${paint(decision.status)} con el paquete ${decision.network_map.replace('wallet-', '')}, en ${ms} ms`);
  } else {
    row('Decisión', yellow('ninguna: venció'));
  }
  row('Motivo', await reason(evaluation));
  row('Respuesta', `${response.status} ${response.code ?? 'aceptada'}`);
  row('Asientos', posted);
  row('Comprobantes', issued);

  return {
    status: response.status,
    package: decision?.network_map,
    moved: posted === 1 && issued === 1,
    still: posted === 0 && issued === 0,
  };
}

const paid = (r) => r.status === 202 && r.moved;
const stopped = (r) => r.status === 403 && r.still;

async function credits(account, count) {
  await receiveCredits(account, count);
  row('Ingresos', `${count} acreditados, Tazama ya los conoce`);
}

async function cleanAccount() {
  title('Cuenta limpia: Ana le paga a Beto');
  const input = { from: newAccount('ana'), to: newAccount('beto') };
  const result = await show(input, await transferUntilSettled(input), 1);
  close('Cuenta limpia', paid(result), 'La plata se movió una sola vez.');
}

async function mule() {
  title('Cuenta mula: recibe tres ingresos y quiere sacar la plata');
  const input = { from: newAccount('mula'), to: newAccount('salida') };
  await credits(input.from, 3);
  const result = await show(input, await transferUntilSettled(input), 0);
  close('Cuenta mula', stopped(result), 'La transferencia se frenó antes de mover la plata.');
}

async function blocked() {
  title('Cuenta bloqueada por Fraude: no paga ni cobra');
  const account = newAccount('bloqueada');
  await script('restrictions', 'block', account);
  const pays = { from: account, to: newAccount('salida') };
  const charges = { from: newAccount('ana'), to: account };
  const first = await show(pays, await transferUntilSettled(pays), 0);
  console.log();
  const second = await show(charges, await transferUntilSettled(charges), 0);
  close('Cuenta bloqueada', stopped(first) && stopped(second),
    'El bloqueo la frena aunque no tenga historial.');
}

async function merchant() {
  title('Comercio legítimo: también queda frenado');
  const input = { from: newAccount('comercio'), to: newAccount('proveedor') };
  await credits(input.from, 5);
  const result = await show(input, await transferUntilSettled(input), 0);
  close('Comercio (falso positivo)', stopped(result),
    'Es un falso positivo: la regla es de demostración y no distingue un comercio.');
}

async function threshold() {
  title('Cambio de umbral en vivo, sin reiniciar nada');
  const account = newAccount('umbral');
  await credits(account, 3);
  const results = [];
  try {
    for (const [version, limit] of [['1.0.0', 3], ['1.1.0', 5], ['1.0.0', 3]]) {
      console.log(`\n   ${bold(`Paquete ${version}`)}: alerta desde ${limit} ingresos`);
      await script('activate-package', version);
      // El mapa nuevo llega a Tazama un instante después: se prueba con pagos
      // descartables hasta verlo en uso.
      await waitFor(`package ${version}`, async () => {
        const probe = await transferUntilSettled({ from: newAccount('prueba'), to: newAccount('prueba') });
        const [evaluation] = (await evaluations([await operationOf(probe.key)])).slice(-1);
        return evaluation.decision?.network_map === `wallet-${version}`;
      });
      const input = { from: account, to: newAccount('salida') };
      const result = await show(input, await transferUntilSettled(input), version === '1.1.0' ? 1 : 0);
      results.push(result.package === `wallet-${version}` &&
        (version === '1.1.0' ? paid(result) : stopped(result)));
    }
  } finally {
    await script('activate-package', '1.0.0');
  }
  close('Cambio de umbral', results.every(Boolean),
    'Frenada, pagada y frenada otra vez. Cada decisión dice con qué paquete se tomó.');
}

async function ruleDown() {
  title('Se cae la regla: sin decisión no se paga');
  const input = { from: newAccount('ana'), to: newAccount('beto'), key: randomUUID() };
  let unavailable;
  try {
    row('Falla', 'se apaga el pod de la regla w01');
    await scale('rule-w01', 0);
    unavailable = await show(input, await transfer(input), 0);
  } finally {
    await scale('rule-w01', 1);
  }
  console.log(`\n   ${bold('La regla vuelve')} y el cliente repite el mismo pedido\n`);
  const settled = await show(input, await transferUntilSettled(input), 1);
  close('Regla caída', unavailable.status === 503 && unavailable.still && paid(settled),
    'No se pagó a ciegas, y al volver se pagó una sola vez.');
}

const cases = process.argv[2] === 'failure'
  ? [ruleDown]
  : [cleanAccount, mule, blocked, merchant, threshold];
for (const run of cases) await run();

console.log(`\n${bold('Resumen')}\n`);
for (const { name, ok } of summary) {
  console.log(`   ${ok ? green('✔') : red('✘')} ${name}`);
}
console.log();
process.exitCode = summary.every(({ ok }) => ok) ? 0 : 1;
