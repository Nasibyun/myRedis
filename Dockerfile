FROM debian:bookworm-slim AS builder
RUN apt-get update && apt-get install -y --no-install-recommends g++ cmake make \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /src
COPY CMakeLists.txt ./
COPY include/ include/
COPY src/ src/
RUN cmake -S . -B /build -DCMAKE_BUILD_TYPE=Release -DBUILD_TESTING=OFF \
    && cmake --build /build --parallel 2 \
    && cmake --install /build --prefix /out --strip

FROM debian:bookworm-slim AS database
RUN apt-get update && apt-get install -y --no-install-recommends libstdc++6 \
    && rm -rf /var/lib/apt/lists/* \
    && mkdir /data && chown 10001:10001 /data
COPY --from=builder /out/bin/ /usr/local/bin/
COPY deploy/database.conf /etc/myredis.conf
WORKDIR /data
USER 10001:10001
EXPOSE 6399
ENTRYPOINT ["myredis-server", "--config", "/etc/myredis.conf"]

FROM node:24-bookworm-slim AS playground
WORKDIR /app
COPY --from=builder /out/bin/myredis-server /app/bin/myredis-server
COPY web/ web/
ENV NODE_ENV=production HOST=0.0.0.0 PORT=8080
USER node
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+process.env.PORT+'/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node","web/server.mjs"]
