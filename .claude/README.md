# `.claude/` — Claude Code 向けの設定

Claude Code が読むプロジェクト設定を置く。個人の設定は `.claude/settings.local.json`、MCP の認証情報は `.claude/.credentials.json` に置く (どちらも `.gitignore` 済み)。

## 指示ファイルの構成

AI エージェント向けの指示は、Claude Code / Codex / Copilot が共通で読めるよう `AGENTS.md` に書く。

| ファイル | 役割 |
| --- | --- |
| [AGENTS.md](../AGENTS.md) | どの作業にも関係する決まりと、破ると損害が大きい決まり |
| `packages/backend/AGENTS.md`、`packages/frontend/AGENTS.md`、`locales/AGENTS.md` | そのディレクトリを触るときだけ要る注意 |
| 各 `CLAUDE.md` | 内容を持たない。同じ階層の `AGENTS.md` を `@AGENTS.md` で取り込むだけ |
| `.agents/references/` | AI エージェント向けの手順のうち、`AGENTS.md` に載せるには長いもの |
| [docs/contributing/](../docs/contributing/) | 人間向けの規約。AI も読むが、AI 向けの手順や指示はここに足さない |

ネストの `AGENTS.md` に行を足すのは、次をすべて満たすときだけにする。

- 近くのコードを読んでも間違えやすい
- 間違えると損害が大きい
- 型検査、lint、CI では検出されない

### ネストのファイルを書くときの決まり

親子のファイルが両方あるときの解釈は、ツールによって違う。Claude Code は親子を連結するだけで、矛盾したときの優先順位を持たない。Codex も連結するが、矛盾したときは子を優先し、子の適用範囲をそのディレクトリの配下に限る。どのツールでも同じ結果になるよう、次を守る。

- ネストのファイルはルートに足すだけにする。ルートの決まりを上書きしない、緩めない、言い換えて再掲しない。
- 各行で対象のパスやファイル名を名指しする。Claude Code では、一度読み込まれたファイルが別のディレクトリの作業中も文脈に残る。
- ディレクトリの外にも適用したいファイルは、冒頭にそう書く (`packages/frontend/AGENTS.md` を参照)。
- `AGENTS.override.md` は使わない。Codex だけの仕組みで、他のツールと挙動が分かれる。
- `AGENTS.md` を置いたら、同じ階層に `@AGENTS.md` だけの `CLAUDE.md` を置く。Claude Code は `CLAUDE.md` がある場合、`AGENTS.md` を直接は読まない。

Claude Code は、ネストの `CLAUDE.md` をそのディレクトリのファイルを読み書きした時点で読み込む。兄弟ディレクトリの作業では読み込まないので、`packages/frontend-embed/` と `packages/frontend-shared/` には `@../frontend/AGENTS.md` だけの `CLAUDE.md` を置いている。

`.agents/skills/` は Codex 用の入口で、`.claude/skills/` にある本体を指すだけにする。

`.agents/references/` のファイルは自動では読み込まれないので、`AGENTS.md` から名指しで読ませる。

## skill (`skills/<name>/SKILL.md`)

- 置くのは、ときどきしか要らない手順だけにする。毎回守らせたい決まりは skill に置かず、`AGENTS.md` に書く。skill は呼ばれないことがあり、呼ばれなければ中身は読まれない。
- 近くのコードを読めば分かることは書かない。コードを読んでも間違えやすく、間違えると損害が大きい内容に絞る。
- `description` は全セッションで常に読み込まれる。何をする skill で、どんなときに使うかを短く書く。
- 規約の本文は `docs/contributing/` に書き、skill からはリンクする。同じ内容を写すと、片方だけ古くなる。

## subagent (`agents/<name>.md`)

- レビュー用の agent には `Edit` と `Write` を渡さない。`Bash` は `git diff` や `grep` など読み取りにだけ使わせる。
- 差分は `git merge-base` を基準に取る。`git diff HEAD` だけでは commit 済みの変更が見えない。
- 規約やチェックリストを agent の本文に写さない。元のファイルを読ませる。

## リンクの書き方

Markdown からのリンクは相対パスで書く。絶対パスは各自のホームディレクトリに依存する。
