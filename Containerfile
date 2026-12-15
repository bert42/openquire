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
COPY --from=build /app/build ./build
# the admin tool (bun run admin) runs from source
COPY src ./src
COPY scripts ./scripts
COPY tsconfig.json ./
USER bun
EXPOSE 3000
CMD ["bun", "./build"]
