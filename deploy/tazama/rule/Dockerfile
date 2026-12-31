# La regla propia corre sobre el rule-executer oficial: solo se reemplaza el
# paquete "rule" que trae la imagen de la 901. No requiere un fork ni un token.
FROM tazamaorg/rule-901:4.0.0

COPY --chown=nonroot:nonroot package.json /home/app/node_modules/rule/package.json
COPY --chown=nonroot:nonroot lib/ /home/app/node_modules/rule/lib/

ENV RULE_NAME=w01
ENV RULE_VERSION=1.0.0
