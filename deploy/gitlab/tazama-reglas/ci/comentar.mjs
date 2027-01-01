// Deja la simulación como comentario del MR. Si ya hay uno, lo actualiza.
// El token es de nivel Reporter: puede comentar, no puede hacer merge.
import fs from 'node:fs';

const { CI_API_V4_URL, CI_PROJECT_ID, CI_MERGE_REQUEST_IID, COMENTARIOS_TOKEN } = process.env;
const MARCA = '<!-- simulacion -->';
const notas = `${CI_API_V4_URL}/projects/${CI_PROJECT_ID}/merge_requests/${CI_MERGE_REQUEST_IID}/notes`;
const pedir = async (metodo, url, cuerpo) => {
  const r = await fetch(url, {
    method: metodo,
    headers: { 'PRIVATE-TOKEN': COMENTARIOS_TOKEN, 'content-type': 'application/json' },
    body: cuerpo && JSON.stringify(cuerpo),
  });
  if (!r.ok) throw new Error(`comentario: HTTP ${r.status}`);
  return r.json();
};

if (CI_MERGE_REQUEST_IID && COMENTARIOS_TOKEN && fs.existsSync('simulacion.md')) {
  const body = `${MARCA}\n${fs.readFileSync('simulacion.md', 'utf8')}`;
  const anterior = (await pedir('GET', `${notas}?per_page=100`)).find((n) => n.body.startsWith(MARCA));
  await pedir(anterior ? 'PUT' : 'POST', anterior ? `${notas}/${anterior.id}` : notas, { body });
}
