#!/usr/bin/env bash
# Instala Argo CD y le da dos cosas para aplicar: gitops/, desde GitHub, y la rama
# "entregas" de las reglas, desde el GitLab local. Se puede volver a correr.
source "$(dirname "$0")/../gitlab/lib.sh"
load_tokens

step "Argo CD"
# Las contraseñas de Tazama no están en Git: el plugin las lee de acá.
k create namespace argocd --dry-run=client -o yaml | k apply -f - >/dev/null
k -n argocd create secret generic tazama-render --dry-run=client -o yaml \
  --from-file="$ROOT/.tazama/state-values.yaml" \
  --from-file="$ROOT/.tazama/tazama-helm/values/secrets.yaml" | k apply -f - >/dev/null
helm repo add argo https://argoproj.github.io/argo-helm --force-update >/dev/null
helm --kube-context "$KUBE_CONTEXT" upgrade --install argocd argo/argo-cd --version 10.21.2 \
  -n argocd --create-namespace -f "$ROOT/deploy/argocd/values.yaml" --wait --timeout 10m >/dev/null
k apply -f "$ROOT/deploy/argocd/gateway.yaml" >/dev/null

if ! k -n argocd get secret tazama-reglas-repo >/dev/null 2>&1; then
  # Solo lectura y solo de este proyecto.
  deploy=$(api "$ROOT_TOKEN" POST "projects/$PROJECT/deploy_tokens" name=argocd 'scopes[]=read_repository')
  k -n argocd create secret generic tazama-reglas-repo --from-env-file=<(
    echo type=git
    echo "url=$GITLAB_URL/fraude/tazama-reglas.git"
    jq -r '"username=\(.username)\npassword=\(.token)"' <<<"$deploy"
  ) >/dev/null
  k -n argocd label secret tazama-reglas-repo argocd.argoproj.io/secret-type=repository >/dev/null
fi
# La dirección puede cambiar; las credenciales se conservan.
k -n argocd patch secret tazama-reglas-repo --type merge \
  -p "{\"stringData\":{\"url\":\"$GITLAB_URL/fraude/tazama-reglas.git\"}}" >/dev/null
k apply -f "$ROOT/deploy/argocd/application.yaml" >/dev/null

step "Tazama pasa a Argo CD"
k apply -f "$ROOT/gitops/apps.yaml" >/dev/null

step "Esperando a que Argo CD aplique todo"
for app in tazama tazama-reglas; do
  k -n argocd wait --for=create "application/$app" --timeout=2m >/dev/null
  k -n argocd wait --for=jsonpath='{.status.sync.status}'=Synced "application/$app" --timeout=10m >/dev/null
  k -n argocd wait --for=jsonpath='{.status.health.status}'=Healthy "application/$app" --timeout=10m >/dev/null
done
