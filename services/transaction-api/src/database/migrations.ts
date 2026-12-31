export const MIGRATIONS = `
CREATE TABLE IF NOT EXISTS transfers (
  idempotency_key text PRIMARY KEY,
  fingerprint text NOT NULL,
  operation_id text NOT NULL UNIQUE,
  transaction_id text NOT NULL,
  command_id text NOT NULL,
  amount numeric NOT NULL,
  currency text NOT NULL,
  debtor_account text,
  creditor_account text,
  ledger_attempted_at timestamptz,
  ledger_entry_id text,
  ledger_posted_at timestamptz,
  receipt_command jsonb,
  accepted_response jsonb,
  history_status text NOT NULL DEFAULT 'none'
    CHECK (history_status IN ('none', 'pending', 'reported')),
  history_attempts integer NOT NULL DEFAULT 0,
  history_retry_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS transfers_history_pending
  ON transfers (ledger_posted_at) WHERE history_status = 'pending';

CREATE TABLE IF NOT EXISTS risk_evaluations (
  evaluation_id text PRIMARY KEY,
  operation_id text NOT NULL REFERENCES transfers (operation_id),
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'approved', 'rejected', 'invalid', 'expired')),
  restrictions_generation text NOT NULL,
  opened_by text NOT NULL,
  opened_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  decided_by text,
  decided_at timestamptz,
  decision jsonb
);

CREATE UNIQUE INDEX IF NOT EXISTS risk_evaluations_one_pending
  ON risk_evaluations (operation_id) WHERE status = 'pending';

CREATE INDEX IF NOT EXISTS risk_evaluations_operation
  ON risk_evaluations (operation_id, opened_at DESC);
`;
