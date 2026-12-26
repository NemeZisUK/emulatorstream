# EmulatorStream.js reference server (docs/server.md). Build from the repo root:
#   docker build -f tools/emulatorstream/docker/Dockerfile -t emulatorstream-server .
# data/cores/ must be installed and data/emulator.min.js built (npm run minify) first: the image ships the player as-is.
FROM node:22-alpine

WORKDIR /app
COPY package.json LICENSE THIRD_PARTY.md ./
COPY data/ data/
COPY tools/emulatorstream/server.mjs tools/emulatorstream/httpfile.mjs tools/emulatorstream/ismain.mjs \
     tools/emulatorstream/indexer.mjs tools/emulatorstream/seekindex.mjs tools/emulatorstream/manifest.mjs \
     tools/emulatorstream/static-site.mjs tools/emulatorstream/savestore-server.mjs tools/emulatorstream/ra-proxy.mjs \
     tools/emulatorstream/index-server.mjs tools/emulatorstream/exo-hints.mjs tools/emulatorstream/
COPY tools/emulatorstream/static-site/ tools/emulatorstream/static-site/
COPY tools/emulatorstream/rahash/rahash.cjs tools/emulatorstream/rahash/
COPY tools/emulatorstream/docker/server.json /etc/emulatorstream/server.json

RUN test -f data/loader.js && test -f data/emulator.min.js && ls data/cores/*.data >/dev/null \
 && mkdir -p /var/lib/emulatorstream && chown node:node /var/lib/emulatorstream

ENV EMULATORSTREAM_CONFIG=/etc/emulatorstream/server.json NODE_ENV=production
USER node
EXPOSE 8080
VOLUME ["/var/lib/emulatorstream"]
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s \
  CMD wget -q -O /dev/null http://127.0.0.1:8080/emulatorstream/health || exit 1
CMD ["node", "tools/emulatorstream/server.mjs"]
