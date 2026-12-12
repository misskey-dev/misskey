# Misskey – AI Agent Guide

AI コーディングエージェント (Claude Code / Codex / Copilot など) の作業手順。
人間の contributor 向けの規約は [CONTRIBUTING.md](CONTRIBUTING.md) と [docs/contributing/](docs/contributing/) にある。

## ディレクトリ別の指示

次のパスのファイルを追加・編集・削除する前に、矢印の右に書いたファイルを開いて、その指示に従う。パスはリポジトリルートからの相対パス。複数の領域を変えるときは、該当するものをすべて読む。

- `packages/backend/**` → `packages/backend/AGENTS.md`
- `packages/frontend/**`、`packages/frontend-embed/**`、`packages/frontend-shared/**` → `packages/frontend/AGENTS.md`
- `locales/**` → `locales/AGENTS.md`

## このリポジトリ固有の決まり

- 翻訳 YAML を手で編集するのは `locales/ja-JP.yml` だけ。他の言語ファイルは Crowdin から同期され、手で直しても次の同期で消える。
- `develop` / `master` にマージ済みの migration (`packages/backend/migration/`) は変更しない。適用済みの環境では再実行されず、スキーマがずれる。変更が要るときは新しい migration を足す。
- `develop` / `master` へ force push しない。`.config/` の実設定、`.env`、token、秘密鍵を commit しない。
- 新規ソースファイルの SPDX ヘッダーは `node scripts/check-shipping.mjs` が補うので、手で書かなくてよい。`packages/misskey-js` は MIT なので対象外。
- `CHANGELOG.md` は頼まれたときだけ編集する。文言は人間が決めるので、ユーザーに影響する変更では引き継ぎに候補を 1 行添える。
- 脆弱性の報告を自分では送信しない。非公開の報告フォーム ([SECURITY.md](SECURITY.md)) を人間に案内する。
- PR の merge / close、GitHub などへの投稿、作業ブランチへの force push は、頼まれたときだけ行う。
- Issue / PR を起票する前に `.claude/skills/creating-issues-and-prs/SKILL.md` を読む。

## 変更を返す前と commit や PR 作成の前にすること

1. `node scripts/check-shipping.mjs` を 1 回実行する。変更ファイルの ESLint (対象パッケージのみ)、SPDX、翻訳 YAML を検査し、SPDX ヘッダーの欠落は自動で補う。補われたファイルは差分を確かめてから stage する。PASS の項目を手で確認し直さない。統合先が `develop` / `master` 以外のときは `--base <ref>` を付ける。
2. 型に関わる変更では `pnpm --filter <package> typecheck` を、挙動を変えたときは最も近いテストを実行する。backend のテストの前提は `docs/contributing/testing.md` にある。E2E は接続先 DB のスキーマを作り直すので、消えてよい DB でだけ実行する。
3. API の認証・権限や公開契約を変えたとき、既存の行があるテーブルを変える migration を足したとき、既存の翻訳キーを変えたときは、`misskey-reviewer` (`.claude/agents/misskey-reviewer.md`) を実行する。subagent が使えない環境では `docs/contributing/` の該当節を自分で当てはめる。
4. package / repo 全体の lint・build・広域テストは、頼まれたときか切り分けに必要なときだけ実行する。今回の変更と無関係な既存の失敗は直さない。
5. 実行した検証を PASS / FAIL / BASELINE (既存の失敗) / SKIPPED / ERROR (検査不能) で列挙して返す。
