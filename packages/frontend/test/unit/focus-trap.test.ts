/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { describe, test, assert, afterEach } from 'vitest';
import { focusTrap } from '@/utility/focus-trap.js';

describe('focusTrap', () => {
	afterEach(() => {
		window.document.body.innerHTML = '';
	});

	test('does not leave elements added after the trap inert once an upper trap is released', () => {
		const body = window.document.body;
		const signin = window.document.createElement('div');
		body.append(signin);
		const outside = window.document.createElement('div');
		body.append(outside);
		const signinTrap = focusTrap(signin, { zIndex: 1 });
		assert.strictEqual(outside.inert, true);

		// e.g. hCaptcha challenge container appended after the trap was applied
		const captcha = window.document.createElement('div');
		body.append(captcha);

		const alert = window.document.createElement('div');
		body.append(alert);
		const alertTrap = focusTrap(alert, { zIndex: 2 });
		assert.strictEqual(captcha.inert, true);

		alertTrap.release();
		assert.strictEqual(captcha.inert, false);
		assert.strictEqual(outside.inert, true);
		assert.strictEqual(signin.inert, false);

		signinTrap.release();
		assert.strictEqual(outside.inert, false);
	});

	test('keeps the background inert for a lower trap registered after an upper trap', () => {
		const body = window.document.body;
		const background = window.document.createElement('div');
		body.append(background);
		const upper = window.document.createElement('div');
		body.append(upper);
		const lower = window.document.createElement('div');
		body.append(lower);
		const upperTrap = focusTrap(upper, { zIndex: 2 });
		const lowerTrap = focusTrap(lower, { zIndex: 1 });
		assert.strictEqual(background.inert, true);
		assert.strictEqual(lower.inert, true);

		upperTrap.release();
		assert.strictEqual(background.inert, true);
		assert.strictEqual(lower.inert, false);

		lowerTrap.release();
		assert.strictEqual(background.inert, false);
	});
});
