/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { expect, test, vi } from 'vitest';
import { DriveService } from '@features/drive/backend/services/DriveService.js';
import type { MiDriveFile } from '@features/persistence/backend/repositories/models.js';

test('partial upload cleans all attempted keys at the original storage destination', async () => {
	const meta = {
		useObjectStorage: true,
		objectStorageBucket: 'original',
		objectStorageEndpoint: 'original.invalid',
	};
	const upload = vi.fn(async (destination: { objectStorageEndpoint: string }, input: { Bucket: string; Key: string }) => {
		expect(destination.objectStorageEndpoint).toBe('original.invalid');
		expect(input.Bucket).toBe('original');
		if (input.Key.includes('thumbnail-')) {
			meta.objectStorageBucket = 'replacement';
			meta.objectStorageEndpoint = 'replacement.invalid';
			throw new Error('upload response lost');
		}
	});
	const remove = vi.fn(async (_destination: { objectStorageEndpoint: string }, _input: { Bucket: string; Key: string }) => {});
	const insertOne = vi.fn();
	const drive = Object.assign(Object.create(DriveService.prototype) as DriveService, {
		meta,
		s3Service: { upload, delete: remove },
		registerLogger: { info() {}, debug() {} },
		deleteLogger: { warn() {} },
		driveFilesRepository: { insertOne },
	});
	Object.defineProperty(drive, 'generateAlts', {
		value: async () => ({
			thumbnail: { data: Buffer.from('thumbnail'), type: 'image/png', ext: 'png' },
		}),
	});

	const driveService = drive as unknown as { save(file: MiDriveFile, path: string, name: string, type: string, hash: string, size: number): Promise<MiDriveFile> };
	const save = driveService.save.bind(driveService);
	await expect(save({} as MiDriveFile, '/unused', 'example.png', 'image/png', 'hash', 1))
		.rejects.toThrow('upload response lost');
	expect(upload).toHaveBeenCalledTimes(2);
	expect(remove.mock.calls).toEqual(upload.mock.calls.map(([, input]) => [
		expect.objectContaining({ objectStorageEndpoint: 'original.invalid' }),
		{ Bucket: 'original', Key: input.Key },
	]));
	expect(insertOne).not.toHaveBeenCalled();
});
