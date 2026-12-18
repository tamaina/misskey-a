/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

process.env.NODE_ENV = 'test';

import { afterAll, beforeEach, describe, test, expect } from 'vitest';
import {
	CompleteMultipartUploadCommand,
	CreateMultipartUploadCommand,
	DeleteObjectCommand,
	PutObjectCommand,
	S3Client,
	UploadPartCommand,
} from '@aws-sdk/client-s3';
import { mockClient } from 'aws-sdk-client-mock';
import { mockDeep } from 'vitest-mock-extended';
import type { HttpRequestService } from '@features/runtime/backend/services/HttpRequestService.js';
import { S3Service } from '@features/runtime/backend/services/S3Service.js';
import { MiMeta } from '@features/persistence/backend/repositories/models.js';

describe('S3Service', () => {
	const s3Service = new S3Service(mockDeep<HttpRequestService>());
	const s3Mock = mockClient(S3Client);

	beforeEach(async () => {
		s3Mock.reset();
	});

	afterAll(() => { s3Mock.restore(); });

	test('deletes using the supplied bucket and key', async () => {
		s3Mock.on(DeleteObjectCommand).resolves({});
		const input = { Bucket: 'fake', Key: 'delete-me' };
		await s3Service.delete({ objectStorageRegion: 'us-east-1' } as MiMeta, input);
		expect(s3Mock.commandCalls(DeleteObjectCommand, input)).toHaveLength(1);
	});

	describe('upload', () => {
		test('upload a file', async () => {
			s3Mock.on(PutObjectCommand).resolves({});

			await s3Service.upload({ objectStorageRegion: 'us-east-1' } as MiMeta, {
				Bucket: 'fake',
				Key: 'fake',
				Body: 'x',
			});
		});

		test('upload a large file', async () => {
			s3Mock.on(CreateMultipartUploadCommand).resolves({ UploadId: '1' });
			s3Mock.on(UploadPartCommand).resolves({ ETag: '1' });
			s3Mock.on(CompleteMultipartUploadCommand).resolves({ Bucket: 'fake', Key: 'fake' });

			await s3Service.upload({} as MiMeta, {
				Bucket: 'fake',
				Key: 'fake',
				Body: 'x'.repeat(8 * 1024 * 1024 + 1), // デフォルトpartSizeにしている 8 * 1024 * 1024 を越えるサイズ
			});
		});

		test('upload a file error', async () => {
			s3Mock.on(PutObjectCommand).rejects({ name: 'Fake Error' });

			await expect(s3Service.upload({ objectStorageRegion: 'us-east-1' } as MiMeta, {
				Bucket: 'fake',
				Key: 'fake',
				Body: 'x',
			})).rejects.toThrow(Error);
		});

		test('upload a large file error', async () => {
			s3Mock.on(UploadPartCommand).rejects();

			await expect(s3Service.upload({} as MiMeta, {
				Bucket: 'fake',
				Key: 'fake',
				Body: 'x'.repeat(8 * 1024 * 1024 + 1), // デフォルトpartSizeにしている 8 * 1024 * 1024 を越えるサイズ
			})).rejects.toThrow(Error);
		});
	});
});
