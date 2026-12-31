import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  collectDefaultMetrics,
  Counter,
  Gauge,
  Histogram,
  Registry,
} from 'prom-client';

type TransactionStatus =
  | 'accepted'
  | 'replayed'
  | 'invalid'
  | 'idempotency_conflict'
  | 'ledger_failed'
  | 'queue_failed'
  | 'risk_rejected'
  | 'risk_unavailable'
  | 'injected_failure';
type LedgerStatus = 'attempt' | 'success' | 'failure';
type SqsStatus = 'success' | 'failure';

@Injectable()
export class MetricsService {
  private readonly registry = new Registry();
  private readonly httpRequests: Counter<string>;
  private readonly httpDuration: Histogram<string>;
  private readonly transactions: Counter<string>;
  private readonly ledgerRequests: Counter<string>;
  private readonly sqsPublish: Counter<string>;
  private readonly riskEvaluations: Counter<string>;
  private readonly riskDuration: Histogram<string>;
  private readonly riskCallbacks: Counter<string>;
  private readonly riskHistoryReports: Counter<string>;
  private readonly riskListener: Gauge<string>;
  private readonly buildInfo: Gauge<string>;

  constructor(private readonly config: ConfigService = new ConfigService()) {
    collectDefaultMetrics({
      register: this.registry,
      labels: {
        service: 'transaction-api',
      },
    });

    this.httpRequests = new Counter({
      name: 'http_requests_total',
      help: 'Total HTTP requests',
      labelNames: ['service', 'route', 'method', 'status', 'version'],
      registers: [this.registry],
    });
    this.httpDuration = new Histogram({
      name: 'http_request_duration_seconds',
      help: 'HTTP request duration in seconds',
      labelNames: ['service', 'route', 'method', 'status', 'version'],
      buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5],
      registers: [this.registry],
    });
    this.transactions = new Counter({
      name: 'transactions_total',
      help: 'Total transaction outcomes',
      labelNames: ['service', 'status', 'version'],
      registers: [this.registry],
    });
    this.ledgerRequests = new Counter({
      name: 'ledger_client_requests_total',
      help: 'Total ledger client requests',
      labelNames: ['service', 'status', 'version'],
      registers: [this.registry],
    });
    this.sqsPublish = new Counter({
      name: 'sqs_publish_total',
      help: 'Total receipt queue publish attempts',
      labelNames: ['service', 'queue', 'status', 'version'],
      registers: [this.registry],
    });
    this.riskEvaluations = new Counter({
      name: 'risk_evaluations_total',
      help: 'Total pre-payment risk evaluations',
      labelNames: ['service', 'outcome', 'reason'],
      registers: [this.registry],
    });
    this.riskDuration = new Histogram({
      name: 'risk_evaluation_duration_seconds',
      help: 'Time a payment waited for its risk decision',
      labelNames: ['service', 'outcome'],
      buckets: [0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 1.5, 2.5],
      registers: [this.registry],
    });
    this.riskCallbacks = new Counter({
      name: 'risk_callbacks_total',
      help: 'Total results received from the Tazama relay',
      labelNames: ['service', 'outcome'],
      registers: [this.registry],
    });
    this.riskHistoryReports = new Counter({
      name: 'risk_history_reports_total',
      help: 'Total attempts to report a posted transfer to Tazama',
      labelNames: ['service', 'status'],
      registers: [this.registry],
    });
    this.riskListener = new Gauge({
      name: 'risk_listener_connected',
      help: 'Whether the PostgreSQL LISTEN connection is up',
      labelNames: ['service'],
      registers: [this.registry],
    });
    this.buildInfo = new Gauge({
      name: 'build_info',
      help: 'Build and version metadata',
      labelNames: ['service', 'version', 'commit'],
      registers: [this.registry],
    });
  }

  recordHttpRequest(labels: {
    route: string;
    method: string;
    status: string;
    version: string;
    durationSeconds: number;
  }): void {
    const metricLabels = {
      service: 'transaction-api',
      route: labels.route,
      method: labels.method,
      status: labels.status,
      version: labels.version,
    };
    this.httpRequests.inc(metricLabels);
    this.httpDuration.observe(metricLabels, labels.durationSeconds);
  }

  recordTransaction(status: TransactionStatus, version: string): void {
    this.transactions.inc({ service: 'transaction-api', status, version });
  }

  recordLedgerRequest(status: LedgerStatus, version: string): void {
    this.ledgerRequests.inc({ service: 'transaction-api', status, version });
  }

  recordSqsPublish(status: SqsStatus, version: string): void {
    this.sqsPublish.inc({
      service: 'transaction-api',
      queue: 'receipt-commands',
      status,
      version,
    });
  }

  recordRiskEvaluation(
    outcome: string,
    reason: string,
    durationSeconds: number,
  ): void {
    const service = 'transaction-api';
    this.riskEvaluations.inc({ service, outcome, reason });
    this.riskDuration.observe({ service, outcome }, durationSeconds);
  }

  recordRiskCallback(outcome: string): void {
    this.riskCallbacks.inc({ service: 'transaction-api', outcome });
  }

  recordRiskHistoryReport(status: 'success' | 'failure'): void {
    this.riskHistoryReports.inc({ service: 'transaction-api', status });
  }

  setRiskListenerConnected(connected: boolean): void {
    this.riskListener.set({ service: 'transaction-api' }, connected ? 1 : 0);
  }

  get contentType(): string {
    return this.registry.contentType;
  }

  render(): Promise<string> {
    this.buildInfo.set(
      {
        service: 'transaction-api',
        version: this.config.get<string>('SERVICE_VERSION', 'v1'),
        commit: this.config.get<string>('GIT_COMMIT', 'local'),
      },
      1,
    );

    return this.registry.metrics();
  }
}
