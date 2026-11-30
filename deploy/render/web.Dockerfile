# CodeLock public web service: React build + Caddy + Node realtime relay + Python AI.
# Build context: repository root.

FROM node:22-alpine AS frontend
WORKDIR /build
COPY app/package.json app/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY app/ ./
# Public browser configuration only (Render passes service env vars as build args).
# Never add GEMINI_API_KEY, JWT_SECRET or service-account values here.
ARG VITE_FIREBASE_API_KEY
ARG VITE_FIREBASE_AUTH_DOMAIN
ARG VITE_FIREBASE_DATABASE_URL
ARG VITE_FIREBASE_PROJECT_ID
ARG VITE_FIREBASE_APP_ID
ARG VITE_STUN_URL
ARG VITE_TURN_URL
ARG VITE_TURN_USERNAME
ARG VITE_TURN_CREDENTIAL
ENV VITE_API_URL=/api
RUN npm run build

FROM caddy:2-alpine AS caddy

FROM node:22-alpine
RUN apk add --no-cache bash python3 py3-pip tzdata
COPY AI/requirements.txt /srv/ai/requirements.txt
RUN pip install --no-cache-dir --break-system-packages -r /srv/ai/requirements.txt
WORKDIR /srv/app
# The relay only needs `ws`; install it alone instead of the whole frontend dependency tree.
RUN echo '{"private":true,"type":"module"}' > package.json \
    && npm install --no-audit --no-fund --omit=dev ws@8.18.3 \
    && npm cache clean --force
COPY app/ws-server.js ./ws-server.js
COPY AI/*.py /srv/ai/
COPY --from=frontend /build/dist /srv/www
COPY --from=caddy /usr/bin/caddy /usr/bin/caddy
COPY deploy/render/Caddyfile /etc/caddy/Caddyfile
COPY deploy/render/web-start.sh /usr/local/bin/web-start
RUN chmod 755 /usr/local/bin/web-start
ENV NODE_ENV=production PYTHONUNBUFFERED=1 TZ=UTC \
    XDG_CONFIG_HOME=/tmp/caddy-config XDG_DATA_HOME=/tmp/caddy-data
USER node
CMD ["/usr/local/bin/web-start"]
