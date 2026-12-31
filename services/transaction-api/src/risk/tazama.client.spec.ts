import { createServer, IncomingMessage, Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { RiskConfig } from './risk.config';
import { TazamaClient } from './tazama.client';

const input = {
  evaluationId: 'eval_1',
  operationId: 'op_1',
  createdAt: new Date('2026-01-01T00:00:00.000Z'),
  amount: 100,
  currency: 'ARS',
  debtorAccount: 'alice',
  creditorAccount: 'bob',
};

describe('TazamaClient', () => {
  let server: Server;
  let client: TazamaClient;
  let requests: string[];
  let respond: (request: IncomingMessage) => number | undefined;

  beforeEach(async () => {
    requests = [];
    respond = () => 200;
    let logins = 0;
    server = createServer((request, response) => {
      requests.push(request.url!);
      if (request.url === '/v1/auth/login') {
        const claims = { exp: Date.now() / 1_000 + 3_600, login: ++logins };
        response.end(
          `h.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.s`,
        );
        return;
      }
      const status = respond(request);
      if (status) {
        response.writeHead(status).end('{}');
      }
    });
    await new Promise<void>((resolve) => server.listen(0, resolve));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    client = new TazamaClient({
      tenantId: 'DEFAULT',
      demsUrl: url,
      tmsUrl: url,
      authUrl: url,
      username: 'user',
      password: 'password',
    } as RiskConfig);
  });

  afterEach(() => {
    server.closeAllConnections();
    server.close();
  });

  const DEMS = '/dems-engine/DEFAULT/v1/wallet/wallet_transfer_v1';
  const LOGIN = '/v1/auth/login';

  it('logs in once for simultaneous evaluations', async () => {
    await Promise.all(
      [1, 2, 3].map(() => client.requestEvaluation(input, 500)),
    );

    expect(requests.filter((url) => url === LOGIN)).toHaveLength(1);
    expect(requests.filter((url) => url === DEMS)).toHaveLength(3);
  });

  it('gets a new token when DEMS rejects the current one', async () => {
    const tokens = new Set<string | undefined>();
    respond = ({ headers }) => {
      tokens.add(headers.authorization);
      return tokens.size === 1 ? 401 : 200;
    };

    await client.requestEvaluation(input, 500);

    expect(requests).toEqual([LOGIN, DEMS, LOGIN, DEMS]);
  });

  it('fails when DEMS rejects the message or does not answer in time', async () => {
    respond = () => 400;
    await expect(client.requestEvaluation(input, 500)).rejects.toThrow('400');

    respond = () => undefined;
    await expect(client.requestEvaluation(input, 50)).rejects.toThrow();
  });

  it('reports pacs.008 before pacs.002, and stops if the first fails', async () => {
    const transfer = { ...input, postedAt: input.createdAt };
    await client.reportTransfer(transfer);
    expect(requests).toEqual([
      '/v1/evaluate/iso20022/pacs.008.001.10',
      '/v1/evaluate/iso20022/pacs.002.001.12',
    ]);

    requests.length = 0;
    respond = () => 500;
    await expect(client.reportTransfer(transfer)).rejects.toThrow('500');
    expect(requests).toHaveLength(1);
  });
});
