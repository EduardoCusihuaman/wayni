-- Mensaje propio para el control previo. Se puede correr más de una vez.
-- El nombre no lleva puntos: DEMS lo usa como nombre de tabla en raw_history.
\set ON_ERROR_STOP on

\connect raw_history

CREATE TABLE IF NOT EXISTS wallet_transfer_v1 (
  document jsonb NOT NULL,
  credttm text NOT NULL,
  messageid text NOT NULL,
  endtoendid text NOT NULL,
  debtoraccountid text,
  creditoraccountid text,
  tenantid text NOT NULL,
  PRIMARY KEY (messageid, tenantid)
);

\connect configuration

BEGIN;

DELETE FROM tcs_config
WHERE tenant_id = 'DEFAULT' AND endpoint_path = '/DEFAULT/v1/wallet/wallet_transfer_v1';

INSERT INTO tcs_config
  (msg_fam, transaction_type, endpoint_path, version, content_type, tenant_id,
   created_by, status, publishing_status, schema, mapping)
VALUES (
  'wallet', 'wallet_transfer_v1', '/DEFAULT/v1/wallet/wallet_transfer_v1', 'v1',
  'application/json', 'DEFAULT', 'aml-up', 'deployed', 'active',
  '{
    "type": "object",
    "additionalProperties": false,
    "required": ["MsgId", "EndToEndId", "CreDtTm", "Amt", "Ccy", "Debtor", "Creditor"],
    "properties": {
      "MsgId": { "type": "string", "minLength": 1 },
      "EndToEndId": { "type": "string", "minLength": 1 },
      "CreDtTm": { "type": "string", "format": "date-time" },
      "Amt": { "type": "number", "exclusiveMinimum": 0 },
      "Ccy": { "type": "string", "pattern": "^[A-Z]{3}$" },
      "Debtor": {
        "type": "object",
        "additionalProperties": false,
        "required": ["EntityId", "AccountId"],
        "properties": {
          "EntityId": { "type": "string", "minLength": 1 },
          "AccountId": { "type": "string", "minLength": 1 }
        }
      },
      "Creditor": {
        "type": "object",
        "additionalProperties": false,
        "required": ["EntityId", "AccountId"],
        "properties": {
          "EntityId": { "type": "string", "minLength": 1 },
          "AccountId": { "type": "string", "minLength": 1 }
        }
      }
    }
  }',
  '[
    { "source": ["MsgId"], "destination": "transactionDetails.MsgId" },
    { "source": ["EndToEndId"], "destination": "transactionDetails.EndToEndId" },
    { "source": ["CreDtTm"], "destination": "transactionDetails.CreDtTm" },
    { "source": ["Amt"], "destination": "transactionDetails.Amt", "type": "number" },
    { "source": ["Ccy"], "destination": "transactionDetails.Ccy" },
    { "source": ["Debtor.AccountId"], "destination": "transactionDetails.source" },
    { "source": ["Creditor.AccountId"], "destination": "transactionDetails.destination" },
    { "source": ["CreDtTm"], "destination": "redis.creDtTm" },
    { "source": ["Debtor.EntityId"], "destination": "redis.dbtrId" },
    { "source": ["Debtor.AccountId"], "destination": "redis.dbtrAcctId" },
    { "source": ["Creditor.EntityId"], "destination": "redis.cdtrId" },
    { "source": ["Creditor.AccountId"], "destination": "redis.cdtrAcctId" }
  ]'
);

COMMIT;
