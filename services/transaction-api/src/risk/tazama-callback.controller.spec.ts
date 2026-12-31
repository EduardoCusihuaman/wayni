import type { StructuredLoggerService } from '../logging/structured-logger.service';
import { MetricsService } from '../metrics/metrics.service';
import type { RiskConfig } from './risk.config';
import type { RiskRepository } from './risk.repository';
import { TazamaCallbackController } from './tazama-callback.controller';

const PATH = '/internal/tazama/results';
const result = {
  transaction: {
    TxTp: 'wallet_transfer_v1',
    MsgId: 'eval_1',
    Payload: { EndToEndId: 'op_1' },
  },
  report: { status: 'ALRT' },
};

describe('TazamaCallbackController', () => {
  const recordDecision = jest.fn(() => Promise.resolve('recorded'));
  const controller = (config: Partial<RiskConfig> | null) =>
    new TazamaCallbackController(
      config as RiskConfig | null,
      { recordDecision } as unknown as RiskRepository,
      new MetricsService(),
      { info: jest.fn() } as unknown as StructuredLoggerService,
    );
  const enabled = controller({ expectedRules: [] });

  beforeEach(() => recordDecision.mockClear());

  it('stores the decision', async () => {
    await expect(enabled.receive({ path: PATH }, result)).resolves.toEqual({
      result: 'recorded',
    });
    expect(recordDecision).toHaveBeenCalledWith(
      expect.objectContaining({ evaluationId: 'eval_1', verdict: 'rejected' }),
    );
  });

  it('accepts and ignores results about the history', async () => {
    const body = { ...result, transaction: { TxTp: 'pacs.002.001.12' } };

    await expect(enabled.receive({ path: PATH }, body)).resolves.toEqual({
      result: 'ignored',
    });
    expect(recordDecision).not.toHaveBeenCalled();
  });

  it.each(['/INTERNAL/tazama/results', `${PATH}/`])(
    'does not answer on %s, which the Istio policy may not cover',
    async (path) => {
      await expect(enabled.receive({ path }, result)).rejects.toMatchObject({
        status: 404,
      });
    },
  );

  it('does not exist when the control is off', async () => {
    await expect(
      controller(null).receive({ path: PATH }, result),
    ).rejects.toMatchObject({ status: 404 });
  });
});
