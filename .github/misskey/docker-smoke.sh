#!/usr/bin/env bash
# SPDX-FileCopyrightText: syuilo and misskey-project
# SPDX-License-Identifier: AGPL-3.0-only

set -euo pipefail
set -x

# 公開予定のイメージと、リリース処理で決定した期待値。
image=$1
arch=$2
misskey_version=$3
node_version=$4
revision=$5

# 並行する試験と名前が衝突しないよう、一時ディレクトリの識別子を共有する。
work_dir=$(mktemp -d)
network="misskey-${work_dir##*.}"
app="$network"
db="$network-db"
redis="$network-redis"

# 途中で失敗した場合も、作成済みのコンテナとネットワークを破棄する。
# shellcheck disable=SC2329 # EXIT トラップから呼び出す。
cleanup() {
  docker rm -fv "$app" "$db" "$redis" >/dev/null 2>&1 || true
  docker network rm "$network" >/dev/null || true
  rm -rf "$work_dir"
}

# 試験用ネットワーク内だけで PostgreSQL と Redis を起動する。
start_dependencies() {
  docker run -d \
    --network "$network" \
    --name "$db" \
    -e POSTGRES_DB=test-misskey \
    -e POSTGRES_HOST_AUTH_METHOD=trust \
    postgres:18

  docker run -d \
    --network "$network" \
    --name "$redis" \
    redis:7
}

# ローカル試験用の接続先を、コンテナ名とネットワーク内のポートに置き換える。
prepare_config() {
  local config="$work_dir/default.yml"

  sed \
    -e "/^db:/, /port:/s/127[.]0[.]0[.]1/$db/" \
    -e 's/54312/5432/' \
    -e "/^redis:/, /port:/s/127[.]0[.]0[.]1/$redis/" \
    -e 's/56312/6379/' \
    "$(dirname "$0")/test.yml" > "$config"

  echo 'clusterLimit: 1' >> "$config"

  # docker cp 後にコンテナ内の一般ユーザーが設定を読めるようにする。
  chmod 755 "$work_dir"
}

# 起動前にイメージのリビジョンと Node.js のバージョンを照合する。
verify_image() {
  local image_revision
  image_revision=$(docker inspect -f '{{index .Config.Labels "org.opencontainers.image.revision"}}' "$app")
  test "$image_revision" = "$revision"

  docker inspect -f '{{json .Config.Env}}' "$app" \
    | jq -e --arg node "$node_version" '
        map(select(startswith("NODE_VERSION="))) == ["NODE_VERSION=" + $node]
      '
}

# PostgreSQL が TCP 接続を受け付けるまで、スクリプト開始から最大 120 秒待つ。
wait_for_postgres() {
  until docker exec "$db" pg_isready -h 127.0.0.1 -U postgres; do
    if (( SECONDS >= 120 )); then
      return 1
    fi

    sleep 1
  done
}

# ヘルスチェックを 2 秒おきに確認し、起動失敗時は直近のログを出力する。
wait_for_misskey() {
  local attempt
  local status_format='{{.State.Status}} {{.State.Health.Status}}'

  for ((attempt = 0; attempt < 120; attempt++)); do
    case "$(docker inspect -f "$status_format" "$app")" in
      'running healthy')
        return 0
        ;;
      exited*|dead*)
        break
        ;;
    esac

    sleep 2
  done

  docker logs --tail 100 "$app"
  return 1
}

# 実際に起動した Node.js のバージョンとアーキテクチャを確認する。
verify_runtime() {
  # Docker の amd64 は Node.js の process.arch では x64 と表記される。
  local expected_arch="${arch/amd64/x64}"

  test "$(docker exec "$app" node -p 'process.versions.node')" = "$node_version"
  test "$(docker exec "$app" node -p 'process.arch')" = "$expected_arch"
}

# API が応答し、対象の Misskey バージョンを返すことを確認する。
verify_api() {
  docker exec "$app" curl -fsS \
    --max-time 15 \
    -H 'Content-Type: application/json' \
    -d '{}' \
    http://127.0.0.1:61812/api/meta \
    | jq -e --arg version "$misskey_version" '.version == $version'
}

docker network create --internal "$network"
trap cleanup EXIT

start_dependencies
prepare_config

docker create --platform "linux/$arch" --network "$network" --name "$app" "$image"
docker cp "$work_dir" "$app:/misskey/.config"
verify_image

wait_for_postgres
docker start "$app"
wait_for_misskey

verify_runtime
verify_api
