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

checkout

step "Tazama $TAZAMA_VERSION, menos los tres releases con cambios"
hf -l 'name!=event-director,name!=relay-service-ea,name!=dems' sync
