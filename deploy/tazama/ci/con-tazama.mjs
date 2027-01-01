#!/usr/bin/env node
// con-tazama COMANDO...: levanta un Tazama limpio, corre el comando y lo apaga.
// Sale con el mismo código que el comando. Los puertos son los que usa por
// defecto ci/tazama.mjs, del proyecto de reglas.
import { spawn } from 'node:child_process';
import { generateKeyPairSync } from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';

const RUN = '/tazama/run';
const [command, ...args] = process.argv.slice(2);
const started = [];
let failed;

function start(name, file, argv, options = {}) {
  const log = fs.openSync(`${RUN}/${name}.log`, 'w');
  const child = spawn(file, argv, { stdio: ['ignore', log, log], ...options });
  child.on('exit', (code) => { if (!stopping) failed ??= `${name} terminó con código ${code}`; });
  started.push(child);
}

async function until(what, check, timeoutMs = 90_000) {
  const deadline = Date.now() + timeoutMs;
  while (!(await check().catch(() => false))) {
    if (failed) throw new Error(failed);
    if (Date.now() > deadline) throw new Error(`${what} no arrancó a tiempo`);
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
}
const answers = (port, path = '/') => () => fetch(`http://127.0.0.1:${port}${path}`).then(() => true);
let stopping = false;

const database = (prefix, name) => ({
  [`${prefix}_DATABASE`]: name,
  [`${prefix}_DATABASE_HOST`]: '127.0.0.1',
  [`${prefix}_DATABASE_PORT`]: '5432',
  [`${prefix}_DATABASE_USER`]: 'postgres',
  [`${prefix}_DATABASE_PASSWORD`]: 'x',
  [`${prefix}_DATABASE_CERT_PATH`]: '',
});
const demsDatabase = (prefix, name) => ({
  [`${prefix}DB_HOST`]: '127.0.0.1', [`${prefix}DB_PORT`]: '5432',
  [`${prefix}DB_USER`]: 'postgres', [`${prefix}DB_PASSWORD`]: 'x', [`${prefix}DB_NAME`]: name,
});
const common = {
  PATH: process.env.PATH, NODE_ENV: 'dev', MAX_CPU: '1', LOG_LEVEL: 'info', STARTUP_TYPE: 'nats',
  APM_ACTIVE: 'false', APM_URL: 'http://127.0.0.1:8200', APM_SECRET_TOKEN: 'x',
  SERVER_URL: '127.0.0.1:4222', AUTHENTICATED: 'false', CORS_POLICY: 'demo', QUOTING: 'false',
  REDIS_DATABASE: '0', REDIS_AUTH: 'x', REDIS_IS_CLUSTER: 'false',
  REDIS_SERVERS: '[{"host":"127.0.0.1","port":6379}]',
  LOCAL_CACHETTL: '300', LOCAL_CACHE_ENABLED: 'true',
  DISTRIBUTED_CACHETTL: '300', DISTRIBUTED_CACHE_ENABLED: 'false',
  SUPPRESS_ALERTS: 'false', ALERTS_ONLY: 'false', ACTIVE_CONDITIONS_ONLY: 'false',
  ALERT_PRODUCER: 'investigation-service', ALERT_DESTINATION: 'global',
  INTERDICTION_PRODUCER: 'interdiction-service', INTERDICTION_DESTINATION: 'global',
  SERVICE_CHANNEL_CONSUMER: 'service-channel', SERVICE_CHANNEL_PRODUCER: 'service-channel-ack',
  ...database('CONFIGURATION', 'configuration'), ...database('EVENT_HISTORY', 'event_history'),
  ...database('RAW_HISTORY', 'raw_history'), ...database('EVALUATION', 'evaluation'),
};

function service(name, env = {}, entry = 'build/index.js') {
  start(name, '/tazama/node', [entry], {
    cwd: `/tazama/${name}`,
    env: { ...common, FUNCTION_NAME: name, SERVICE_CHANNEL_CLASS: name, APM_SERVICE_NAME: name, ...env },
  });
}
const rule = (name, version) =>
  service(`rule-${name}`, {
    FUNCTION_NAME: `rule-${name}-rel-${version.replaceAll('.', '-')}`,
    RULE_NAME: name, RULE_VERSION: version, SUPPRESS_ALERTS: 'true',
  });

// DEMS exige un token firmado: la clave dura lo que dura el job.
function demsToken() {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
  fs.writeFileSync(`${RUN}/public.pem`, publicKey);
  return createRequire('/tazama/dems/')('jsonwebtoken').sign(
    { clientId: 'ci', tenantId: 'DEFAULT', claims: ['dems:write'], tokenString: 'x', sid: 'ci', iss: 'ci' },
    privateKey, { algorithm: 'RS256', expiresIn: '1h' },
  );
}

async function up() {
  start('postgres', 'su', ['postgres', '-c', `exec /usr/lib/postgresql/18/bin/postgres -D ${process.env.PGDATA} -c listen_addresses=127.0.0.1`]);
  start('valkey', 'valkey-server', ['--save', '', '--bind', '127.0.0.1', '--requirepass', 'x']);
  start('nats', 'nats-server', ['-a', '127.0.0.1', '-m', '8322']);
  await until('NATS', answers(8322, '/varz'));
  await until('PostgreSQL', () => new Promise((resolve) =>
    spawn('pg_isready', ['-qh', '127.0.0.1']).on('exit', (code) => resolve(code === 0))));

  // admin-service arma sus tablas al arrancar: el resto espera.
  service('admin', { FUNCTION_NAME: 'admin-service', PORT: '3301', CONSUMER_STREAM: '',
    SERVICE_CHANNEL_CONSUMER: 'service-channel-ack', SERVICE_CHANNEL_PRODUCER: 'service-channel' });
  await until('admin-service', answers(3301));

  rule('901', '4.0.0');
  rule('902', '4.0.0');
  rule('w01', '1.0.0');
  service('event-flow', { FUNCTION_NAME: 'event-flow-rule-processor', RULE_NAME: 'EFRuP', RULE_VERSION: '4.0.0' });
  service('typology-processor');
  service('event-adjudicator');
  service('event-director', { CONSUMER_STREAM: 'event-director' });
  service('tms', { FUNCTION_NAME: 'transaction-monitoring-service', PORT: '3300', PRODUCER_STREAM: 'event-director' });
  const token = demsToken();
  service('dems', {
    FUNCTION_NAME: 'event-monitoring-service', APP_PORT: '3302',
    ...demsDatabase('', 'configuration'), ...demsDatabase('DYNAMIC_HISTORY_', 'raw_history'),
    ...demsDatabase('EVENT_HISTORY_', 'event_history'),
    CONFIGURATION_DATABASE_URL: 'postgresql://postgres:x@127.0.0.1:5432/configuration',
    REDIS_HOST: '127.0.0.1', REDIS_PORT: '6379', REDIS_PASSWORD: 'x', TTL: '3600',
    PRODUCER_STREAM: 'event-director', CONSUMER_STREAM: 'config.notification',
    CORS_ORIGINS: 'http://localhost', SERVER_URL: 'nats://127.0.0.1:4222',
    CERT_PATH_PUBLIC: `${RUN}/public.pem`, AUTH_PUBLIC_KEY_PATH: `${RUN}/public.pem`,
  }, 'build/main.js');
  await until('TMS', answers(3300));
  await until('DEMS', answers(3302));
  const channels = ['event-director', 'sub-rule-w01@1.0.0', 'sub-rule-901@4.0.0', 'sub-rule-902@4.0.0', 'sub-rule-EFRuP@4.0.0'];
  await until('Tazama', async () => {
    const { connections } = await (await fetch('http://127.0.0.1:8322/connz?subs=1&limit=1024')).json();
    const listening = new Set(connections.flatMap((c) => c.subscriptions_list ?? []));
    return channels.every((channel) => listening.has(channel));
  });
  return token;
}

let code = 1;
try {
  if (!command) throw new Error('uso: con-tazama COMANDO...');
  const startedAt = Date.now();
  const token = await up();
  console.error(`Tazama listo en ${Math.round((Date.now() - startedAt) / 1000)} s`);
  code = await new Promise((resolve, reject) =>
    spawn(command, args, { stdio: 'inherit', env: { ...process.env, TAZAMA_TOKEN: token } })
      .on('error', reject).on('exit', (exit) => resolve(exit ?? 1)));
  if (failed) throw new Error(failed);
} catch (error) {
  code = code || 1;
  console.error(`error: ${error.message}`);
  for (const file of fs.readdirSync(RUN).filter((f) => f.endsWith('.log'))) {
    const tail = fs.readFileSync(`${RUN}/${file}`, 'utf8').trim().split('\n').slice(-12).join('\n').slice(-1200);
    console.error(`--- ${file}\n${tail}`);
  }
}
stopping = true;
for (const child of started.reverse()) child.kill('SIGTERM');
process.exit(code);
