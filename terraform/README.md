# AWS infrastructure

The AWS side of the wallet and Tazama: network, EKS, Aurora, Valkey, SQS, encryption keys and secrets. One flat configuration, without modules.

`make setup` applies it to [Floci](https://github.com/floci-io/floci), an AWS emulator that runs on your machine, and the lab runs on the cluster it creates. **It has never been applied to a real AWS account.**

## Try it

You need Terraform 1.11 or later. The checks need nothing else:

```bash
make terraform-check
```

With Docker running:

```bash
make cluster-up       # 57 resources, the cluster included; run it again after a change
make terraform-plan   # what the next one would change
make clean            # destroys everything
```

## What is real in the lab

| Resource         | In the lab                                                                                     |
| ---------------- | ---------------------------------------------------------------------------------------------- |
| EKS              | A real Kubernetes API (K3s). Everything in the lab runs there.                                  |
| Node groups      | One container plays all the nodes, without their labels or taints. It shows no isolation.       |
| SQS              | Works. The wallet sends its receipts through this queue.                                        |
| Secrets Manager  | Works. With the AML extension, it holds the password of the wallet database.                    |
| Aurora, Valkey   | Real PostgreSQL and Valkey containers, without replicas or failover. Tazama does not use them yet: it still has its own inside the cluster. |
| Network, IAM     | Created, but they do not block anything. The pods use fixed test keys instead of their roles.   |

## Files

| File           | Contents                                                       |
| -------------- | -------------------------------------------------------------- |
| `network.tf`   | VPC across three zones                                         |
| `eks.tf`       | Private cluster, with separate nodes for the wallet and Tazama |
| `databases.tf` | Aurora PostgreSQL and Valkey for Tazama                        |
| `queues.tf`    | Receipts queue, its dead-letter queue, and who can use them    |
| `secrets.tf`   | Encryption key and generated passwords                         |
| `lab.tfvars`   | What differs in the emulator                                   |

The emulator and the scripts that connect it are in [`deploy/cluster/`](../deploy/cluster/README.md).

## Decisions

- **Terraform creates AWS resources; it does not deploy applications.** Helm, Kustomize and Argo CD do that.
- **The code does not mention the emulator.** `deploy/cluster/lib.sh` sets `AWS_ENDPOINT_URL`, and `account_id` stops Terraform if it reaches any other account.
- **Passwords never reach the state.** They are ephemeral values written directly to Secrets Manager. To rotate them, increase `password_version`, then run `make cluster-up` and `make aml-deploy`.
- **Tazama has its own database and nodes**, so a peak in its rules does not slow the wallet down.

Rotating the password restarts the wallet. Until the last old pod is replaced, a payment that needs a new database connection can fail with `500`; the client can retry it with the same idempotency key.

## Before using it in AWS

- Store the state in S3, with `use_lockfile = true`.
- Run Terraform with a role from CI, and review every plan.
- If the network or the cluster already exist, read them with `data` sources instead of creating them.
- Give `transaction-api` and `receipt-worker` their own service accounts. The manifests use the default one, and the permissions are tied to those names.
- Sync the secrets into the cluster, for example with External Secrets.
- Add monitoring, alarms and long-term storage. They are not included.
- Check sizes and costs: three NAT gateways, six nodes and two Aurora instances run all the time.
