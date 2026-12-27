#!/usr/bin/env bash
set -euo pipefail
cleanup() {
  if [[ -n ${graph:-} ]]; then docker stop -t 3 "$graph" >/dev/null; fi
  if [[ -n ${text:-} ]]; then docker stop -t 3 "$text" >/dev/null; fi
}
trap cleanup EXIT
export TYPESENSE_API_KEY="$(openssl rand -hex 24)"
export NEO4J_PASSWORD="$(openssl rand -hex 24)"
export NEO4J_USER=neo4j
text=$(docker run --rm -d -p 127.0.0.1::8108 --tmpfs /data -e TYPESENSE_API_KEY typesense/typesense:30.0 --data-dir=/data)
graph=$(docker run --rm -d -p 127.0.0.1::7687 -p 127.0.0.1::7474 \
  -e NEO4J_AUTH="neo4j/$NEO4J_PASSWORD" -e NEO4J_server_memory_heap_initial__size=256m \
  -e NEO4J_server_memory_heap_max__size=256m -e NEO4J_server_memory_pagecache_size=128m neo4j:latest)
TYPESENSE_URL="http://$(docker port "$text" 8108/tcp)"
NEO4J_URI="bolt://$(docker port "$graph" 7687/tcp)"
export TYPESENSE_URL NEO4J_URI
for url in "$TYPESENSE_URL/health" "http://$(docker port "$graph" 7474/tcp)/"; do
  curl -fs --retry 60 --retry-delay 1 --retry-all-errors --max-time 3 "$url" >/dev/null
done
HYDRA_TEST_INDEXES=1 pnpm exec vitest run packages/cli/test/memory.test.ts
