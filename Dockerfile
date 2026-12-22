# jota as a self-hosted server (milestone 51). See docs/self-hosting.md.

FROM node:22-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
COPY server/package.json server/
COPY client/package.json client/
RUN npm ci
COPY . .
RUN npm run build -w server && npm run build -w client

FROM node:22-slim AS deps
WORKDIR /app
COPY package.json package-lock.json ./
COPY server/package.json server/
COPY client/package.json client/
RUN npm ci --omit=dev --workspace server

FROM node:22-slim
# git: history and sync. openssh-client: git over SSH, one key per account.
RUN apt-get update \
  && apt-get install -y --no-install-recommends git openssh-client ca-certificates \
  && rm -rf /var/lib/apt/lists/* \
  && mkdir -p /data/config /data/workspaces \
  && chown -R node:node /data \
  && printf '#!/bin/sh\nexec node /app/server/dist/cli/jota.js "$@"\n' > /usr/local/bin/jota \
  && chmod +x /usr/local/bin/jota
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY --from=build /app/package.json ./
COPY --from=build /app/server/package.json server/
COPY --from=build /app/server/dist server/dist
COPY --from=build /app/client/dist client/dist
ENV NODE_ENV=production \
  JOTA_MODE=server \
  JOTA_HOME=/data/config \
  JOTA_WORKSPACES_ROOT=/data/workspaces \
  JOTA_HOST=0.0.0.0 \
  JOTA_PORT=4174 \
  CLIENT_DIST_DIR=/app/client/dist
USER node
VOLUME ["/data/config", "/data/workspaces"]
EXPOSE 4174
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s \
  CMD ["node", "-e", "fetch('http://127.0.0.1:'+process.env.JOTA_PORT+'/api/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
CMD ["node", "server/dist/index.js"]
