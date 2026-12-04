FROM node:22-alpine AS build
WORKDIR /app
COPY package.json package-lock.json* ./
COPY apps/api/package.json apps/api/
COPY packages/shared/package.json packages/shared/
RUN npm install --workspaces --include-workspace-root
COPY . .
RUN npm run build -w packages/shared && npm run build -w apps/api

FROM node:22-alpine
WORKDIR /app
COPY --from=build /app /app
ENV NODE_ENV=production
# UPLOADS-SPEC F1h: the API runs as the image's own unprivileged user (node, uid 1000 in node:22-alpine), not root. The
# code under /app stays root's (readable, not writable by the app); the one folder it writes is the files bind mount
# (/data/files), which infra/files-setup.sh gives to this user on the box. One-off runs that must write elsewhere
# (the box's pg-races run, docs/FILES-GATE.md step 7) say `--user root`.
USER node
CMD ["node", "apps/api/dist/server.js"]
