# shellcheck shell=bash
# Funciones compartidas de GitLab y Argo CD. Se usa con "source".
set -euo pipefail

ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)
# Contraseñas y tokens generados. Está en .gitignore.
STATE_DIR=${GITOPS_STATE_DIR:-$ROOT/.gitops}
KUBE_CONTEXT=${KUBE_CONTEXT:-kind-wayni-local}
GITLAB_URL=http://gitlab.wayni.127.0.0.1.nip.io:8080
PROJECT=fraude%2Ftazama-reglas
# nip.io resuelve a esta máquina; con esto los scripts no necesitan ni eso.
RESOLVE=gitlab.wayni.127.0.0.1.nip.io:8080:127.0.0.1

step() { printf '\033[1;36m==>\033[0m %s\n' "$*"; }
die() { printf 'error: %s\n' "$*" >&2; exit 1; }
k() { kubectl --context "$KUBE_CONTEXT" "$@"; }

# api TOKEN METODO RUTA [CAMPO=VALOR...]: imprime el JSON; falla si no es 2xx.
# El token va por stdin: en los argumentos quedaría visible en el proceso.
api() {
  local token=$1 method=$2 path=$3 fields=()
  shift 3
  local field
  for field in "$@"; do fields+=(--data-urlencode "$field"); done
  curl -sS --fail-with-body --resolve "$RESOLVE" -X "$method" --config - \
    "${fields[@]}" "$GITLAB_URL/api/v4/$path" <<<"header = \"PRIVATE-TOKEN: $token\""
}

# git_as TOKEN ARGS...: git contra el GitLab local, sin guardar el token.
git_as() {
  local token=$1
  shift
  GIT_CONFIG_COUNT=2 \
    GIT_CONFIG_KEY_0=http.curloptResolve GIT_CONFIG_VALUE_0="$RESOLVE" \
    GIT_CONFIG_KEY_1=http.extraHeader \
    GIT_CONFIG_VALUE_1="Authorization: Basic $(printf 'oauth2:%s' "$token" | base64 -w0)" \
    git "$@"
}

load_tokens() {
  [[ -f $STATE_DIR/tokens.env ]] || die "falta $STATE_DIR/tokens.env: corré make gitops-up"
  # shellcheck disable=SC1091
  source "$STATE_DIR/tokens.env"
}
