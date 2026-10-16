# Map Wars üretim imajı: istemci ve sunucu derlenir, çalışma imajında sadece gerekli dosyalar kalır.

# ---- Derleme ----
FROM node:24-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npm run build && npm run build:server

# ---- Çalışma ----
FROM node:24-slim
WORKDIR /app
ENV NODE_ENV=production PORT=3000
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY --from=build /app/dist ./dist
COPY --from=build /app/public ./public
COPY schema.sql ./
USER node
EXPOSE 3000
# Önce şema uygulanır (IF NOT EXISTS, veriyi silmez), sonra oyun sunucusu açılır.
CMD ["sh", "-c", "node dist/dbinit.js && exec node dist/index.js"]
