.PHONY: aml-help aml-doctor aml-up aml-demo aml-demo-failure aml-test aml-down aml-status \
	aml-install aml-deploy tazama-diff tazama-images test-postgres

# Extensión opcional con Tazama. No cambia nada de los demás targets.
AML_SCRIPTS := deploy/tazama/scripts
NODE ?= node

aml-help:
	@printf '%s\n' 'AML extension with Tazama (optional):'
	@printf '%s\n' '  make aml-up      Install Tazama and check transfers before money moves'
	@printf '%s\n' '  make aml-demo    Walk through the main cases, showing each decision'
	@printf '%s\n' '  make aml-demo-failure  Stop the rule and show that nothing is paid'
	@printf '%s\n' '  make aml-test    Run every scenario, including provoked failures'
	@printf '%s\n' '  make tazama-diff Show what gitops/tazama would change in the cluster'
	@printf '%s\n' '  make tazama-images  Build and load w01 and the image Fraud simulates with'
	@printf '%s\n' '  make aml-down    Remove the extension and keep its data'

aml-doctor: doctor
	@set -euo pipefail; \
	for tool in helmfile git jq openssl $(NODE); do \
		command -v "$$tool" >/dev/null 2>&1 || { printf 'missing required tool: %s\n' "$$tool"; exit 1; }; \
	done; \
	source gitops/tazama/upstream.env; \
	version=$$(helmfile version -o short 2>/dev/null | tr -d v); \
	if [ "$$(printf '%s\n' "$$HELMFILE_MIN_VERSION" "$$version" | sort -V | head -1)" != "$$HELMFILE_MIN_VERSION" ]; then \
		printf 'helmfile %s or newer is required, found %s\n' "$$HELMFILE_MIN_VERSION" "$$version"; \
		exit 1; \
	fi

# No usa "setup": aplicaría el overlay base y, si la extensión ya está puesta,
# el servicio quedaría un momento pagando sin control.
aml-up: aml-doctor
	@$(MAKE) docker-build kind-create-if-needed kind-load-images
	@$(MAKE) k8s-install-prometheus
	@$(MAKE) k8s-install-istio
	@$(MAKE) k8s-install-flagger
	@$(MAKE) aml-install
	@$(MAKE) aml-deploy
	@printf '%b\n' '$(LOG_OK) AML extension is ready.'

aml-install:
	@$(AML_SCRIPTS)/install.sh
	@$(AML_SCRIPTS)/configure.sh

aml-deploy: scenario-clean
	@$(AML_SCRIPTS)/app-secrets.sh
	@$(AML_SCRIPTS)/restrictions.sh reload
	@printf '%b\n' '$(LOG_STEP) Deploying three transaction-api replicas with PostgreSQL'
	@# MiniStack pierde las colas al reiniciarse: el Job tiene que volver a correr.
	@kubectl -n ministack delete job ministack-bootstrap-receipt-commands --ignore-not-found >/dev/null
	@kubectl apply -k deploy/app/overlays/aml >/dev/null
	@kubectl -n wayni rollout status statefulset/wallet-postgres --timeout=180s
	@kubectl -n wayni rollout restart deployment/ledger-service deployment/transaction-api >/dev/null
	@kubectl -n wayni rollout status deployment/ledger-service --timeout=180s
	@kubectl -n wayni rollout status deployment/transaction-api --timeout=300s

# La regla propia y la imagen con la que simula Fraude, con la misma versión.
tazama-images:
	@deploy/tazama/ci/build.sh

# No muestra contraseñas ni lo que anotan Kubernetes y Argo CD.
tazama-diff:
	@set -euo pipefail; \
	manifests=$$($(AML_SCRIPTS)/render.sh); \
	changes=$$(printf '%s\n' "$$manifests" | \
		KUBECTL_EXTERNAL_DIFF='diff -u -N -Itracking-id -Igeneration -IapiVersion' kubectl -n tazama diff -f - || [ $$? -eq 1 ]); \
	if [ -n "$$changes" ]; then printf '%s\n' "$$changes" | grep -viE 'password|secret|://'; \
	else printf '%b\n' '$(LOG_OK) No differences.'; fi

aml-demo:
	@$(NODE) tests/aml/demo.mjs

aml-demo-failure:
	@$(NODE) tests/aml/demo.mjs failure

aml-test:
	@$(NODE) --test --test-reporter=spec --test-concurrency=1 deploy/tazama/rule/test/*.test.js tests/aml/*.test.mjs

aml-status:
	@kubectl -n tazama get pods
	@kubectl -n wayni get deploy,statefulset,pods

# El control va primero: todo lo que sigue ya cambia la billetera.
aml-down:
	@if kubectl -n argocd get application tazama >/dev/null 2>&1; then \
		printf '%s\n' 'Argo CD manages Tazama and would install it again: run "make gitops-down" first'; exit 1; fi
	@printf '%b\n' '$(LOG_STEP) Restoring the core application'
	@kubectl apply -k deploy/app/overlays/core >/dev/null
	@kubectl -n wayni rollout status deployment/ledger-service --timeout=180s
	@kubectl -n wayni rollout status deployment/transaction-api --timeout=300s
	@kubectl -n wayni delete virtualservice,gateway,authorizationpolicy,statefulset,service,configmap \
		-l app.kubernetes.io/part-of=aml --ignore-not-found
	@$(AML_SCRIPTS)/uninstall.sh
	@printf '%b\n' '$(LOG_OK) AML extension removed; its volumes and secrets were kept.'

# Pruebas contra un PostgreSQL real y descartable. No necesitan el cluster.
test-postgres:
	@set -euo pipefail; \
	container=$$($(DOCKER) run -d --rm -e POSTGRES_PASSWORD=test -p 127.0.0.1::5432 postgres:17-alpine -c fsync=off); \
	trap '$(DOCKER) stop "$$container" >/dev/null' EXIT; \
	psql() { $(DOCKER) exec "$$container" psql -h 127.0.0.1 -U postgres -qc "$$1"; }; \
	for _ in $$(seq 1 60); do psql 'SELECT 1' >/dev/null 2>&1 && break; sleep 0.5; done; \
	psql 'CREATE DATABASE wallet'; \
	psql 'CREATE DATABASE ledger'; \
	url="postgresql://postgres:test@$$($(DOCKER) port "$$container" 5432/tcp)"; \
	LEDGER_TEST_DATABASE_URL="$$url/ledger" $(GO) test -C $(LEDGER_SERVICE_DIR) -count=1 ./internal/ledger; \
	TEST_DATABASE_URL="$$url/wallet" $(PNPM) --dir $(TRANSACTION_API_DIR) run test:postgres
