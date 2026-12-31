#!/usr/bin/env bash
# Carga el mensaje propio y los paquetes de configuración. Activa el inicial solo
# si no hay ninguno en uso: el que esté puede haberlo publicado Fraude.
source "$(dirname "$0")/lib.sh"

# Solo para el laboratorio, igual que en deploy/app/overlays/aml/postgres.yaml.
tazama_psql -c 'ALTER SYSTEM SET fsync = off' -c 'SELECT pg_reload_conf()' </dev/null >/dev/null

step "Mensaje wallet_transfer_v1"
tazama_psql <"$TAZAMA_DIR/config/wallet_transfer_v1.sql" >/dev/null
# DEMS guarda esta configuración en Valkey durante una hora.
cached=$(valkey --scan --pattern '*wallet_transfer_v1*')
for key in $cached; do
  valkey del "$key" >/dev/null
done

# Un paquete publicado no se modifica: si ya está, se deja como está.
publish() {
  local kind=$1 path=$2 content=$3 response
  [[ $(admin_api GET "/v1/admin/configuration/$kind/$path" | tail -n1) == 200 ]] && return
  response=$(admin_api POST "/v1/admin/configuration/$kind" "$content")
  [[ $(tail -n1 <<<"$response") == 2* ]] || die "no se pudo cargar $kind $path: $response"
}

for file in "$TAZAMA_DIR"/config/packages/*.json; do
  package=$(basename "$file" .json)
  step "Paquete $package"
  publish rule "$(jq -r '.rule | "\(.id)/\(.cfg)"' "$file")" "$(jq -c .rule "$file")"
  publish typology "$(jq -r '.typology | "\(.id)/\(.cfg)"' "$file")" "$(jq -c .typology "$file")"
  publish network_map "$(jq -r .networkMap.cfg "$file")" "$(jq -c .networkMap "$file")"
done

active=$(active_package)
if [[ -n $active ]]; then
  step "Sigue activo el paquete $active"
else
  "$TAZAMA_DIR/scripts/activate-package.sh" 1.0.0
fi
