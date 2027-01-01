// Lo que corre en cada MR: valida, simula con el paquete activo y con el propuesto, y resume.
//   node ci/revisar.mjs <carpeta de entregas>      sale con 1 si falla un caso obligatorio
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { armar, leer, leerEntregas, validar } from './paquete.mjs';
import { acreditar, evaluar, publicar } from './tazama.mjs';

const RAIZ = path.join(import.meta.dirname, '..');
const ms = (t) => { const [, c, u] = /^(\d+)([mhd])$/.exec(t); return c * { m: 60_000, h: 3_600_000, d: 86_400_000 }[u]; };
const duracion = (v) => (v % 86_400_000 === 0 ? `${v / 86_400_000} d` : v % 3_600_000 === 0 ? `${v / 3_600_000} h` : `${v / 60_000} min`);
const salir = (texto, codigo, casos = []) => {
  fs.writeFileSync(path.join(RAIZ, 'simulacion.md'), texto + '\n');
  const x = (s) => String(s).replace(/[<>&"]/g, (c) => `&#${c.charCodeAt(0)};`);
  fs.writeFileSync(path.join(RAIZ, 'casos.xml'), `<?xml version="1.0" encoding="UTF-8"?>\n<testsuite name="Casos de Fraude" tests="${casos.length}">\n${casos.map((c) =>
    `  <testcase classname="casos" name="${x(c.name)}">${c.bien ? '' : c.required ? `<failure message="${x(c.detalle)}"/>` : `<skipped message="${x(c.detalle)}"/>`}</testcase>`).join('\n')}\n</testsuite>\n`);
  console.log(texto);
  process.exit(codigo);
};

// Quien cambia una regla no puede cambiar en el mismo MR el caso que la controla.
const base = process.env.CI_MERGE_REQUEST_DIFF_BASE_SHA;
if (base) {
  const cambios = execFileSync('git', ['diff', '--name-status', '--no-renames', base, 'HEAD'], { cwd: RAIZ, encoding: 'utf8' }).split('\n').map((l) => l.split('\t'));
  const casos = cambios.filter(([t, f]) => t !== 'A' && f?.startsWith('cases/')).map(([, f]) => f);
  const reglas = cambios.some(([, f]) => /^(rules|typologies|network-maps)\//.test(f ?? ''));
  if (casos.length && reglas) salir(`## ❌ Separar en dos MR\n\nEste cambio toca una regla y también casos que ya existían: ${casos.join(', ')}. Se pueden agregar casos nuevos, pero no modificar los que la controlan.`, 1);
}

const fuente = leer(RAIZ);
const errores = validar(fuente);
if (errores.length) salir(`## ❌ Configuración inválida\n\n${errores.map((e) => `- ${e}`).join('\n')}`, 1);

const { publicados, activo } = leerEntregas(process.argv[2]);
const propuesto = armar(fuente, publicados, activo);
const actual = publicados.find((p) => p.networkMap.cfg === `wallet-${activo}`);
const casos = fs.readdirSync(path.join(RAIZ, 'cases')).filter((f) => f.endsWith('.json')).sort().map((f) => JSON.parse(fs.readFileSync(path.join(RAIZ, 'cases', f), 'utf8')));

async function correr(paquete) {
  await publicar(paquete);
  return Promise.all(casos.map(async (c, i) => {
    const cuenta = `caso${i}-${Date.now()}`;
    for (const hace of c.credits) await acreditar(cuenta, ms(hace));
    return evaluar(cuenta);
  }));
}
const antes = await correr(actual);
// Se compara con el activo, no con "nuevo": un cambio revertido que se vuelve a proponer ya está publicado.
const despues = propuesto.version === activo ? antes : await correr(propuesto.paquete);

const filas = casos.map((c, i) => {
  const [a, b] = [antes[i]?.estado, despues[i]?.estado];
  return { ...c, a, b, bien: b === c.expect, estabaBien: a === c.expect, detalle: `tenía que dar ${c.expect} y dio ${b ?? 'sin respuesta'}` };
});
const cambios = fuente.rules.flatMap((r) => {
  const v = actual.rules.find((x) => x.id === r.id);
  if (!v) return [`| ${r.id} | — | regla nueva |`];
  const l = [];
  for (const k of Object.keys(r.config.parameters)) if (r.config.parameters[k] !== v.config.parameters[k]) {
    const f = (x) => (k === 'maxQueryRange' ? `${duracion(x)}` : x);
    l.push(`| ${r.id} · ${k} | ${f(v.config.parameters[k])} | ${f(r.config.parameters[k])} |`);
  }
  r.config.bands.forEach((b) => { const w = v.config.bands.find((y) => y.subRuleRef === b.subRuleRef); if (w && w.reason !== b.reason) l.push(`| ${r.id} · ${b.subRuleRef} | ${w.reason} | ${b.reason} |`); });
  return l;
});
const palabra = (s) => ({ ALRT: 'frena', NALT: 'pasa' })[s] ?? 'sin respuesta';
const marca = (s, bien) => `${bien ? '✅' : '❌'} ${palabra(s)}`;
const rotos = filas.filter((f) => f.estabaBien && !f.bien);
const arreglados = filas.filter((f) => !f.estabaBien && f.bien);
const bloquean = filas.filter((f) => f.required && !f.bien);
salir([
  `## ${bloquean.length ? '❌' : '✅'} Paquete ${activo} → ${propuesto.version}`, '',
  ...(cambios.length ? ['| Cambia | Antes | Después |', '|---|---|---|', ...cambios, ''] : []),
  '| Caso | Debe | Antes | Después |', '|---|---|---|---|',
  ...filas.map((f) => `| ${f.name}${f.required ? '' : ' _(informativo)_'} | ${palabra(f.expect)} | ${marca(f.a, f.estabaBien)} | ${marca(f.b, f.bien)} |`), '',
  `**Mejora:** ${arreglados.map((f) => f.name).join('; ') || 'nada'}`, '',
  `**Empeora:** ${rotos.map((f) => f.name).join('; ') || 'nada'}`, '',
  bloquean.length ? 'No se puede hacer merge: falla un caso obligatorio.'
    : rotos.length ? 'Se puede hacer merge, pero **quien aprueba acepta lo que empeora**.' : 'Se puede hacer merge.',
].join('\n'), bloquean.length ? 1 : 0, filas);
