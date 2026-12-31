#!/usr/bin/env bash
# Instala Tazama con el Helmfile oficial, sin fork. Se puede volver a correr.
#
# Un "helmfile sync" completo devolvería event-director, relay-service-ea y dems
# a los valores originales: siempre hay que pasar por este script.
source "$(dirname "$0")/lib.sh"

random_password() { openssl rand -hex 16; }

checkout() {
  step "Tazama Helm en $TAZAMA_HELM_COMMIT"
  mkdir -p "$STATE_DIR"
  [[ -d $HELM_CHECKOUT/.git ]] || git clone -q "$TAZAMA_HELM_REPO" "$HELM_CHECKOUT"
  git -C "$HELM_CHECKOUT" cat-file -e "$TAZAMA_HELM_COMMIT^{commit}" 2>/dev/null ||
    git -C "$HELM_CHECKOUT" fetch -q origin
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
global:
  tazamaVersion: "$TAZAMA_VERSION"
auth:
  authenticated: false
install:
  dems: true
rules:
  enabled: ["901", "902"]
relay:
  ea:
    transport: rest
  rest:
    url: http://transaction-api.$APP_NAMESPACE:3000/internal/tazama/results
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

install_rule() {
  step "Regla propia w01"
  docker build -q -t "$RULE_IMAGE" "$TAZAMA_DIR/rule" >/dev/null
  kind load docker-image --name "$KIND_CLUSTER" "$RULE_IMAGE" >/dev/null 2>&1
  local id
  id=$(docker image inspect -f '{{.Id}}' "$RULE_IMAGE")
  helm --kube-context "$KUBE_CONTEXT" -n tazama upgrade --install rule-w01 \
    "$HELM_CHECKOUT/charts/tazama-workload" \
    -f "$HELM_CHECKOUT/core/values/db-passwords.yaml" \
    -f "$TAZAMA_DIR/rule/values.yaml" \
    --set-string "image.repository=${RULE_IMAGE%:*},image.tag=${RULE_IMAGE##*:}" \
    --set-string "podAnnotations.image-id=${id#sha256:}" \
    --wait --timeout 5m >/dev/null
}

checkout

step "Tazama $TAZAMA_VERSION, menos los tres releases con cambios"
hf -l 'name!=event-director,name!=relay-service-ea,name!=dems' sync

create_users

step "Event Director $EVENT_DIRECTOR_VERSION, relay REST y DEMS"
hf -l name=event-director sync --set "image.tag=$EVENT_DIRECTOR_VERSION"
# El chart apunta por error a la raíz de Keycloak. La cuenta de servicio propia
# es la única identidad que puede llamar al callback.
hf -l name=relay-service-ea sync \
  --set env.AUTH_HEALTH_URL=http://auth-service:3020/health \
  --set env.AUTH_TOKEN_URL=http://auth-service:3020/v1/auth/login \
  --set serviceAccount.create=true
# El chart publica en dems.notification.response, que nadie escucha.
hf -l name=dems sync --set env.PRODUCER_STREAM=event-director

step "Sidecar de Istio en el relay"
kt patch deployment relay-service-ea --patch-file "$TAZAMA_DIR/relay-sidecar-patch.yaml"
kt rollout status deployment/relay-service-ea --timeout=180s

install_rule
