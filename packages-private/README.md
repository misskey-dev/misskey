# packages-private

`packages-private` は、CIなどで使用するためのユーティリティなどを格納する場所です。この配下にあるものは**プロダクションの `/packages`**の依存となるものではありません。

## パッケージ一覧

| パッケージ | 用途 |
| --- | --- |
| [`diagnostics-shared`](./diagnostics-shared) | 計測系パッケージが共有する統計・書式整形・V8 heap snapshot解析のユーティリティ |
| [`diagnostics-backend`](./diagnostics-backend) | バックエンドのメモリ使用量をbase/headで比較し、PRコメント用のMarkdownを生成する |
| [`diagnostics-frontend`](./diagnostics-frontend) | フロントエンドをブラウザで起動した際のメトリクスと生成されたchunk情報等をbase/headで比較する |
| [`changelog-checker`](./changelog-checker) | `CHANGELOG.md` の追記内容を検証する |
| [`docker-release`](./docker-release) | 安定版の公式 Docker イメージの公開と Node.js 更新時の再配布を管理する |

## GitHub Actionsからの呼び出し方

原則としてワークフロー側にロジックを持たせず、各パッケージの npm script を呼ぶ。
`docker-release` は公開ジョブで依存パッケージのインストールを省くため、Node.js から TypeScript を直接実行する。
CLIに渡すパスはすべて呼び出し側のカレントディレクトリ基準で解決されるため、
ワークフローからは `$GITHUB_WORKSPACE` / `$RUNNER_TEMP` を使った絶対パスを渡すこと。

```yaml
- name: Generate report
  working-directory: head
  run: >-
    pnpm --filter diagnostics-frontend run render-md
    "$GITHUB_WORKSPACE/base" "$GITHUB_WORKSPACE/head"
    "$REPORT_DIR/base-bundle-stats.json" "$REPORT_DIR/head-bundle-stats.json"
    "$REPORT_DIR/base-browser.json" "$REPORT_DIR/head-browser.json"
    "$REPORT_DIR/report.md"
```

base/head を比較する計測では、**head側のチェックアウトにあるハーネスで両方を計測する**
(計測コードの差分ではなくビルド成果物の差分だけが結果に出るようにするため)。
