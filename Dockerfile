# Stage 1: Build React + Vite production bundle
FROM node:22-slim AS builder

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci

COPY index.html tsconfig.json vite.config.ts firebase-applet-config.json ./
COPY src ./src
COPY public ./public

RUN npm run build

# Stage 2: Minimal production runtime (Express + static dist/)
FROM node:22-slim AS runtime

WORKDIR /app

ENV NODE_ENV=production
ENV PORT=8080

COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

COPY --from=builder /app/dist ./dist
COPY firebase-applet-config.json ./
COPY server.ts ./
COPY server ./server
COPY src/types ./src/types

USER node

EXPOSE 8080

CMD ["npm", "start"]
