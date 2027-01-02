# Changing a rule from GitLab

Optional, on top of the [AML extension](aml-extension.md). Fraud changes a rule in GitLab, the merge request shows what it improves and what it breaks, and after the merge the wallet behaves differently. Everything runs in the same kind cluster.

```bash
make gitops-up       # needs make aml-up; the first run downloads several GB (24 minutes here)
make gitops-demo     # the whole story, about 15 minutes
make gitops-status   # the package Git asks for against the one Tazama uses
make gitops-down     # removes GitLab and Argo CD with their data
```

Open GitLab at <http://gitlab.wayni.127.0.0.1.nip.io:8080> and Argo CD at <http://argocd.wayni.127.0.0.1.nip.io:8080>; `make gitops-passwords` shows the users. [nip.io](https://nip.io) is a public DNS service that resolves those names to your own machine. Without internet, or if your network blocks it, add this line to the hosts file:

```text
127.0.0.1 gitlab.wayni.127.0.0.1.nip.io argocd.wayni.127.0.0.1.nip.io
```

Any other name on port 8080 reaches the wallet.

Argo CD follows two sources. The rules come from the local GitLab, as described below. Tazama itself comes from [`gitops/`](../gitops), on the `main` branch of this repository on GitHub, where each folder is an application. To deploy your own fork, change the three URLs in `gitops/apps.yaml` and push.

`make gitops-down` leaves Tazama running; run it before `make aml-down`.

Tested on Linux (WSL2) with an Intel/AMD processor. Docker needs about 12 GB for everything, or 6 GB for the AML extension alone. Not tested on macOS: the Tazama images only exist for Intel/AMD, so Apple chips would emulate them, and some scripts use Linux options.

## How a change reaches the wallet

1. Caro (Developer) edits `rules/w01.json` in `fraude/tazama-reglas` and opens a merge request.
2. The `casos-de-fraude` job starts a whole Tazama inside one pod, runs the cases with the current and the proposed package, and comments the result. A failed mandatory case blocks the merge.
3. Her boss (Maintainer) merges. Nobody can push to `main`, and Caro cannot merge.
4. The `entregar` job gives the package its number and writes it to the `entregas` branch.
5. Argo CD sees the branch and runs a Job that loads and activates the package. If it fails, the previous package stays.

Reverting the merge request goes back: the old package is activated again and no number is reused.

## Where things are

| Path | Content |
| --- | --- |
| `deploy/gitlab/` | GitLab, runner, users and permissions |
| `deploy/gitlab/tazama-reglas/` | Initial content of the project; afterwards GitLab is the source |
| `deploy/argocd/` | Argo CD, its Helmfile plugin and the application that follows `entregas` |
| `gitops/` | What Argo CD installs from GitHub |
| `deploy/tazama/ci/` | The `tazama-ci` image, built from the official Tazama images |
| `tests/aml/fraud-demo.mjs` | The story, with each user's own token |

## Limits

- Without a paid license, whoever can merge can also approve their own change.
- The checks run from the merge request's own branch. A change to `ci/` or `.gitlab-ci.yml` can weaken them, so the reviewer has to look at those files.
- Argo CD does not notice a package activated by hand, outside Git. `make gitops-status` does.
- `tazama-ci` starts from an empty database. It tests the cases, not real traffic.
