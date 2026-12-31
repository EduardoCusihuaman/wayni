import { ConfigService } from '@nestjs/config';
import { loadRiskConfig, riskMode } from './risk.config';

const complete = {
  DATABASE_URL: 'postgresql://db/wallet',
  VALKEY_URL: 'redis://valkey',
  RISK_EXPECTED_RULES: 'w01@1.0.0, EFRuP@4.0.0',
  TAZAMA_DEMS_URL: 'http://dems/',
  TAZAMA_TMS_URL: 'http://tms',
  TAZAMA_AUTH_URL: 'http://auth',
  TAZAMA_USERNAME: 'user',
  TAZAMA_PASSWORD: 'password',
};

describe('risk config', () => {
  it('is off by default and rejects a misspelled mode', () => {
    expect(riskMode(new ConfigService({}))).toBe('off');
    expect(() => riskMode(new ConfigService({ RISK_MODE: 'Prevent' }))).toThrow(
      'RISK_MODE',
    );
  });

  it('listens on the main database unless a direct URL is given', () => {
    const config = loadRiskConfig(new ConfigService(complete), 'prevent');

    expect(config.listenUrl).toBe(complete.DATABASE_URL);
    expect(config.demsUrl).toBe('http://dems');
    expect(config.expectedRules).toEqual(['w01@1.0.0', 'EFRuP@4.0.0']);
  });

  it.each(Object.keys(complete))('does not start without %s', (key) => {
    const config = new ConfigService({ ...complete, [key]: '' });

    expect(() => loadRiskConfig(config, 'prevent')).toThrow(key);
  });
});
