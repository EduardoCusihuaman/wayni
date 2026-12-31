export interface RiskTransfer {
  operationId: string;
  amount: number;
  currency: string;
  debtorAccount?: string;
  creditorAccount?: string;
}

export type RiskOutcome =
  // El control no bloquea: está apagado o solo observa.
  | 'not_required'
  | 'approved'
  // Tazama respondió ALRT.
  | 'rejected'
  // No hay una decisión en la que confiar. No es fraude, pero tampoco se paga.
  | 'unavailable';

export abstract class RiskPort {
  abstract readonly accountsRequired: boolean;
  abstract authorize(transfer: RiskTransfer): Promise<RiskOutcome>;
}

export class DisabledRisk implements RiskPort {
  readonly accountsRequired = false;

  authorize(): Promise<RiskOutcome> {
    return Promise.resolve('not_required');
  }
}
