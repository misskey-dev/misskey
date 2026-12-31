/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { createTransport } from 'nodemailer';
import type { MiMeta } from '@/models/Meta.js';

type EmailSenderSettings = Pick<MiMeta, 'name' | 'email'>;

/** サーバー設定から、nodemailerに渡す送信元を組み立てる */
export function getEmailSender(settings: EmailSenderSettings) {
	return settings.name ? {
		name: settings.name,
		address: settings.email!,
	} : settings.email!;
}

// 実際には送信せず、メッセージの組み立てだけを行う
const dryRunTransport = createTransport({ jsonTransport: true });

/** 送信元の設定をnodemailerが受け付けるかどうかを、実際の送信時と同じ規則で判定する */
export async function isValidEmailSender(settings: EmailSenderSettings): Promise<boolean> {
	// サーバー名も未設定だと、nodemailerは送信元なしのメッセージとして受け付けてしまう
	if (!settings.email?.trim()) return false;

	try {
		await dryRunTransport.sendMail({
			from: getEmailSender(settings),
			to: 'recipient@example.com',
		});
		return true;
	} catch (err) {
		if (err instanceof Error && 'code' in err && err.code === 'EENVELOPE') return false;
		throw err;
	}
}
