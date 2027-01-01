#!/usr/bin/env bash
# Instala Tazama con el Helmfile oficial, sin fork. Se puede volver a correr.
#
# Un "helmfile sync" completo borraría lo que está en gitops/tazama/overrides:
# siempre hay que pasar por este script.
source "$(dirname "$0")/lib.sh"

random_password() { openssl rand -hex 16; }

checkout() {
  step "Tazama Helm en $TAZAMA_HELM_COMMIT"
  fetch_upstream
  git -C "$HELM_CHECKOUT" -c advice.detachedHead=false checkout -q "$TAZAMA_HELM_COMMIT"

  # Se generan una sola vez: cambiarlos después de iniciar Postgres deja a los
  # servicios con una contraseña que la base no conoce.
  if [[ ! -f $HELM_CHECKOUT/values/secrets.yaml ]]; then
    (cd "$HELM_CHECKOUT" && bash tazama.sh secrets --generate-secrets >/dev/null)
  fi
  if [[ ! -f $STATE_DIR/users.env ]]; then
    (umask 077; cat >"$STATE_DIR/users.env" <<EOF
RELAY_USER=wallet-relay
RELAY_PASSWORD=$(random_password)
RISK_USER=wallet-risk
RISK_PASSWORD=$(random_password)
EOF
    )
  fi
  source "$STATE_DIR/users.env"

  (umask 077; cat >"$STATE_DIR/state-values.yaml" <<EOF
relay:
  rest:
    authUsername: $RELAY_USER
    authPassword: $RELAY_PASSWORD
EOF
  )
}

create_users() {
  step "Usuarios de Keycloak para el relay y para transaction-api"
  kt exec -i deploy/keycloak -c keycloak -- env \
    RELAY_USER="$RELAY_USER" RELAY_PASSWORD="$RELAY_PASSWORD" \
    RISK_USER="$RISK_USER" RISK_PASSWORD="$RISK_PASSWORD" bash -s <<'EOF'
set -euo pipefail
kc() { /opt/keycloak/bin/kcadm.sh "$@" --config /tmp/kcadm.config; }
kc config credentials --server http://127.0.0.1:8080 --realm master \
  --user "$KEYCLOAK_ADMIN" --password "$KEYCLOAK_ADMIN_PASSWORD" 2>/dev/null
ensure_user() {
  if ! kc get users -r tazama -q "username=$1" -q exact=true --fields username | grep -q "\"$1\""; then
    kc create users -r tazama -s "username=$1" -s enabled=true \
      -s "email=$1@lab.invalid" -s emailVerified=true \
      -s firstName=Lab -s "lastName=$1" -s 'attributes.TENANT_ID=["DEFAULT"]' 2>/dev/null
  fi
  kc set-password -r tazama --username "$1" --new-password "$2"
}
ensure_user "$RELAY_USER" "$RELAY_PASSWORD"
ensure_user "$RISK_USER" "$RISK_PASSWORD"
# DEMS exige este permiso aunque el resto corra con --no-auth.
kc add-roles -r tazama --uusername "$RISK_USER" --rolename dems:write
rm -f /tmp/kcadm.config
EOF
}

checkout

# Argo CD ya lo instala desde Git: dos dueños se pisarían.
if k -n argocd get application tazama >/dev/null 2>&1; then
  step "Tazama lo maneja Argo CD: los cambios se suben a Git"
  create_users
  exit 0
fi

step "Regla propia w01"
build_rule
kind load docker-image --name "$KIND_CLUSTER" "$RULE_IMAGE" >/dev/null 2>&1

step "Tazama $(tazama_version), menos los releases con cambios"
hf -l "$(not_overridden)" sync

create_users

for release in $(overrides); do
  step "$release"
  hf -l "name=$release" sync --values "$GITOPS_DIR/overrides/$release.yaml"
done

step "Sidecar de Istio en el relay"
# Helm conserva este cambio entre upgrades.
kt patch deployment relay-service-ea --patch-file "$GITOPS_DIR/relay-sidecar.yaml"
kt rollout status deployment/relay-service-ea --timeout=180s
