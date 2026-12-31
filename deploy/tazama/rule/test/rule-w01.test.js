'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { handleTransaction, validateConfig } = require('../lib');

const ruleConfig = {
  config: {
    parameters: { maxQueryRange: 86400000 },
    bands: [
      { subRuleRef: '.01', upperLimit: 3 },
      { subRuleRef: '.02', lowerLimit: 3 },
    ],
  },
};
const request = {
  transaction: { TxTp: 'wallet_transfer_v1', TenantId: 'DEFAULT' },
  DataCache: { dbtrAcctId: 'acct', creDtTm: '2026-01-01T00:00:00.000Z' },
};

function run(req, count) {
  const queries = [];
  const database = {
    _eventHistory: {
      query: async (text, values) => {
        queries.push({ text, values });
        return { rows: [{ length: count }] };
      },
    },
  };
  const outcome = (value, _config, result) => ({ ...result, value });
  return handleTransaction(req, outcome, { id: 'w01@1.0.0' }, {}, ruleConfig, database).then(
    (result) => ({ result, queries }),
  );
}

test('cuenta los ingresos aceptados de la cuenta que paga', async () => {
  const { result, queries } = await run(request, 3);

  assert.equal(result.value, 3);
  assert.deepEqual(queries[0].values, [
    'acct',
    '2026-01-01T00:00:00.000Z',
    86400000,
    'DEFAULT',
  ]);
});

test('rechaza otros mensajes en lugar de devolver un resultado limpio', async () => {
  await assert.rejects(
    run({ ...request, transaction: { TxTp: 'pacs.002.001.12' } }, 0),
    /Unsupported transaction type/,
  );
});

test('falla si no se conoce la cuenta', async () => {
  await assert.rejects(run({ ...request, DataCache: {} }, 0), /dbtrAcctId/);
});

test('valida la configuración', () => {
  validateConfig(ruleConfig);
  assert.throws(() => validateConfig({ config: { bands: [] } }), /maxQueryRange/);
  assert.throws(
    () => validateConfig({ config: { bands: [], parameters: { maxQueryRange: 1 } } }),
    /band/,
  );
});
