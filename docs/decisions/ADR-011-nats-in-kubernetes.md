# ADR-011: NATS in Kubernetes, without storage

**Status:** Accepted for the design. The lab keeps the single server that the official Helmfile installs.

## Context

Tazama services talk to each other through NATS. We prefer managed services for anything that keeps data, and AWS has no managed NATS: Amazon MQ only offers ActiveMQ and RabbitMQ. Tazama 4.0 cannot use either of them between its services.

The official Helmfile installs one server with JetStream, the NATS feature that stores messages, and an 8 GiB disk. Before running it in Kubernetes we had to know if it keeps anything.

## What we checked

**Nobody stores messages.** After every test of the lab, NATS had received 0 calls to JetStream. We also searched the published code of the 35 rules the Helmfile enables, the relays, Event Adjudicator and the backends of the optional modules. Only Connection Studio can use JetStream, and the Helmfile configures it not to. BIAR was not checked.

**Losing one server.** We deleted servers while payments arrived, 20 per second:

| | Payments | Finished | After the server came back |
|---|---|---|---|
| 1 server, deleted once | 695 | 126 | **Still failing** |
| 3 servers, each one deleted in turn | 2,271 | 2,271, one after a retry | Working |
| 3 servers, rolling restart | 2,426 | 2,426, 33 after a retry | Working |

No payment was made twice or without an approval.

With one server, deleting a pod stops payments until somebody restarts Tazama. Its services try to reconnect 10 times, every 2 seconds, and then only write `Connection Lost to NATS Server` to the log. The new pod took 23 seconds. Kubernetes shows them as `Running`, because they have no health checks.

## Decision

- Run NATS in EKS with **three servers, one per zone**. It holds no data, so it is not like running a database in a pod.
- Turn JetStream and its disk off. In AWS the disk would also tie each server to one zone.
- Alert on `Connection Lost to NATS Server`. Three servers make it unlikely, not impossible.

The lab has a single node, where three servers would fail together, so it keeps one. Restart the Tazama deployments if its NATS goes down.

## Consequences

- We operate NATS ourselves: upgrades, metrics and limits.
- A message in transit can be lost. The evaluation expires, nothing is paid and the client retries with the same key.
- Case Management would receive its alerts the same way: if it is down, they are lost. Solve that before using it.
- Check the use of JetStream again on every major Tazama version.

Not tested: servers in different zones, or losing a whole node.

## Alternatives considered

- **Three EC2 instances.** More machines to patch and replace, to protect data that does not exist.
- **Synadia, the company behind NATS.** It offers a managed service, at the price of another provider in the path of every payment. Worth it if more systems depend on NATS.
- **One server.** What the Helmfile installs. The test above is the reason not to.
