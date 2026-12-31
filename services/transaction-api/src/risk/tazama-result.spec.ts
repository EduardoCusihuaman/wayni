import { parseTazamaResult } from './tazama-result';

const EXPECTED = ['w01@1.0.0', 'EFRuP@4.0.0'];

function result({
  status = 'NALT',
  rules = [
    { id: 'EFRuP@4.0.0', cfg: 'none', subRuleRef: 'none' },
    { id: 'w01@1.0.0', cfg: '1.0.0', subRuleRef: '.01', indpdntVarbl: 0 },
  ],
  mapRules = [{ id: 'EFRuP@4.0.0' }, { id: 'w01@1.0.0' }],
  txTp = 'wallet_transfer_v1',
}: {
  status?: string;
  rules?: object[];
  mapRules?: object[];
  txTp?: string;
} = {}) {
  return {
    transaction: {
      TxTp: txTp,
      MsgId: 'eval_1',
      Payload: { EndToEndId: 'op_1' },
    },
    networkMap: {
      cfg: 'wallet-1.0.0',
      messages: [
        { txTp: 'wallet_transfer_v1', typologies: [{ rules: mapRules }] },
      ],
    },
    report: {
      status,
      tadpResult: {
        typologyResult: [
          { cfg: 'wallet-w01@1.0.0', result: 0, ruleResults: rules },
        ],
      },
    },
  };
}

const verdict = (body: unknown) => parseTazamaResult(body, EXPECTED)?.verdict;

describe('parseTazamaResult', () => {
  it('approves NALT when every rule answered, and says with which package', () => {
    expect(parseTazamaResult(result(), EXPECTED)).toEqual({
      evaluationId: 'eval_1',
      operationId: 'op_1',
      verdict: 'approved',
      decision: {
        status: 'NALT',
        network_map: 'wallet-1.0.0',
        typologies: [{ cfg: 'wallet-w01@1.0.0', score: 0 }],
        rules: [
          { id: 'EFRuP@4.0.0', cfg: 'none', outcome: 'none', value: undefined },
          { id: 'w01@1.0.0', cfg: '1.0.0', outcome: '.01', value: 0 },
        ],
      },
    });
  });

  it('rejects ALRT', () => {
    expect(verdict(result({ status: 'ALRT' }))).toBe('rejected');
  });

  it('does not trust NALT when a rule failed', () => {
    const rules = [
      { id: 'EFRuP@4.0.0', subRuleRef: 'none' },
      { id: 'w01@1.0.0', subRuleRef: '.err' },
    ];
    expect(verdict(result({ rules }))).toBe('invalid');
  });

  it('does not trust NALT when an expected rule is missing, even from the map', () => {
    const rules = [{ id: 'EFRuP@4.0.0', subRuleRef: 'none' }];
    const mapRules = [{ id: 'EFRuP@4.0.0' }];
    expect(verdict(result({ rules, mapRules }))).toBe('invalid');
  });

  it('does not trust NALT when a rule in the map did not answer', () => {
    const mapRules = [
      { id: 'EFRuP@4.0.0' },
      { id: 'w01@1.0.0' },
      { id: 'w02@1.0.0' },
    ];
    expect(verdict(result({ mapRules }))).toBe('invalid');
  });

  it('does not trust an unknown status', () => {
    expect(verdict(result({ status: 'OTHER' }))).toBe('invalid');
  });

  it.each([undefined, null, [], 'x', {}, result({ txTp: 'pacs.002.001.12' })])(
    'ignores what is not a pre-payment result',
    (body) => {
      expect(parseTazamaResult(body, EXPECTED)).toBeUndefined();
    },
  );
});
