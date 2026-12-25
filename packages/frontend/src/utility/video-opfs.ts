/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import type { StreamTargetChunk } from 'mediabunny';
import type { VideoOpfsRequest, VideoOpfsResponse } from '@/types/video-opfs-writer.js';
import VideoOpfsWriterWorker from '@/workers/video-opfs-writer?worker';

const FOLDER_NAME = 'video-compression-temp';
const SESSION_LOCK_PREFIX = 'video-compression-temp:';

let sessionIdPromise: Promise<string> | null = null;

/**
 * このタブのセッションIDを取得する。
 * タブが生きている間Web Locksのロックを保持し続けることで、他のタブからファイルの持ち主の生存を判定できるようにする
 * (ロックはタブが閉じられたりクラッシュしたりすると自動で解放される)
 */
function getSessionId(): Promise<string> {
	sessionIdPromise ??= new Promise<string>((resolve, reject) => {
		const id = window.crypto.randomUUID();
		navigator.locks.request(SESSION_LOCK_PREFIX + id, () => {
			resolve(id);
			return new Promise<never>(() => {});
		}).catch(reject);
	}).catch(err => {
		sessionIdPromise = null;
		throw err;
	});
	return sessionIdPromise;
}

// キャッシュクリア等でフォルダごと削除されることがあるため、ハンドルは使い回さず都度取得する
async function getFolderHandle(): Promise<FileSystemDirectoryHandle> {
	const rootHandle = await navigator.storage.getDirectory();
	return await rootHandle.getDirectoryHandle(FOLDER_NAME);
}

export async function removeVideoOpfsFile(fileName: string): Promise<void> {
	try {
		const folderHandle = await getFolderHandle();
		await folderHandle.removeEntry(fileName);
	} catch (err) {
		// 消せなかったファイルは次回以降の cleanupStaleVideoOpfsFiles で回収される
		if (_DEV_) console.warn('Failed to remove OPFS temp file', err);
	}
}

export async function clearVideoOpfsFiles(): Promise<void> {
	try {
		const rootHandle = await navigator.storage.getDirectory();
		await rootHandle.removeEntry(FOLDER_NAME, { recursive: true });
	} catch (err) {
		// フォルダが無い場合やOPFSが使えない環境でもここに来る
		if (_DEV_) console.warn('Failed to clear OPFS temp files', err);
	}
}

let cleanedUp = false;

/** 既に閉じられたタブが残していったファイルを削除する (ページの読み込みごとに1回だけ実行される) */
export async function cleanupStaleVideoOpfsFiles(): Promise<void> {
	if (cleanedUp) return;
	cleanedUp = true;

	try {
		const folderHandle = await getFolderHandle();
		const fileNames: string[] = [];
		for await (const fileName of folderHandle.keys()) fileNames.push(fileName);

		// ファイルは必ずロックの取得後に作られるので、一覧→ロックの順に取得すれば使用中のファイルを誤って消すことはない
		const { held } = await navigator.locks.query();
		const aliveLocks = new Set(held?.map(lock => lock.name));

		await Promise.all(fileNames
			.filter(fileName => !aliveLocks.has(SESSION_LOCK_PREFIX + fileName.split('_')[0]))
			.map(fileName => removeVideoOpfsFile(fileName)));
	} catch {
		// フォルダが無い場合やOPFSが使えない環境でもここに来る
	}
}

export type VideoOpfsWriter = {
	fileName: string;
	writable: WritableStream<StreamTargetChunk>;
	/** 書き込んだファイルを取得する。writableが閉じられた後に呼ぶこと */
	getFile: (mimeType: string) => Promise<Blob>;
	/** Workerを終了し、ファイルのロックを解放する。何度呼んでもよい */
	release: () => Promise<void>;
};

/** OPFS上に新しい一時ファイルを作成する。OPFSが使えない場合はrejectされる */
export async function createVideoOpfsWriter(): Promise<VideoOpfsWriter> {
	// 書き込み先を使い回すと、以前の内容が末尾に残ったり、取得済みのFileが読めなくなったりするので毎回別のファイルにする
	const fileName = `${await getSessionId()}_${window.crypto.randomUUID()}.mp4`;

	const worker = new VideoOpfsWriterWorker();
	const pendings: { resolve: () => void; reject: (err: Error) => void; }[] = [];
	let workerError: Error | null = null;
	let releasePromise: Promise<void> | null = null;

	function failWorker(err: Error) {
		workerError ??= err;
		for (const pending of pendings.splice(0)) pending.reject(err);
	}

	worker.onmessage = (ev: MessageEvent<VideoOpfsResponse>) => {
		const pending = pendings.shift();
		if (ev.data.success) {
			pending?.resolve();
		} else {
			pending?.reject(new Error(ev.data.error));
		}
	};
	worker.onerror = (ev) => failWorker(new Error(ev.message || 'OPFS worker error'));
	worker.onmessageerror = () => failWorker(new Error('OPFS worker message error'));

	function request(message: VideoOpfsRequest): Promise<void> {
		return new Promise((resolve, reject) => {
			if (workerError != null) {
				reject(workerError);
				return;
			}
			worker.postMessage(message);
			pendings.push({ resolve, reject });
		});
	}

	function release(): Promise<void> {
		releasePromise ??= request({ type: 'close' }).catch(err => {
			if (_DEV_) console.warn('Failed to close OPFS temp file', err);
		}).then(() => {
			worker.terminate();
			failWorker(new Error('OPFS writer has been released'));
		});
		return releasePromise;
	}

	try {
		await request({ type: 'init', folderName: FOLDER_NAME, fileName });
	} catch (err) {
		await release();
		await removeVideoOpfsFile(fileName);
		throw err;
	}

	return {
		fileName,
		writable: new WritableStream<StreamTargetChunk>({
			write: (chunk) => request({ type: 'write', chunk }),
			close: () => request({ type: 'close' }),
		}),
		getFile: async (mimeType) => {
			const folderHandle = await getFolderHandle();
			const file = await (await folderHandle.getFileHandle(fileName)).getFile();
			// OPFSから得たFileのtypeは環境によっては空になるので明示する (sliceは参照を作るだけでメモリには読み込まれない)
			return file.slice(0, file.size, mimeType);
		},
		release,
	};
}
