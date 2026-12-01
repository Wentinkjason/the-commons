FROM node:22-alpine AS build
WORKDIR /app
COPY package.json package-lock.json* ./
COPY apps/web/package.json apps/web/
COPY packages/shared/package.json packages/shared/
RUN npm install --workspaces --include-workspace-root
COPY . .
RUN npm run build -w packages/shared && npm run build -w apps/web

FROM caddy:2-alpine
COPY --from=build /app/apps/web/dist /usr/share/caddy
