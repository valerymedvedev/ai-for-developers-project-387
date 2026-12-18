FROM eclipse-temurin:21.0.8_9-jre AS java

FROM node:24.13.0-bookworm-slim AS build
COPY --from=java /opt/java/openjdk /opt/java/openjdk
ENV JAVA_HOME=/opt/java/openjdk
ENV PATH="${JAVA_HOME}/bin:${PATH}"
WORKDIR /app
COPY package*.json ./
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
RUN npm ci
COPY openapitools.json ./
COPY scripts/openapi-generator.mjs scripts/
RUN npm run pregenerate
COPY contract ./contract
COPY apps ./apps
RUN npm run build && npm prune --omit=dev && mkdir -p apps/api/node_modules

FROM node:24.13.0-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production HOST=0.0.0.0 PORT=3000 WEB_ROOT=/app/apps/web/dist
ENV DATABASE_PATH=/data/calendar.sqlite
RUN install -d -o node -g node /data
COPY --from=build /app/contract/generated/openapi.json ./contract/generated/openapi.json
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/apps/api/node_modules ./apps/api/node_modules
COPY --from=build /app/apps/api/dist ./apps/api/dist
COPY --from=build /app/apps/web/dist ./apps/web/dist
USER node
EXPOSE 3000
CMD ["node", "apps/api/dist/main.js"]
