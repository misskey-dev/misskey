/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

const CONTAINER_BOX_TYPES = ['moov', 'trak', 'mdia', 'minf', 'stbl'];

/**
 * start〜endにあるboxを辿り、チャンクの位置 (ファイル先頭からのオフセット) をすべてshiftだけ後ろにずらす
 * @returns 32bitに収まらなくなるなどして、ずらせなかった場合はfalse
 */
function shiftChunkOffsets(view: DataView, start: number, end: number, shift: number): boolean {
	let pos = start;
	while (pos < end) {
		if (pos + 8 > end) return false;
		const size = view.getUint32(pos);
		const type = String.fromCharCode(view.getUint8(pos + 4), view.getUint8(pos + 5), view.getUint8(pos + 6), view.getUint8(pos + 7));
		const boxEnd = pos + size;
		if (size < 8 || boxEnd > end) return false;

		if (CONTAINER_BOX_TYPES.includes(type)) {
			if (!shiftChunkOffsets(view, pos + 8, boxEnd, shift)) return false;
		} else if (type === 'stco' || type === 'co64') {
			// size(4) type(4) version+flags(4) entry_count(4) entries...
			const entrySize = type === 'stco' ? 4 : 8;
			const entriesStart = pos + 16;
			if (entriesStart > boxEnd || entriesStart + (view.getUint32(pos + 12) * entrySize) > boxEnd) return false;
			const entriesEnd = entriesStart + (view.getUint32(pos + 12) * entrySize);

			for (let p = entriesStart; p < entriesEnd; p += entrySize) {
				if (type === 'stco') {
					const offset = view.getUint32(p) + shift;
					if (offset >= 2 ** 32) return false;
					view.setUint32(p, offset);
				} else {
					view.setBigUint64(p, view.getBigUint64(p) + BigInt(shift));
				}
			}
		}

		pos = boxEnd;
	}
	return true;
}

/**
 * 末尾にmoovがあるMP4を、全体をダウンロードしなくても再生を始められるようにmoovが先頭 (ftypの直後) にある形へ並べ替える。
 * メディアデータはfileへの参照のままなので、メモリに読み込まれるのはmoovだけで済む。
 * 並べ替えられない場合は元のファイルをそのまま返す (その場合も再生自体は可能)
 */
export function moveMoovToStart(file: Blob, ftypSize: number, moov: { data: Uint8Array; position: number; }): Blob {
	if (moov.position < ftypSize || moov.position + moov.data.byteLength !== file.size) return file;

	const newMoov = new Uint8Array(moov.data);
	if (!shiftChunkOffsets(new DataView(newMoov.buffer), 0, newMoov.byteLength, newMoov.byteLength)) return file;

	return new Blob([
		file.slice(0, ftypSize),
		newMoov,
		file.slice(ftypSize, moov.position),
	], { type: file.type });
}
