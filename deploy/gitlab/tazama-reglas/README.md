# tazama-reglas

Lo que Fraude cambia, en el formato nativo de Tazama. Cómo trabajar: [AGENTS.md](AGENTS.md).

| Carpeta | Contenido |
|---|---|
| `rules/`, `typologies/`, `network-maps/` | Configuración de Tazama, sin versión |
| `cases/` | Qué tiene que frenar y qué tiene que pasar |
| `ci/` | `paquete` arma y versiona, `revisar` simula, `publicar` activa, `estado` compara |
| `paquetes-iniciales/` | Los dos paquetes que ya existían; con ellos se crea la rama `entregas` |

La rama `entregas` la escribe el pipeline: `paquetes/` no se modifica nunca, `activo.json` dice cuál se quiere y `manifiestos/` es lo que aplica Argo CD.

**Volver atrás:** revertir el MR. Como el contenido ya se publicó, se reactiva ese paquete y no se crea otro.
