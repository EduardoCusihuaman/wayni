import {
  Body,
  Controller,
  HttpCode,
  Inject,
  NotFoundException,
  Post,
  Req,
} from '@nestjs/common';
import { StructuredLoggerService } from '../logging/structured-logger.service';
import { MetricsService } from '../metrics/metrics.service';
import type { RiskConfig } from './risk.config';
import { RiskRepository } from './risk.repository';
import { RISK_CONFIG } from './risk.tokens';
import { parseTazamaResult } from './tazama-result';

const CALLBACK_PATH = '/internal/tazama/results';

/**
 * Recibe los resultados del relay del Event Adjudicator.
 *
 * No valida el token: el relay lo pide una sola vez al arrancar y no lo renueva.
 * Quién puede llamar lo decide la AuthorizationPolicy de Istio, por la cuenta de
 * servicio del relay.
 */
@Controller(CALLBACK_PATH)
export class TazamaCallbackController {
  constructor(
    @Inject(RISK_CONFIG) private readonly config: RiskConfig | null,
    @Inject(RiskRepository) private readonly repository: RiskRepository | null,
    private readonly metrics: MetricsService,
    private readonly logger: StructuredLoggerService,
  ) {}

  @Post()
  @HttpCode(200)
  async receive(
    @Req() request: { path: string },
    @Body() body: unknown,
  ): Promise<{ result: string }> {
    // Express no distingue mayúsculas, pero la política de Istio sí: sin esto,
    // "/INTERNAL/..." llegaría hasta acá sin pasar por ella.
    if (request.path !== CALLBACK_PATH || !this.config || !this.repository) {
      throw new NotFoundException();
    }

    const result = parseTazamaResult(body, this.config.expectedRules);
    if (!result) {
      // El relay también trae los resultados del historial.
      this.metrics.recordRiskCallback('ignored');
      return { result: 'ignored' };
    }

    // El relay no reintenta: siempre se responde 200, salvo que falle la base.
    const outcome = await this.repository.recordDecision(result);
    this.metrics.recordRiskCallback(outcome);
    this.logger.info('risk_decision_received', {
      evaluation_id: result.evaluationId,
      operation_id: result.operationId,
      verdict: result.verdict,
      network_map: result.decision.network_map,
      problem: result.decision.problem,
      outcome,
    });
    return { result: outcome };
  }
}
