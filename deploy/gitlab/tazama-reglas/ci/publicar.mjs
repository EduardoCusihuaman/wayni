// Publica y activa el paquete que pide Git. Lo corre el Job que ordena Argo CD.
//   node ci/publicar.mjs entrega.json
import fs from 'node:fs';
import { publicar } from './tazama.mjs';

const { paquete, anterior } = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
try {
  await publicar(paquete, Number(process.env.ESPERA_MS ?? 60_000));
  console.log(`activo ${paquete.networkMap.cfg}`);
} catch (error) {
  console.error(`ERROR: ${error.message}`);
  if (anterior) {
    await publicar(anterior);
    console.error(`queda activo ${anterior.networkMap.cfg}`);
  }
  process.exitCode = 1;
}
