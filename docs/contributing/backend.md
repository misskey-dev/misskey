# Backend

バックエンド・データベースの実装・レビューを行う人向け。

[Contribution guide](../../CONTRIBUTING.md)

## Nest

### Nest Service Circular dependency / Nestでサービスの循環参照でエラーが起きた場合

#### forwardRef
まずは簡単に`forwardRef`を試してみる

```typescript
export class FooService {
	constructor(
		@Inject(forwardRef(() => BarService))
		private barService: BarService
	) {
	}
}
```

#### OnModuleInit
できなければ`OnModuleInit`を使う

`moduleRef.get(BarService.name)` は文字列トークンで解決するため、`BarService` の通常の登録に加え、同じモジュールの `providers` に alias を登録する必要がある。Misskey では [CoreModule](../../packages/backend/src/core/CoreModule.ts) に登録している。

```typescript
providers: [
	BarService,
	{ provide: BarService.name, useExisting: BarService },
],
```

```typescript
import { Injectable, OnModuleInit } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { BarService } from '@/core/BarService';

@Injectable()
export class FooService implements OnModuleInit {
	private barService: BarService // constructorから移動してくる

	constructor(
		private moduleRef: ModuleRef,
	) {
	}

	async onModuleInit() {
		this.barService = this.moduleRef.get(BarService.name);
	}

	public async niceMethod() {
		return await this.barService.incredibleMethod({ hoge: 'fuga' });
	}
}
```

##### Service Unit Test
テストで`onModuleInit`を呼び出す必要がある

```typescript
import { beforeEach, describe, expect, test, vi } from 'vitest';
import type { Mocked } from 'vitest';
// import ...

describe('test', () => {
	let app: TestingModule;
	let fooService: FooService; // for test case
	let barService: Mocked<BarService>; // for test case

	beforeEach(async () => {
		app = await Test.createTestingModule({
			imports: ...,
			providers: [
				FooService,
				{ // mockする (mockは必須ではないかもしれない)
					provide: BarService,
					useFactory: () => ({
						incredibleMethod: vi.fn(),
					}),
				},
				{ // Provideにする
					provide: BarService.name,
					useExisting: BarService,
				},
			],
		})
			.useMocker(...
			.compile();

		fooService = app.get<FooService>(FooService);
		barService = app.get<BarService>(BarService) as Mocked<BarService>;

		// onModuleInitを実行する
		await fooService.onModuleInit();
	});

	test('nice', async () => {
		await fooService.niceMethod();

		expect(barService.incredibleMethod).toHaveBeenCalled();
		expect(barService.incredibleMethod.mock.lastCall![0])
			.toEqual({ hoge: 'fuga' });
	});
})
```

## API

### エンドポイントの登録
`packages/backend/src/server/api/endpoints/` に `Endpoint` クラスで実装した API は自動では収集されない。`src/server/api/endpoint-list.ts` に書かれたものだけが登録される。

```ts
export * as 'foo/bar' from './endpoints/foo/bar.js';
```

- `endpoint-list.ts` に無い endpoint はルートが作られず、`/api/foo/bar` は 404 になる。api.json と misskey-js の型にも出ない。
- `EndpointsModule` は `endpoint-list.ts` から provider を作るので、module への登録は要らない。
- `ApiServerService.ts` で直接登録しているルート (`signup`、`signin-flow` など) は `endpoint-list.ts` に書かれていない。下記の認証・権限の判定 (`ApiCallService.ts`) は行われず、api.json にも載らない。

### 認証・権限
`meta` の次の項目は `src/server/api/ApiCallService.ts` の `call()` が判定する。

- `requireCredential`: 省略時は `false` で、未ログインでも呼べる (`me` が `null` になる)。凍結されたユーザーも拒否されない。`true` にすると、未ログインは 401 (`CREDENTIAL_REQUIRED`)、凍結されたユーザーは 403 (`YOUR_ACCOUNT_SUSPENDED`) になる。
- `requireModerator` / `requireAdmin`: `requireModerator` はモデレーターか管理者のロールを持つユーザーだけが、`requireAdmin` は管理者のロールを持つユーザーだけが呼べる。`requireCredential` を省略していても、未ログインは 401、凍結されたユーザーは 403 になる。ロールが足りなければ 403 (`ROLE_PERMISSION_DENIED`) になる。`meta.rootUserId` のユーザーはロールに関係なく通る。
- `requiredRolePolicy`: 指定したロールポリシーが有効なユーザーだけが呼べる。未ログインのリクエストはサーバーの基本ポリシー (既定値に `meta.policies` を重ねたもの) で判定し、無効なら 403 (`ROLE_PERMISSION_DENIED`) を返す。管理者ロールと `meta.rootUserId` のユーザーは通る。判定はポリシーの値が truthy かどうかだけなので、`chatAvailability` のような真偽値でないポリシーは `'unavailable'` でも通る。
- `kind`: アクセストークン (アプリや MiAuth で発行したもの) で呼ばれたとき、トークンの権限に `kind` の値が含まれていなければ 403 (`PERMISSION_DENIED`) になる。`kind` を指定していない API のうちログインが必須のものは、アクセストークンでは呼べない。値は misskey-js の `permissions` (`packages/misskey-js/src/consts.ts`) に定義されている。`requireCredential` / `requireModerator` / `requireAdmin` を `true` にすると、`secure: true` でない限り型の上で `kind` が必須になる (`endpoints.ts` の `IEndpointMeta`)。
- `prohibitMoved: true`: アカウントを移行済みのユーザーは 403 になる。
- `secure: true`: アカウント自身のトークン (Misskey の Web クライアントが使うもの) でだけ呼べる。アクセストークンと未ログインのリクエストは 400 (`ACCESS_DENIED`) になる。この判定はほかの項目より先に行うので、`requireCredential: true` を併用しても未ログインは 401 ではなく 400 になる。`secure` だけでは凍結されたユーザーを拒否しない。

### エラー
- `meta.errors` に定義したエラーは `throw new ApiError(meta.errors.<key>)` で投げることができ、api.json に載る。api.json には全 endpoint に共通のエラー (`INVALID_PARAM` など。`src/server/api/openapi/errors.ts`) も足される。どちらにも無いエラーは api.json に載らず、クライアントは返りうる `code` / `id` を事前に知ることができない。
- `ApiError` はそのまま返る。ステータスは `httpStatusCode` を指定すればその値で、指定しなければ `kind` で決まる (既定の `client` は 400、`permission` は 403、`server` は 500)。
- endpoint の処理 (`exec`) が投げた `ApiError` 以外の例外は、ログに記録されて 500 (`INTERNAL_ERROR`) になる。telemetry を設定していればそこにも送られる。`ApiError` で包んだ例外は記録されない。

### `paramDef` の format
`paramDef` の検証に使う Ajv に登録している format は `misskey:id` だけ (`src/server/api/endpoint-base.ts`)。`res` で使う `id` / `date-time` / `url` などを `paramDef` に書くと、`Endpoint` のコンストラクタの `ajv.compile()` が `unknown format` の例外を投げ、サーバーが起動しない。api.json と misskey-js の生成では `Endpoint` のインスタンスが作られないので、この段階では例外が出ず気付かない。

### Misskey.jsの型生成
```bash
pnpm build-misskey-js-with-types
```

- endpoint の追加・削除・改名、`meta` や `paramDef` の変更、`src/models/json-schema/` の変更で生成結果が変わる。
- この script は最初の build から misskey-js を除くので、misskey-js のビルド済みファイルが先に要る (`pnpm build` を一度済ませた環境で動く)。
- `.config/` の設定ファイル (既定は `default.yml`) を読む。DB には接続しない。
- 生成先は `packages/misskey-js/src/autogen/` と `packages/misskey-js/etc/misskey-js.api.md` で、どちらもリポジトリで管理されている。
- `develop` 宛ての PR では、CI が 2 つの workflow で検査する。`check-misskey-js-autogen.yml` は `packages/backend/` を変えた PR で `src/autogen/` を生成し直し、commit されたものと違えば失敗する。`api-misskey-js.yml` は `packages/misskey-js/` を変えた PR で API report を作り、`etc/misskey-js.api.md` と違えば失敗する。

## SQL / TypeORM

### INSERTするときにはsaveではなくinsertを使用する
#6441

### placeholder
SQLをクエリビルダで組み立てる際、使用するプレースホルダは重複してはならない
例えば
``` ts
query.andWhere(new Brackets(qb => {
	for (const type of ps.fileType) {
		qb.orWhere(`:type = ANY(note.attachedFileTypes)`, { type: type });
	}
}));
```
と書くと、ループ中で`type`というプレースホルダが複数回使われてしまいおかしくなる
だから次のようにする必要がある
```ts
query.andWhere(new Brackets(qb => {
	for (const type of ps.fileType) {
		const i = ps.fileType.indexOf(type);
		qb.orWhere(`:type${i} = ANY(note.attachedFileTypes)`, { [`type${i}`]: type });
	}
}));
```

### Not `null` in TypeORM
```ts
const foo = await Foos.findOne({
	bar: Not(null)
});
```
のようなクエリ(`bar`が`null`ではない)は期待通りに動作しない。
次のようにします:
```ts
const foo = await Foos.findOne({
	bar: Not(IsNull())
});
```

### `null` in SQL
SQLを発行する際、パラメータが`null`になる可能性のある場合はSQL文を出し分けなければならない
例えば
``` ts
query.where('file.folderId = :folderId', { folderId: ps.folderId });
```
という処理で、`ps.folderId`が`null`だと結果的に`file.folderId = null`のようなクエリが発行されてしまい、これは正しいSQLではないので期待した結果が得られない
だから次のようにする必要がある
``` ts
if (ps.folderId) {
	query.where('file.folderId = :folderId', { folderId: ps.folderId });
} else {
	query.where('file.folderId IS NULL');
}
```

### `[]` in SQL
クエリビルダに文字列で書いた条件の `IN (:...ids)` に空の配列を渡すと、`user.id IN ()` という正しくない SQL が発行され、クエリがエラーになる。空になりうる場合は SQL を出し分ける。
``` ts
if (userIds.length === 0) return [];

const users = await this.usersRepository.createQueryBuilder('user')
	.where('user.id IN (:...userIds)', { userIds })
	.getMany();
```
オブジェクト形式の条件に渡す TypeORM の `In()` (`findBy({ id: In(userIds) })` や `where({ id: In(userIds) })`) は、空の配列を `0=1` に変換する。エラーにはならず、一致する行が無くなる。

### 配列のインデックス in SQL
SQLでは配列のインデックスは**1始まり**。
`[a, b, c]`の `a`にアクセスしたいなら`[0]`ではなく`[1]`と書く

### null IN
nullが含まれる可能性のあるカラムにINするときは、そのままだとおかしくなるのでORなどでnullのハンドリングをしよう。

### enumの削除は気をつける
enumの列挙の内容の削除は、その値をもつレコードを全て削除しないといけない

削除が重たかったり不可能だったりする場合は、削除しないでおく

## Migration作成方法
リポジトリルートから:
```sh
pnpm --filter backend exec typeorm migration:generate -d ormconfig.js -o --esm migration/<PascalName>
```

- ワークスペースにインストール済みの TypeORM CLI を使う。設定ファイルと出力先は `packages/backend/` 基準で解決され、生成ファイルは `packages/backend/migration/` に配置される
- 作成されたスクリプトは不必要な変更を含むため除去してください
- `-o` (`--outputJs`) で JS 形式、`--esm` で ESM 形式に生成する。Misskey の既存 migration はすべて ESM JS なので両方のオプションが必要

### 接続先の DB
`pnpm migrate` / `pnpm revert` / `migration:generate` / `check-migrations` は、どれも `packages/backend/ormconfig.js` を通して `.config/` の設定ファイルに書かれた DB に接続する。どの設定ファイルを読むかは環境変数 `MISSKEY_CONFIG_YML` で決まる。値は `.config/` からの相対パスか絶対パスで、未設定なら `NODE_ENV=test` のときは `.config/test.yml`、それ以外は `.config/default.yml` になる。

- `migration:generate` は接続先 DB のスキーマとエンティティの差分を出力する。別ブランチの migration を適用した開発用 DB のように、スキーマが既存の migration を適用した状態と違うと、今回の変更と無関係な DDL が混ざる。
- TypeORM の CLI はビルド済みのエンティティ (`packages/backend/built/`) を読むので、エンティティの変更はビルドし直すまで反映されない。
- `pnpm revert` は最後に適用した migration を 1 つ戻す。
- CI の migration テスト (`.github/workflows/test-backend.yml` の `migration` ジョブ) は空の DB に `migrate` と `check-migrations` を実行するだけで、`down()` は実行しない。行の有無やテーブルの大きさで結果が変わる問題も見つからない。

### 列名の変更
TypeORM は列名の変更を探すとき、名前・型・NULL 可否・UNIQUE がすべて同じ列を、エンティティ側と DB 側で一致する列として扱う (`typeorm/schema-builder/RdbmsSchemaBuilder.js` の `renameColumns`)。エンティティの列名の変更を `RENAME COLUMN` として出力するのは、テーブルの列数が変わらず、一致する相手の無い列がエンティティ側と DB 側に 1 つずつだけあるときに限られる。同じテーブルで列の追加・削除や別の列の型の変更を同時にする、複数の列の名前を同時に変える、といった場合は `DROP COLUMN` と `ADD COLUMN` になり、そのまま適用すると列のデータが消える。同じ列の名前と型を同時に変えた場合は、名前の変更が `RENAME COLUMN` になっても、型の変更が別に `DROP COLUMN` と `ADD COLUMN` として出力され、やはり列のデータが消える。

### `CREATE INDEX CONCURRENTLY`
`CONCURRENTLY` を付けない `CREATE INDEX` は、作成が終わるまで対象テーブルへの書き込み (`INSERT` / `UPDATE` / `DELETE`) を待たせる。`CONCURRENTLY` を付けると書き込みを待たせずに作成できるが、PostgreSQL は `CREATE INDEX CONCURRENTLY` をトランザクションの中で実行できない。`ormconfig.js` の設定では、環境変数 `MISSKEY_MIGRATION_CREATE_INDEX_CONCURRENTLY=1` のときだけ migration が 1 つずつ別のトランザクションで実行され (`migrationsTransactionMode: 'each'`)、それ以外は未適用の migration 全体が 1 つのトランザクションで実行される (`'all'`)。

- `migration/1745378064470-composite-note-index.js` は、クラスに `transaction = isConcurrentIndexMigrationEnabled ? false : undefined;` を書き、`up()` と `down()` で環境変数に応じて `CONCURRENTLY` を付け外ししている。
- 無条件に `transaction = false` とした migration があると、既定の `'all'` では TypeORM が `ForbiddenTransactionModeOverrideError` を投げ、その migration を含む未適用の migration が 1 つも実行されない。
- `pnpm revert` は migration の `transaction` を参照せず、`down()` をトランザクションの中で実行する。環境変数を付けたまま戻すと `down()` の `CREATE INDEX CONCURRENTLY` は失敗する。環境変数を外すか、`MISSKEY_MIGRATION_CREATE_INDEX_CONCURRENTLY=1 pnpm revert -t none` でトランザクションを使わずに実行すれば戻せる。環境変数を外した場合、`down()` は `CONCURRENTLY` を付けない `CREATE INDEX` を実行する。
- `CREATE INDEX CONCURRENTLY` が途中で失敗すると、無効なインデックス (`pg_index.indisvalid` が `false`) が残る。上記の migration の `up()` は環境変数を付けて実行したときに `indisvalid` を確かめ、無効なら `DROP INDEX` してから作り直す。環境変数を外して再実行した場合は、`CREATE INDEX IF NOT EXISTS` が無効なインデックスを残したまま成功する。`down()` には `indisvalid` の確認が無く、`down()` の `CREATE INDEX CONCURRENTLY` が途中で失敗すると再実行は `relation ... already exists` で失敗する。無効なインデックスを `DROP INDEX` してから再実行すれば戻せる。
