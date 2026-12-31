// Arma los mensajes que se envían a Tazama.

export const TRANSFER_MESSAGE = 'wallet_transfer_v1';

// Tazama identifica una cuenta con "<id><esquema><entidad>" y a su titular con
// "<id><esquema>". TMS arma esas claves a partir del pacs.008; el mensaje propio
// tiene que usar las mismas, o la regla y Event Flow no encuentran nada.
const ACCOUNT_SCHEME = 'WALLET';
const ENTITY_SCHEME = 'WALLETUSER';
const MEMBER = 'lab001';

export const accountKey = (account: string): string =>
  `${account}${ACCOUNT_SCHEME}${MEMBER}`;
export const entityKey = (account: string): string =>
  `${account}${ENTITY_SCHEME}`;

export interface TransferMessageInput {
  evaluationId: string;
  operationId: string;
  createdAt: Date;
  amount: number;
  currency: string;
  debtorAccount: string;
  creditorAccount: string;
}

export function transferMessage(input: TransferMessageInput) {
  const party = (account: string) => ({
    EntityId: entityKey(account),
    AccountId: accountKey(account),
  });

  return {
    MsgId: input.evaluationId,
    EndToEndId: input.operationId,
    CreDtTm: input.createdAt.toISOString(),
    Amt: input.amount,
    Ccy: input.currency,
    Debtor: party(input.debtorAccount),
    Creditor: party(input.creditorAccount),
  };
}

export interface PostedTransfer {
  operationId: string;
  postedAt: Date;
  amount: number;
  currency: string;
  debtorAccount: string;
  creditorAccount: string;
}

// Los identificadores y las fechas salen de la fila guardada: reenviar el mismo
// asiento produce el mismo mensaje y Tazama no lo duplica en el historial.
export function pacs008(transfer: PostedTransfer) {
  const { operationId, currency } = transfer;
  const amount = { Amt: { Amt: transfer.amount, Ccy: currency } };
  const noCharge = { Amt: { Amt: 0, Ccy: currency }, Agt: agent() };

  return {
    TxTp: 'pacs.008.001.10',
    FIToFICstmrCdtTrf: {
      GrpHdr: {
        MsgId: `${operationId}-008`,
        CreDtTm: transfer.postedAt.toISOString(),
        NbOfTxs: 1,
        SttlmInf: { SttlmMtd: 'CLRG' },
      },
      CdtTrfTxInf: {
        PmtId: { InstrId: operationId, EndToEndId: operationId },
        IntrBkSttlmAmt: amount,
        InstdAmt: amount,
        ChrgBr: 'DEBT',
        ChrgsInf: noCharge,
        InitgPty: person(transfer.debtorAccount),
        Dbtr: person(transfer.debtorAccount),
        DbtrAcct: account(transfer.debtorAccount),
        DbtrAgt: agent(),
        CdtrAgt: agent(),
        Cdtr: person(transfer.creditorAccount),
        CdtrAcct: account(transfer.creditorAccount),
        Purp: { Cd: 'MP2P' },
      },
      RgltryRptg: { Dtls: { Tp: 'NONE', Cd: '0' } },
      RmtInf: { Ustrd: '' },
      SplmtryData: {
        Envlp: {
          Doc: {
            Xprtn: transfer.postedAt.toISOString(),
            InitgPty: { Glctn: { Lat: '0', Long: '0' } },
          },
        },
      },
    },
  };
}

export function pacs002(transfer: PostedTransfer) {
  // Un instante después: el orden entre los dos mensajes queda explícito.
  const createdAt = new Date(transfer.postedAt.getTime() + 1).toISOString();

  return {
    TxTp: 'pacs.002.001.12',
    FIToFIPmtSts: {
      GrpHdr: { MsgId: `${transfer.operationId}-002`, CreDtTm: createdAt },
      TxInfAndSts: {
        OrgnlInstrId: transfer.operationId,
        OrgnlEndToEndId: transfer.operationId,
        TxSts: 'ACCC',
        ChrgsInf: [],
        AccptncDtTm: createdAt,
        InstgAgt: agent(),
        InstdAgt: agent(),
      },
    },
  };
}

function agent() {
  return { FinInstnId: { ClrSysMmbId: { MmbId: MEMBER } } };
}

function account(id: string) {
  return {
    Id: { Othr: [{ Id: id, SchmeNm: { Prtry: ACCOUNT_SCHEME } }] },
    Nm: id,
  };
}

// El esquema de TMS exige datos personales. Son constantes sintéticas.
function person(id: string) {
  return {
    Nm: id,
    Id: {
      PrvtId: {
        DtAndPlcOfBirth: {
          BirthDt: '1970-01-01',
          CityOfBirth: 'Unknown',
          CtryOfBirth: 'ZZ',
        },
        Othr: [{ Id: id, SchmeNm: { Prtry: ENTITY_SCHEME } }],
      },
    },
    CtctDtls: { MobNb: '+00-000000000' },
  };
}
