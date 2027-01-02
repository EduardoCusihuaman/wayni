# ADR-010: Floci as the AWS emulator, and the cluster inside it

**Status:** Accepted for the lab. Replaces MiniStack and kind.

## Context

The lab had the order backwards. kind created the cluster by hand, and the AWS emulator ran as a pod inside it. Terraform described an EKS cluster that nobody used, because an emulator cannot create the cluster it is running in.

We want the same order as in AWS: first the cloud, then Terraform, then a cluster with everything in it.

```text
before   kind -> MiniStack (a pod) <- Terraform describes an EKS nobody uses
now      Docker -> Floci <- Terraform creates the EKS -> everything runs there
```

So the emulator has to run a **real Kubernetes** behind EKS, and the cluster has to survive a restart of the computer.

## What we compared

The same Terraform, 57 resources, without changes, on a clean Debian 13 virtual machine with 6 CPUs and 7 GB of memory. January 2027.

| | MiniStack 1.6.6 | Floci 2.8.0 | AWS Emulator 1.0.1538 |
|---|---|---|---|
| Who makes it | Community, MIT | Community, MIT | AWS, CC0 |
| Accepts our Terraform | Yes, after raising a 10 s Docker timeout | Yes | All but Aurora PostgreSQL 18, which AWS does offer |
| Plan after applying | No changes | No changes | No changes |
| Kubernetes behind EKS | Real K3s | Real K3s | Simulated: no StatefulSets or CRDs, so no Istio or Argo CD |
| Aurora and Valkey | Real containers | Real containers | Simulated |
| After restarting the emulator | **Deletes the cluster** and still reports it `ACTIVE` | No pod restarted | Keeps nothing, by design |
| After a power cut | Not tested | The wallet came back in 7.5 minutes | Not tested |
| Wallet payments | Deployed, payment not verified | Worked | Not possible |

With its default settings, MiniStack also reported an `ACTIVE` cluster that did not exist, because K3s had taken longer than 10 seconds to start. Terraform ended without errors.

LocalStack was left out because its EKS needs a paid plan.

## Decision

Use **Floci, pinned to an exact version**. Terraform creates the cluster and it is the only one in the lab. kind is gone.

- It was the only one whose cluster survived a restart.
- The Terraform code does not mention it. We ran the same files on the three emulators, so replacing it later means changing `deploy/cluster/`, not `terraform/`.

K3s is not here because it is better than kind: both run a real Kubernetes in a container. It is what Floci uses to back EKS, and that is what lets Terraform own the cluster.

## Consequences

Better:

- One path from nothing to the running lab, in the order used in AWS. `terraform destroy` really removes it.
- The queue and the password of the wallet database always come from Terraform. The code that moved the wallet from one queue to another is gone.
- Queues and messages survive a restart. Before, they were only in memory. A power cut can still lose the last few seconds.

Worse:

- Floci needs the Docker socket, which is full control of Docker. It listens only on `127.0.0.1`.
- Terraform is now required, and creating the cluster takes longer than with kind.
- One container plays every node. The separation between the wallet and Tazama exists in Terraform, not in the lab.
- Floci only publishes the Kubernetes API, so a small proxy gives access to Istio on port 8080.
- Floci is young and changes fast. It published several serious security fixes in late 2026, and some users report things that break between versions. Read the release notes and run the demos before moving the pin.

## What the tests found

The payment and fraud demos passed on the first configuration. The failures came from restarting Floci, from the tests that delete pods while payments arrive, and from the GitLab demo.

| Problem | Why | What we did |
|---|---|---|
| In one run, 218 of 359 payments did not finish after deleting pods | With `FLOCI_STORAGE_MODE=persistent`, Floci writes the whole queue to disk on every message. With 1,000 waiting it sends 60 per second; with `hybrid`, 2,473 | `hybrid`, which saves every few seconds. A power cut can lose the last ones |
| Floci wrote 13.5 MB per second without stopping | It rewrites the file where it keeps the cluster logs, which always grows | The emulator does not ask for those logs; the code for AWS does |
| After a restart, no pod could find the queue | The cluster keeps the address of Floci as its DNS server, and Docker had given it another | A fixed address |
| The image of the GitLab pipeline disappeared | Kubernetes deletes unused images when the disk is 85% full, and ours are in no registry. kind turns that off | Our images are pinned |

None of them paid twice or without an approval.

With everything installed, GitLab and Argo CD included, the lab came back on its own 17 minutes after a power cut. Only the blocked accounts had to be loaded again, as [ADR-007](ADR-007-optional-aml-extension.md) says.

## Not covered

- It has never been applied to a real AWS account. An emulator shows that the configuration is accepted and that the pieces fit, not that it scales, fails over or is secure.
- Tazama still uses its own PostgreSQL and Valkey inside the cluster. Moving it to the ones Terraform creates is the next step.
- The pods use fixed test keys. Floci supports EKS Pod Identity, which would replace them with the roles Terraform already creates.
- Not tested on macOS.

## Alternatives considered

- **Keep kind and MiniStack.** It worked, but the cluster in Terraform was decoration.
- **Replace only kind with K3s.** Same structure, same problem.
- **AWS Emulator as a second check of the Terraform code.** Worth revisiting. Today it would reject a valid Aurora version.
- **A real AWS account.** The only real proof, but three NAT gateways, six nodes and two Aurora instances cost money every hour, and nobody could run the lab without an account.
