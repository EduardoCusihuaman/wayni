import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { armar, canonico, entregar, leerEntregas, normalizar, validar } from './paquete.mjs';

const RAIZ = path.join(import.meta.dirname, '..');
const PAQUETES = process.env.PAQUETES ?? path.join(RAIZ, 'paquetes-iniciales');
const viejo = (v) => normalizar(JSON.parse(fs.readFileSync(path.join(PAQUETES, `${v}.json`), 'utf8')));
// Parte del paquete 1.0.0 y no de los archivos del repo: si no, cada cambio de Fraude rompería estas pruebas.
const inicial = () => {
  const p = structuredClone(viejo('1.0.0'));
  const quitar = (o) => { for (const k of ['cfg', 'creDtTm', 'updDtTm', 'tenantId', 'active']) delete o[k]; return o; };
  const propia = (u) => { if (u.id.startsWith('w01@')) delete u.cfg; };
  p.rules.forEach(quitar);
  p.typologies.forEach((t) => quitar(t).rules.forEach(propia));
  quitar(p.networkMap);
  for (const m of p.networkMap.messages) for (const t of m.typologies) {
    if (!t.cfg.startsWith('wallet-w01')) continue;
    delete m.cfg;
    t.cfg = 'wallet-w01';
    t.rules.forEach(propia);
  }
  return { rules: p.rules, typologies: [{ nombre: 'wallet-w01', contenido: p.typologies[0] }], networkMap: p.networkMap };
};
const cambiar = (limite, ventana, texto) => {
  const f = inicial();
  const { parameters, bands } = f.rules[0].config;
  parameters.maxQueryRange = ventana;
  bands[0].upperLimit = bands[1].lowerLimit = limite;
  bands[0].reason = `Menos de ${limite} ingresos en ${texto}`;
  bands[1].reason = `${limite} ingresos o más en ${texto}`;
  return f;
};
const DIA = 86_400_000;

test('genera los mismos paquetes que hoy se escriben a mano', () => {
  const uno = armar(inicial());
  assert.equal(uno.version, '1.0.0');
  assert.equal(canonico(uno.paquete), canonico(viejo('1.0.0')));
  const dos = armar(cambiar(5, DIA, 'el último día'), [viejo('1.0.0')], '1.0.0');
  assert.equal(dos.version, '1.1.0');
  assert.equal(canonico(dos.paquete), canonico(viejo('1.1.0')));
});

test('el primer cambio de Fraude no choca con el 1.1.0 que ya existe', () => {
  const r = armar(cambiar(3, 3_600_000, 'la última hora'), [viejo('1.0.0'), viejo('1.1.0')], '1.0.0');
  assert.equal(r.version, '1.2.0');
  assert.equal(r.paquete.rules[0].id, 'w01@1.0.0', 'el código no cambia de versión');
  assert.equal(r.paquete.rules[0].cfg, '1.2.0');
});

test('volver atrás no crea un paquete nuevo ni repite un número', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'entregas-'));
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'reglas-'));
  fs.cpSync(path.join(RAIZ, 'ci'), path.join(repo, 'ci'), { recursive: true });
  const escribir = (f, o) => { fs.mkdirSync(path.dirname(path.join(repo, f)), { recursive: true }); fs.writeFileSync(path.join(repo, f), JSON.stringify(o)); };
  escribir('rules/w01.json', inicial().rules[0]);
  escribir('typologies/wallet-w01.json', inicial().typologies[0].contenido);
  escribir('network-maps/wallet.json', inicial().networkMap);
  fs.cpSync(PAQUETES, path.join(tmp, 'paquetes'), { recursive: true });
  fs.writeFileSync(path.join(tmp, 'activo.json'), '{"package":"wallet-1.0.0"}');
  const guardar = (f) => fs.writeFileSync(path.join(repo, 'rules/w01.json'), JSON.stringify(f.rules[0]));
  guardar(cambiar(3, 3_600_000, 'la última hora'));
  assert.equal(entregar(repo, tmp).version, '1.2.0');
  // revertir el MR: el contenido vuelve a ser el del 1.0.0
  guardar(inicial());
  const atras = entregar(repo, tmp);
  assert.deepEqual([atras.version, atras.nuevo], ['1.0.0', false]);
  assert.equal(leerEntregas(tmp).activo, '1.0.0');
  // y el próximo cambio distinto no reutiliza el 1.2.0
  guardar(cambiar(4, DIA, 'el último día'));
  assert.equal(entregar(repo, tmp).version, '1.3.0');
});

test('distingue textos, límites y salidas', () => {
  const p = [viejo('1.0.0')];
  const texto = inicial(); texto.rules[0].desc = 'otra';
  assert.equal(armar(texto, p, '1.0.0').version, '1.0.1');
  const peso = inicial(); peso.typologies[0].contenido.workflow.alertThreshold = 500;
  const r = armar(peso, p, '1.0.0');
  assert.deepEqual([r.version, r.paquete.rules[0].cfg], ['1.1.0', '1.0.0'], 'la regla que no cambió conserva su versión');
  const salida = inicial(); salida.rules[0].config.bands[1].upperLimit = 9;
  salida.rules[0].config.bands.push({ subRuleRef: '.03', lowerLimit: 9, reason: 'x' });
  assert.deepEqual(validar(salida), ['wallet-w01: falta el peso de w01@1.0.0.03']);
  salida.typologies[0].contenido.rules[0].wghts.push({ ref: '.03', wght: '500' });
  assert.equal(armar(salida, p, '1.0.0').version, '2.0.0');
});

test('frena lo que Tazama aceptaría en silencio', () => {
  const malo = inicial(); malo.rules[0].config.bands[1].lowerLimit = 4;
  assert.match(validar(malo)[0], /hueco o superposición/);
  const texto = inicial(); texto.rules[0].config.parameters.maxQueryRange = '1h';
  assert.match(validar(texto)[0], /número/);
  const version = inicial(); version.rules[0].cfg = '9.9.9';
  assert.match(validar(version)[0], /pipeline/);
});
