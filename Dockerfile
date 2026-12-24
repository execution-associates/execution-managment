FROM node:24-bookworm-slim AS builder
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY tsconfig.json index.html sign.html vite.config.ts ./
COPY src ./src
COPY vm ./vm
COPY scripts ./scripts
COPY worker ./worker
COPY public ./public
COPY migrations ./migrations
RUN npm run build

FROM node:24-bookworm-slim AS runtime
WORKDIR /app
COPY --from=builder /app/build ./build
COPY --from=builder /app/dist ./dist
COPY --from=builder /app/migrations ./migrations
RUN mkdir /data && chown node:node /data
ENV HOST=0.0.0.0 PORT=8787 DATA_DIR=/data
USER node
EXPOSE 8787
CMD ["node","build/server.mjs"]

# Pull request previews only. See docs/previews.md.
FROM runtime AS preview
COPY scripts/preview.mjs scripts/fake-mail.mjs scripts/sample-contract.mjs scripts/fake-caldav.mjs scripts/preview-calendars.mjs ./scripts/
COPY hosted-demo/fixtures.mjs ./hosted-demo/
CMD ["node","scripts/preview.mjs"]

# The last stage is the default, so ordinary builds never include the preview files.
FROM runtime
