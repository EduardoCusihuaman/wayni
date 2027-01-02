# ADR-009: Custom rules need their own lifecycle

**Status:** Accepted for the lab. The open questions at the end are still open.

## Context

A fraud rule has two parts that change at different times. The **program** is a container image that answers a question, such as "how many credits did this account receive?". The **configuration** holds the numbers used to decide, such as "three credits in one day". Fraud already changes the configuration in Git, with a simulation and an approval. This ADR is about the program.

The Tazama engine supports custom rules: `w01` is one. A rule is a Node package installed in the official `rule-executer`, and the engine runs it like any other.

The official Helmfile, at the commit pinned in [`upstream.env`](../../gitops/tazama/upstream.env), can also install a custom rule, but it treats it as part of the product. Every rule in `rules.enabled` shares:

- one image tag, `global.tazamaVersion`;
- one registry, `rules.imageRegistry`;
- one replica count, `replicas.rules`;
- a fixed `RULE_VERSION` of `4.0.0`.

This works for the rules Tazama releases together. It does not work for rules that we write and release ourselves.

## Problem

We need to run our own rules in a critical payment flow, with images from a registry we control. The official Helmfile gives all of them the version of Tazama, so we cannot fix, deploy or roll back one rule on its own.

| Situation | What happens |
|---|---|
| We fix a bug in `w01` | We must overwrite `rule-w01:4.0.0`. The manifest does not change, so nothing is deployed and nobody can tell which build is running |
| Tazama moves to `4.1.0` | Every custom rule must be published again as `4.1.0`, even if its code did not change |
| We need to roll back only `w01` | We cannot: the version belongs to every rule |

**How do we give our rules their own lifecycle without forking Tazama?**

Mirroring the official images in our registry is needed anyway, because a payment flow should not depend on a public registry. It does not solve this problem: the shared tag remains.

## What a solution must do

- Give each custom rule its own version, replicas and rollback.
- Keep the official Helmfile and chart unmodified. Upgrading Tazama means changing a pinned commit and reviewing the difference.
- Not require publishing our rules again when Tazama changes. They must still be tested against the new engine.
- Keep changing a threshold as one merge request made by Fraud.
- Add a new rule in as few changes as possible. This is the most likely change once in production.
- Show in one place which rules are installed and in which version.

## Decision

Use the official Helmfile for every release, ours included, and keep only our differences as small files next to it.

```text
gitops/tazama/
  upstream.env                  the pinned commit of the official Helmfile
  values.yaml                   official settings we change, and the list of installed rules
  overrides/rule-w01.yaml       version, replicas and address of our rule
  overrides/event-director.yaml one file per release we adjust
```

Helmfile can select one release and add values to it. [`render.sh`](../../deploy/tazama/scripts/render.sh) renders the official releases as they are, and each release in `overrides/` with its file on top. A custom rule therefore inherits every variable and startup check that Tazama maintains, and we own about ten lines per rule.

Argo CD runs that script as a plugin and applies the result. It always renders everything, so a partial sync cannot drop an override. Passwords come from a Secret and the rendered YAML is not stored in Git.

## Consequences

- A fix in `w01` is a new image tag in one file. Only `w01` restarts, and reverting the commit brings the old version back.
- Upgrading Tazama is changing the commit and reading `make tazama-diff`. Our rules are not published again, but they must be tested against the new engine.
- We still depend on names we do not own: the releases, `image`, `replicaCount` and `env`. Helm ignores an unknown value without warning, so the render looks for each override in the result and fails if it is missing.
- A breaking change upstream can still cost work. This keeps our part small; it does not prevent the change.
- Argo CD does not prune or self-heal here: removing a database must not depend on a commit. It can still undo a manual change once after each commit, even one that does not touch Tazama. The failure tests pause it with the `skip-reconcile` annotation.
- Whoever can push to `gitops/` or to the render script decides what runs in the cluster.

## Measured in the lab

- Argo CD took over the running installation without restarting a pod.
- A commit that changed the tag and replicas of `w01` was applied in 75 seconds, and its revert in 60. No other workload changed.
- During that test 4 of 1,158 payments got `503 RISK_UNAVAILABLE`. Nothing was paid without a decision. Repeating the rollout by hand gave no failures in 4,974 payments, but the slowest took 1.4 s and the wallet gives up at 1.5 s. The likely cause is that a new pod answers its first messages slowly on a busy machine.

## Alternatives considered

- **Fork the official Helmfile.** Full control, but every upgrade has to be merged by hand.
- **Use the official list and tag our images with the Tazama version.** Nothing to maintain, but it keeps the problem.
- **Our own Helmfile over the official chart.** Independent versions, but we would copy about 20 variables that Tazama already maintains.
- **Commit the rendered YAML.** Easy to review, at the cost of about 7,500 generated lines, with passwords in several objects that are not Secrets.

Per-rule overrides in the official Helmfile would make these files unnecessary. Proposing that upstream is a good next step.

## Open questions

- Who writes the code of a new rule: Engineering on request, or Fraud with review?
- `RULE_VERSION` is part of the address the network map uses (`sub-rule-w01@1.0.0`). Changing it needs both versions installed for a while, a change from Fraud, and a change in `RISK_EXPECTED_RULES` in the wallet, which otherwise stops paying. Not tested.
- The image Fraud simulates with (`tazama-ci`) now contains the same rule image as the cluster, but someone has to build it again after a change.
- There is no image registry in the lab: images are copied into the node. A real installation needs one, with a copy of the official images.

Rule Studio, a tool that ships with Tazama, is out of scope for now.
