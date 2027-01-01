.PHONY: gitops-help gitops-up gitops-demo gitops-status gitops-passwords gitops-down

# Fraude cambia reglas desde GitLab. Necesita la extensión instalada (aml-up).

gitops-help:
	@printf '%s\n' 'Rules from GitLab and Tazama from Argo CD (optional, needs aml-up):'
	@printf '%s\n' '  make gitops-up         Install GitLab, its runner and Argo CD, and create the project'
	@printf '%s\n' '  make gitops-demo       Run the whole story, from the change to the payment (about 15 minutes)'
	@printf '%s\n' '  make gitops-status     Compare the package Git asks for with the one Tazama uses'
	@printf '%s\n' '  make gitops-passwords  Show where to log in'
	@printf '%s\n' '  make gitops-down       Remove GitLab and Argo CD with their data; Tazama keeps running'

gitops-up:
	@deploy/gitlab/install.sh
	@deploy/tazama/ci/build.sh
	@deploy/gitlab/configure.sh
	@deploy/argocd/install.sh
	@printf '%b\n' '$(LOG_OK) Rules can be changed from GitLab.'

gitops-demo:
	@$(NODE) tests/aml/fraud-demo.mjs

gitops-status:
	@deploy/gitlab/status.sh

gitops-passwords:
	@printf '%s\n' 'GitLab: http://gitlab.wayni.127.0.0.1.nip.io:8080' 'Argo CD: http://argocd.wayni.127.0.0.1.nip.io:8080'
	@cat .gitops/users.txt
	@sed 's/^GITLAB_ROOT_PASSWORD=/root /' .gitops/gitlab.env
	@printf 'argocd admin '; kubectl -n argocd get secret argocd-initial-admin-secret -o jsonpath='{.data.password}' | base64 -d; echo

# Borra también los datos de GitLab: el proyecto se vuelve a crear con gitops-up.
gitops-down:
	@deploy/gitlab/uninstall.sh
