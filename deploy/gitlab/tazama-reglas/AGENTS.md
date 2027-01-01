# Reglas de Fraude

Instrucciones para personas y para agentes de IA. El formato es el de Tazama, sin agregados.

## Configuración

- Cada archivo de `rules/` es una regla. `parameters` son sus valores y `bands` sus salidas.
- `maxQueryRange` está en milisegundos: 1 hora son 3600000.
- Las bandas son contiguas: el `upperLimit` de una es el `lowerLimit` de la siguiente.
- Si cambia un valor, actualizar los `reason` que lo mencionan. Fraude los lee en cada alerta.
- No crear formatos ni archivos de configuración nuevos.
- No escribir `cfg` en lo que es nuestro: la versión la pone el pipeline.
- No cambiar el número de `id` (`w01@1.0.0`): es la versión del código, que es de Ingeniería.

## Casos

- `cases/` dice qué tiene que frenar (`ALRT`) y qué tiene que pasar (`NALT`).
- Se pueden agregar casos junto con una regla. Modificar o borrar uno que ya existe va en otro MR.
- Si un caso obligatorio falla, no cambiar el caso: contarle a Fraude qué se pierde.
- No usar datos de clientes.

## Entrega

- Antes de abrir el MR: `node ci/paquete.mjs validar`.
- En la descripción del MR, explicar el motivo y qué deja de detectar.
- No tocar la rama `entregas`, ni activar nada en Tazama a mano.
