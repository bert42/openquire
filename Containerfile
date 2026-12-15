# OpenQuire's hosted image. Build: podman build -t openquire -f Containerfile .
# Bun is pinned to the minor version this repo is developed and tested with (1.4).

FROM docker.io/oven/bun:1.4 AS build
WORKDIR /app
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile
COPY . .
RUN bun run build

FROM docker.io/oven/bun:1.4
WORKDIR /app
ENV NODE_ENV=production HOST=0.0.0.0 PORT=3000 OPENQUIRE_PORT=3000
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile --production
COPY --from=build --chown=bun:bun /app/build ./build
# the admin tool (bun run admin) runs from source
COPY --chown=bun:bun src ./src
COPY --chown=bun:bun scripts ./scripts
# owned by the app user, so a build from a checkout with tight file modes still runs
COPY --chown=bun:bun tsconfig.json ./
USER bun
EXPOSE 3000
CMD ["bun", "./build"]
