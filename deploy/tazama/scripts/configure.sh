#!/usr/bin/env bash
# Carga el mensaje propio.
source "$(dirname "$0")/lib.sh"

step "Mensaje wallet_transfer_v1"
tazama_psql <"$TAZAMA_DIR/config/wallet_transfer_v1.sql" >/dev/null
# DEMS guarda esta configuración en Valkey durante una hora.
cached=$(valkey --scan --pattern '*wallet_transfer_v1*')
for key in $cached; do
  valkey del "$key" >/dev/null
done
