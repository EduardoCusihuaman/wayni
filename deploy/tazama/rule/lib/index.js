'use strict';

const RULE_ID = 'w01';
const MESSAGE_TYPE = 'wallet_transfer_v1';

// Una transferencia aceptada se guarda dos veces en event_history: el
// pacs.008 (de quien paga a quien cobra) y el pacs.002 (al revés). Los ingresos
// de una cuenta son los pacs.002 aceptados que la tienen como origen.
const INCOMING_CREDITS = `SELECT COUNT(*)::int AS length
FROM transaction tr
WHERE tr.source = $1
AND tr.txtp = 'pacs.002.001.12'
AND tr.txsts = 'ACCC'
AND tr.credttm::timestamptz <= $2::timestamptz
AND ($2::timestamptz - tr.credttm::timestamptz) <= $3 * interval '1 millisecond'
AND tr.tenantid = $4;`;

async function handleTransaction(
  req,
  determineOutcome,
  ruleRes,
  loggerService,
  ruleConfig,
  databaseManager,
) {
  const { transaction, DataCache } = req;

  // Lanzar un error hace que el rule-executer responda ".err". Quien consume el
  // resultado no puede autorizar con una regla en ".err".
  if (transaction.TxTp !== MESSAGE_TYPE) {
    throw new Error(`Unsupported transaction type: ${transaction.TxTp}`);
  }
  if (!DataCache?.dbtrAcctId || !DataCache.creDtTm) {
    throw new Error('Data Cache does not have required dbtrAcctId and creDtTm');
  }

  const { rows } = await databaseManager._eventHistory.query(INCOMING_CREDITS, [
    DataCache.dbtrAcctId,
    DataCache.creDtTm,
    ruleConfig.config.parameters.maxQueryRange,
    transaction.TenantId,
  ]);

  return determineOutcome(rows[0].length, ruleConfig, ruleRes);
}

function validateConfig(ruleConfig) {
  const { bands, parameters } = ruleConfig.config ?? {};

  if (!(parameters?.maxQueryRange > 0)) {
    throw new Error('w01: parameters.maxQueryRange must be greater than zero');
  }
  if (!Array.isArray(bands) || bands.length === 0) {
    throw new Error('w01: at least one band is required');
  }
}

module.exports = { RULE_ID, handleTransaction, validateConfig };
