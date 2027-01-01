# Tazama has its own database: its rules read a lot of history at peak time and
# must not compete with the wallet.
resource "aws_rds_cluster" "tazama" {
  cluster_identifier              = "${var.name}-tazama"
  engine                          = "aurora-postgresql"
  engine_version                  = "18" # Same major version as Tazama; AWS picks the minor.
  master_username                 = "tazama"
  manage_master_user_password     = true
  master_user_secret_kms_key_id   = aws_kms_key.main.arn
  storage_encrypted               = true
  kms_key_id                      = aws_kms_key.main.arn
  db_subnet_group_name            = aws_db_subnet_group.tazama.name
  vpc_security_group_ids          = [aws_security_group.data["aurora"].id]
  backup_retention_period         = 7
  enabled_cloudwatch_logs_exports = ["postgresql"]
  deletion_protection             = var.deletion_protection
  skip_final_snapshot             = !var.deletion_protection
  final_snapshot_identifier       = "${var.name}-tazama-final"
}

# Aurora picks the writer and promotes the other one if it fails.
resource "aws_rds_cluster_instance" "tazama" {
  count = 2

  identifier         = "${var.name}-tazama-${count.index}"
  cluster_identifier = aws_rds_cluster.tazama.id
  engine             = aws_rds_cluster.tazama.engine
  instance_class     = var.aurora_instance_class
}

resource "aws_db_subnet_group" "tazama" {
  name       = "${var.name}-tazama"
  subnet_ids = values(aws_subnet.private)[*].id
}

# Holds partial results while the rules of a transaction finish.
resource "aws_elasticache_replication_group" "tazama" {
  replication_group_id       = "${var.name}-tazama"
  description                = "Tazama partial results"
  engine                     = "valkey"
  engine_version             = "8.0"
  node_type                  = var.valkey_node_type
  num_cache_clusters         = 2
  multi_az_enabled           = true
  automatic_failover_enabled = true
  at_rest_encryption_enabled = true
  transit_encryption_enabled = true
  kms_key_id                 = aws_kms_key.main.arn
  auth_token_wo              = ephemeral.aws_secretsmanager_secret_version.generated["tazama-valkey"].secret_string
  auth_token_wo_version      = var.password_version
  subnet_group_name          = aws_elasticache_subnet_group.tazama.name
  security_group_ids         = [aws_security_group.data["valkey"].id]
}

resource "aws_elasticache_subnet_group" "tazama" {
  name       = "${var.name}-tazama"
  subnet_ids = values(aws_subnet.private)[*].id
}

# Only the cluster can connect.
locals {
  data_ports = { aurora = 5432, valkey = 6379 }
}

resource "aws_security_group" "data" {
  for_each = local.data_ports

  name        = "${var.name}-tazama-${each.key}"
  description = "Tazama ${each.key}"
  vpc_id      = aws_vpc.main.id
}

resource "aws_vpc_security_group_ingress_rule" "data" {
  for_each = local.data_ports

  security_group_id            = aws_security_group.data[each.key].id
  referenced_security_group_id = aws_eks_cluster.main.vpc_config[0].cluster_security_group_id
  ip_protocol                  = "tcp"
  from_port                    = each.value
  to_port                      = each.value
}
