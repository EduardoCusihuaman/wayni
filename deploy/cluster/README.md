# Local cluster

Docker runs two containers from [`compose.yaml`](compose.yaml): the AWS emulator and a small proxy. Terraform creates the rest, and Floci runs the EKS cluster as another container with K3s inside.

```text
127.0.0.1:8080   proxy -> Istio, NodePort 30080 in the node
127.0.0.1:14566  Floci, the AWS API (change it with FLOCI_PORT)
127.0.0.1:65xx   the Kubernetes API, context "wayni-local"
```

| Script | What it does |
| --- | --- |
| `cluster.sh up` | Starts the emulator, runs `terraform apply` and connects `kubectl` (`make cluster-up`) |
| `cluster.sh plan` | Shows what the next `up` would change (`make terraform-plan`) |
| `cluster.sh stop` | Stops everything and keeps the data; `up` brings it back (`make cluster-stop`) |
| `cluster.sh down` | Runs `terraform destroy` and deletes every container, volume and network of the lab (`make clean`) |
| `load-images.sh IMAGE...` | Copies local images into the node, because the lab has no registry |
| `lib.sh` | Functions and settings that the other scripts share |

Each demo, step by step: [`docs/manual-flow.md`](../../docs/manual-flow.md).

## Notes on the demos

`make demo` is the core demo flow: setup, Flagger-owned Blue/Green promotion, then a healthy Flagger Canary promotion. Blue/Green keeps normal Istio Gateway traffic on Blue v1 while external k6 sends synthetic traffic to Green v2 through a local port-forward to `transaction-api-canary`; Canary uses external k6 load while Flagger progressively shifts Gateway traffic.

The canary overlay scrapes the candidate pod directly with a `PodMonitor` and fail-closed MetricTemplates. This keeps missing candidate samples or stale primary samples from being interpreted as a healthy rollout.

k6 traffic tests are wrapped by the public demo targets. The direct `k6-*` targets are available for diagnostics and dashboard export into `reports/`, which is ignored by git. Defaults are intentionally small for one machine. Increase `LOAD_RATE`, `LOAD_DURATION`, `BLUEGREEN_LOAD_DURATION`, `ROLLBACK_LOAD_DURATION`, `LOAD_PRE_ALLOCATED_VUS`, and `LOAD_MAX_VUS` only for heavier diagnostic traffic.

Rollback dashboard metrics are k6 client-side evidence. `rollback_load_202_responses` confirms stable traffic, `rollback_load_500_responses` confirms the broken candidate was reached, and `rollback_out_of_contract_status == 0` confirms no status outside `202`/`500` appeared during the failure window.

Without app-level shutdown code or `preStop`, zero transient 503s during termination cannot be guaranteed. The `transaction-api` manifest keeps the lab at 1 replica and uses an infrastructure-only mitigation: `terminationGracePeriodSeconds: 45` plus Istio `terminationDrainDuration: 15s` to reduce the window where terminating candidate endpoints receive traffic.

`make rollback` generates failure-window traffic, waits for `canary/transaction-api` to reach `Failed`, and performs the final v1 recovery check.
