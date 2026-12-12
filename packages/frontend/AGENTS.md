# packages/frontend

このファイルは `packages/frontend-embed/` と `packages/frontend-shared/` にも適用する。

近くのコードを読んでも気付きにくく、型検査や lint では検出されないものだけを挙げる。

- `{name}` などの引数を含むキーは `i18n.tsx.key({ name })` で呼ぶ。リンクやコンポーネントを埋め込むときは `<I18n :src="i18n.ts.key">` にキーを渡し、プレースホルダと同じ名前の slot を書く。`i18n.ts.key` をそのまま表示すると、型チェックは通るのに画面には `{name}` が置換されずに出る。
- Tabler アイコンは `ti-xxx` の完全なクラス名をそのまま書く。フォントを間引く処理は `packages/frontend/src` と `packages/frontend-embed/src` を別々に文字列で走査し、アプリごとに CSS を作る。組み立てた名前や、使う側のアプリの `src` に現れないクラス名 (`packages/frontend-shared` にだけ書いたものを含む) は、開発サーバーでは表示されても本番ビルドでは消える。
- `packages/frontend/src/router.definition.ts` のルートは上から最初に一致したものが使われる。新しいルートは、同じ URL に一致する param ルート (`'/foo/:id'` など) や末尾の `'/:(*)'` より前に置く。後ろに置くと、型チェックも lint も通ったまま別の画面か not-found になる。
- 規約は `docs/contributing/frontend.md` にある。文言を足すときは `locales/AGENTS.md` も読む。
