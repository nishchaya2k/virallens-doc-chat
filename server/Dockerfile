FROM node:22-slim AS build
WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY tsconfig.json ./
COPY src ./src
RUN npm run build && npm prune --omit=dev
# Download the embedding model now, so the running server never needs to.
ENV MODEL_CACHE_DIR=/app/.models
RUN node dist/warm-model.js

FROM node:22-slim
WORKDIR /app
ENV NODE_ENV=production MODEL_CACHE_DIR=/app/.models
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY --from=build /app/.models ./.models
COPY package.json ./
USER node
EXPOSE 4000
CMD ["node", "dist/index.js"]
