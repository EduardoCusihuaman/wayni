// Compara lo que pide Git con lo que Tazama usa de verdad. Argo CD no puede verlo: está en la base.
//   node ci/estado.mjs <carpeta de entregas>
import fs from 'node:fs';
import path from 'node:path';
import { evaluar } from './tazama.mjs';

const pedido = JSON.parse(fs.readFileSync(path.join(process.argv[2], 'activo.json'), 'utf8')).package;
const enUso = (await evaluar(`estado-${Date.now()}`))?.paquete ?? 'sin respuesta';
console.log(`Git pide:      ${pedido}\nTazama usa:    ${enUso}\nEstado:        ${pedido === enUso ? 'SINCRONIZADO' : 'DISTINTO'}`);
process.exitCode = pedido === enUso ? 0 : 1;
