/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { createHash } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { mockDeep } from 'vitest-mock-extended';
import { S3Service } from '@features/runtime/backend/services/S3Service.js';
import type { MiMeta } from '@features/instance/backend/models/Meta.js';
import type { HttpRequestService } from '@features/runtime/backend/services/HttpRequestService.js';
import type { AddressInfo } from 'node:net';

const xml = (body: string) => `<?xml version="1.0" encoding="UTF-8"?>${body}`;
const hash = (body: Buffer) => createHash('sha256').update(body).digest('hex');
const partSize = 8 * 1024 * 1024;

describe('S3 file range upload over HTTP', () => {
	let dir: string;
	let meta: MiMeta;
	const s3 = new S3Service(mockDeep<HttpRequestService>());
	const requests: Array<{
		method: string;
		key: string;
		query: URLSearchParams;
		size: number;
		digest: string;
		sentDigest: string | undefined;
		completion?: string;
	}> = [];

	const server = createServer(async (req, res) => {
		const url = new URL(req.url!, 'http://localhost');
		const record = {
			method: req.method!,
			key: url.pathname,
			query: url.searchParams,
			size: 0,
			digest: '',
			sentDigest: req.headers['x-amz-content-sha256'] as string | undefined,
			completion: undefined as string | undefined,
		};
		const digest = createHash('sha256');
		const completionChunks: Buffer[] = [];
		for await (const chunk of req) {
			record.size += chunk.length;
			digest.update(chunk);
			if (req.method === 'POST' && url.searchParams.has('uploadId')) completionChunks.push(chunk);
		}
		record.digest = digest.digest('hex');
		if (completionChunks.length) record.completion = Buffer.concat(completionChunks).toString();
		requests.push(record);
		if (req.method === 'POST' && url.searchParams.has('uploads')) {
			res.end(xml('<InitiateMultipartUploadResult><UploadId>fixture</UploadId></InitiateMultipartUploadResult>'));
		} else if (req.method === 'PUT' && (url.pathname.endsWith('/retry') && requests.filter(r => r.key === record.key).length === 1)) {
			res.statusCode = 503;
			res.end(xml('<Error><Code>SlowDown</Code><Message>Retry this range</Message></Error>'));
		} else if (req.method === 'PUT' && url.searchParams.has('partNumber') && url.pathname.endsWith('/reject')) {
			res.statusCode = 403;
			res.end(xml('<Error><Code>AccessDenied</Code><Message>Fixture rejected this part</Message></Error>'));
		} else if (req.method === 'PUT') {
			res.setHeader('ETag', `"${url.searchParams.get('partNumber') ?? 'single'}"`);
			res.end();
		} else if (req.method === 'POST' && url.searchParams.has('uploadId')) {
			res.end(xml('<CompleteMultipartUploadResult><Bucket>fixture</Bucket><Key>multipart</Key></CompleteMultipartUploadResult>'));
		} else {
			res.statusCode = 204;
			res.end();
		}
	});

	beforeAll(async () => {
		dir = await mkdtemp(join(tmpdir(), '9k-s3-unit-'));
		await new Promise<void>((resolve, reject) => {
			server.once('error', reject);
			server.listen(0, '127.0.0.1', resolve);
		});
		meta = {
			objectStorageEndpoint: `127.0.0.1:${(server.address() as AddressInfo).port}`,
			objectStorageRegion: 'us-east-1',
			objectStorageAccessKey: 'fixture',
			objectStorageSecretKey: 'fixture-secret',
			objectStorageUseSSL: false,
			objectStorageUseProxy: false,
			objectStorageS3ForcePathStyle: true,
		} as MiMeta;
	});

	afterAll(async () => {
		await new Promise<void>((resolve) => {
			server.close(() => resolve());
			server.closeAllConnections();
		});
		await rm(dir, { recursive: true, force: true });
	});

	async function put(key: string, data: Buffer, declaredSize = data.length) {
		const path = join(dir, key);
		await writeFile(path, data);
		await s3.upload(meta, { Bucket: 'fixture', Key: key }, { path, size: declaredSize });
		return requests.filter(r => r.key === `/fixture/${key}`);
	}

	test('hashes and retries the exact file contents after a transient response', async () => {
		const data = Buffer.from('line one\nline two\n');
		const seen = await put('retry', data);
		expect(seen).toHaveLength(2);
		for (const r of seen) {
			expect(r).toMatchObject({ size: data.length, digest: hash(data), sentDigest: hash(data) });
		}
	});

	test('uses bounded multipart ranges and completes in numbered order', async () => {
		const data = Buffer.alloc(partSize + 7, 0x61);
		data.fill(0x62, partSize);
		const seen = await put('multipart', data);
		expect(seen).toHaveLength(4);
		const first = seen.find(r => r.query.get('partNumber') === '1')!;
		const last = seen.find(r => r.query.get('partNumber') === '2')!;
		expect(first).toMatchObject({ size: partSize, digest: hash(data.subarray(0, partSize)), sentDigest: hash(data.subarray(0, partSize)) });
		expect(last).toMatchObject({ size: 7, digest: hash(data.subarray(partSize)), sentDigest: hash(data.subarray(partSize)) });
		expect(seen.at(-1)?.completion).toMatch(/<PartNumber>1<\/PartNumber>.*<PartNumber>2<\/PartNumber>/);
	});

	test('aborts a failed multipart upload and does not try to complete it', async () => {
		await expect(put('reject', Buffer.alloc(partSize + 1))).rejects.toMatchObject({ name: 'AccessDenied' });
		const seen = requests.filter(r => r.key.endsWith('/reject'));
		expect(seen.at(-1)?.method).toBe('DELETE');
		expect(seen.at(-1)?.query.get('uploadId')).toBe('fixture');
		expect(seen.some(r => r.completion)).toBe(false);
	});

	test('does not silently send a shorter file than the recorded size', async () => {
		await expect(put('truncated', Buffer.from('short'), 6)).rejects.toThrow('Unexpected end of file');
		expect(requests.some(r => r.key.endsWith('/truncated'))).toBe(false);
	});

	test('can upload an empty file', async () => {
		const seen = await put('empty', Buffer.alloc(0));
		expect(seen).toHaveLength(1);
		expect(seen[0]).toMatchObject({ size: 0, digest: hash(Buffer.alloc(0)) });
	});
});
