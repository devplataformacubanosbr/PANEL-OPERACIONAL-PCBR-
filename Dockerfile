# ── Stage 1: Build ──────────────────────────────────────────
FROM node:22-alpine AS builder

# Instalar dependencias del sistema necesarias
RUN apk add --no-cache libc6-compat python3 make g++

WORKDIR /app

# Copiar archivos de dependencias
COPY package*.json ./

# Instalar todas las dependencias (producción y desarrollo)
RUN npm ci --frozen-lockfile --legacy-peer-deps

# Copiar solo los archivos necesarios para la construcción
COPY public ./public
COPY src ./src
COPY vite.config.js ./
COPY index.html ./

# Pasar variables de entorno durante la construcción
ARG VITE_SUPABASE_URL
ENV VITE_SUPABASE_URL=$VITE_SUPABASE_URL
ARG VITE_SUPABASE_ANON_KEY
ENV VITE_SUPABASE_ANON_KEY=$VITE_SUPABASE_ANON_KEY
ARG VITE_GROQ_API_KEY
ENV VITE_GROQ_API_KEY=$VITE_GROQ_API_KEY
ARG VITE_OPENROUTER_API_KEY
ENV VITE_OPENROUTER_API_KEY=$VITE_OPENROUTER_API_KEY
ARG VITE_KOMMO_WEBHOOK_URL
ENV VITE_KOMMO_WEBHOOK_URL=$VITE_KOMMO_WEBHOOK_URL
ARG VITE_CHATWOOT_TOKEN
ENV VITE_CHATWOOT_TOKEN=$VITE_CHATWOOT_TOKEN

# Construir la aplicación con optimizaciones de rendimiento
RUN npm run build

# ── Stage 2: Serve app + convert Word to PDF on the VPS ─────
FROM node:22-bookworm-slim

RUN apt-get update && apt-get install -y --no-install-recommends \
    libreoffice-writer \
    fonts-liberation \
    fonts-dejavu-core \
    fonts-crosextra-carlito \
    fonts-crosextra-caladea \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

ARG VITE_SUPABASE_URL
ARG VITE_SUPABASE_ANON_KEY
ENV NODE_ENV=production
ENV PORT=80
ENV DIST_DIR=/app/dist
ENV VITE_SUPABASE_URL=$VITE_SUPABASE_URL
ENV VITE_SUPABASE_ANON_KEY=$VITE_SUPABASE_ANON_KEY

COPY --from=builder /app/dist /app/dist
COPY server ./server
COPY scripts/docxToPdfWord.ps1 ./scripts/docxToPdfWord.ps1

EXPOSE 80

HEALTHCHECK --interval=30s --timeout=10s --retries=3 --start-period=40s \
  CMD node -e "fetch('http://127.0.0.1/health').then((r)=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "server/appServer.mjs"]
