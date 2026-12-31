package ledger

import (
	"context"
	"errors"
	"fmt"
	"os"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

// Runs only with LEDGER_TEST_DATABASE_URL; see "make test-postgres".
func newTestPostgresStore(t *testing.T) *PostgresStore {
	t.Helper()
	url := os.Getenv("LEDGER_TEST_DATABASE_URL")
	if url == "" {
		t.Skip("LEDGER_TEST_DATABASE_URL is not set")
	}
	store, err := NewPostgresStore(context.Background(), url)
	if err != nil {
		t.Fatalf("open store: %v", err)
	}
	t.Cleanup(store.Close)
	return store
}

func uniqueCommand() CreateEntryCommand {
	id := fmt.Sprintf("%d", time.Now().UnixNano())
	return CreateEntryCommand{OperationID: "op_" + id, Amount: 100.25, Currency: "ARS", IdempotencyKey: "idem-" + id}
}

func TestPostgresStorePostsOnceAcrossReplicas(t *testing.T) {
	replicas := []*PostgresStore{newTestPostgresStore(t), newTestPostgresStore(t), newTestPostgresStore(t)}
	command := uniqueCommand()

	var created atomic.Int32
	var wg sync.WaitGroup
	for i := range 30 {
		wg.Go(func() {
			result, err := replicas[i%len(replicas)].CreateEntry(context.Background(), command)
			if err != nil {
				t.Errorf("create entry: %v", err)
				return
			}
			if !result.Replay {
				created.Add(1)
			}
		})
	}
	wg.Wait()

	if created.Load() != 1 {
		t.Fatalf("expected one posting, got %d", created.Load())
	}
}

func TestPostgresStoreRejectsConflicts(t *testing.T) {
	store := newTestPostgresStore(t)
	command := uniqueCommand()
	if _, err := store.CreateEntry(context.Background(), command); err != nil {
		t.Fatalf("create entry: %v", err)
	}

	otherAmount := command
	otherAmount.Amount = 200
	otherKey := command
	otherKey.IdempotencyKey += "-other"
	for name, conflicting := range map[string]CreateEntryCommand{"same key": otherAmount, "same operation": otherKey} {
		if _, err := store.CreateEntry(context.Background(), conflicting); !errors.Is(err, ErrIdempotencyConflict) {
			t.Errorf("%s: expected idempotency conflict, got %v", name, err)
		}
	}
}
