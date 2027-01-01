# Tazama completo en un contenedor, para simular los cambios de reglas en un MR.
# Copia los binarios de las mismas imágenes que corren en el cluster.
# syntax=docker/dockerfile:1
ARG TAZAMA_VERSION
ARG EVENT_DIRECTOR_VERSION
FROM tazamaorg/admin-service:${TAZAMA_VERSION} AS admin
FROM tazamaorg/event-director:${EVENT_DIRECTOR_VERSION} AS event-director
FROM tazamaorg/event-flow:${TAZAMA_VERSION} AS event-flow
FROM tazamaorg/typology-processor:${TAZAMA_VERSION} AS typology-processor
FROM tazamaorg/event-adjudicator:${TAZAMA_VERSION} AS event-adjudicator
FROM tazamaorg/tms-service:${TAZAMA_VERSION} AS tms
FROM tazamaorg/event-monitoring-service:${TAZAMA_VERSION} AS dems
FROM tazamaorg/rule-901:${TAZAMA_VERSION} AS rule-901
FROM tazamaorg/rule-902:${TAZAMA_VERSION} AS rule-902
FROM nats:2.14.4 AS nats
FROM node:22-trixie-slim AS node
# El Node de las imágenes oficiales de Tazama.
FROM node:20.17.0-slim AS tazama-node

FROM postgres:18.4-trixie
RUN apt-get update && apt-get install -y --no-install-recommends git ca-certificates valkey-server \
  && rm -rf /var/lib/apt/lists/*
COPY --from=node /usr/local/bin/node /usr/local/bin/node
COPY --from=nats /nats-server /usr/local/bin/nats-server
COPY --from=admin /home/app /tazama/admin
COPY --from=event-director /home/app /tazama/event-director
COPY --from=event-flow /home/app /tazama/event-flow
COPY --from=typology-processor /home/app /tazama/typology-processor
COPY --from=event-adjudicator /home/app /tazama/event-adjudicator
COPY --from=tms /home/app /tazama/tms
COPY --from=dems /home/app /tazama/dems
COPY --from=rule-901 /home/app /tazama/rule-901
COPY --from=rule-902 /home/app /tazama/rule-902
# La regla propia se arma igual que en deploy/tazama/rule/Dockerfile.
COPY --from=rule-901 /home/app /tazama/rule-w01
COPY rule/package.json /tazama/rule-w01/node_modules/rule/package.json
COPY rule/lib/ /tazama/rule-w01/node_modules/rule/lib/

# La base queda creada en la imagen: cada job arranca de cero y en segundos.
COPY --from=sql 00-CREATE.sql 10-core-config.sql 20-tcs-init.sql /sql/
COPY config/wallet_transfer_v1.sql /sql/30-wallet_transfer_v1.sql
ENV PGDATA=/tazama/pgdata PGUSER=postgres PATH=/usr/lib/postgresql/18/bin:$PATH
RUN mkdir -p $PGDATA /tazama/run && chown postgres $PGDATA /tazama/run && su postgres -c 'set -e; \
  export PATH=/usr/lib/postgresql/18/bin:$PATH; \
  initdb -A trust >/dev/null; \
  echo "fsync = off" >> $PGDATA/postgresql.conf; \
  pg_ctl -w -o "-c listen_addresses=127.0.0.1" start >/dev/null; \
  for f in /sql/*.sql; do psql -q -h 127.0.0.1 -v ON_ERROR_STOP=1 -f $f >/dev/null; done; \
  pg_ctl -w -m fast stop >/dev/null'

COPY --from=tazama-node /usr/local/bin/node /tazama/node
COPY ci/con-tazama.mjs /usr/local/bin/con-tazama
RUN chmod +x /usr/local/bin/con-tazama
ENTRYPOINT []
CMD ["bash"]
