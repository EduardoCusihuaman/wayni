// Arma el paquete a partir de los archivos nativos de Tazama. Lo único que agrega es la versión (cfg).
//   node ci/paquete.mjs validar
//   node ci/paquete.mjs entregar <carpeta de la rama entregas>
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const leerJson = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));
const carpeta = (raiz, nombre) =>
  fs.readdirSync(path.join(raiz, nombre)).filter((f) => f.endsWith('.json')).sort()
    .map((f) => ({ nombre: f.slice(0, -5), ...{ contenido: leerJson(path.join(raiz, nombre, f)) } }));

export function leer(raiz) {
  const [mapa] = carpeta(raiz, 'network-maps');
  return {
    rules: carpeta(raiz, 'rules').map((x) => x.contenido),
    typologies: carpeta(raiz, 'typologies'),
    networkMap: mapa.contenido,
  };
}

// Tazama acepta configuraciones inválidas y la regla deja de alertar: por eso se controla acá.
export function validar({ rules, typologies, networkMap }) {
  const errores = [];
  const porId = new Map(rules.map((r) => [r.id, r]));
  for (const r of rules) {
    const e = (m) => errores.push(`${r.id}: ${m}`);
    if ('cfg' in r) e('no escribas cfg, la versión la pone el pipeline');
    for (const [k, v] of Object.entries(r.config?.parameters ?? {}))
      if (typeof v !== 'number' || !(v > 0)) e(`${k} tiene que ser un número mayor que cero`);
    const bandas = r.config?.bands ?? [];
    if (!bandas.length) e('no tiene bandas');
    bandas.forEach((b, i) => {
      const anterior = bandas[i - 1];
      if (!b.reason) e(`${b.subRuleRef} no tiene motivo`);
      if (i === 0 && b.lowerLimit !== undefined) e(`${b.subRuleRef} es la primera y no puede tener lowerLimit`);
      if (anterior && b.lowerLimit !== anterior.upperLimit)
        e(`hueco o superposición entre ${anterior.subRuleRef} (hasta ${anterior.upperLimit}) y ${b.subRuleRef} (desde ${b.lowerLimit})`);
      if (i === bandas.length - 1 && b.upperLimit !== undefined) e(`${b.subRuleRef} es la última y no puede tener upperLimit`);
    });
  }
  for (const { nombre, contenido: t } of typologies)
    for (const uso of t.rules) {
      const e = (m) => errores.push(`${nombre}: ${m}`);
      if (!t.expression.includes(uso.termId) && !uso.id.startsWith('EFRuP')) e(`${uso.termId} no está en la expresión`);
      const regla = porId.get(uso.id);
      if (!regla) { if (uso.cfg === undefined) e(`la regla ${uso.id} no existe`); continue; }
      const salidas = ['.err', ...[...(regla.config.exitConditions ?? []), ...regla.config.bands].map((b) => b.subRuleRef)];
      const pesos = uso.wghts.map((w) => w.ref);
      for (const s of salidas) if (!pesos.includes(s)) e(`falta el peso de ${uso.id}${s}`);
      for (const p of pesos) if (!salidas.includes(p)) e(`${uso.id}${p} no es una salida de la regla`);
    }
  for (const m of networkMap.messages)
    for (const t of m.typologies)
      if (!t.cfg.includes('@') && !typologies.some((x) => x.nombre === t.cfg)) errores.push(`mapa: la tipología ${t.cfg} no existe`);
  return errores;
}

const IGNORAR = new Set(['creDtTm', 'updDtTm', 'tenantId', 'active']);
export const canonico = (o) => JSON.stringify(o, (k, v) =>
  IGNORAR.has(k) ? undefined
    : v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1))) : v);
const numero = (v) => v.split('.').map(Number);
const comparar = (a, b) => numero(a).reduce((r, n, i) => r || n - numero(b)[i], 0);
const versionDe = (p) => p.networkMap.cfg.replace('wallet-', '');

function nivel(antes, ahora) {
  if (!antes) return 'minor';
  const salidas = (p) => JSON.stringify(p.rules.map((r) => [r.id.split('@')[0], r.config.bands.map((b) => b.subRuleRef)]));
  const bloqueo = (p) => JSON.stringify(p.typologies.map((t) => t.workflow.interdictionThreshold));
  if (salidas(antes) !== salidas(ahora) || bloqueo(antes) !== bloqueo(ahora)) return 'major';
  const sinTextos = (p) => JSON.stringify(p, (k, v) => (['desc', 'reason', 'name', 'typology_name', 'cfg', ...IGNORAR].includes(k) ? undefined : v));
  return sinTextos(antes) === sinTextos(ahora) ? 'patch' : 'minor';
}

// El número sale del MAYOR publicado, no del activo: después de volver atrás no se repite ninguno.
// Si el contenido ya se publicó, se reutiliza ese paquete en vez de crear otro igual.
export function armar(fuente, publicados = [], activo = null) {
  const ordenados = [...publicados].sort((a, b) => comparar(versionDe(a), versionDe(b)));
  const base = ordenados.find((p) => versionDe(p) === activo) ?? ordenados.at(-1);
  const construir = (version) => {
    const yaPublicado = (tipo, armado, clave) => ordenados.flatMap((p) => p[tipo])
      .find((x) => canonico({ ...x, cfg: null }) === canonico({ ...armado, cfg: null }) && clave(x));
    const rules = fuente.rules.map((r) => {
      const igual = yaPublicado('rules', r, () => true);
      return { id: r.id, cfg: igual?.cfg ?? version, ...r };
    });
    const cfgDe = (uso) => (uso.cfg !== undefined ? uso : { id: uso.id, cfg: rules.find((r) => r.id === uso.id).cfg, ...uso });
    const typologies = fuente.typologies.map(({ nombre, contenido }) => {
      const t = { ...contenido, rules: contenido.rules.map(cfgDe) };
      const igual = yaPublicado('typologies', t, (x) => x.cfg.startsWith(nombre + '@'));
      return { ...t, cfg: igual?.cfg ?? `${nombre}@${version}`, nombre };
    });
    const messages = fuente.networkMap.messages.map((m) => ({
      ...m, cfg: m.cfg ?? version,
      typologies: m.typologies.map((t) => ({ ...t, cfg: typologies.find((x) => x.nombre === t.cfg)?.cfg ?? t.cfg, rules: t.rules.map(cfgDe) })),
    }));
    return { rules, typologies: typologies.map(({ nombre, ...t }) => t), networkMap: { ...fuente.networkMap, active: false, cfg: `wallet-${version}`, messages } };
  };
  for (const p of ordenados) if (canonico(construir(versionDe(p))) === canonico(p)) return { version: versionDe(p), nivel: 'ninguno', nuevo: false, paquete: p };
  const tentativo = construir('0.0.0');
  const n = nivel(base, tentativo);
  const [a, b, c] = ordenados.length ? numero(versionDe(ordenados.at(-1))) : [0, 0, 0];
  const version = !ordenados.length ? '1.0.0' : n === 'major' ? `${a + 1}.0.0` : n === 'minor' ? `${a}.${b + 1}.0` : `${a}.${b}.${c + 1}`;
  return { version, nivel: n, nuevo: true, paquete: construir(version) };
}

// Acepta también el formato que ya usa el repositorio, con una sola regla y tipología
export const normalizar = (p) => ({ rules: p.rules ?? [p.rule], typologies: p.typologies ?? [p.typology], networkMap: p.networkMap });
export function leerEntregas(dir) {
  const d = path.join(dir, 'paquetes');
  const publicados = fs.existsSync(d) ? fs.readdirSync(d).filter((f) => f.endsWith('.json')).map((f) => normalizar(leerJson(path.join(d, f)))) : [];
  const f = path.join(dir, 'activo.json');
  return { publicados, activo: fs.existsSync(f) ? leerJson(f).package.replace('wallet-', '') : null };
}

export function entregar(raiz, dir) {
  const fuente = leer(raiz);
  const errores = validar(fuente);
  if (errores.length) throw new Error(errores.join('\n'));
  const { publicados, activo } = leerEntregas(dir);
  const r = armar(fuente, publicados, activo);
  const escribir = (f, o) => { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), JSON.stringify(o, null, 2) + '\n'); };
  if (r.nuevo) escribir(`paquetes/${r.version}.json`, r.paquete);
  escribir('activo.json', { package: `wallet-${r.version}` });
  // Lo que aplica Argo CD: el paquete pedido, el anterior y el código que publica. JSON también es YAML.
  const anterior = publicados.find((p) => versionDe(p) === activo) ?? null;
  const mapa = (name, data) => ({ apiVersion: 'v1', kind: 'ConfigMap', metadata: { name, namespace: 'tazama' }, data });
  const ci = path.join(raiz, 'ci');
  escribir('manifiestos/entrega.yaml', mapa('reglas-entrega', { 'entrega.json': JSON.stringify({ paquete: r.paquete, anterior }) }));
  escribir('manifiestos/codigo.yaml', mapa('reglas-publicar', Object.fromEntries(['publicar.mjs', 'tazama.mjs', 'paquete.mjs', 'mensajes.mjs'].map((f) => [f, fs.readFileSync(path.join(ci, f), 'utf8')]))));
  fs.copyFileSync(path.join(ci, 'publicar-job.yaml'), path.join(dir, 'manifiestos/publicar-job.yaml'));
  return { ...r, anterior: activo };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const raiz = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
  if (process.argv[2] === 'validar') {
    const errores = validar(leer(raiz));
    errores.forEach((e) => console.error('- ' + e));
    process.exit(errores.length ? 1 : 0);
  }
  const { version, nivel: n, nuevo, anterior } = entregar(raiz, process.argv[3]);
  console.log(JSON.stringify({ version, nivel: n, nuevo, anterior }));
}
