# **DO NOT edit locale files** except `ja-JP.yml`.

When you add text to the ja-JP file (of misskey-dev/misskey), it will automatically be applied to other language files.
Translations added in ja-JP file should contain the original Japanese strings.

Please see [Contribution guide](../CONTRIBUTING.md) for more information.

## What happens when the placeholders of an existing key change

Other language files keep the old text until it is translated again on Crowdin, so they keep the old placeholders such as `{name}`. Placeholders are filled in by name (`packages/frontend-shared/js/i18n.ts`), so in those languages:

- With `i18n.tsx.<key>()`, a placeholder that the code no longer passes (renamed or removed) is shown as `undefined`.
- With `<I18n>`, an error is thrown because the slot for the old name does not exist.
- If all placeholders are removed and the key is read with `i18n.ts.<key>`, the old `{name}` is shown as is.
- If a string without placeholders gets one, in production `i18n.tsx.<key>()` returns the old text without the value where the call is inlined at build time, and throws a `TypeError` where it is not (for example when the `i18n` object itself is passed around).

The locale job in CI (`.github/workflows/locale.yml`) is allowed to fail (`continue-on-error`), so none of these block a pull request.
