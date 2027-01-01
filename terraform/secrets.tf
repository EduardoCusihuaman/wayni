# Passwords are ephemeral: they go straight to Secrets Manager and never reach
# the state or the plan. Aurora creates and rotates its own.
locals {
  generated_passwords = toset(["wallet-database", "tazama-valkey"])
}

resource "aws_kms_key" "main" {
  description         = "${var.name} data at rest"
  enable_key_rotation = true
}

ephemeral "random_password" "generated" {
  for_each = local.generated_passwords

  length  = 32
  special = false
}

resource "aws_secretsmanager_secret" "generated" {
  for_each = local.generated_passwords

  name                    = "${var.name}/${each.key}"
  kms_key_id              = aws_kms_key.main.arn
  recovery_window_in_days = var.deletion_protection ? 30 : 0
}

resource "aws_secretsmanager_secret_version" "generated" {
  for_each = local.generated_passwords

  secret_id                = aws_secretsmanager_secret.generated[each.key].id
  secret_string_wo         = ephemeral.random_password.generated[each.key].result
  secret_string_wo_version = var.password_version
}

# Reads back what was stored: the generator gives a new value on every run.
ephemeral "aws_secretsmanager_secret_version" "generated" {
  for_each = local.generated_passwords

  secret_id  = aws_secretsmanager_secret.generated[each.key].id
  version_id = aws_secretsmanager_secret_version.generated[each.key].version_id
}
