package ledger

import (
	"context"
	"errors"
	"fmt"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

// Serializes the migration when several replicas start together.
const migrationLock = 720402

const migration = `
CREATE TABLE IF NOT EXISTS ledger_entries (
  idempotency_key text PRIMARY KEY,
  fingerprint     text NOT NULL,
  ledger_entry_id text NOT NULL,
  operation_id    text NOT NULL UNIQUE,
  amount          double precision NOT NULL,
  currency        text NOT NULL,
  status          text NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now()
)`

// PostgresStore keeps entries across restarts and shares them between replicas.
type PostgresStore struct {
	pool *pgxpool.Pool
}

func NewPostgresStore(ctx context.Context, url string) (*PostgresStore, error) {
	pool, err := pgxpool.New(ctx, url)
	if err != nil {
		return nil, fmt.Errorf("open ledger database: %w", err)
	}

	store := &PostgresStore{pool: pool}
	if err := store.migrate(ctx); err != nil {
		pool.Close()
		return nil, fmt.Errorf("migrate ledger database: %w", err)
	}
	return store, nil
}

func (s *PostgresStore) Close() { s.pool.Close() }

func (s *PostgresStore) Ping(ctx context.Context) error { return s.pool.Ping(ctx) }

func (s *PostgresStore) migrate(ctx context.Context) error {
	return pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, "SELECT pg_advisory_xact_lock($1)", migrationLock); err != nil {
			return err
		}
		_, err := tx.Exec(ctx, migration)
		return err
	})
}

func (s *PostgresStore) CreateEntry(ctx context.Context, command CreateEntryCommand) (Result, error) {
	if err := command.Validate(); err != nil {
		return Result{}, err
	}

	// Without a conflict target, a repeated operation_id under another key is
	// also a conflict: an operation is never posted twice.
	tag, err := s.pool.Exec(ctx, `
		INSERT INTO ledger_entries
		  (idempotency_key, fingerprint, ledger_entry_id, operation_id, amount, currency, status)
		VALUES ($1, $2, $3, $4, $5, $6, 'created')
		ON CONFLICT DO NOTHING`,
		command.IdempotencyKey, command.Fingerprint(), newLedgerEntryID(command.OperationID),
		command.OperationID, command.Amount, command.Currency)
	if err != nil {
		return Result{}, fmt.Errorf("insert ledger entry: %w", err)
	}

	var entry Entry
	var fingerprint string
	err = s.pool.QueryRow(ctx, `
		SELECT fingerprint, ledger_entry_id, operation_id, amount, currency, status, created_at
		FROM ledger_entries WHERE idempotency_key = $1`, command.IdempotencyKey).
		Scan(&fingerprint, &entry.LedgerEntryID, &entry.OperationID, &entry.Amount,
			&entry.Currency, &entry.Status, &entry.CreatedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return Result{}, ErrIdempotencyConflict
	}
	if err != nil {
		return Result{}, fmt.Errorf("read ledger entry: %w", err)
	}
	if fingerprint != command.Fingerprint() {
		return Result{}, ErrIdempotencyConflict
	}

	entry.CreatedAt = entry.CreatedAt.UTC()
	return Result{Entry: entry, Replay: tag.RowsAffected() == 0}, nil
}
