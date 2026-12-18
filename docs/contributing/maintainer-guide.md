# Maintainer guide

Issue のトリアージ、レビュー、デプロイ、リリースを行うメンテナー向け。

[Contribution guide](../../CONTRIBUTING.md)

## Issue assignment

To the Committers: you should not assign someone on the Issue before the Final Decision.

## How issues are triaged

The Committers may:
* close an issue that is not reproducible on latest stable release,
* merge an issue into another issue,
* split an issue into multiple issues,
* or re-open that has been closed for some reason which is not applicable anymore.

@syuilo reserves the Final Decision rights including whether the project will implement feature and how to implement, these rights are not always exercised.

## Reviewers guide
Be willing to comment on the good points and not just the things you want fixed 💯

読んでおくといいやつ
- https://blog.lacolaco.net/posts/1e2cf439b3c2/
- https://konifar-zatsu.hatenadiary.jp/entry/2024/11/05/192421

### Review perspective
- Scope
	- Are the goals of the PR clear?
	- Is the granularity of the PR appropriate?
- Security
	- Does merging this PR create a vulnerability?
- Performance
	- Will merging this PR cause unexpected performance degradation?
	- Is there a more efficient way?
- Testing
	- Does the test ensure the expected behavior?
	- Are there any omissions or gaps?
	- Does it check for anomalies?

## Security Advisory

報告者向けの案内は [SECURITY.md](../../SECURITY.md) を参照。

### For misskey-dev member
修正PRがdevelopに追従されていないとマージできないので、マージできなかったら

> Could you merge or rebase onto upstream develop branch?

などと伝える。

## Deploy
The `/deploy` command by issue comment can be used to deploy the contents of a PR to the preview environment.
```
/deploy sha=<commit hash>
```
An actual domain will be assigned so you can test the federation.

## Merge

## Release
### Release Instructions
1. Commit version changes in the `develop` branch ([package.json](../../package.json))
2. Create a release PR.
	- Into `master` from `develop` branch.
	- The title must be in the format `Release: x.y.z`.
		- `x.y.z` is the new version you are trying to release.
3. Deploy and perform a simple QA check. Also verify that the tests passed.
4. Merge it. (Do not squash commit)
5. Create a [release of GitHub](https://github.com/misskey-dev/misskey/releases)
	- The target branch must be `master`
	- The tag name must be the version

> [!NOTE]
> Why this instruction is necessary:
> - To perform final QA checks
> - To distribute responsibility
> - To check direct commits to develop
> - To celebrate the release together 🎉

### Node.js を更新して最新安定版の Docker イメージを再ビルドする

`misskey-dev/misskey` の GitHub Actions でデフォルトブランチを選び、**Publish Docker image** を実行します。
`stable_tag`（例 `2026.12.0`）と `node_version`（例 `26.15.1`）の両方を指定してください。
実行前に、対象のリリースが指定した Node.js のバージョンに対応していることを確認してください。特にメジャーバージョンを上げる場合は注意が必要です。
両方を空欄にすると、選択した ref に対して通常の公開処理が実行されます。

ワークフローは GitHub Releases で最新の安定版を確認し、そのリリースが指す Git コミットをビルドします。
その際、Dockerfile でディストリビューションを指定する接尾辞はそのまま使い、Linux の amd64 と arm64 の両方で起動をテストします。
Git タグの変更や GitHub Releases での新しいリリースの公開は行いません。
Misskey 本体を変更する場合は、通常のリリース手順に従ってください。

| Docker Hub のタグの例 | タグが指すイメージ |
| --- | --- |
| `2026.12.0` | このリリースの推奨イメージ |
| `2026.12.0--node` | このリリースで Node.js を更新した最新のビルド（メジャーバージョンの更新を含む） |
| `2026.12.0--node-26` | このリリースで Node.js 26 を使った最新のビルド |
| `2026.12.0--node-26.15.1` | 特定のマルチプラットフォームイメージに固定 |
| `2026.12`, `2026`, `latest` | それぞれの範囲で最新の安定版の推奨イメージ |

初回の再ビルド時には、更新前のイメージにも固定タグ（例 `2026.12.0--node-26.13.1`）が付きます。
Node.js のバージョンを変えずに OS パッケージだけを更新するために、固定タグを再利用することはできません。
公開を有効にする前に、Docker Hub で次の正規表現に一致する固定タグを変更不可に設定してください。
ワークフローがタグを確認してから push するまでの間に、別の処理が同じタグに書き込むのをレジストリ側で防ぐためです。

`^[0-9]+[.][0-9]+[.][0-9]+--node-[0-9]+[.][0-9]+[.][0-9]+$`

関係者間で調整した復旧作業を除き、手動での push は避けてください。また、これらのチェックを導入する前のワークフローの再実行も避けてください。

参照先が更新されるタグを使っている場合は、`docker compose pull`、`docker compose up -d` の順に実行すると更新できます。

#### Node.js の更新に伴う再ビルドが中断した場合の復旧手順

タグは一つずつ更新されます。再試行する前に、GitHub Releases で最新の安定版を確認してください。

- **対象のリリースが引き続き最新の安定版の場合**は、同じ入力値でワークフローを**新規に実行**してください。
  固定タグのイメージがすでに存在する場合、ワークフローはそのイメージを再テストし、残りの別名タグの更新を完了します。
- **新しい安定版が公開されている場合**は、ワークフローが以前の入力値を受け付けません。
  新しい安定版の通常の公開処理が完了するのを待ち、`latest` とそのリリースの年別・年月別のタグを確認してください。
  新しい安定版でも Node.js の更新が必要な場合は、新しいタグを指定して再ビルドしてください。

新しい安定版が公開されると、ワークフローでは旧版固有の別名タグの更新を完了できません。
たとえば、`2026.12.1` の公開後に `2026.12.0` とその `--node` 系の別名タグの修正が必要になることがあります。
レジストリの管理者に、次の 2 点を依頼してください。

- 両アーキテクチャのスモークテストの結果を確認する。
- 対象の各タグのダイジェストを、更新前と再ビルド後の固定タグが指すイメージのダイジェストと照合する。

想定外のダイジェストが見つかった場合は、作業を中断して原因を調査してください。
公開処理が進行中でないことを確認してから、旧版固有の別名タグのうち未更新のものだけを、検証済みの再ビルド後のダイジェストに向けてください。
固定タグの参照先を変更したり、複数のリリースで共有するタグを旧版に戻したりしてはいけません。
