import {
  accountKey,
  entityKey,
  pacs002,
  pacs008,
  transferMessage,
} from './tazama-messages';

const posted = {
  operationId: 'op_1',
  postedAt: new Date('2026-01-01T00:00:00.000Z'),
  amount: 100,
  currency: 'ARS',
  debtorAccount: 'alice',
  creditorAccount: 'bob',
};

describe('Tazama messages', () => {
  // TMS arma las claves así a partir del pacs.008. Si no coinciden, la regla no
  // encuentra el historial y todo parece limpio.
  it('uses the same keys TMS derives from pacs.008', () => {
    const { CdtTrfTxInf: info } = pacs008(posted).FIToFICstmrCdtTrf;
    const [debtorAccount] = info.DbtrAcct.Id.Othr;
    const [debtor] = info.Dbtr.Id.PrvtId.Othr;
    const member = info.DbtrAgt.FinInstnId.ClrSysMmbId.MmbId;

    expect(accountKey('alice')).toBe(
      `${debtorAccount.Id}${debtorAccount.SchmeNm.Prtry}${member}`,
    );
    expect(entityKey('alice')).toBe(`${debtor.Id}${debtor.SchmeNm.Prtry}`);

    const message = transferMessage({
      ...posted,
      evaluationId: 'eval_1',
      createdAt: posted.postedAt,
    });
    expect(message.Debtor.AccountId).toBe(accountKey('alice'));
    expect(message.MsgId).toBe('eval_1');
    expect(message.EndToEndId).toBe('op_1');
  });

  it('builds the same history messages every time', () => {
    expect(pacs008(posted)).toEqual(pacs008(posted));
    expect(pacs002(posted)).toEqual(pacs002(posted));
    expect(pacs002(posted).FIToFIPmtSts.TxInfAndSts.TxSts).toBe('ACCC');
  });
});
