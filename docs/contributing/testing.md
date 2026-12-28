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

### Things to know about the test database and config
- With `NODE_ENV=test`, the backend reads `.config/test.yml`. If `MISSKEY_CONFIG_YML` is set in your shell, that file is used instead, even in tests.
- With `NODE_ENV=test`, the backend drops and recreates the schema from the entities each time it connects to the database (migrations are not run). Single-server E2E tests also do this before every test file. The data in the database of the config file in use is erased.
- Unit tests set `NODE_ENV=test` in `packages/backend/test/setup.unit.ts` before they load the config, so they read `.config/test.yml` even if `NODE_ENV` is set to another value in your shell.
- The single-server E2E test server chooses its config file before it switches `NODE_ENV` to `test`. If `NODE_ENV` is set to another value in your shell and `MISSKEY_CONFIG_YML` is not set, this server reads `.config/default.yml` and erases that database.
- The tests need `pnpm build` first, as CI does. They read `built/meta.json` at the repository root and import the built output of workspace packages such as `misskey-js` and `i18n`.
- Single-server E2E tests start a test server on the `port` in `.config/test.yml` (and a control endpoint on `port + 1000`). A process already listening on that `port` is killed first.

### Running Multiple-server E2E Tests
These tests do not use `.config/test.yml` or the compose file above. They run two Misskey servers in Docker after `pnpm build`.
See [`/packages/backend/test-federation/README.md`](/packages/backend/test-federation/README.md).

## Frontend E2E tests
Frontend E2E tests run Playwright against a backend started with `NODE_ENV=test`.

If `MISSKEY_CONFIG_YML` is set in your shell, the backend uses that file instead of `.config/test.yml`, recreates the schema of the database in it and flushes the Redis in it. `pnpm e2e` and the tests still expect the backend on `http://localhost:61812`, the `port` in `.github/misskey/test.yml`.

Both `pnpm e2e` and `pnpm start:test` overwrite `.config/test.yml` with `.github/misskey/test.yml`, so local edits to it are lost.

1. Build the project:
```sh
pnpm build
```

2. Start DB and Redis servers for testing (the same ones as the backend tests) in the background:
```sh
docker compose -f packages/backend/test/compose.yml up -d
```

3. Install Chromium for Playwright:
```sh
pnpm --filter frontend exec playwright install chromium
```
CI adds `--with-deps` to also install the OS packages Chromium needs.

4. Run the tests:
```sh
pnpm e2e
```
This starts the backend on `http://localhost:61812`, waits for it, and runs `pnpm --filter frontend test:e2e`.
To keep the server running between runs, start it with `pnpm start:test` in one terminal and run `pnpm --filter frontend test:e2e` in another.

The tests reset the database and Redis through the `reset-db` endpoint.
Screenshots and traces of failed tests are saved in `packages/frontend/test/e2e/artifacts`.

## Continuous integration
Misskey uses GitHub Actions for executing automated tests.
Configuration files are located in [`/.github/workflows`](/.github/workflows).
