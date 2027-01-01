# shellcheck shell=bash
# Funciones compartidas. Se usa con "source".
set -euo pipefail

ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)
TAZAMA_DIR=$ROOT/deploy/tazama
# Checkout oficial, secretos y valores generados. Está en .gitignore.
STATE_DIR=${TAZAMA_STATE_DIR:-$ROOT/.tazama}
HELM_CHECKOUT=$STATE_DIR/tazama-helm
APP_NAMESPACE=${APP_NAMESPACE:-wayni}
KIND_CLUSTER=${KIND_CLUSTER:-wayni-local}
KUBE_CONTEXT=${KUBE_CONTEXT:-kind-$KIND_CLUSTER}
HELMFILE=${HELMFILE:-helmfile}

# Lo que se instala. Lo usan estos scripts y Argo CD.
GITOPS_DIR=$ROOT/gitops/tazama
# shellcheck source=../../../gitops/tazama/upstream.env
source "$GITOPS_DIR/upstream.env"

step() { printf '\033[1;36m==>\033[0m %s\n' "$*"; }
die() { printf 'error: %s\n' "$*" >&2; exit 1; }

# Siempre con el contexto explícito: un kubectl apuntando a otro cluster no
# puede terminar instalando esto ahí.
k() { kubectl --context "$KUBE_CONTEXT" "$@"; }
kt() { k -n tazama "$@"; }

# admin_api METODO RUTA [CUERPO]: llama a admin-service desde dentro del cluster.
# Imprime el cuerpo y, en la última línea, el código HTTP.
admin_api() {
  kt exec -i deploy/admin-service -c admin-service -- /nodejs/bin/node -e '
    const [method, path] = process.argv.slice(1);
    let body = "";
    process.stdin.on("data", (c) => (body += c)).on("end", async () => {
      body = body.trim();
      const res = await fetch("http://127.0.0.1:3100" + path, {
        method,
        headers: body ? { "content-type": "application/json" } : {},
        body: body || undefined,
      });
      console.log(await res.text());
      console.log(res.status);
    });
  ' "$1" "$2" <<<"${3:-}"
}

tazama_credential() {
  kt get secret tazama-credentials -o "jsonpath={.data.$1}" | base64 -d
}

# La contraseña va por stdin: en los argumentos quedaría visible en el proceso.
valkey() {
  tazama_credential REDIS_AUTH |
    kt exec -i deploy/valkey -c valkey -- \
      sh -c 'REDISCLI_AUTH=$(cat); export REDISCLI_AUTH; exec valkey-cli "$@"' valkey-cli "$@" | tr -d '\r'
}

# psql del cluster de Tazama. El SQL llega por stdin o con -c.
tazama_psql() {
  kt exec -i postgresql-0 -c tazama-schema -- psql -qAt -h 127.0.0.1 "$@"
}

# Versión del paquete propio en uso; vacío si no hay.
active_package() {
  tazama_psql -d configuration -c "SELECT replace(cfg, 'wallet-', '') FROM network_map
    WHERE active AND tenantid = 'DEFAULT' AND cfg LIKE 'wallet-%'" </dev/null
}

# Deja en HELM_CHECKOUT el commit fijado. El lock es por Argo CD, que puede pedir
# dos renders a la vez.
fetch_upstream() {
  mkdir -p "$STATE_DIR"
  (
    flock 9
    [[ -d $HELM_CHECKOUT/.git ]] || git clone -q "$TAZAMA_HELM_REPO" "$HELM_CHECKOUT"
    git -C "$HELM_CHECKOUT" cat-file -e "$TAZAMA_HELM_COMMIT^{commit}" 2>/dev/null ||
      git -C "$HELM_CHECKOUT" fetch -q origin
  ) 9>"$STATE_DIR/upstream.lock"
}

# Helmfile oficial con nuestros valores, más los secretos de esta instalación.
hf() {
  (cd "${HELM_WORKDIR:-$HELM_CHECKOUT}" && "$HELMFILE" --kube-context "$KUBE_CONTEXT" -e core \
    -f helmfile.yaml.gotmpl --state-values-file "$GITOPS_DIR/values.yaml" \
    --state-values-file "${TAZAMA_SECRETS_DIR:-$STATE_DIR}/state-values.yaml" "$@")
}

# Releases con un archivo en overrides/, y el selector de todos los demás.
overrides() { basename -a -s .yaml "$GITOPS_DIR"/overrides/*.yaml; }
not_overridden() { overrides | sed 's/^/name!=/' | paste -sd,; }

# override RELEASE CLAVE: valor de una clave que aparece una sola vez en el archivo.
override() { sed -nE "s/^ *$2: *\"?([^\"#]*[^\"# ])\"? *(#.*)?\$/\1/p" "$GITOPS_DIR/overrides/$1.yaml"; }
tazama_version() { sed -nE 's/^ *tazamaVersion: *"?([^"]+)"?$/\1/p' "$GITOPS_DIR/values.yaml"; }

# Construye la regla propia, con la versión de overrides/rule-w01.yaml, y la carga en kind.
build_rule() {
  local tag version
  tag=$(override rule-w01 tag)
  version=$(jq -r .version "$TAZAMA_DIR/rule/package.json")
  [[ $tag == "$version" ]] || die "rule/package.json dice $version y overrides/rule-w01.yaml dice $tag"
  RULE_IMAGE=$(override rule-w01 repository):$tag
  docker build -q -t "$RULE_IMAGE" "$TAZAMA_DIR/rule" >/dev/null
  kind load docker-image --name "$KIND_CLUSTER" "$RULE_IMAGE" >/dev/null 2>&1
}
