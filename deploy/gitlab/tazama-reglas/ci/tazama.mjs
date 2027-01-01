// Lo único que habla con Tazama. Solo usa sus API y el monitoreo de NATS.
import { canonico } from './paquete.mjs';
import { pacs002, pacs008, transferMessage } from './mensajes.mjs';

const e = process.env;
const ADMIN = e.TAZAMA_ADMIN_URL ?? 'http://127.0.0.1:3301';
const TMS = e.TAZAMA_TMS_URL ?? 'http://127.0.0.1:3300';
const DEMS = e.TAZAMA_DEMS_URL ?? 'http://127.0.0.1:3302';
const NATS = e.NATS_MONITOR_URL ?? 'http://127.0.0.1:8322';
export const pausa = (ms) => new Promise((r) => setTimeout(r, ms));
let guardado = e.TAZAMA_TOKEN;

async function token() {
  if (guardado) return guardado;
  const r = await fetch(`${e.TAZAMA_AUTH_URL}/v1/auth/login`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: e.TAZAMA_USERNAME, password: e.TAZAMA_PASSWORD }),
  });
  if (!r.ok) throw new Error(`auth-service: HTTP ${r.status}`);
  return (guardado = await r.text());
}

async function pedir(metodo, url, cuerpo, cabeceras = {}) {
  const r = await fetch(url, { method: metodo, headers: { 'content-type': 'application/json', ...cabeceras }, body: cuerpo && JSON.stringify(cuerpo) });
  const texto = await r.text();
  let datos = texto;
  try { datos = JSON.parse(texto); } catch { /* no era JSON */ }
  return { estado: r.status, datos };
}
const debe = (r, que) => { if (r.estado >= 300) throw new Error(`${que}: HTTP ${r.estado} ${JSON.stringify(r.datos).slice(0, 200)}`); return r.datos; };

export async function escuchan(canales, ms = 60_000) {
  const fin = Date.now() + ms;
  for (;;) {
    const { datos } = await pedir('GET', `${NATS}/connz?subs=1&limit=1024`);
    const hay = new Set(datos.connections.flatMap((c) => c.subscriptions_list ?? []));
    const faltan = canales.filter((c) => !hay.has(c));
    if (!faltan.length || Date.now() > fin) return faltan;
    await pausa(250);
  }
}

// Tazama guarda los pesos como números y descarta typology_name y name.
const comoTazama = (o) => canonico(JSON.parse(JSON.stringify(o, (k, v) => (['typology_name', 'name'].includes(k) ? undefined : k === 'wght' ? Number(v) : v))));

// Nunca sobrescribe: si la versión existe, tiene que ser idéntica.
async function cargar(tipo, o) {
  const ruta = `${ADMIN}/v1/admin/configuration/${tipo}`;
  const id = tipo === 'network_map' ? o.cfg : `${encodeURIComponent(o.id)}/${encodeURIComponent(o.cfg)}`;
  const actual = await pedir('GET', `${ruta}/${id}`);
  if (actual.estado === 200) {
    if (comoTazama(actual.datos.data ?? actual.datos) !== comoTazama(o)) throw new Error(`${tipo} ${o.cfg} ya está publicado con otro contenido`);
    return;
  }
  debe(await pedir('POST', ruta, o), `${tipo} ${o.cfg}`);
}

export async function publicar(p, espera) {
  const reglas = p.networkMap.messages.flatMap((m) => m.typologies.flatMap((t) => t.rules.map((r) => r.id)));
  const faltan = await escuchan([...new Set(reglas)].map((id) => `sub-rule-${id}`), espera);
  if (faltan.length) throw new Error(`no se activa ${p.networkMap.cfg}: no escuchan ${faltan.join(', ')}`);
  for (const r of p.rules) await cargar('rule', r);
  for (const t of p.typologies) await cargar('typology', t);
  await cargar('network_map', p.networkMap);
  await activar(p);
}

export async function activar(p) {
  debe(await pedir('POST', `${ADMIN}/v1/admin/configuration/network_map/${p.networkMap.cfg}/activate`, { reloadMode: 'cascade' }), `activar ${p.networkMap.cfg}`);
  // El mapa llega un instante después: se confirma con una cuenta descartable.
  for (let i = 0; i < 40; i++) {
    const r = await evaluar(`control-${Date.now()}`);
    if (r?.paquete === p.networkMap.cfg) {
      const mal = r.reglas.filter((x) => x.salida === '.err');
      const falta = p.rules.filter((x) => !r.reglas.some((y) => y.id === x.id));
      if (mal.length || falta.length) throw new Error(`el control de ${r.paquete} falló: ${[...mal, ...falta].map((x) => x.id).join(', ')}`);
      return;
    }
    await pausa(250);
  }
  throw new Error(`Tazama no empezó a usar ${p.networkMap.cfg}`);
}

let n = 0;
const id = (t) => `${t}-${process.pid}-${Date.now()}-${n++}`;
export async function acreditar(cuenta, hace = 0) {
  const t = { operationId: id('op'), postedAt: new Date(Date.now() - hace), amount: 100, currency: 'ARS', debtorAccount: id('pagador'), creditorAccount: cuenta };
  debe(await pedir('POST', `${TMS}/v1/evaluate/iso20022/pacs.008.001.10`, pacs008(t)), 'pacs.008');
  debe(await pedir('POST', `${TMS}/v1/evaluate/iso20022/pacs.002.001.12`, pacs002(t)), 'pacs.002');
}

// Pregunta por una transferencia sin moverla, igual que transaction-api.
export async function evaluar(cuenta, ms = 5_000) {
  const evaluationId = id('ev');
  const cuerpo = transferMessage({ evaluationId, operationId: id('op'), createdAt: new Date(), amount: 100, currency: 'ARS', debtorAccount: cuenta, creditorAccount: id('salida') });
  debe(await pedir('POST', `${DEMS}/dems-engine/DEFAULT/v1/wallet/wallet_transfer_v1`, cuerpo, { authorization: `Bearer ${await token()}` }), 'DEMS');
  const fin = Date.now() + ms;
  while (Date.now() < fin) {
    const { estado, datos } = await pedir('GET', `${ADMIN}/v1/admin/reports/getreportbymsgid?msgid=${evaluationId}`);
    const x = estado === 200 && (datos?.data ?? datos);
    if (x?.report) {
      const t = x.report.tadpResult?.typologyResult ?? [];
      return { estado: x.report.status, paquete: x.networkMap?.cfg, puntaje: Math.max(...t.map((y) => Number(y.result))),
        reglas: t.flatMap((y) => y.ruleResults.map((z) => ({ id: z.id, salida: z.subRuleRef }))) };
    }
    await pausa(80);
  }
  return null;
}
