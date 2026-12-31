#!/usr/bin/env bash
# Bloqueos de cuentas que cargó Fraude.
#
#   restrictions.sh block CUENTA [MOTIVO]   bloquea una cuenta
#   restrictions.sh reload                  vuelve a cargar todos los bloqueos
#
# Event Flow solo lee Valkey. Si Valkey pierde los datos, las cuentas bloqueadas
# pasan, por eso transaction-api no paga hasta que "reload" deja su marca.
source "$(dirname "$0")/lib.sh"

# Los mismos identificadores que usa transaction-api en tazama-messages.ts.
SCHEME=WALLET
MEMBER=lab001

run_id() { valkey info server | sed -n 's/^run_id://p'; }

block() {
  local account=${1:?falta la cuenta} reason=${2:-Bloqueo de laboratorio} body response
  body=$(jq -nc --arg id "$account" --arg scheme "$SCHEME" --arg member "$MEMBER" --arg reason "$reason" '{
    evtTp: ["all"], condTp: "non-overridable-block", prsptv: "both",
    condRsn: $reason, forceCret: true, usr: "fraude-lab",
    acct: {id: $id, schmeNm: {prtry: $scheme}, agt: {finInstnId: {clrSysMmbId: {mmbId: $member}}}}
  }')
  response=$(admin_api POST /v1/admin/event-flow-control/account "$body")
  [[ $(tail -n1 <<<"$response") == 2* ]] || die "no se pudo bloquear $account: $response"
  step "Cuenta $account bloqueada"
}

reload() {
  local before accounts total=0 key path response
  before=$(run_id)
  [[ -n $before ]] || die "Valkey no responde"
  # Mientras se carga, nadie paga.
  valkey del aml:restrictions-loaded >/dev/null

  accounts=$(tazama_psql -d event_history -c "
    SELECT DISTINCT jsonb_build_object(
      'key', concat(target.id, scheme, agt),
      'path', CASE WHEN agt IS NULL THEN 'entity' ELSE 'account' END,
      'id', target.id, 'scheme', scheme, 'agt', agt)
    FROM condition, LATERAL (SELECT
      coalesce(condition #>> '{acct,id}', condition #>> '{ntty,id}') AS id,
      coalesce(condition #>> '{acct,schmeNm,prtry}', condition #>> '{ntty,schmeNm,prtry}') AS scheme,
      condition #>> '{acct,agt,finInstnId,clrSysMmbId,mmbId}' AS agt) AS target
    WHERE tenantid = 'DEFAULT'" </dev/null)

  while IFS=$'\t' read -r key path; do
    [[ -n $key ]] || continue
    response=$(admin_api GET "$path")
    [[ $(tail -n1 <<<"$response") == 200 ]] || die "no se pudo cargar $key: $response"
    [[ $(valkey exists "DEFAULT:$key") == 1 ]] || die "$key no quedó en Valkey"
    total=$((total + 1))
  done < <(jq -r '[.key, "/v1/admin/event-flow-control/\(.path)?id=\(.id | @uri)&schmenm=\(.scheme | @uri)" +
    (if .agt then "&agt=\(.agt | @uri)" else "" end) + "&synccache=all"] | @tsv' <<<"$accounts")

  # Si Valkey se reinició en el medio, la carga puede estar incompleta.
  [[ $(run_id) == "$before" ]] || die "Valkey se reinició durante la carga; volver a correr"
  valkey set aml:restrictions-loaded "$before:$(date +%s%N)" >/dev/null
  step "Bloqueos cargados: $total"
}

case ${1:-} in
  block) shift; block "$@" ;;
  reload) reload ;;
  *) die "uso: restrictions.sh block CUENTA [MOTIVO] | reload" ;;
esac
