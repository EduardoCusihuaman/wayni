# Runs without AWS or the emulator: `make terraform-check`.
mock_provider "aws" {
  override_during = plan

  mock_data "aws_availability_zones" {
    defaults = { names = ["us-east-1a", "us-east-1b", "us-east-1c", "us-east-1d"] }
  }
  mock_resource "aws_iam_role" {
    defaults = { arn = "arn:aws:iam::000000000000:role/mock" }
  }
  mock_resource "aws_kms_key" {
    defaults = { arn = "arn:aws:kms:us-east-1:000000000000:key/mock" }
  }
  mock_resource "aws_sqs_queue" {
    defaults = { arn = "arn:aws:sqs:us-east-1:000000000000:mock" }
  }
}

variables {
  account_id = "000000000000"
}

run "survives_losing_a_zone" {
  command = plan

  assert {
    condition     = length(aws_subnet.private) == 3 && length(aws_nat_gateway.main) == 3
    error_message = "Each of the three zones needs its own subnet and NAT gateway."
  }
  assert {
    condition     = length(aws_rds_cluster_instance.tazama) == 2
    error_message = "Aurora needs a second instance to fail over to."
  }
  assert {
    condition     = aws_elasticache_replication_group.tazama.multi_az_enabled && aws_elasticache_replication_group.tazama.automatic_failover_enabled
    error_message = "Valkey must fail over to another zone."
  }
}

run "keeps_data_private" {
  command = plan

  assert {
    condition     = !aws_eks_cluster.main.vpc_config[0].endpoint_public_access
    error_message = "The Kubernetes API must not be public."
  }
  assert {
    condition     = aws_rds_cluster.tazama.storage_encrypted && aws_elasticache_replication_group.tazama.transit_encryption_enabled
    error_message = "Aurora and Valkey must be encrypted."
  }
  assert {
    condition     = alltrue([for rule in aws_vpc_security_group_ingress_rule.data : rule.cidr_ipv4 == null && rule.cidr_ipv6 == null])
    error_message = "Only the cluster may reach the data, never an address range."
  }
}

run "does_not_lose_data_by_default" {
  command = plan

  assert {
    condition     = aws_rds_cluster.tazama.deletion_protection && !aws_rds_cluster.tazama.skip_final_snapshot
    error_message = "Production must keep Aurora protected and leave a final snapshot."
  }
  assert {
    condition     = jsondecode(aws_sqs_queue.receipts.redrive_policy).maxReceiveCount == 5
    error_message = "A receipt that keeps failing must end in the dead-letter queue."
  }
}

run "each_service_does_only_its_half" {
  command = plan

  assert {
    condition     = jsondecode(aws_iam_role_policy.service["transaction-api"].policy).Statement[0].Action == ["sqs:SendMessage"]
    error_message = "transaction-api may only send."
  }
  assert {
    condition     = !contains(jsondecode(aws_iam_role_policy.service["receipt-worker"].policy).Statement[0].Action, "sqs:SendMessage")
    error_message = "receipt-worker may not send."
  }
}
