# AML extension

Optional. Why it is built this way: [ADR-007](decisions/ADR-007-optional-aml-extension.md). All data is synthetic.

## Run it

Needs the core lab tools plus `helmfile` 1.10.0 or newer, `git`, `jq`, `openssl` and `node`, and about 6 GB of free memory.

```bash
make aml-up     # core infrastructure, Tazama, and three transaction-api replicas
make aml-demo   # five cases, showing decision, rule, replicas and postings
make aml-demo-failure   # stops the rule: nothing is paid without a decision
make aml-test   # every scenario; restarts pods and takes about 7 minutes
make aml-down   # back to the core app; volumes, secrets and .tazama/ are kept
```

Never run a full `helmfile sync` by hand: it resets the three releases this lab overrides. Use `make aml-install`.

## Operate it

```bash
deploy/tazama/scripts/restrictions.sh block ACCOUNT "reason"
deploy/tazama/scripts/restrictions.sh reload            # after any Valkey restart
deploy/tazama/scripts/activate-package.sh 1.1.0         # change the threshold; 1.0.0 goes back
```

Each decision stores the package that produced it:

```sql
SELECT operation_id, status, opened_by, decided_by, decision FROM risk_evaluations;
```

Metrics: `risk_evaluations_total{outcome,reason}`, `risk_evaluation_duration_seconds`, `risk_callbacks_total{outcome}`, `risk_history_reports_total{status}` and `risk_listener_connected`.

Do not run the failure scenarios during a canary: Flagger counts their 503 responses as errors.

## Where things are

| Path | Content |
| --- | --- |
| `deploy/tazama/` | Pinned versions, scripts, message, rule and packages |
| `deploy/app/overlays/aml/` | Three replicas, PostgreSQL, gateway and callback policy |
| `services/transaction-api/src/risk/` | Client, callback, repository, listener and history reporter |
| `tests/aml/` | Narrated demo (`demo.mjs`), scenarios and failures against the cluster |

`make test-postgres` checks the coordination between replicas without a cluster.

Fraud can also change the rules from GitLab: see [rules-from-gitlab.md](rules-from-gitlab.md).
