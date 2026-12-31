#!/usr/bin/env bash
# Crea los secretos que usa la aplicación. Los de la base se conservan entre
# corridas: el volumen ya tiene esas contraseñas.
source "$(dirname "$0")/lib.sh"
source "$STATE_DIR/users.env"

ka() { k -n "$APP_NAMESPACE" "$@"; }

# apply_secret NOMBRE CLAVE=VALOR...: los valores no pasan por la línea de
# comandos de kubectl ni por un archivo en disco.
apply_secret() {
  local name=$1
  shift
  ka create secret generic "$name" --from-env-file=<(printf '%s\n' "$@") \
    --dry-run=client -o yaml | ka apply -f - >/dev/null
}

step "Secretos de la aplicación"
if ! ka get secret wallet-database-admin >/dev/null 2>&1; then
  wallet=$(openssl rand -hex 16)
  ledger=$(openssl rand -hex 16)
  apply_secret wallet-database "DATABASE_URL=postgresql://wallet:$wallet@wallet-postgres:5432/wallet"
  apply_secret ledger-database "DATABASE_URL=postgresql://ledger:$ledger@wallet-postgres:5432/ledger"
  # Se crea último: si algo falla antes, la próxima corrida empieza de nuevo.
  apply_secret wallet-database-admin "POSTGRES_PASSWORD=$(openssl rand -hex 16)" \
    "WALLET_PASSWORD=$wallet" "LEDGER_PASSWORD=$ledger"
fi

apply_secret tazama-client \
  "TAZAMA_USERNAME=$RISK_USER" \
  "TAZAMA_PASSWORD=$RISK_PASSWORD" \
  "VALKEY_URL=redis://:$(tazama_credential REDIS_AUTH | jq -sRr @uri)@valkey.tazama:6379"
