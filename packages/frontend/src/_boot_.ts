/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

// https://vitejs.dev/config/build-options.html#build-modulepreload
import 'vite/modulepreload-polyfill';

// dev ではフルの webfont、本番ではサブセット化したものに vite.config.ts の alias で解決される。
// 動的 import + トップレベル await にすると、エントリの静的依存を全部評価し終えてから
// CSS を取りに行く直列待ちになるため、静的 import にして初期 CSS に含める
import 'tabler-icons.css';
import '@/style.scss';
import { mainBoot } from '@/boot/main-boot.js';
import { subBoot } from '@/boot/sub-boot.js';

const subBootPaths = ['/share', '/auth', '/miauth', '/oauth', '/signup-complete', '/verify-email', '/install-extensions'];

if (subBootPaths.some(i => window.location.pathname === i || window.location.pathname.startsWith(i + '/'))) {
	subBoot();
} else {
	mainBoot();
}
