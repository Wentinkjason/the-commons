FROM node:22-alpine AS build
WORKDIR /app
COPY package.json package-lock.json* ./
COPY apps/web/package.json apps/web/
COPY packages/shared/package.json packages/shared/
RUN npm install --workspaces --include-workspace-root
COPY . .
# Closed beta gate (2026-12-02, docs/DEPLOY.md): an image is built for the real API (VITE_MOCK=0; the in-browser mock
# needs a build arg to come back), with the public origin agents' copy lines use and the version reports carry.
ARG VITE_MOCK=0
ARG VITE_PUBLIC_ORIGIN=
ARG COMMONS_VERSION=unknown
ENV VITE_MOCK=$VITE_MOCK VITE_PUBLIC_ORIGIN=$VITE_PUBLIC_ORIGIN COMMONS_VERSION=$COMMONS_VERSION
RUN npm run build -w packages/shared && npm run build -w apps/web

FROM caddy:2-alpine
COPY --from=build /app/apps/web/dist /usr/share/caddy
