import { TRANSFER_MESSAGE } from './tazama-messages';

export type Verdict = 'approved' | 'rejected' | 'invalid';

// Con qué paquete de configuración se tomó la decisión, y por qué.
export interface Decision {
  status: string;
  network_map: string;
  typologies: { cfg: string; score: number }[];
  rules: { id: string; cfg: string; outcome: string; value?: number }[];
  problem?: string;
}

export interface TazamaResult {
  evaluationId: string;
  operationId: string;
  verdict: Verdict;
  decision: Decision;
}

/**
 * Interpreta lo que envía el relay. Devuelve undefined si no es el resultado de
 * un control previo, por ejemplo una alerta sobre el historial.
 */
export function parseTazamaResult(
  body: unknown,
  expectedRules: string[],
): TazamaResult | undefined {
  const transaction = record(record(body).transaction);
  const payload = record(transaction.Payload);

  if (
    transaction.TxTp !== TRANSFER_MESSAGE ||
    typeof transaction.MsgId !== 'string' ||
    typeof payload.EndToEndId !== 'string'
  ) {
    return undefined;
  }

  const report = record(record(body).report);
  const networkMap = record(record(body).networkMap);
  const typologies = list(record(report.tadpResult).typologyResult);
  const rules = typologies.flatMap((typology) => list(typology.ruleResults));

  const decision: Decision = {
    status: text(report.status),
    network_map: text(networkMap.cfg),
    typologies: typologies.map((typology) => ({
      cfg: text(typology.cfg),
      score: Number(typology.result),
    })),
    rules: rules.map((rule) => ({
      id: text(rule.id),
      cfg: text(rule.cfg),
      outcome: text(rule.subRuleRef),
      value:
        typeof rule.indpdntVarbl === 'number' ? rule.indpdntVarbl : undefined,
    })),
  };

  // Lo que pide el mapa que se usó, más lo que este servicio exige siempre: un
  // mapa mal armado no puede sacar una regla del control.
  const mapped = list(networkMap.messages)
    .filter((message) => message.txTp === TRANSFER_MESSAGE)
    .flatMap((message) => list(message.typologies))
    .flatMap((typology) => list(typology.rules))
    .map((rule) => text(rule.id));
  const { verdict, problem } = judge(decision, [...expectedRules, ...mapped]);

  return {
    evaluationId: transaction.MsgId,
    operationId: payload.EndToEndId,
    verdict,
    decision: problem ? { ...decision, problem } : decision,
  };
}

function judge(
  decision: Decision,
  requiredRules: string[],
): { verdict: Verdict; problem?: string } {
  if (decision.status === 'ALRT') {
    return { verdict: 'rejected' };
  }
  if (decision.status !== 'NALT') {
    return { verdict: 'invalid', problem: 'unknown status' };
  }

  // Una regla que falla suma cero, así que también puede terminar en NALT.
  const failed = decision.rules.find(
    ({ outcome }) => outcome === '' || outcome === '.err',
  );
  if (failed) {
    return { verdict: 'invalid', problem: `rule failed: ${failed.id}` };
  }

  const present = new Set(decision.rules.map(({ id }) => id));
  const missing = requiredRules.find((id) => !present.has(id));
  if (missing !== undefined) {
    return { verdict: 'invalid', problem: `rule missing: ${missing}` };
  }

  return { verdict: 'approved' };
}

function record(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function list(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value) ? value.map(record) : [];
}

function text(value: unknown): string {
  return typeof value === 'string' ? value : '';
}
