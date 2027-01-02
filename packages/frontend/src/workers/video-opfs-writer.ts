/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

/// <reference lib="esnext" />
/// <reference lib="webworker" />

import type { VideoOpfsRequest, VideoOpfsResponse } from '../types/video-opfs-writer.js';

let syncHandle: FileSystemSyncAccessHandle | null = null;

function post(msg: VideoOpfsResponse) {
	self.postMessage(msg);
}

async function init(folderName: string, fileName: string) {
	const rootHandle = await navigator.storage.getDirectory();
	const folderHandle = await rootHandle.getDirectoryHandle(folderName, { create: true });
	const fileHandle = await folderHandle.getFileHandle(fileName, { create: true });
	syncHandle = await fileHandle.createSyncAccessHandle();
}

function write(data: Uint8Array, position: number) {
	if (syncHandle == null) throw new Error('File is not opened');

	// 容量不足などで一部しか書き込まれないことがあるので、書き込めたバイト数を必ず確認する
	let offset = 0;
	while (offset < data.byteLength) {
		const written = syncHandle.write(data.subarray(offset), { at: position + offset });
		if (written <= 0) throw new Error('Failed to write to OPFS');
		offset += written;
	}
}

function close() {
	if (syncHandle == null) return;
	const handle = syncHandle;
	syncHandle = null;
	try {
		handle.flush();
	} finally {
		// closeしないとファイルがロックされたままになり、削除できなくなる
		handle.close();
	}
}

self.onmessage = async (ev: MessageEvent<VideoOpfsRequest>) => {
	const data = ev.data;
	try {
		switch (data.type) {
			case 'init': await init(data.folderName, data.fileName); break;
			case 'write': write(data.chunk.data, data.chunk.position); break;
			case 'close': close(); break;
		}
		post({ success: true });
	} catch (err) {
		post({ success: false, error: err instanceof Error ? err.message : String(err) });
	}
};
