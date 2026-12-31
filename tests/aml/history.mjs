// history.mjs CUENTA HACE...: acredita ingresos con fecha pasada, por ejemplo
//   node tests/aml/history.mjs comercio-demo 10h 8h 5h 3h 90m
// Van directo a TMS: por la billetera entrarían todos con la hora de ahora. Usa
// los mensajes compilados de transaction-api, que son los mismos de un pago real.
import { randomUUID } from 'node:crypto';
import { kubectl } from './lib.mjs';

const UNITS = { m: 60_000, h: 3_600_000, d: 86_400_000 };
const [account, ...ages] = process.argv.slice(2);
const credits = ages.map((age) => {
  const [, count, unit] = /^(\d+)([mhd])$/.exec(age) ?? [];
  if (!count) throw new Error(`no se entiende "${age}": se espera algo como 90m, 8h o 1d`);
  return {
    operationId: `op_${randomUUID()}`,
    postedAt: Date.now() - count * UNITS[unit],
    amount: 100,
    currency: 'ARS',
    debtorAccount: `cliente-${randomUUID().slice(0, 8)}`,
    creditorAccount: account,
  };
});
if (!account || !credits.length) throw new Error('uso: history.mjs CUENTA HACE...');

await kubectl(
  'wayni', 'exec', 'deployment/transaction-api', '-c', 'transaction-api', '--', 'node', '-e',
  `const { pacs008, pacs002 } = require('./dist/risk/tazama-messages.js');
   (async () => {
     for (const credit of JSON.parse(process.argv[1])) {
       const transfer = { ...credit, postedAt: new Date(credit.postedAt) };
       for (const message of [pacs008(transfer), pacs002(transfer)]) {
         const response = await fetch(process.env.TAZAMA_TMS_URL + '/v1/evaluate/iso20022/' + message.TxTp, {
           method: 'POST',
           headers: { 'content-type': 'application/json' },
           body: JSON.stringify(message),
         });
         if (!response.ok) throw new Error(message.TxTp + ': HTTP ' + response.status + ' ' + await response.text());
       }
     }
   })().catch((error) => { console.error(error.message); process.exit(1); });`,
  JSON.stringify(credits),
);
console.log(`${account}: ${credits.length} ingresos, hace ${ages.join(', ')}`);
