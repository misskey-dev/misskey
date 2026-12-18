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

### Rebuild the latest stable Docker image with a newer Node.js

Use **Publish Docker image** in GitHub Actions on the default branch of `misskey-dev/misskey`.
Supply both `stable_tag` (e.g. `2026.12.0`) and `node_version` (e.g. `26.15.1`).
Check Node.js compatibility with the release before dispatching, especially for major upgrades.
Leaving both inputs empty keeps the normal publish behavior for the selected ref.

The workflow checks the latest stable GitHub release, builds its exact Git commit with
the Dockerfile's existing distribution suffix, and tests startup on Linux amd64 and arm64.
It does not change the Git tag or publish a new GitHub release.
For changes to Misskey itself, follow the regular release process.

| Example Docker Hub tag | What it follows |
| --- | --- |
| `2026.12.0` | Recommended image of this release |
| `2026.12.0--node` | Latest Node.js build of this release, including major upgrades |
| `2026.12.0--node-26` | Latest Node.js 26 build of this release |
| `2026.12.0--node-26.15.1` | One fixed multi-platform image |
| `2026.12`, `2026`, `latest` | Latest recommended stable image within each range |

The first rebuild also pins the previous image, e.g. `2026.12.0--node-26.13.1`.
A fixed tag cannot be reused to refresh OS packages with the same Node.js version.
Before enabling publication, configure a Docker Hub immutability rule for fixed tags.
The registry must prevent concurrent writes between the workflow's check and push. Match
`^[0-9]+[.][0-9]+[.][0-9]+--node-[0-9]+[.][0-9]+[.][0-9]+$`.
Avoid manual pushes outside coordinated recovery and reruns of workflows that predate these checks.

Users following a moving tag can run `docker compose pull` and `docker compose up -d`.

#### Recover an interrupted Node.js rebuild

Tags update one at a time. Check the latest stable GitHub release before retrying.

- **The target is still the latest stable release.** Start a **new run** with the same
  inputs. If the fixed image already exists, the workflow tests it again and finishes
  updating the remaining aliases.
- **A newer stable release is available.** The workflow rejects the old inputs. Let the
  newer release's normal publication finish and verify `latest` and its year and month
  tags. If that release still needs a Node.js update, start a rebuild for the new tag.

The workflow cannot finish updating aliases specific to a superseded release. For example,
after `2026.12.1` ships, `2026.12.0` and its `--node` aliases may still need repair.
Ask a registry maintainer to check the smoke test results for both architectures and
compare each affected tag's digest with the original and rebuilt fixed images.
Stop and investigate any unexpected digest. Once no publication is in progress,
point only the outstanding aliases for that release at the verified rebuilt digest.
Never move a fixed tag or roll a shared tag back to an older release.
