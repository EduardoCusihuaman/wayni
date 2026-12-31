import { FactoryProvider, Module, Type } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Database } from '../database/database';
import { DatabaseModule } from '../database/database.module';
import { LoggingModule } from '../logging/logging.module';
import { StructuredLoggerService } from '../logging/structured-logger.service';
import { MetricsModule } from '../metrics/metrics.module';
import { MetricsService } from '../metrics/metrics.service';
import { DecisionListener } from './decision-listener';
import { HistoryReporter } from './history-reporter';
import { RestrictionsGuard } from './restrictions.guard';
import { loadRiskConfig, RiskConfig, riskMode } from './risk.config';
import { DisabledRisk, RiskPort } from './risk.port';
import { RiskRepository } from './risk.repository';
import { RISK_CONFIG } from './risk.tokens';
import { TazamaCallbackController } from './tazama-callback.controller';
import { TazamaClient } from './tazama.client';
import { TazamaRisk } from './tazama-risk';

// Con RISK_MODE=off no se crea ninguna conexión: el proveedor queda en null.
function whenEnabled<T>(
  provide: Type<T>,
  create: (config: RiskConfig, ...deps: any[]) => T,
  inject: FactoryProvider['inject'] = [],
): FactoryProvider<T | null> {
  return {
    provide,
    useFactory: (config: RiskConfig | null, ...deps: unknown[]) =>
      config ? create(config, ...deps) : null,
    inject: [RISK_CONFIG, ...inject],
  };
}

@Module({
  imports: [DatabaseModule, LoggingModule, MetricsModule],
  controllers: [TazamaCallbackController],
  providers: [
    {
      provide: RISK_CONFIG,
      useFactory: (config: ConfigService) => {
        const mode = riskMode(config);
        return mode === 'off' ? null : loadRiskConfig(config, mode);
      },
      inject: [ConfigService],
    },
    whenEnabled(
      RiskRepository,
      (config, database: Database) => new RiskRepository(database, config.pod),
      [Database],
    ),
    whenEnabled(TazamaClient, (config) => new TazamaClient(config)),
    whenEnabled(
      RestrictionsGuard,
      (config) => new RestrictionsGuard(config.valkeyUrl),
    ),
    whenEnabled(
      DecisionListener,
      (
        config,
        repository: RiskRepository,
        metrics: MetricsService,
        logger: StructuredLoggerService,
      ) => new DecisionListener(config.listenUrl, repository, metrics, logger),
      [RiskRepository, MetricsService, StructuredLoggerService],
    ),
    whenEnabled(
      HistoryReporter,
      (
        _config,
        repository: RiskRepository,
        client: TazamaClient,
        metrics: MetricsService,
        logger: StructuredLoggerService,
      ) => new HistoryReporter(repository, client, metrics, logger),
      [RiskRepository, TazamaClient, MetricsService, StructuredLoggerService],
    ),
    {
      provide: RiskPort,
      useFactory: (
        config: RiskConfig | null,
        repository: RiskRepository,
        listener: DecisionListener,
        client: TazamaClient,
        restrictions: RestrictionsGuard,
        metrics: MetricsService,
        logger: StructuredLoggerService,
      ): RiskPort =>
        config
          ? new TazamaRisk(
              config,
              repository,
              listener,
              client,
              restrictions,
              metrics,
              logger,
            )
          : new DisabledRisk(),
      inject: [
        RISK_CONFIG,
        RiskRepository,
        DecisionListener,
        TazamaClient,
        RestrictionsGuard,
        MetricsService,
        StructuredLoggerService,
      ],
    },
  ],
  exports: [RiskPort, RISK_CONFIG],
})
export class RiskModule {}
