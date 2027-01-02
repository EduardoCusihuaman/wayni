# Runtime Baseline

Measured on January 2, 2027 from a fresh clone, with nothing running, on WSL2 with 8 CPUs and 24 GB of memory. Times depend on the network and on what Docker already has. These are baselines, not guarantees.

| Command | Time | Notes |
| --- | ---: | --- |
| `make demo` | 20 min | Creates the cluster with Terraform, then Blue/Green and Canary. About 13 min if the cluster exists |
| `make preview` | 20 s | |
| `make rollback` | 3 min | |
| `make verify` | 3 min | |
| `make aml-up` | 23 min | Mostly downloads |
| `make aml-demo` | 32 s | |
| `make aml-demo-failure` | 55 s | |
| `make aml-test` | 7 min | 19 tests |
| `make gitops-up` | 23 min | Mostly downloads |
| `make gitops-demo` | 12 min | |
| `make gitops-down` | 2 min | |
| `make aml-down` | 2 min | |
| `make clean` | 2.5 min | Terraform destroys its 57 resources |

## Timing Drivers

| Priority | Area | Current Cost | Why It Costs Time |
| ---: | --- | ---: | --- |
| 1 | Blue/Green analysis | 270s candidate load plus promotion/finalization | `make bluegreen` lets Flagger own a full promotion while k6 sends isolated traffic to `transaction-api-canary` through a local port-forward. |
| 2 | Canary load | 180s minimum | `canary-load` forces `LOAD_DURATION=180s` so Flagger has enough Prometheus samples to promote reliably from a cold cluster. |
| 3 | Rollback load and recovery | 90s load plus 45s recovery pause | The recovery pause avoids validating while Flagger is still withdrawing broken candidate endpoints. |
| 4 | Flagger analysis windows | Fixed 30s intervals | Blue/Green, Canary, and rollback decisions wait for Prometheus-backed Flagger analysis rather than only client-side k6 success. |
| 5 | Setup | Several minutes | Terraform creates the cluster, then images are built and loaded, and Prometheus, Istio and Flagger are installed. |
| 6 | Preview | Around 15s | Mostly rollout wait plus one route validation pass. |

## Reliability Fixes Found While Timing

| Issue | Symptom | Fix |
| --- | --- | --- |
| Preview route propagation | Validation can start before the gateway sends traffic to the new pods, and the first request gets a `503`. | `make preview` waits for both deployments and for a first good answer, then validates normal v1 plus header-routed v2 traffic with k6. |
| Canary route readiness race | Initial k6 traffic received ingress `404` non-JSON responses. | Added `canary-wait-ready` before starting canary traffic. |
| Stale Flagger resources | Reruns could inherit previous canary state. | `canary-clean` now removes Flagger-managed canary routing resources before redeploying. |
| Blue/Green ownership split | Manual Blue/Green routing would compete with Flagger-managed Istio resources. | `make bluegreen` uses a Flagger `Canary` with `analysis.iterations` and external k6 synthetic traffic via `kubectl port-forward`; no manual Green service route is part of the core flow. |
| Healthy canary Prometheus gap | Early Flagger intervals could report `transaction-api-canary-request-rate` as `0.00` despite successful k6 traffic while Prometheus discovered and scraped the candidate pod. | Healthy canary uses a 180s load, two-minute Prometheus windows, and `threshold: 4`; k6 also requires at least one tagged `canary_promotion_responses{version:v2}` sample. |
| Rollback endpoint withdrawal race | k6 could see transient non-JSON `503 no healthy upstream` responses from Istio while Flagger aborted the broken candidate. | Rollback uses `ROLLBACK_LOAD_DURATION=90s`, `ROLLBACK_RECOVERY_SLEEP_SECONDS=45`, and allows only that specific mesh transition response while existing `http_req_failed` and `checks` thresholds bound repeated occurrences. |
| Makefile dry-run mutation risk | `make -n rollback` executed a long mutating shell line. | Split the recursive `$(MAKE) canary-wait-ready` call onto its own recipe line. |
| Blue/Green port-forward lifetime | Splitting `bluegreen-candidate-load` before k6 caused the shell `EXIT` trap to kill `kubectl port-forward` before traffic started, producing `connection refused` and `transaction-api-canary-request-rate 0.00 < 1`. | Keep candidate k6 in the same shell as the port-forward and wait after cleanup so the expected port-forward shutdown stays quiet. |
| Blue/Green candidate scrape window | Short candidate load could finish before Flagger saw enough Prometheus samples; overly long load could continue after promotion removed the candidate service. | `BLUEGREEN_LOAD_DURATION=270s` keeps candidate traffic alive across analysis windows without outliving the Flagger promotion. |

## Optimization Notes

Do not shorten the Blue/Green or Canary load durations without rerunning the full flow. Shorter loads were less reliable from a cold start because Flagger/Prometheus occasionally missed the candidate request-rate sample.
