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

The first `make aml-up` downloads many images: it took 23 minutes here, with long stretches without output.

Never run a full `helmfile sync` by hand: it drops what is in `gitops/tazama/overrides/`. Use `make aml-install`.

## Change what is installed

[`gitops/tazama/`](../gitops/tazama) holds our differences from the official Tazama, and nothing else. Why: [ADR-009](decisions/ADR-009-custom-rule-lifecycle.md).

| To | Edit |
| --- | --- |
| Release a new version of `w01` | `version` in `deploy/tazama/rule/package.json` and `tag` in `overrides/rule-w01.yaml` |
| Change its replicas | `replicaCount` in `overrides/rule-w01.yaml` |
| Upgrade Tazama | `upstream.env` and `tazamaVersion` in `values.yaml` |

`make tazama-diff` shows what would change. Then run `make aml-install`, or push to `main` if Argo CD is installed. A new image has to be in the cluster first: `make tazama-images` builds and loads it, together with the one Fraud simulates with.

The first payments a new rule pod evaluates can take more than a second. On a busy machine some may get `503` and need a retry.

## If NATS goes down

Its pod comes back, but Tazama may not reconnect: everything says `Running` and every payment answers `503`. [ADR-011](decisions/ADR-011-nats-in-kubernetes.md) explains why. Restart its services:

```bash
kubectl -n tazama rollout restart deployment
deploy/tazama/scripts/restrictions.sh reload   # Valkey restarted too, and it was empty
```

## After restarting Docker or the computer

Everything comes back on its own, without a command. With GitLab it takes about 17 minutes, because every pod starts at once. Then load the blocked accounts again: Valkey keeps them in memory, and nothing is paid until they are there.

```bash
deploy/tazama/scripts/restrictions.sh reload
```

To stop the lab on purpose, use `make cluster-stop`; `make cluster-up` brings it back.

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
| `gitops/tazama/` | Pinned Tazama version, installed rules and our overrides |
| `deploy/tazama/` | Scripts, message, rule code and packages |
| `deploy/app/overlays/aml/` | Three replicas, PostgreSQL, gateway and callback policy |
| `services/transaction-api/src/risk/` | Client, callback, repository, listener and history reporter |
| `tests/aml/` | Narrated demo (`demo.mjs`), scenarios and failures against the cluster |

`make test-postgres` checks the coordination between replicas without a cluster.

Fraud can also change the rules from GitLab: see [rules-from-gitlab.md](rules-from-gitlab.md).
