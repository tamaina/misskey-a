/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { readFile } from 'node:fs/promises';
import Fastify from 'fastify';
import multipart from '@fastify/multipart';
import { OpenAPIHandler } from '@orpc/openapi/fastify';
import { expect, test, vi } from 'vitest';
import { driveCreateContract } from '@features/drive/backend/endpoints/drive/files/create.contract.js';
import { createApiProcedure } from '../../backend/transport/api-procedure.js';
import { bodyCredential, registerPilotHttp } from '../../backend/transport/pilot-http.js';
import { misskeyErrorBody } from '../../backend/transport/orpc-error.js';
import type { ApiActor, ApiServices } from '../../backend/transport/context.js';

test.each(['bearer', 'field'] as const)('Drive multipart authorizes and charges once using %s credentials', async method => {
	const identity: ApiActor = { id: 'alice', isSuspended: false, isDeleted: false, movedToUri: null };
	const authenticate = vi.fn<ApiServices<ApiActor>['authenticate']>().mockResolvedValue([identity, null]);
	const limit = vi.fn<ApiServices<ApiActor>['limit']>().mockResolvedValue(null);
	const handler = new OpenAPIHandler({ drive: { files: {
		create: createApiProcedure<ApiActor>()(driveCreateContract).handler(async ({ context, input }) => {
			expect(context.principal).toEqual(identity);
			expect(context.upload?.file).toBe(input.file);
			expect(await readFile(context.upload!.path, 'utf8')).toBe('contents');
			return {
				id: 'file1', createdAt: '2026-12-21T00:00:00Z', name: 'file.txt', type: 'text/plain',
				md5: 'hash', size: 8, isSensitive: false, blurhash: null, properties: {},
				url: 'https://example.test/file', thumbnailUrl: null, comment: null, userId: null, user: null,
				folderId: null, folder: null,
			};
		}),
	} } }, { customErrorResponseBodyEncoder: misskeyErrorBody });
	const app = Fastify();
	await app.register(multipart);
	await app.register(async scoped => {
		registerPilotHttp(scoped, handler, {
			maxFileSize: 1024,
			context: request => ({
				credential: bodyCredential(request), ip: request.ip, headers: request.headers,
				services: { authenticate, limitActor: actor => actor?.id ?? null, rateLimitFactor: async () => 1, limit },
			}),
			runSpan: (_name, run) => run(),
		});
	}, { prefix: '/api' });
	try {
		const form = new FormData();
		if (method === 'field') form.append('i', 'local-token');
		form.append('file', new Blob(['contents'], { type: 'text/plain' }), 'file.txt');
		const request = new Request('http://localhost/api/drive/files/create', { method: 'POST', body: form });
		const headers = Object.fromEntries(request.headers);
		if (method === 'bearer') headers.authorization = 'Bearer local-token';
		const response = await app.inject({ method: 'POST', url: '/api/drive/files/create', headers, payload: Buffer.from(await request.arrayBuffer()) });
		expect(response.statusCode, response.body).toBe(200);
		expect(response.json().name).toBe('file.txt');
		expect(authenticate).toHaveBeenCalledExactlyOnceWith('local-token');
		expect(limit).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ key: 'drive/files/create' }), 'alice', 1);
	} finally {
		await app.close();
	}
});
