#!/usr/bin/env bash
# SPDX-FileCopyrightText: syuilo and misskey-project
# SPDX-License-Identifier: AGPL-3.0-only

set -euo pipefail
image=$1
arch=$2
version=$3
node=$4
sha=$5
work=$(mktemp -d)
name="misskey-${work##*.}"
# shellcheck disable=SC2329 # Invoked by the EXIT trap.
cleanup() {
  docker rm -fv "$name" "$name-db" "$name-redis" >/dev/null 2>&1 || true
  docker network rm "$name" >/dev/null || true
  rm -rf "$work"
}
docker network create --internal "$name"
trap cleanup EXIT

docker run -d --network "$name" --name "$name-db" -e POSTGRES_DB=test-misskey -e POSTGRES_HOST_AUTH_METHOD=trust postgres:18
docker run -d --network "$name" --name "$name-redis" redis:7
sed -e "s/127.0.0.1/$name-db/" -e 's/54312/5432/' -e 's/56312/6379/' \
  -e "/^redis:/, /port:/s/$name-db/$name-redis/" "$(dirname "$0")/test.yml" > "$work/default.yml"
echo 'clusterLimit: 1' >> "$work/default.yml"
chmod 755 "$work"
docker create --platform "linux/$arch" --network "$name" --name "$name" "$image"
docker cp "$work" "$name:/misskey/.config"
test "$(docker inspect -f '{{index .Config.Labels "org.opencontainers.image.revision"}}' "$name")" = "$sha"
docker inspect -f '{{json .Config.Env}}' "$name" \
  | jq -e --arg node "$node" '[.[] | select(startswith("NODE_VERSION="))] == ["NODE_VERSION=" + $node]'
until docker exec "$name-db" pg_isready -h 127.0.0.1 -U postgres; do
  (( SECONDS < 120 )) || exit 1
  sleep 1
done
docker start "$name"
for ((i=0; i<120; i++)); do
  case $(docker inspect -f '{{.State.Status}} {{.State.Health.Status}}' "$name") in
    'running healthy')
      test "$(docker exec "$name" node -p 'process.versions.node')" = "$node"
      test "$(docker exec "$name" node -p 'process.arch')" = "${arch/amd64/x64}"
      docker exec "$name" curl -fsS --max-time 15 -H 'Content-Type: application/json' -d '{}' http://127.0.0.1:61812/api/meta \
        | jq -e --arg version "$version" '.version == $version'
      exit 0
      ;;
    exited*|dead*) break ;;
  esac
  sleep 2
done
docker logs --tail 100 "$name"
exit 1
