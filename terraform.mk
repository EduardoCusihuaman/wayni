.PHONY: terraform-help terraform-check terraform-up terraform-status terraform-down

TERRAFORM ?= terraform -chdir=terraform

terraform-help:
	@printf '%s\n' 'AWS infrastructure (optional, needs Terraform 1.11+):'
	@printf '%s\n' '  make terraform-check   Format, validate and test the code; needs no cluster or AWS account'
	@printf '%s\n' '  make terraform-up      Apply it to the local AWS emulator and move the wallet to its queue'
	@printf '%s\n' '  make terraform-status  Show which queue the wallet uses'
	@printf '%s\n' '  make terraform-down    Move the wallet back and destroy everything'

terraform-check:
	@$(TERRAFORM) fmt -check -recursive
	@$(TERRAFORM) init -backend=false -input=false >/dev/null
	@$(TERRAFORM) validate
	@$(TERRAFORM) test

terraform-up:
	@terraform/lab.sh up
	@printf '%b\n' '$(LOG_OK) The wallet sends its receipts through the queue Terraform created.'

terraform-status:
	@terraform/lab.sh status

terraform-down:
	@terraform/lab.sh down
