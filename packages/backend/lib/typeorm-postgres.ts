/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import type { Plugin } from 'rolldown';

/**
 * TypeORMのDriverFactoryは全DBのドライバをトップレベルでrequireするが、
 * MisskeyではPostgreSQLしか使わないので、バンドル時にファクトリだけ差し替える
 */
export function typeormPostgresPlugin(): Plugin {
	let replaced = false;

	return {
		name: 'typeorm-postgres',
		buildStart() {
			replaced = false;
		},
		load: {
			filter: { id: /[\\/]node_modules[\\/]typeorm[\\/]driver[\\/]DriverFactory\.js$/ },
			handler() {
				replaced = true;
				return `
					const { MissingDriverError } = require('../error/MissingDriverError');
					const { PostgresDriver } = require('./postgres/PostgresDriver');

					exports.DriverFactory = class DriverFactory {
						create(dataSource) {
							const { type } = dataSource.options;
							if (type !== 'postgres') throw new MissingDriverError(type, ['postgres']);
							return new PostgresDriver(dataSource);
						}
					};
				`;
			},
		},
		buildEnd(error) {
			if (error == null && !replaced) {
				this.warn('!!! TypeORM DriverFactory was not found !!!');
			}
		},
	};
}
