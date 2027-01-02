variable "account_id" {
  description = "The only AWS account this configuration may touch."
  type        = string
}

variable "region" {
  type    = string
  default = "us-east-1"
}

variable "name" {
  description = "Prefix for every resource."
  type        = string
  default     = "wayni"
}

variable "vpc_cidr" {
  type    = string
  default = "10.0.0.0/16"
}

variable "kubernetes_version" {
  type    = string
  default = "1.35"
}

variable "cluster_log_types" {
  description = "What the Kubernetes API sends to CloudWatch."
  type        = list(string)
  default     = ["api", "audit", "authenticator"]
}

variable "node_groups" {
  description = "One node per zone in each group. Tazama has its own, so a rules peak cannot starve the wallet."
  type = map(object({
    instance_type = string
    min_size      = optional(number, 3)
    max_size      = optional(number, 6)
    dedicated     = optional(bool, false)
  }))
  default = {
    wallet = { instance_type = "m6i.large" }
    tazama = { instance_type = "m6i.2xlarge", max_size = 8, dedicated = true }
  }
}

variable "aurora_instance_class" {
  type    = string
  default = "db.r6i.2xlarge"
}

variable "valkey_node_type" {
  type    = string
  default = "cache.r7g.large"
}

variable "password_version" {
  description = "Increase it to rotate the passwords Terraform generates."
  type        = number
  default     = 1
}

variable "deletion_protection" {
  description = "Also keeps a final Aurora snapshot and the deleted secrets for 30 days."
  type        = bool
  default     = true
}
