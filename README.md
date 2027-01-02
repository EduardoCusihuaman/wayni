# Wayni Progressive Delivery Lab

A local Kubernetes lab demonstrating [Flagger](https://flagger.app/) progressive delivery rollouts, validated end-to-end with [k6](https://k6.io/).

Terraform creates the cluster the same way it would in AWS: [Floci](https://github.com/floci-io/floci) emulates AWS on your machine and runs the EKS cluster as a real [K3s](https://k3s.io/).

```text
Docker -> Floci -> Terraform -> EKS (K3s) -> Istio, Flagger, the wallet, Tazama, GitLab, Argo CD
                            `-> SQS, Secrets Manager, Aurora, Valkey
```

## Quickstart

**Prerequisites:** Docker, Terraform 1.11+, kubectl, Helm, k6, jq, curl

Floci starts containers, so it gets access to the Docker socket, which means full control of Docker. It only listens on `127.0.0.1`. Nothing here needs an AWS account.

```bash
make doctor   # check toolchain
make demo     # full Blue/Green + Canary evidence
```

Or run setup once and pick scenarios:

```bash
make setup
make bluegreen
make canary
make preview     # optional
make rollback    # optional
```

Inspect or clean up: `make status`, `make clean`. Run `make` with no arguments to list every target.

The Istio Gateway is exposed at `http://127.0.0.1:8080`. Long Flagger waits stream `canary/transaction-api` status so progress stays visible.

## Scope

The lab exercises Flagger's progressive delivery controller against a single service, `transaction-api`. `ledger-service`, `receipt-worker`, and the queue stay on stable versions throughout - they keep the request path realistic, not participate in rollouts. One service end-to-end is enough to validate controller behavior; multi-service coordinated rollouts are an orchestration problem outside Flagger's contract.

### Blue/Green - `make bluegreen`

Flagger runs the full promotion: a healthy v2 candidate comes up, normal traffic continues on v1, and k6 drives load against `transaction-api-canary` via port-forward before promotion. Traffic is **not** mirrored - `POST /transactions` publishes to SQS, and a mirrored route would double-publish. The port-forward stands in for what would be a private synthetic runner or internal validation route in production.

Status path: `Initialized → Progressing → Promoting → Finalising → Succeeded`

### Canary - `make canary`

Flagger shifts traffic incrementally (25% → 50% → promote) and evaluates Prometheus metric gates at each step. k6 generates load through the Istio Gateway; the controller decides whether to advance, hold, or abort based on thresholds defined in the `Canary` resource (see [`docs/rollout-gates-and-slos.md`](./docs/rollout-gates-and-slos.md)). This is the scenario that exercises Flagger's analysis loop - Blue/Green only exercises the promotion mechanism.

Status path: `Initialized → Progressing 25 → Progressing 50 → Promoting → Finalising → Succeeded`

### Bonus scenarios

Extra evidence on top of the core path. Not required to validate the controller, but each shows a real capability worth seeing:

- **`make preview`** - Istio header routing (`x-release-track: preview`) to a parallel `transaction-api-preview` deployment. A pre-rollout validation pattern that lets specific traffic reach the candidate without involving the rollout controller.
- **`make rollback`** - A v2 candidate fails the metric gates under injected errors; Flagger aborts to `Failed` and v1 keeps serving. Makes the abort path explicit, complementing the success-path scenarios.

## Optional: AML extension - `make aml-up`

Stops a suspicious transfer before money moves, using [Tazama](https://github.com/tazama-lf). It does not change the core demo. See [docs/aml-extension.md](docs/aml-extension.md).

With it installed, `make gitops-up` adds GitLab and Argo CD, so the fraud team can change a rule through a merge request. Argo CD also takes over Tazama itself, from [`gitops/`](gitops). See [docs/rules-from-gitlab.md](docs/rules-from-gitlab.md).

The extension needs about 6 GB of memory for Docker, or 12 GB with GitLab. Tested on Linux (WSL2) with an Intel/AMD processor; the Tazama images do not exist for Apple chips.

## AWS infrastructure - `terraform/`

The network, EKS, Aurora, Valkey, SQS, keys and secrets. `make setup` applies it to the emulator; the code does not mention it, and it has never been applied to a real AWS account. See [terraform/README.md](terraform/README.md) for what is real in the lab, and [ADR-010](docs/decisions/ADR-010-floci-as-aws-emulator.md) for why Floci.

## Manual Walkthrough

To reproduce the demo step by step instead of running `make demo`, see [`docs/manual-flow.md`](./docs/manual-flow.md).

If you get lost:

```bash
make status
kubectl -n wayni get canary transaction-api -o wide
kubectl -n wayni describe canary transaction-api
make scenario-clean   # reset only scenario resources
make clean            # full teardown
```

## Reference

`make` from the repo root is the public API. Targets in `dev.mk` and `infra.mk` are maintainer diagnostics.

| Command          | Purpose                                                                          |
| ---------------- | -------------------------------------------------------------------------------- |
| `make doctor`    | Check required local tools                                                       |
| `make setup`     | Create the cluster with Terraform, install Prometheus/Istio/Flagger, deploy core |
| `make demo`      | Run Blue/Green + Canary evidence                                                 |
| `make bluegreen` | Re-run only the Blue/Green rollout                                               |
| `make canary`    | Re-run only the Canary rollout                                                   |
| `make preview`   | Optional header-routing evidence                                                 |
| `make rollback`  | Optional rollback evidence                                                       |
| `make status`    | Show current cluster state                                                       |
| `make cluster-stop` | Free the memory and keep everything; `make cluster-up` brings it back         |
| `make clean`     | Destroy the cluster and everything else Terraform created                        |

- Runtime baseline: [`docs/runtime-baseline.md`](./docs/runtime-baseline.md)
- Architecture: [`docs/architecture.md`](./docs/architecture.md)
- Gates & SLOs: [`docs/rollout-gates-and-slos.md`](./docs/rollout-gates-and-slos.md)
- ADRs: [`docs/decisions/`](./docs/decisions/)
