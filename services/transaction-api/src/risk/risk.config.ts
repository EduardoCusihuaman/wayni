import { hostname } from 'node:os';
import type { ConfigService } from '@nestjs/config';

export type RiskMode = 'off' | 'observe' | 'prevent';

export interface RiskConfig {
  mode: Exclude<RiskMode, 'off'>;
  pod: string;
  tenantId: string;
  decisionTimeoutMs: number;
  // Cuánto se puede usar una aprobación si todavía no se llamó al ledger.
  approvalTtlMs: number;
  // Reglas que tienen que estar en el resultado, como "w01@1.0.0".
  expectedRules: string[];
  listenUrl: string;
  valkeyUrl: string;
  demsUrl: string;
  tmsUrl: string;
  authUrl: string;
  username: string;
  password: string;
}

export function riskMode(config: ConfigService): RiskMode {
  const mode = config.get<string>('RISK_MODE') || 'off';

  // Un valor mal escrito no puede dejar el control apagado sin que se note.
  if (mode !== 'off' && mode !== 'observe' && mode !== 'prevent') {
    throw new Error(`RISK_MODE must be off, observe or prevent, got "${mode}"`);
  }

  return mode;
}

export function loadRiskConfig(
  config: ConfigService,
  mode: RiskConfig['mode'],
): RiskConfig {
  const required = (key: string): string => {
    const value = config.get<string>(key);
    if (!value) {
      throw new Error(`${key} is required when RISK_MODE is ${mode}`);
    }
    return value;
  };
  const positive = (key: string, fallback: number): number => {
    const value = Number(config.get<string>(key) ?? fallback);
    if (!Number.isFinite(value) || value <= 0) {
      throw new Error(`${key} must be a positive number`);
    }
    return value;
  };
  const url = (key: string): string => required(key).replace(/\/$/, '');
  const databaseUrl = required('DATABASE_URL');
  const expectedRules = required('RISK_EXPECTED_RULES')
    .split(',')
    .map((rule) => rule.trim())
    .filter(Boolean);

  return {
    mode,
    pod: hostname(),
    tenantId: config.get<string>('TAZAMA_TENANT_ID') || 'DEFAULT',
    decisionTimeoutMs: positive('RISK_DECISION_TIMEOUT_MS', 1_500),
    approvalTtlMs: positive('RISK_APPROVAL_TTL_MS', 60_000),
    expectedRules,
    // LISTEN necesita una conexión directa al writer: ni RDS Proxy ni PgBouncer
    // en modo transacción sirven. Por eso se puede configurar aparte.
    listenUrl: config.get<string>('DATABASE_LISTEN_URL') || databaseUrl,
    valkeyUrl: required('VALKEY_URL'),
    demsUrl: url('TAZAMA_DEMS_URL'),
    tmsUrl: url('TAZAMA_TMS_URL'),
    authUrl: url('TAZAMA_AUTH_URL'),
    username: required('TAZAMA_USERNAME'),
    password: required('TAZAMA_PASSWORD'),
  };
}
