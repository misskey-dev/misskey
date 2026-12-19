# backend の migration を作る・検証する

AI エージェント向けの手順。`packages/backend/migration/` に migration を足すときに読む。仕組みの説明 (接続先の DB、列名の変更、`CREATE INDEX CONCURRENTLY`) は [docs/contributing/backend.md](../../docs/contributing/backend.md) の「Migration作成方法」にあり、ここには進め方だけを書く。

migration は `packages/backend/migration/` に ESM の `.js` ファイルとして置く (`ormconfig.js` は `migration/*.js` だけを読む)。エンティティ (`src/models/`) を変えたら、エンティティと DB の差分から migration を生成する。`up()` と `down()` は両方実装する。

## 専用の DB を用意する
生成と検証は、開発用の DB ともテスト用の DB とも別の、消えてよい空の DB で行う。

- `migration:generate` は接続先 DB のスキーマとエンティティの差分を出力する。別ブランチの migration を適用した開発用 DB のように、スキーマが既存の migration を適用した状態と違うと、今回の変更と無関係な DDL が混ざる。
- unit / E2E テストは接続先 DB のスキーマを作り直す (`dropSchema` / `synchronize`)。テスト用の DB を使うと、migration の履歴と実際のスキーマが食い違う。

`pnpm migrate` / `pnpm revert` / `migration:generate` / `check-migrations` は、どれも `packages/backend/ormconfig.js` を通して `.config/` の設定ファイルに書かれた DB に接続する。設定ファイルは環境変数 `MISSKEY_CONFIG_YML` で選ぶ。値は `.config/` からの相対パスか絶対パスで、未設定なら `NODE_ENV=test` のときは `.config/test.yml`、それ以外は `.config/default.yml` になる。

1. 専用の PostgreSQL コンテナを起動する。CI の migration テストと同じイメージを使い、ポートは開発用 (5432) やテスト用 (54312) と重ならないものにする。
   ```sh
   docker run -d --name misskey-migration-db -p 127.0.0.1:54313:5432 -e POSTGRES_DB=misskey-migration -e POSTGRES_HOST_AUTH_METHOD=trust postgres:18
   ```
2. 起動を待つ。次のコマンドが `accepting connections` を表示するまで繰り返す。`-h 127.0.0.1` は、初期化中の一時サーバー (TCP を受け付けない) を準備完了と取り違えないために付ける。
   ```sh
   docker exec misskey-migration-db pg_isready -h 127.0.0.1 -U postgres
   ```
3. 設定ファイルを作る。CI と同じ `.github/misskey/test.yml` をコピーし、`db` を手順 1 のコンテナに合わせる (`port` は `-p` のホスト側、`db` は `POSTGRES_DB`)。
   ```sh
   cp .github/misskey/test.yml .config/migration.yml
   ```
   ```yaml
   db:
     host: 127.0.0.1
     port: 54313
     db: misskey-migration
     user: postgres
     pass: ''
   ```
4. 以降のコマンドを実行する端末で `MISSKEY_CONFIG_YML` を設定する。設定し忘れると、開発用の DB (`.config/default.yml`) に対して実行される。
   ```sh
   export MISSKEY_CONFIG_YML=migration.yml
   ```

Windows では、PowerShell なら `$env:MISSKEY_CONFIG_YML = 'migration.yml'`、コマンドプロンプトなら `set MISSKEY_CONFIG_YML=migration.yml` で設定する。`docker` のコマンドは 1 行で書いてあるのでそのまま使える。

## 生成と検証
上で `MISSKEY_CONFIG_YML` を設定した端末を使い、リポジトリルートで実行する。

1. ビルドする。TypeORM の CLI はビルド済みのエンティティと、設定を読み込むコード (どちらも `packages/backend/built/`) を使うので、エンティティを変えるたびにビルドし直す。`pnpm build-pre` は設定の読み込みに要るリポジトリルートの `built/meta.json` を作る。2 回目からは `pnpm --filter backend build` だけでよい。
   ```sh
   pnpm build-pre
   pnpm --filter backend... build
   ```
2. 既存の migration を適用する。
   ```sh
   pnpm migrate
   ```
3. migration を生成する。`<PascalName>` は変更内容を表す名前にする。
   ```sh
   pnpm --filter backend exec typeorm migration:generate -d ormconfig.js -o --esm migration/<PascalName>
   ```
   - ワークスペースにインストール済みの TypeORM CLI を使う。設定ファイルと出力先は `packages/backend/` 基準で解決され、生成ファイルは `packages/backend/migration/` に配置される
   - `-o` (`--outputJs`) で JS 形式、`--esm` で ESM 形式に生成する。Misskey の既存 migration はすべて ESM JS なので両方のオプションが必要
4. 生成された SQL を読む。
   - 今回の変更と無関係な DDL があれば消す。
   - `DROP` があれば意図したものか確かめる。列名の変更は下の「列名の変更」を参照。
   - 冒頭に既存の migration と同じ SPDX ヘッダーを足す (`node scripts/check-spdx.mjs --fix` で補える)。生成された JSDoc (`@typedef` / `@implements`) は既存の migration に合わせて消す。
5. 適用して、エンティティとの差が残っていないか確かめる。`check-migrations` は、差があればその DDL を表示して失敗する。
   ```sh
   pnpm migrate
   pnpm --filter backend check-migrations
   ```
6. `down()` を確かめる。`pnpm revert` は最後に適用した migration を 1 つ戻す。CI の migration テスト (`.github/workflows/test-backend.yml` の `migration` ジョブ) は空の DB に `migrate` と `check-migrations` を実行するだけで、`down()` は実行しない。
   ```sh
   pnpm revert
   pnpm migrate
   ```
7. 終わったらコンテナを DB のデータごと消し、`MISSKEY_CONFIG_YML` を解除する (`unset MISSKEY_CONFIG_YML`、PowerShell では `Remove-Item Env:MISSKEY_CONFIG_YML`)。やり直すときも消してから手順 1 に戻る。
   ```sh
   docker rm -f -v misskey-migration-db
   ```

手書きの SQL だけで済む変更は、DB に接続しない `migration:create` で空の雛形を作れる。雛形には `name` プロパティが無いので、既存の migration に合わせてクラス名と同じ値で足す。
```sh
pnpm --filter backend exec typeorm migration:create -o --esm migration/<PascalName>
```

## 列名の変更
改名のつもりの変更で、生成された SQL が `DROP COLUMN` と `ADD COLUMN` になっていたら、`ALTER TABLE "t" RENAME COLUMN "old" TO "new"` (`down()` は逆向き) に書き直す。そのまま適用すると列のデータが消える。TypeORM が改名として出力する条件は `docs/contributing/backend.md` の「列名の変更」にある。

## 既存の行があるテーブルを変えるとき
CI の migration テストは空の DB に migration を適用するだけなので、行の有無やテーブルの大きさで結果が変わる問題 (下の `NOT NULL` の追加、enum の値の削除、ロック) は見つからない。

- `NOT NULL` の列を足すときは、`DEFAULT` を付けるか、「NULL 可で追加 → `UPDATE` で値を埋める → `SET NOT NULL`」の 3 段に分ける。`DEFAULT` 無しで足すと、行のあるテーブルでは `ALTER TABLE` が失敗する。
- enum の値を足すだけなら、TypeORM は `ALTER TYPE ... ADD VALUE` を出力する。`pnpm migrate` は既定では未適用の migration をまとめて 1 つのトランザクションで実行するので、足した値を同じ migration や同時に適用される後続の migration で使うと失敗する (PostgreSQL は、追加した enum の値をコミット前に使わせない)。
- enum の値を削除・変更すると、TypeORM は型を作り直す SQL (`RENAME` → `CREATE TYPE` → `ALTER COLUMN ... USING` → `DROP TYPE`) を出力する。消す値を持つ行が残っているとキャストが失敗する。値の名前を変えるだけなら、生成された SQL を `ALTER TYPE ... RENAME VALUE 'old' TO 'new'` に書き換える。消す値の行を、変更前の型にもある別の値へ移すなら、先に `UPDATE` する (消してよい行なら削除する)。新しく足す値へ移すなら、変更前の型にその値が無く先に `UPDATE` できないので、`ALTER COLUMN ... USING` の式 (`CASE`) で対応づける。それが重い場合やできない場合は値を削除しないでおく。値を足した migration の `down()` も同じで、その値を使っている行を退避してから型を戻す。
- enum の型を作り直すとき、列に `DEFAULT` があれば `ALTER COLUMN ... DROP DEFAULT` と `SET DEFAULT` で挟む。配列の列は `"..."[]` へキャストする。`migration:generate` は、値を足した migration の `down()` に `DROP DEFAULT` / `SET DEFAULT` を出力しないので、`DEFAULT` のある列では手で足す。`DROP DEFAULT` が型の変換より前、`SET DEFAULT` が後になっているかも確かめる。
- 値を埋める `UPDATE` は、途中で失敗して再実行しても同じ結果になるように書く (`WHERE col IS NULL` など)。
- 大きいテーブル (`note` など) への `CREATE INDEX` は、作成が終わるまでテーブルへの書き込みを止める。全行の `UPDATE` や `SET NOT NULL` (通常は全行を走査する) も長くロックを取る。下の `CREATE INDEX CONCURRENTLY` を検討し、本番への影響を PR に書く。
- 元に戻せない変換 (情報が落ちる型の変更やデータの統合など) は、`down()` に戻せない旨をコメントで書き、スキーマだけは戻す。

## `CREATE INDEX CONCURRENTLY`
- `migration/1745378064470-composite-note-index.js` と同じ形で書く。クラスに `transaction = isConcurrentIndexMigrationEnabled ? false : undefined;` を書き、`up()` と `down()` で環境変数に応じて `CONCURRENTLY` を付け外しする。無条件の `transaction = false` にはしない。
- トランザクションの外で実行されるので、失敗する前に実行した文はロールバックされない。`up()` は、途中まで実行された状態からもう一度実行しても成功するように書く (`IF EXISTS` / `IF NOT EXISTS`、`indisvalid` の確認など)。
- 環境変数を付けた状態で `down()` を確かめるときは `MISSKEY_MIGRATION_CREATE_INDEX_CONCURRENTLY=1 pnpm revert -t none` を使う。理由は `docs/contributing/backend.md` の「`CREATE INDEX CONCURRENTLY`」にある。
