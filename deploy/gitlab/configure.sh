#!/usr/bin/env bash
# Crea el proyecto fraude/tazama-reglas, sus dos usuarios, los permisos y el
# runner. Se puede volver a correr: lo que ya existe no se toca.
source "$(dirname "$0")/lib.sh"

tokens=$STATE_DIR/tokens.env
if [[ ! -f $tokens ]]; then
  step "Token de administración"
  root=glpat-$(openssl rand -hex 16)
  # La API no permite crear el primer token: se carga desde la consola de Rails.
  k -n gitlab exec -i gitlab-0 -- gitlab-rails runner '
    token = User.find_by_username("root").personal_access_tokens.build(
      name: "gitops", scopes: ["api", "write_repository"], expires_at: 90.days.from_now)
    token.set_token($stdin.read.strip)
    token.save!' <<<"$root" >/dev/null
  (umask 077; echo "ROOT_TOKEN=$root" >"$tokens")
fi
load_tokens

exists() { api "$ROOT_TOKEN" GET "$1" >/dev/null 2>&1; }

step "Grupo y proyecto"
exists groups/fraude ||
  api "$ROOT_TOKEN" POST groups name=Fraude path=fraude visibility=private >/dev/null
group=$(api "$ROOT_TOKEN" GET groups/fraude | jq .id)
if ! exists "projects/$PROJECT"; then
  api "$ROOT_TOKEN" POST projects name=tazama-reglas "namespace_id=$group" visibility=private \
    only_allow_merge_if_pipeline_succeeds=true remove_source_branch_after_merge=true >/dev/null
fi
# El pipeline escribe la rama "entregas" con el token del job.
api "$ROOT_TOKEN" PUT "projects/$PROJECT" ci_push_repository_for_job_token_allowed=true >/dev/null
project=$(api "$ROOT_TOKEN" GET "projects/$PROJECT" | jq .id)

# user USUARIO NOMBRE NIVEL VARIABLE: 30 es Developer y 40 es Maintainer.
user() {
  local username=$1 name=$2 level=$3 variable=$4 id password token
  id=$(api "$ROOT_TOKEN" GET "users?username=$username" | jq '.[0].id // empty')
  if [[ -z $id ]]; then
    password=$(openssl rand -hex 12)
    id=$(api "$ROOT_TOKEN" POST users "username=$username" "name=$name" \
      "email=$username@lab.invalid" "password=$password" skip_confirmation=true | jq .id)
    (umask 077; echo "$username $password" >>"$STATE_DIR/users.txt")
  fi
  exists "projects/$project/members/$id" ||
    api "$ROOT_TOKEN" POST "projects/$project/members" "user_id=$id" "access_level=$level" >/dev/null
  if ! grep -q "^$variable=" "$tokens"; then
    token=$(api "$ROOT_TOKEN" POST "users/$id/personal_access_tokens" name=demo \
      'scopes[]=api' 'scopes[]=write_repository' \
      "expires_at=$(date -d '+90 days' +%F)" | jq -r .token)
    echo "$variable=$token" >>"$tokens"
  fi
}
step "Usuarios: Caro (Developer) y su jefe (Maintainer)"
user caro 'Caro (Fraude)' 30 CARO_TOKEN
user jefe-fraude 'Jefe de Fraude' 40 JEFE_TOKEN

step "Token para comentar la simulación en los MR"
if ! exists "projects/$PROJECT/variables/COMENTARIOS_TOKEN"; then
  # Nivel Reporter: comenta, pero no puede escribir ni hacer merge.
  comments=$(api "$ROOT_TOKEN" POST "projects/$PROJECT/access_tokens" name=simulacion \
    'scopes[]=api' access_level=20 "expires_at=$(date -d '+90 days' +%F)" | jq -r .token)
  api "$ROOT_TOKEN" POST "projects/$PROJECT/variables" key=COMENTARIOS_TOKEN \
    "value@"<(printf %s "$comments") masked=true >/dev/null
fi

step "Runner"
k -n gitlab get secret gitlab-runner >/dev/null 2>&1 ||
  k -n gitlab create secret generic gitlab-runner --from-literal=runner-registration-token= \
    --from-file=runner-token=<(api "$ROOT_TOKEN" POST user/runners runner_type=project_type \
      "project_id=$project" description=laboratorio run_untagged=true | jq -rj .token) >/dev/null
helm repo add gitlab https://charts.gitlab.io --force-update >/dev/null
helm --kube-context "$KUBE_CONTEXT" upgrade --install gitlab-runner gitlab/gitlab-runner \
  --version 0.95.3 -n gitlab -f "$ROOT/deploy/gitlab/runner-values.yaml" --wait --timeout 10m >/dev/null

if ! exists "projects/$PROJECT/repository/branches/main"; then
  step "Contenido inicial"
  work=$(mktemp -d)
  trap 'rm -rf "$work"' EXIT
  cp -r "$ROOT/deploy/gitlab/tazama-reglas" "$work/main"
  # "entregas" arranca con los paquetes que ya existían y el 1.0.0 en uso.
  mkdir -p "$work/entregas/paquetes"
  cp "$work"/main/paquetes-iniciales/*.json "$work/entregas/paquetes/"
  echo '{ "package": "wallet-1.0.0" }' >"$work/entregas/activo.json"
  node "$work/main/ci/paquete.mjs" entregar "$work/entregas" >/dev/null
  # Primero "entregas": el pipeline de main la necesita.
  for branch in entregas main; do
    git -C "$work/$branch" init -q -b "$branch"
    git -C "$work/$branch" add -A
    git -C "$work/$branch" -c user.name=laboratorio -c user.email=lab@lab.invalid \
      commit -q -m "chore: contenido inicial"
    options=()
    [[ $branch == entregas ]] && options=(-o ci.skip)
    git_as "$ROOT_TOKEN" -C "$work/$branch" push -q "${options[@]}" \
      "$GITLAB_URL/fraude/tazama-reglas.git" "$branch"
  done
  api "$ROOT_TOKEN" PUT "projects/$PROJECT" default_branch=main >/dev/null
fi

step "Ramas protegidas"
# protect RAMA PUSH MERGE: 0 es nadie. A main solo se entra con un MR.
protect() {
  api "$ROOT_TOKEN" DELETE "projects/$PROJECT/protected_branches/$1" >/dev/null 2>&1 || true
  api "$ROOT_TOKEN" POST "projects/$PROJECT/protected_branches" "name=$1" \
    "push_access_level=$2" "merge_access_level=$3" >/dev/null
}
protect main 0 40
protect entregas 40 0
