# ADR-007: Optional pre-payment AML control with Tazama

## Context

[ADR-005](ADR-005-no-saga-db-outbox-dlq.md) keeps the core lab free of databases. Showing that a suspicious transfer is stopped **before** money moves needs state that survives a pod and is shared by every replica.

## Decision

Add Tazama as an extension that is off by default. The core lab still runs in memory; PostgreSQL is used only when `DATABASE_URL` is set, and the control only when `RISK_MODE` is `observe` or `prevent`.

- The client lives in `transaction-api`, because that is what decides whether to call the ledger.
- Evaluations use our own message, `wallet_transfer_v1`, sent through DEMS. The 4.0.0 Typology Processor discards `pacs.008` results.
- Rule `w01` is ours: rules 901 and 902 only accept `pacs.002`, which describes a payment already made.
- Results arrive through the official REST relay, at any replica. PostgreSQL stores the decision and `LISTEN/NOTIFY` wakes the replica that waits. Notifications can be lost, so it also rereads every 500 ms and after reconnecting.
- Tazama is installed from its official Helmfile at a pinned commit, without a fork.

A transfer is paid only with `NALT`, for this attempt, before its deadline, with every expected rule present and successful, and with the Fraud restrictions loaded in Valkey. `ALRT` answers `403 TRANSFER_REJECTED`. Anything else answers `503 RISK_UNAVAILABLE`, which is not a fraud verdict and can be retried with the same key.

Once the ledger has been called, the operation is always completed with the same `operation_id` and is not evaluated again: the posting may already exist.

## Consequences

- Payments depend on Tazama: if it is down, nothing is paid in `prevent`.
- The relay delivers once. A lost result expires and the client retries.
- Event Flow reads only Valkey, so an empty Valkey would let a blocked account through. `restrictions.sh reload` leaves a marker tied to the Valkey process; without it nothing is paid. **Reload after every Valkey restart.**
- The relay never renews its token, so the callback does not check it. Istio admits only the relay's service account.
- The rules are for demonstration. They flag any account with several recent credits, including a legitimate merchant.
- Both databases run with `fsync=off` in the lab, because local disks can take 200 ms per sync. Never do this in production.

## Production evolution

`LISTEN` needs a direct connection to the Aurora writer: set `DATABASE_LISTEN_URL`, since RDS Proxy and transaction-mode PgBouncer do not support it. Not tested here.
