#!/usr/bin/env bash
# Escribe en stdout todo lo que tiene que correr en el namespace tazama. Lo usan
# Argo CD, como plugin, y "make tazama-diff". No toca el cluster.
source "$(dirname "$0")/lib.sh"

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
fetch_upstream
mkdir "$work/helm"
git -C "$HELM_CHECKOUT" archive "$TAZAMA_HELM_COMMIT" | tar -x -C "$work/helm"
cp "${TAZAMA_SECRETS_DIR:-$HELM_CHECKOUT/values}/secrets.yaml" "$work/helm/values/secrets.yaml"
HELM_WORKDIR=$work/helm

# template SALIDA ARGS...: el log de Helmfile solo se muestra si falla.
template() {
  local out=$1
  shift
  hf "$@" >"$out" 2>"$work/log" || { cat "$work/log" >&2; die "falló el render"; }
  [[ -s $out ]] || die "el render salió vacío: $*"
}

template "$work/tazama.yaml" -l "$(not_overridden)" template --skip-tests

# Helm ignora sin avisar un valor que no conoce: si Tazama renombra una clave, el
# cambio se perdería. Por eso se busca cada valor en lo que salió.
check() { grep -qE -- "$2" "$work/$1.yaml" || die "$1: el render no tiene $3. ¿Cambió el chart oficial?"; }
for release in $(overrides); do
  template "$work/$release.yaml" -l "name=$release" template --skip-tests --values "$GITOPS_DIR/overrides/$release.yaml"
  while read -r key value; do
    value=${value//\"/}
    case $key in
      repository:) check "$release" "image: \"?${value//./\\.}:" "la imagen $value" ;;
      tag:) check "$release" "image: \"?[^ ]+:${value//./\\.}\"?\$" "el tag $value" ;;
      replicaCount:) check "$release" "replicas: $value\$" "$value réplicas" ;;
      [A-Z]*:) check "$release" "${key} \"?${value//./\\.}\"?\$" "$key $value" ;;
    esac
  done < <(grep -vE '^ *#' "$GITOPS_DIR/overrides/$release.yaml")
  { echo "---"; cat "$work/$release.yaml"; } >>"$work/tazama.yaml"
done

cp "$GITOPS_DIR"/{kustomization,relay-sidecar}.yaml "$work/"
if command -v kustomize >/dev/null; then kustomize build "$work"; else kubectl kustomize "$work"; fi
