# shellcheck shell=bash
# Funciones compartidas de GitLab y Argo CD. Se usa con "source".
# shellcheck source=../cluster/lib.sh
source "$(dirname "${BASH_SOURCE[0]}")/../cluster/lib.sh"

# Contraseñas y tokens generados. Está en .gitignore.
STATE_DIR=${GITOPS_STATE_DIR:-$ROOT/.gitops}
GITLAB_URL=http://gitlab.wayni.127.0.0.1.nip.io:8080
PROJECT=fraude%2Ftazama-reglas
# nip.io resuelve a esta máquina; con esto los scripts no necesitan ni eso.
RESOLVE=gitlab.wayni.127.0.0.1.nip.io:8080:127.0.0.1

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
