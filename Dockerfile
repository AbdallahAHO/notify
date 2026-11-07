# Notify, self-hosted: Node + SQLite (a file in /state) with the in-process device hub on one port
FROM node:22-alpine
WORKDIR /app
RUN corepack enable
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm install --prod --frozen-lockfile --ignore-scripts
COPY src src
COPY container container
ENV PORT=8787 STATE_DIR=/state
VOLUME /state
EXPOSE 8787
HEALTHCHECK CMD wget -qO- "http://127.0.0.1:${PORT}/api/health" || exit 1
ENTRYPOINT ["/app/container/entrypoint.sh"]
