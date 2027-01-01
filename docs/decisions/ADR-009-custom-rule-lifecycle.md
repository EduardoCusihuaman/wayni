# ADR-009: Custom rules need their own lifecycle

**Status:** Draft. The problem is agreed; the solution is not decided yet.

## Context

A fraud rule has two parts that change at different times. The **program** is a container image that answers a question, such as "how many credits did this account receive?". The **configuration** holds the numbers used to decide, such as "three credits in one day". Fraud already changes the configuration in Git, with a simulation and an approval. This ADR is about the program.

The Tazama engine supports custom rules: `w01` is one. A rule is a Node package installed in the official `rule-executer`, and the engine runs it like any other.

The official Helmfile, at the commit pinned in [`versions.env`](../../deploy/tazama/versions.env), can also install a custom rule, but it treats it as part of the product. Every rule in `rules.enabled` shares:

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

## Current workaround

`w01` is installed outside the official Helmfile, as a separate Helm release that uses the official chart (see [`install.sh`](../../deploy/tazama/scripts/install.sh)). Its image uses the tag `:local`, so it has no real version yet.

## What a solution must do

- Give each custom rule its own version, replicas and rollback.
- Keep the official Helmfile and chart unmodified. Upgrading Tazama means changing a pinned commit and reviewing the difference.
- Not require publishing our rules again when Tazama changes. They must still be tested against the new engine.
- Keep changing a threshold as one merge request made by Fraud.
- Add a new rule in as few changes as possible. This is the most likely change once in production.
- Show in one place which rules are installed and in which version.

## Options to evaluate

1. **Fork the official Helmfile.** Full control, but every Tazama upgrade has to be merged by hand.
2. **Use the official list and tag our images with the Tazama version.** Nothing to maintain, but it keeps the problem above.
3. **Keep official rules in the official Helmfile and deploy ours from a small list of our own**, reusing the official chart. This is the preferred direction. A local render produced different versions and replicas per rule; it has not been deployed.

## Open questions

- Who writes the code of a new rule: Engineering on request, or Fraud with review?
- How does the image Fraud uses to simulate stay on the same rule versions as the cluster?
- When does `RULE_VERSION` change? It is part of the address the network map uses (`sub-rule-w01@1.0.0`), so changing it also needs a change from Fraud.

Rule Studio, a tool that ships with Tazama, is out of scope for now.
