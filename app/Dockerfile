# estágio 1: gera os assets de build — providers.json (ícones/cores do simple-icons) e fontes IBM Plex (Sans, Sans Condensed, Mono)
FROM node:22-alpine AS assets
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY src ./src
COPY scripts ./scripts
RUN mkdir -p public/fonts && node scripts/build-icons.mjs \
 && for f in ibm-plex-sans/files/ibm-plex-sans-latin-400 ibm-plex-sans/files/ibm-plex-sans-latin-500 \
             ibm-plex-sans/files/ibm-plex-sans-latin-600 \
             ibm-plex-sans-condensed/files/ibm-plex-sans-condensed-latin-400 \
             ibm-plex-sans-condensed/files/ibm-plex-sans-condensed-latin-500 \
             ibm-plex-sans-condensed/files/ibm-plex-sans-condensed-latin-600 \
             ibm-plex-mono/files/ibm-plex-mono-latin-400 ibm-plex-mono/files/ibm-plex-mono-latin-500; do \
      cp "node_modules/@fontsource/$f-normal.woff2" public/fonts/; done

# estágio 2: runtime sem dependências
FROM node:22-alpine
ARG APP_VERSION=dev
ENV APP_VERSION=$APP_VERSION NODE_ENV=production
WORKDIR /app
COPY package.json ./
COPY src ./src
COPY public ./public
COPY --from=assets /app/public/providers.json ./public/providers.json
COPY --from=assets /app/public/fonts ./public/fonts
USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s CMD wget -qO- http://127.0.0.1:3000/healthz >/dev/null || exit 1
CMD ["node", "src/server.js"]
