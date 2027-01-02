#!/usr/bin/env bash
# Crea los secretos que usa la aplicación. Los de la base se conservan entre
# corridas: el volumen ya tiene esas contraseñas.
source "$(dirname "$0")/lib.sh"
source "$STATE_DIR/users.env"

ka() { k -n "$APP_NAMESPACE" "$@"; }

# secret_in NAMESPACE NOMBRE CLAVE=VALOR...: los valores no pasan por la línea de
# comandos de kubectl ni por un archivo en disco.
secret_in() {
  local namespace=$1 name=$2
  shift 2
  k -n "$namespace" create secret generic "$name" --from-env-file=<(printf '%s\n' "$@") \
    --dry-run=client -o yaml | k -n "$namespace" apply -f - >/dev/null
}
apply_secret() { secret_in "$APP_NAMESPACE" "$@"; }

step "Secretos de la aplicación"
# La contraseña de la billetera la genera Terraform.
wallet=$(secret_value wayni/wallet-database)
wallet_url="DATABASE_URL=postgresql://wallet:$wallet@wallet-postgres:5432/wallet"
if ! ka get secret wallet-database-admin >/dev/null 2>&1; then
  ledger=$(openssl rand -hex 16)
  apply_secret wallet-database "$wallet_url"
  apply_secret ledger-database "DATABASE_URL=postgresql://ledger:$ledger@wallet-postgres:5432/ledger"
  # Se crea último: si algo falla antes, la próxima corrida empieza de nuevo.
  apply_secret wallet-database-admin "POSTGRES_PASSWORD=$(openssl rand -hex 16)" \
    "WALLET_PASSWORD=$wallet" "LEDGER_PASSWORD=$ledger"
elif [[ "DATABASE_URL=$(ka get secret wallet-database -o jsonpath='{.data.DATABASE_URL}' | base64 -d)" != "$wallet_url" ]]; then
  step "Terraform rotó la contraseña de la billetera"
  ka exec -i wallet-postgres-0 -- psql -q -v ON_ERROR_STOP=1 <<<"ALTER ROLE wallet PASSWORD '$wallet'"
  jq -Rs '{stringData: {WALLET_PASSWORD: .}}' < <(printf %s "$wallet") |
    ka patch secret wallet-database-admin --type merge --patch-file /dev/stdin >/dev/null
  # Va último: si algo falla antes, la próxima corrida lo intenta otra vez.
  apply_secret wallet-database "$wallet_url"
fi

apply_secret tazama-client \
  "TAZAMA_USERNAME=$RISK_USER" \
  "TAZAMA_PASSWORD=$RISK_PASSWORD" \
  "VALKEY_URL=redis://:$(tazama_credential REDIS_AUTH | jq -sRr @uri)@valkey.tazama:6379"

# El Job que publica las reglas corre en "tazama" y también entra a DEMS.
secret_in tazama tazama-client \
  "TAZAMA_USERNAME=$RISK_USER" \
  "TAZAMA_PASSWORD=$RISK_PASSWORD"
