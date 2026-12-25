/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import JSON5 from 'json5';
import { Plugin } from 'vite';
import { createFilter, dataToEsm } from '@rollup/pluginutils';
import { RollupJsonOptions } from '@rollup/plugin-json';

// json5 extends SyntaxError with additional fields (without subclassing)
// https://github.com/json5/json5/blob/de344f0619bda1465a6e25c76f1c0c3dda8108d9/lib/parse.js#L1111-L1112
interface Json5SyntaxError extends SyntaxError {
	lineNumber: number;
	columnNumber: number;
}

export default function json5(options: RollupJsonOptions = {}): Plugin {
	const filter = createFilter(options.include, options.exclude);
	const indent = 'indent' in options ? options.indent : '\t';

	return {
		name: 'json5',

		transform: {
			filter: { id: /\.json5$/ },
			// eslint-disable-next-line no-shadow
			handler(json, id) {
				if (!filter(id)) return null;

				try {
					const parsed = JSON5.parse(json);
					return {
						code: dataToEsm(parsed, {
							preferConst: options.preferConst,
							compact: options.compact,
							namedExports: options.namedExports,
							indent,
						}),
						map: { mappings: '' },
					};
				} catch (err) {
					if (!(err instanceof SyntaxError)) {
						throw err;
					}
					const message = 'Could not parse JSON5 file';
					const { lineNumber, columnNumber } = err as Json5SyntaxError;
					this.warn({ message, id, loc: { line: lineNumber, column: columnNumber } });
					return null;
				}
			},
		},
	};
}
