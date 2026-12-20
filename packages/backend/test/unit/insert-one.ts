/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { DataSource, EntityNotFoundError, EntitySchema } from 'typeorm';
import { describe, expect, test, vi } from 'vitest';
import { miRepository } from '@/models/_.js';
import type { MiRepository } from '@/models/_.js';

interface TestEntity {
	id: number;
	parent?: TestEntity;
}

const target = new EntitySchema<TestEntity>({
	name: 'InsertOneTest',
	tableName: 'insert_one_test',
	columns: { id: { type: Number, primary: true, generated: true } },
	relations: { parent: { type: 'many-to-one', target: 'InsertOneTest' } },
});

const identifiers = [{ id: 42 }];
const entity = { parent: { id: 7 } };
const findOptions = { relations: { parent: true } };
const inserted = { ...entity, ...identifiers[0] };

function setup() {
	const db = new DataSource({ type: 'postgres', entities: [target] });
	const runner = db.createQueryRunner('master');
	const readRepository = runner.manager.getRepository(target);
	const createQueryRunner = vi.spyOn(db, 'createQueryRunner').mockReturnValue(runner);
	const getRepository = vi.spyOn(runner.manager, 'getRepository');
	const release = vi.spyOn(runner, 'release');
	return { db, runner, readRepository, createQueryRunner, getRepository, release };
}

describe('insertOne', () => {
	test('reads the inserted row and its relations from the master before releasing the runner', async () => {
		const { db, readRepository, createQueryRunner, getRepository, release } = setup();
		const repository = db.getRepository(target).extend(miRepository as MiRepository<TestEntity>);
		const insert = vi.spyOn(repository, 'insert').mockResolvedValue({ identifiers, generatedMaps: [], raw: [] });
		const defaultRead = vi.spyOn(repository, 'findOneOrFail').mockRejectedValue(new Error('unexpected default read'));
		const masterRead = vi.spyOn(readRepository, 'findOneOrFail').mockImplementation(async () => {
			await Promise.resolve();
			expect(release).not.toHaveBeenCalled();
			return inserted;
		});

		await expect(repository.insertOne(entity, findOptions)).resolves.toBe(inserted);
		expect(insert).toHaveBeenCalledExactlyOnceWith(entity);
		expect(createQueryRunner).toHaveBeenCalledExactlyOnceWith('master');
		expect(createQueryRunner).toHaveBeenCalledAfter(insert);
		expect(getRepository).toHaveBeenCalledExactlyOnceWith(target);
		expect(masterRead).toHaveBeenCalledExactlyOnceWith({ where: identifiers[0], ...findOptions });
		expect(defaultRead).not.toHaveBeenCalled();
		expect(release).toHaveBeenCalledTimes(1);
	});

	test('releases the master runner when the read fails', async () => {
		const { db, readRepository, release } = setup();
		const repository = db.getRepository(target).extend(miRepository as MiRepository<TestEntity>);
		const error = new EntityNotFoundError(target, identifiers[0]);
		vi.spyOn(repository, 'insert').mockResolvedValue({ identifiers, generatedMaps: [], raw: [] });
		vi.spyOn(readRepository, 'findOneOrFail').mockRejectedValue(error);

		await expect(repository.insertOne(entity)).rejects.toBe(error);
		expect(release).toHaveBeenCalledTimes(1);
	});

	test('propagates the read error when releasing the master runner also fails', async () => {
		const { db, readRepository, release } = setup();
		const repository = db.getRepository(target).extend(miRepository as MiRepository<TestEntity>);
		const error = new EntityNotFoundError(target, identifiers[0]);
		vi.spyOn(repository, 'insert').mockResolvedValue({ identifiers, generatedMaps: [], raw: [] });
		vi.spyOn(readRepository, 'findOneOrFail').mockRejectedValue(error);
		release.mockRejectedValue(new Error('release failed'));

		await expect(repository.insertOne(entity)).rejects.toBe(error);
		expect(release).toHaveBeenCalledTimes(1);
	});

	test('reuses the existing runner without releasing it', async () => {
		const { runner, readRepository, createQueryRunner, getRepository, release } = setup();
		const repository = readRepository.extend(miRepository as MiRepository<TestEntity>);
		const insert = vi.spyOn(repository, 'insert').mockResolvedValue({ identifiers, generatedMaps: [], raw: [] });
		const transactionRead = vi.spyOn(repository, 'findOneOrFail').mockResolvedValue(inserted);

		expect(repository.queryRunner).toBe(runner);
		await expect(repository.insertOne(entity, findOptions)).resolves.toBe(inserted);
		expect(insert).toHaveBeenCalledExactlyOnceWith(entity);
		expect(transactionRead).toHaveBeenCalledExactlyOnceWith({ where: identifiers[0], ...findOptions });
		expect(createQueryRunner).not.toHaveBeenCalled();
		expect(getRepository).not.toHaveBeenCalled();
		expect(release).not.toHaveBeenCalled();
	});

	test('reuses the manager runner from withRepository without releasing it', async () => {
		const { db, runner, createQueryRunner, getRepository, release } = setup();
		const repository = runner.manager.withRepository(db.getRepository(target).extend(miRepository as MiRepository<TestEntity>));
		const insert = vi.spyOn(repository, 'insert').mockResolvedValue({ identifiers, generatedMaps: [], raw: [] });
		const transactionRead = vi.spyOn(repository, 'findOneOrFail').mockResolvedValue(inserted);

		expect(repository.queryRunner).toBeUndefined();
		expect(repository.manager.queryRunner).toBe(runner);
		await expect(repository.insertOne(entity, findOptions)).resolves.toBe(inserted);
		expect(insert).toHaveBeenCalledExactlyOnceWith(entity);
		expect(transactionRead).toHaveBeenCalledExactlyOnceWith({ where: identifiers[0], ...findOptions });
		expect(createQueryRunner).not.toHaveBeenCalled();
		expect(getRepository).not.toHaveBeenCalled();
		expect(release).not.toHaveBeenCalled();
	});

	test('does not acquire a read runner if the insert fails', async () => {
		const { db, createQueryRunner } = setup();
		const repository = db.getRepository(target).extend(miRepository as MiRepository<TestEntity>);
		const error = new Error('insert failed');
		vi.spyOn(repository, 'insert').mockRejectedValue(error);

		await expect(repository.insertOne(entity)).rejects.toBe(error);
		expect(createQueryRunner).not.toHaveBeenCalled();
	});
});
