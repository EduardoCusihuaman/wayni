.PHONY: terraform-help terraform-check terraform-plan

terraform-help:
	@printf '%s\n' 'AWS infrastructure (Terraform 1.11+):'
	@printf '%s\n' '  make cluster-up       Apply terraform/ to the local AWS emulator; creates the cluster too'
	@printf '%s\n' '  make terraform-plan   Show what the next cluster-up would change'
	@printf '%s\n' '  make terraform-check  Format, validate and test the code; needs no cluster or AWS account'

terraform-check:
	@terraform -chdir=terraform fmt -check -recursive
	@terraform -chdir=terraform init -backend=false -input=false >/dev/null
	@terraform -chdir=terraform validate
	@terraform -chdir=terraform test

terraform-plan:
	@deploy/cluster/cluster.sh plan
