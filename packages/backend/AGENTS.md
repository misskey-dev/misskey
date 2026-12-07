# packages/backend

`packages/backend/` を変えるときの注意。近くのコードを読んでも気付きにくく、型検査や lint では検出されないものだけを挙げる。

- `Endpoint` クラスで実装する API は、`src/server/api/endpoint-list.ts` に `export * as '<path>' from './endpoints/<path>.js';` を 1 行足して登録する。漏れると 404 になり、api.json と misskey-js にも出ない。型検査と misskey-js の生成検査では漏れを検出できない。
- 公開 API の追加・削除・改名、`meta` / `paramDef` / `meta.res` の変更、`src/models/json-schema/` の変更では `pnpm build-misskey-js-with-types` (数分かかる) を実行し、`packages/misskey-js/src/autogen/` と `packages/misskey-js/etc/misskey-js.api.md` に出た差分を含める。漏れると CI が落ちる。
- `meta.errors` に定義した業務エラーは `throw new ApiError(meta.errors.<key>)` で投げ、想定外の例外は素の `Error` のまま投げる。`ApiError` は予期しない例外用のログに記録されず、telemetry にも送られないので、想定外の例外を `ApiError` で包むと本番の不具合が見えなくなる。
- `paramDef` で使える format は `misskey:id` だけ。`res` 側に出てくる `id` / `date-time` / `url` を書くと、起動時に Ajv の compile が例外を投げる。その endpoint のインスタンスを作らないテストと misskey-js の生成では検出されない。
- `pnpm migrate` / `pnpm revert` / `migration:generate` は `.config/default.yml` の DB に接続する (`MISSKEY_CONFIG_YML` で切り替えられる)。migration の生成と検証は消えてよい専用の DB で行い、すべてのコマンドに同じ設定を使う。`revert` は最後に適用された migration を戻すので、実行前に接続先を確かめる。
- migration の生成と検証の手順は `.agents/references/backend-migration.md` にある。要点は次の 3 つ。既存 migration を適用した DB に対して生成する (未適用だと無関係な DDL が混ざる)。生成された SQL に `DROP` がないか読み、列名の変更が DROP + ADD になっていたら `RENAME COLUMN` に直す。`down()` は CI で実行されないので `pnpm revert` → `pnpm migrate` で確かめる。
- `CREATE INDEX CONCURRENTLY` を使う migration は `migration/1745378064470-composite-note-index.js` と同じ形にする (`transaction = isConcurrentIndexMigrationEnabled ? false : undefined` と、up / down の env 分岐)。無条件の `false` にすると、既定のモードでは TypeORM がエラーを投げ、未適用の migration が 1 つも実行されない。
- 既存の行があるテーブルを変える migration (NOT NULL の追加、enum の変更、大きいテーブルへの index、戻せないデータ変換) は、空の DB で `check-migrations` が通っても本番で失敗しうる。書く前に `.agents/references/backend-migration.md` の「既存の行があるテーブルを変えるとき」を読む。
- 生 SQL やクエリビルダを書くとき、Nest の DI 構成を変えるとき、API の認証・権限 (`requireCredential`、`kind`、`secure`、role policy) を決めるときは、`docs/contributing/backend.md` の該当節を読む。
