# `endpoint-list.json` への登録

新規 API endpoint を追加する際の **最大の落とし穴**。エンドポイントは glob 自動収集されないため、ここへの 1 行追加を忘れると 404 になる。

## なぜ必要か

[`endpoint-list.json`](../../../../../packages/backend/src/server/api/endpoint-list.json) の名前から [生成スクリプト](../../../../../packages/backend/scripts/generate-endpoint-registry.mjs) が各エンドポイントを静的に import する TypeScript を生成する。[`EndpointsModule.ts`](../../../../../packages/backend/src/server/api/EndpointsModule.ts) の NestJS provider (`ep:<path>`) と API ドキュメントはこの一覧を共有する。

## 登録方法

[endpoint-list.json](../../../../../packages/backend/src/server/api/endpoint-list.json) の同カテゴリ内に、`endpoints/` からの相対パスを拡張子なしで追加する。`endpoints/notes/create.ts` なら `"notes/create"` を登録する。

ビルド、型チェック、Vitest の起動時に `endpoint-registry.generated.ts` が自動生成される。生成物は Git 管理外。エディター用に先に生成する場合は `pnpm --filter backend generate-endpoint-registry` を実行する。

## 並び順

**並び順は厳密ではない**。同じディレクトリ (例: `admin/queue/*`) の中でも、アルファベット順ではなく追加された経緯どおりの順になっている箇所が多い。

- **新規追加**: 同カテゴリ内の末尾に追加すれば OK
- **既存近傍**: 同カテゴリ内の関連エンドポイントの近くに置く判断もあり
- **過度に整理しない**: 既存の並びを全部 sort し直すような PR は不要 (review コストだけ増える)

## 登録確認

ファイルを追加した後、grep で 1 行存在することを確認する:

```bash
grep -F '"<category>/<name>"' packages/backend/src/server/api/endpoint-list.json
```

ヒットしなければ登録漏れ。

## 関連

- 新規 endpoint 追加の全手順 → [tasks/adding-api-endpoint.md](../tasks/adding-api-endpoint.md)
- NestJS DI / module 構造 → [nestjs-di.md](nestjs-di.md)
