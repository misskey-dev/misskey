# Testing

変更の検証・テストの追加を行う人向け。

[Contribution guide](../../CONTRIBUTING.md)

You can run non-backend tests by executing following commands:
```sh
pnpm --filter frontend test
pnpm --filter misskey-js test
```

Backend tests require manual preparation of servers. See the next section for more on this.

## Backend
There are three types of test codes for the backend:
- Unit tests: [`/packages/backend/test/unit`](/packages/backend/test/unit)
- Single-server E2E tests: [`/packages/backend/test/e2e`](/packages/backend/test/e2e)
- Multiple-server E2E tests: [`/packages/backend/test-federation`](/packages/backend/test-federation)

### Running Unit Tests or Single-server E2E Tests
1. Create a config file:
```sh
cp .github/misskey/test.yml .config/
```

2. Start DB and Redis servers for testing:
```sh
docker compose -f packages/backend/test/compose.yml up
```
Instead, you can prepare an empty (data can be erased) DB and edit `.config/test.yml` appropriately.

3. Run all tests:
```sh
pnpm --filter backend test     # unit tests
pnpm --filter backend test:e2e # single-server E2E tests
```
If you want to run a specific test, run as a following command:
```sh
pnpm --filter backend test -- packages/backend/test/unit/activitypub.ts
pnpm --filter backend test:e2e -- packages/backend/test/e2e/nodeinfo.ts
```

### バックエンドのユニットテストを追加する

ユニットテストは既定で直列に実行されます。共有サービスや共通のテストデータに依存せず、他のファイルと並列に実行できる場合は、ファイル名を `*.parallel.test.ts` にしてください。
たとえば、`test/unit/ExampleService.ts` を `test/unit/ExampleService.parallel.test.ts` に変更すると、[Vitest の設定](../../packages/backend/vitest.config.unit.ts)を編集せずに並列実行できます。

`GlobalModule` をインポートするテストは、共有の PostgreSQL スキーマを再作成することがあるため、必ず直列で実行してください。
並列実行していたテストにこのような依存を追加した場合は、ファイル名から `.parallel` を外してください。

テストごとに Nest モジュールを作り直す場合も、同じファイル内ではスキーマを再利用できます。
`DI.db` を上書きし、各テストで作成したデータをすべて削除する方法は、[RoleService のテスト](../../packages/backend/test/unit/RoleService.ts)を参照してください。

Vitest は `test/unit` 配下のすべての TypeScript ファイルをテストとして収集するため、共通のヘルパーは `test/prelude` に置いてください。

### Running Multiple-server E2E Tests
See [`/packages/backend/test-federation/README.md`](/packages/backend/test-federation/README.md).

## Continuous integration
Misskey uses GitHub Actions for executing automated tests.
Configuration files are located in [`/.github/workflows`](/.github/workflows).
