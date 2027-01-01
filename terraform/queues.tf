resource "aws_sqs_queue" "receipts" {
  name                       = "${var.name}-receipt-commands"
  visibility_timeout_seconds = 30
  receive_wait_time_seconds  = 20
  kms_master_key_id          = aws_kms_key.main.arn

  # After five failed attempts the message waits for a person.
  redrive_policy = jsonencode({
    deadLetterTargetArn = aws_sqs_queue.receipts_dead.arn
    maxReceiveCount     = 5
  })
}

resource "aws_sqs_queue" "receipts_dead" {
  name                      = "${var.name}-receipt-commands-dead"
  message_retention_seconds = 14 * 24 * 60 * 60
  kms_master_key_id         = aws_kms_key.main.arn
}

# Each service can only do its half of the work.
locals {
  queue_access = {
    transaction-api = {
      sqs = ["sqs:SendMessage"]
      kms = ["kms:GenerateDataKey", "kms:Decrypt"]
    }
    receipt-worker = {
      sqs = ["sqs:ReceiveMessage", "sqs:DeleteMessage", "sqs:ChangeMessageVisibility"]
      kms = ["kms:Decrypt"]
    }
  }
}

resource "aws_iam_role" "service" {
  for_each = local.queue_access

  name               = "${var.name}-${each.key}"
  assume_role_policy = local.assume_role["pods.eks"]
}

resource "aws_iam_role_policy" "service" {
  for_each = local.queue_access

  name = "receipts"
  role = aws_iam_role.service[each.key].name
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      { Effect = "Allow", Action = each.value.sqs, Resource = aws_sqs_queue.receipts.arn },
      { Effect = "Allow", Action = each.value.kms, Resource = aws_kms_key.main.arn },
    ]
  })
}

resource "aws_eks_pod_identity_association" "service" {
  for_each = local.queue_access

  cluster_name    = aws_eks_cluster.main.name
  namespace       = "wayni"
  service_account = each.key
  role_arn        = aws_iam_role.service[each.key].arn
}
