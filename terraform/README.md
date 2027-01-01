# AWS infrastructure

The AWS side of the wallet and Tazama: network, EKS, Aurora, Valkey, SQS, encryption keys and secrets. One flat configuration, without modules.

It has only been applied to [MiniStack](https://ministack.org), the AWS emulator that runs inside the local kind cluster. **It has never been applied to a real AWS account.**

## Try it

You need Terraform 1.11 or later. The checks need nothing else:

```bash
make terraform-check
```

With the lab running (`make setup`, and optionally `make aml-up`):

```bash
make terraform-up       # creates 57 resources and moves the wallet to them
make terraform-status
make terraform-down     # moves the wallet back and destroys them
```

## What is real in the lab

| Resource                  | In the lab                                                                    |
| ------------------------- | ----------------------------------------------------------------------------- |
| SQS                       | Works. The wallet sends its receipts through this queue.                      |
| Secrets Manager           | Works. With the AML extension, it holds the password of the wallet database.  |
| EKS, Aurora, Valkey, VPC  | MiniStack records them, but nothing runs behind. The lab still uses kind.     |
| IAM permissions           | Created, but MiniStack does not enforce them.                                 |

## Files

| File           | Contents                                                       |
| -------------- | -------------------------------------------------------------- |
| `network.tf`   | VPC across three zones                                         |
| `eks.tf`       | Private cluster, with separate nodes for the wallet and Tazama |
| `databases.tf` | Aurora PostgreSQL and Valkey for Tazama                        |
| `queues.tf`    | Receipts queue, its dead-letter queue, and who can use them    |
| `secrets.tf`   | Encryption key and generated passwords                         |
| `lab.tfvars`   | What differs in the emulator                                   |
| `lab.sh`       | Connects the result to the kind cluster                        |

## Decisions

- **Terraform creates AWS resources; it does not deploy applications.** The outputs are what the cluster needs to know. In the lab, `lab.sh` passes them on.
- **The code does not mention the emulator.** `lab.sh` sets `AWS_ENDPOINT_URL`, and `account_id` stops Terraform if it reaches any other account.
- **Passwords never reach the state.** They are ephemeral values written directly to Secrets Manager. To rotate them, increase `password_version`.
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
