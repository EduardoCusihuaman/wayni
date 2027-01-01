# What the cluster needs to know. Secrets travel by name, never by value.
output "eks_cluster" {
  value = aws_eks_cluster.main.name
}

output "receipts_queue" {
  value = aws_sqs_queue.receipts.name
}

output "wallet_database_secret" {
  value = aws_secretsmanager_secret.generated["wallet-database"].name
}

output "tazama_database" {
  value = {
    writer = aws_rds_cluster.tazama.endpoint
    reader = aws_rds_cluster.tazama.reader_endpoint
    secret = one(aws_rds_cluster.tazama.master_user_secret[*].secret_arn)
  }
}

output "tazama_valkey" {
  value = {
    endpoint = aws_elasticache_replication_group.tazama.primary_endpoint_address
    secret   = aws_secretsmanager_secret.generated["tazama-valkey"].name
  }
}
