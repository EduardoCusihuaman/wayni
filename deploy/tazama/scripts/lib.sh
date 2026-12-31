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

# shellcheck source=../versions.env
source "$TAZAMA_DIR/versions.env"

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

# Helmfile oficial con los valores del laboratorio.
hf() {
  (cd "$HELM_CHECKOUT" && "$HELMFILE" --kube-context "$KUBE_CONTEXT" -e core \
    -f helmfile.yaml.gotmpl --state-values-file "$STATE_DIR/state-values.yaml" "$@")
}
