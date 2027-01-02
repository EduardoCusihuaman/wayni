# ADR-008: Terraform for AWS resources

**Status:** Partly replaced by [ADR-010](ADR-010-floci-as-aws-emulator.md). Terraform is no longer optional: it creates the cluster, which used to be kind. What it covers and where it stops did not change.

## Context

The lab runs in kind and uses an emulator for SQS. That shows how releases and payments behave, but not what the same system would need in AWS.

## Decision

[`terraform/`](../../terraform/README.md) describes the AWS resources in one flat configuration. It is optional and is applied to MiniStack, inside the same kind cluster. The core demo does not need Terraform.

Terraform stops at the edge of AWS. Kubernetes manifests, Helm and Argo CD keep deploying what runs in the cluster.

## Consequences

- The queue and the wallet database password come from Terraform and are really used.
- EKS, Aurora and Valkey are only recorded by the emulator. This checks that the configuration is accepted, not that it performs or fails over.
- The dead-letter queue exists here although [ADR-005](ADR-005-no-saga-db-outbox-dlq.md) leaves it out of the core demo. There is still no replay tool.
- MiniStack moves from 1.3.25 to 1.6.6, the first version tested that accepts every resource.

## Alternatives considered

- **Let MiniStack create the cluster.** It can start a real K3s, but outside Kubernetes, with access to the Docker socket, and replacing a lab that already works.
- **Community modules for EKS, Aurora and the VPC.** A good choice for a platform team. Here they would hide the decisions worth reading.
- **Create the Kubernetes objects with Terraform too.** It would mix two owners for the same resources.
