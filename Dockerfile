# Pinned to the exact image (the list for amd64 and arm64), so a moved tag cannot change what is built. For a new Bun version, take the digest from "docker buildx imagetools inspect oven/bun:<version>-slim".
FROM oven/bun:1.3.8-slim@sha256:68fc2eac7f5dcfc2f69a81d1db02786ab08772eda2e4404eae785c038f8d2e41
# ffmpeg cuts books that come as one long file into their chapters. It comes from Debian (GPL-2.0-or-later) with its licence under /usr/share/doc/ffmpeg/copyright and runs as a program of its own.
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg && rm -rf /var/lib/apt/lists/*
# DeepFilterNet (MIT/Apache-2.0) takes the noise out of own recordings. The checksums belong to exactly this version. Both licence texts come into the image with assets/licenses/.
ARG TARGETARCH
RUN set -e; case "${TARGETARCH:-$(dpkg --print-architecture)}" in \
    amd64) name=x86_64-unknown-linux-musl; sum=70775e251eee44c0f2451a1e833326cf8bcbbe304d3e7cd12851e6fce72ef7da;; \
    arm64) name=aarch64-unknown-linux-gnu; sum=14e02a1c0028f3ca0bdf83b62b3336e56ba0556894ef295a95e8573f06557166;; \
    *) echo "No DeepFilterNet for this machine, ffmpeg does the work alone"; exit 0;; esac; \
  apt-get update; apt-get install -y --no-install-recommends curl ca-certificates; \
  curl -fsSL -o /usr/local/bin/deep-filter "https://github.com/Rikorose/DeepFilterNet/releases/download/v0.5.6/deep-filter-0.5.6-$name"; \
  echo "$sum  /usr/local/bin/deep-filter" | sha256sum -c -; chmod 755 /usr/local/bin/deep-filter; \
  apt-get purge -y --auto-remove curl; rm -rf /var/lib/apt/lists/*; deep-filter --version
WORKDIR /app
ENV NODE_ENV=production PORT=8099 DATA_DIR=/data
COPY package.json bun.lock tsconfig.json ./
RUN bun install --frozen-lockfile --production
COPY src ./src
COPY assets ./assets
RUN mkdir -p /data && chown 99:100 /data
USER 99:100
VOLUME /data
EXPOSE 8099
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD bun -e "fetch('http://127.0.0.1:'+(process.env.PORT||8099)+'/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["bun", "src/server/main.ts"]
