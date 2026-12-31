# Игра и сервер в одном образе. Собирает его Dokku, см. deploy/README.md.
FROM node:22-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY . .
# Сборка сама проверяет типы: с ошибкой новая версия не выйдет, старая останется.
RUN npm run build && npm run server:build && npm prune --omit=dev

FROM node:22-slim
WORKDIR /app
# PORT Dokku задаёт сам. EXPOSE не нужен: с ним Dokku открыл бы порт наружу мимо 80 и 443.
# REQUIRE_BACKUP: таблицы с чужим прогрессом меняются только после проверенной копии, см. deploy/backup.sh.
ENV NODE_ENV=production HOST=0.0.0.0 PORT=5000 WEB_DIR=dist TRUST_PROXY=uniquelocal REQUIRE_BACKUP=1
COPY --from=build /app/package.json ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist-server ./dist-server
COPY --from=build /app/dist ./dist
USER node
CMD ["node", "dist-server/main.js"]
