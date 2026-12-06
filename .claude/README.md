# `.claude/` — Claude Code 向けの設定

Claude Code が読むプロジェクト設定を置く。個人の設定は `.claude/settings.local.json`、MCP の認証情報は `.claude/.credentials.json` に置く (どちらも `.gitignore` 済み)。

AI エージェント全般に向けた指示の正本は、リポジトリルートの [AGENTS.md](../AGENTS.md)。ルートの `CLAUDE.md` はそれを `@AGENTS.md` で取り込むだけで、内容は持たない。

## skill (`skills/<name>/SKILL.md`)

- 置くのは、ときどきしか要らない手順だけにする。毎回守らせたい決まりは skill に置かず、`AGENTS.md` に書く。skill は呼ばれないことがあり、呼ばれなければ中身は読まれない。
- 近くのコードを読めば分かることは書かない。コードを読んでも間違えやすく、間違えると損害が大きい内容に絞る。
- `description` は全セッションで常に読み込まれる。何をする skill で、どんなときに使うかを短く書く。
- 規約の本文は `docs/contributing/` に書き、skill からはリンクする。同じ内容を写すと、片方だけ古くなる。

## subagent (`agents/<name>.md`)

- レビュー用の agent には `Edit` と `Write` を渡さない。`Bash` は `git diff` や `grep` など読み取りにだけ使わせる。
- 差分は `git merge-base` を基準に取る。`git diff HEAD` だけでは、commit 済みの変更が見えない。
- 規約やチェックリストを agent の本文に写さない。正本のファイルを読ませる。

## リンクの書き方

Markdown からのリンクは相対パスで書く。絶対パスは各自のホームディレクトリに依存する。
