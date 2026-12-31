#!/usr/bin/env bash
# activate-package.sh VERSION: cambia el paquete en uso, sin reiniciar nada.
# Volver atrás es activar la versión anterior.
source "$(dirname "$0")/lib.sh"

version=${1:?falta la versión del paquete, por ejemplo 1.0.0}
[[ -f $TAZAMA_DIR/config/packages/$version.json ]] || die "no existe el paquete $version"

step "Activando el paquete $version"
response=$(admin_api POST "/v1/admin/configuration/network_map/wallet-$version/activate")
[[ $(tail -n1 <<<"$response") == 2* ]] || die "no se pudo activar: $response"
