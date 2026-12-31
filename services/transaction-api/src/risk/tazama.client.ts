import { Injectable } from '@nestjs/common';
import type { RiskConfig } from './risk.config';
import {
  pacs002,
  pacs008,
  PostedTransfer,
  TRANSFER_MESSAGE,
  transferMessage,
  TransferMessageInput,
} from './tazama-messages';

const TOKEN_MARGIN_MS = 60_000;
const REQUEST_TIMEOUT_MS = 5_000;

@Injectable()
export class TazamaClient {
  private token?: { value: string; expiresAt: number };
  private pendingToken?: Promise<string>;

  constructor(private readonly config: RiskConfig) {}

  /** Pide la evaluación. El resultado llega después, por el callback. */
  async requestEvaluation(
    input: TransferMessageInput,
    timeoutMs: number,
  ): Promise<void> {
    const signal = AbortSignal.timeout(timeoutMs);
    const { demsUrl, tenantId } = this.config;
    const send = async () =>
      this.post(
        `${demsUrl}/dems-engine/${tenantId}/v1/wallet/${TRANSFER_MESSAGE}`,
        transferMessage(input),
        signal,
        await this.accessToken(),
      );

    let response = await send();
    if (response.status === 401) {
      this.token = undefined;
      response = await send();
    }
    await expectOk(response, 'DEMS');
  }

  /** Informa un asiento para el historial. Repetirlo no lo duplica. */
  async reportTransfer(transfer: PostedTransfer): Promise<void> {
    // El orden importa: TMS completa el pacs.002 con los datos del pacs.008.
    for (const message of [pacs008(transfer), pacs002(transfer)]) {
      const response = await this.post(
        `${this.config.tmsUrl}/v1/evaluate/iso20022/${message.TxTp}`,
        message,
        AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      );
      await expectOk(response, 'TMS');
    }
  }

  /** Deja el token listo para que el primer pago no espere el login. */
  async warmUp(): Promise<void> {
    await this.accessToken();
  }

  private async accessToken(): Promise<string> {
    if (this.token && this.token.expiresAt - TOKEN_MARGIN_MS > Date.now()) {
      return this.token.value;
    }

    // Un solo login aunque haya varios pagos esperando el token.
    this.pendingToken ??= this.login().finally(() => {
      this.pendingToken = undefined;
    });
    return this.pendingToken;
  }

  private async login(): Promise<string> {
    const response = await this.post(
      `${this.config.authUrl}/v1/auth/login`,
      { username: this.config.username, password: this.config.password },
      AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    );
    if (!response.ok) {
      await expectOk(response, 'auth-service');
    }

    const value = (await response.text()).trim().replace(/^"|"$/g, '');
    this.token = { value, expiresAt: tokenExpiry(value) };
    return value;
  }

  private post(
    url: string,
    body: unknown,
    signal: AbortSignal,
    token?: string,
  ): Promise<Response> {
    return fetch(url, {
      method: 'POST',
      signal,
      headers: {
        'Content-Type': 'application/json',
        ...(token && { Authorization: `Bearer ${token}` }),
      },
      body: JSON.stringify(body),
    });
  }
}

async function expectOk(response: Response, service: string): Promise<void> {
  // Leer el cuerpo devuelve la conexión al pool de fetch.
  const body = await response.text();
  if (!response.ok) {
    throw new Error(
      `${service} responded ${response.status}: ${body.slice(0, 200)}`,
    );
  }
}

function tokenExpiry(token: string): number {
  try {
    const claims = JSON.parse(
      Buffer.from(token.split('.')[1], 'base64url').toString(),
    ) as { exp?: number };
    return (claims.exp ?? 0) * 1_000;
  } catch {
    throw new Error('auth-service returned an unreadable token');
  }
}
