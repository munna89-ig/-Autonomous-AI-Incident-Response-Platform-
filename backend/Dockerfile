FROM node:24-bookworm-slim AS build
WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY . .
RUN npm run build && npm run sample:scenarios && npm run sample:generate

FROM node:24-bookworm-slim AS runtime
WORKDIR /app
ENV NODE_ENV=production
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY --chown=node:node --from=build /app/src ./src
COPY --from=build /app/typeorm ./typeorm
COPY --from=build /app/tsconfig.json ./tsconfig.json
COPY --from=build /app/package.json ./package.json
COPY --chown=node:node --from=build /app/config ./config
COPY --from=build /app/fixtures ./fixtures
USER node
EXPOSE 3000
CMD ["node","dist/src/main.js"]
