/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import { describe, expect, test, vi } from 'vitest';
import { mock } from 'vitest-mock-extended';
import * as Bull from 'bullmq';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { ActivityPubServerService } from '../../backend/http/ActivityPubServerService.js';
import { QueueService } from '@features/runtime/backend/services/QueueService.js';
import { parseRequestSignature, signAsDraftToRequest, verifyDraftSignature } from '@misskey-dev/node-http-message-signatures';
import { ApDbResolverService } from '../../backend/services/ApDbResolverService.js';
import { ApPersonService } from '../../backend/services/ApPersonService.js';
import { JsonLd, JsonLdService } from '../../backend/services/JsonLdService.js';
import type { HttpRequestService } from '@features/runtime/backend/services/HttpRequestService.js';
import { InboxProcessorService } from '../../backend/jobs/InboxProcessorService.js';
import { InboxKeyDiscoveryDeferredError, InboxKeyDiscoveryRefreshError, inboxKeyDiscoveryBackoff } from '../../backend/utility/inbox-key-discovery.js';
import type { MiUserPublickey } from '../../backend/models/UserPublickey.js';
import type { MiRemoteUser } from '@features/users/backend/models/User.js';

const uri = 'https://sender.example/users/alice';
const logger = { isLevelEnabled: vi.fn(() => false), debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };

function resolverFixture(age: number, keyPresentAfterFetch = true, discoveredKeyPem = 'ed') {
	const user = mock<MiRemoteUser>({ id: 'alice', uri, host: 'sender.example', isDeleted: false, lastFetchedAt: new Date(Date.now() - age) });
	const keys = [{ keyId: `${uri}#main-key`, keyPem: 'rsa' }];
	const renew = vi.fn(async () => {
		if (keyPresentAfterFetch) keys.push({ keyId: `${uri}#ed25519-key`, keyPem: discoveredKeyPem });
		return user;
	});
	const resolve = vi.fn(async () => user);
	const service = Object.assign(Object.create(ApDbResolverService.prototype), {
		logger,
		utilityService: { punyHost: (value: string) => new URL(value).hostname },
		apPersonService: { resolvePerson: resolve, fetchPersonWithRenewal: renew },
		userPublickeysRepository: { find: async () => keys },
		publicKeyByUserIdCache: { fetchMaybe: async () => keys, getRaw: () => ({ date: Date.now() }), delete: vi.fn() },
	}) as ApDbResolverService;
	return { service, renew, resolve, user };
}

function processorFixture(auth: Awaited<ReturnType<ApDbResolverService['getAuthUserFromApId']>>) {
	const resolver = { getAuthUserFromApId: vi.fn(async () => auth) };
	const perform = vi.fn(async () => 'ok');
	const jsonLd = { compact: vi.fn(async (value: unknown) => value), checkForForbiddenDirectives: vi.fn(), freeze: vi.fn(), verifyRsaSignature2017: vi.fn(async () => true) };
	const processor = Object.assign(Object.create(InboxProcessorService.prototype), {
		logger, apDbResolverService: resolver,
		utilityService: { toPuny: (value: string) => value, isFederationAllowedHost: () => true, extractDbHost: (value: string) => new URL(value).hostname },
		apRequestChart: { inbox: vi.fn() }, federationChart: { inbox: vi.fn() },
		meta: {}, federatedInstanceService: { fetch: async () => null },
		apInboxService: { performActivity: perform }, jsonLdService: { use: () => jsonLd },
	}) as InboxProcessorService;
	return { processor, resolver, perform, jsonLd };
}

function job(): Bull.Job<Parameters<InboxProcessorService['process']>[0]['data']> {
	return mock<Bull.Job<Parameters<InboxProcessorService['process']>[0]['data']>>({
		data: { activity: { id: 'https://sender.example/activity/1', type: 'Create', actor: uri,
		}, signature: { scheme: 'Signature', params: { signature: 'AAAA', keyId: `${uri}#ed25519-key`, algorithm: 'ed25519', headers: ['(request-target)'] }, keyId: `${uri}#ed25519-key`, algorithm: 'ed25519', signingString: 'invalid' } },
	});
}

describe('inbox Actor key discovery', () => {
	test.each(['rsa', 'ed25519'] as const)('processes a retained wrapped %s job through real verification and rejects tampering', async algorithm => {
		const { user } = resolverFixture(1000);
		const keys = algorithm === 'rsa' ? generateKeyPairSync('rsa', { modulusLength: 2048 }) : generateKeyPairSync('ed25519');
		const keyId = `${uri}#main-key`;
		const signingString = '(request-target): post /inbox\nhost: receiver.example';
		const signature = sign(algorithm === 'rsa' ? 'sha256' : null, Buffer.from(signingString), keys.privateKey).toString('base64');
		const fixture = processorFixture({ user, key: mock<MiUserPublickey>({ keyId, keyPem: keys.publicKey.export({ type: 'spki', format: 'pem' }).toString() }) });
		const retained = job();
		retained.data.signature = JSON.parse(JSON.stringify({ version: 'draft', value: { scheme: 'Signature', keyId, signingString, params: { keyId, signature, headers: ['(request-target)', 'host'], algorithm: algorithm === 'rsa' ? 'rsa-sha256' : 'hs2019' } } }));
		await expect(fixture.processor.process(retained)).resolves.toBe('ok');
		expect(fixture.resolver.getAuthUserFromApId).toHaveBeenCalledWith(uri, keyId);
		expect(fixture.perform).toHaveBeenCalledTimes(1);
		retained.data.signature = JSON.parse(JSON.stringify({ ...retained.data.signature, value: { scheme: 'Signature', keyId, signingString: signingString + 'tampered', params: { keyId, signature, headers: ['(request-target)', 'host'], algorithm: algorithm === 'rsa' ? 'rsa-sha256' : 'hs2019' } } }));
		await expect(fixture.processor.process(retained)).rejects.toBeInstanceOf(Bull.UnrecoverableError);
		expect(fixture.perform).toHaveBeenCalledTimes(1);
	});

	test.each(['missing HTTP signature', 'malformed HTTP signature', 'RFC9421 HTTP signature', 'invalid date', 'tampered LD body', 'unsupported LD type', 'mismatched actor', 'empty LD signature', 'missing LD signature'] as const)('HTTP ingress → queue JSON → processor LD fallback: %s', async scenario => {
		const { user } = resolverFixture(1000);
		const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 });
		const keyId = `${uri}#main-key`;
		const http = mock<HttpRequestService>();
		http.send.mockRejectedValue(new Error('Unexpected context fetch: fixture must stay offline'));
		const signed = await new JsonLd(http).signRsaSignature2017({
			'@context': 'https://www.w3.org/ns/activitystreams',
			id: 'https://sender.example/activity/1', type: 'Create', actor: uri,
			object: { id: 'https://sender.example/notes/1', type: 'Note', attributedTo: uri, content: 'signed content' },
		}, rsa.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(), keyId);
		const body = JSON.parse(JSON.stringify(signed));
		if (scenario === 'tampered LD body') body.object.content = 'unsigned replacement';
		if (scenario === 'unsupported LD type') body.signature.type = 'Ed25519Signature2020';
		if (scenario === 'mismatched actor') body.actor = 'https://sender.example/users/mallory';
		if (scenario === 'empty LD signature') body.signature = null;
		if (scenario === 'missing LD signature') delete body.signature;
		const headers: Record<string, string> = { host: 'recipient.example', date: new Date().toUTCString() };
		if (scenario === 'malformed HTTP signature') headers.signature = 'malformed';
		if (scenario === 'RFC9421 HTTP signature') {
			headers['signature-input'] = 'sig1=("@method");keyid="https://sender.example/users/alice#main-key"';
			headers.signature = 'sig1=:AAAA:';
		}
		if (scenario === 'invalid date') headers.date = 'invalid-date';
		const request = mock<FastifyRequest>();
		Object.defineProperty(request, 'raw', { value: { method: 'POST', url: '/inbox', headers, rawHeaders: Object.entries(headers).flat() } });
		request.headers = headers;
		request.body = body;
		request.getDecorator = (() => Buffer.from(JSON.stringify(body))) as typeof request.getDecorator;
		const queuedAdd = vi.fn();
		const queue: QueueService = Object.assign(Object.create(QueueService.prototype), { config: {}, inboxQueue: { add: queuedAdd } });
		const ingress: ActivityPubServerService = Object.assign(Object.create(ActivityPubServerService.prototype), { meta: { federation: 'all' }, config: { host: headers.host }, queueService: queue });
		const reply = mock<FastifyReply>();
		ingress['inbox'](request, reply);
		if (scenario === 'missing LD signature') {
			expect(reply.code).toHaveBeenCalledWith(401);
			expect(queuedAdd).not.toHaveBeenCalled();
			return;
		}
		expect(reply.code).toHaveBeenCalledWith(202);
		expect(queuedAdd).toHaveBeenCalledOnce();
		const data = JSON.parse(JSON.stringify(queuedAdd.mock.calls[0][1]));
		expect(data.signature).toBeNull();
		expect(data.activity).toEqual(body);
		const fixture = processorFixture({ user, key: mock<MiUserPublickey>({ keyId, keyPem: rsa.publicKey.export({ type: 'spki', format: 'pem' }).toString() }) });
		Object.defineProperty(fixture.processor, 'jsonLdService', { value: new JsonLdService(http) });
		const queued = job();
		Object.defineProperty(queued, 'data', { value: data });
		if (['tampered LD body', 'unsupported LD type', 'mismatched actor', 'empty LD signature'].includes(scenario)) {
			await expect(fixture.processor.process(queued)).rejects.toBeInstanceOf(Bull.UnrecoverableError);
			expect(fixture.perform).not.toHaveBeenCalled();
		} else {
			await expect(fixture.processor.process(queued)).resolves.toBe('ok');
			expect(fixture.perform).toHaveBeenCalledOnce();
			expect(fixture.resolver.getAuthUserFromApId).toHaveBeenNthCalledWith(2, uri, keyId);
		}
		expect(http.send).not.toHaveBeenCalled();
	});

	test('unsigned job without an LD signature cannot perform an activity', async () => {
		const fixture = processorFixture({ user: resolverFixture(1000).user, key: null });
		const unsigned = job();
		unsigned.data.signature = null;
		await expect(fixture.processor.process(unsigned)).rejects.toBeInstanceOf(Bull.UnrecoverableError);
		expect(fixture.perform).not.toHaveBeenCalled();
	});
	test('only a recent Actor suppressing discovery carries cooldown metadata', async () => {
		const recent = resolverFixture(1000);
		const auth = await recent.service.getAuthUserFromApId(uri, `${uri}#ed25519-key`);
		expect(auth?.key).toBeNull();
		expect(auth?.user && 'keyDiscoveryDeferredUntil' in auth ? auth.keyDiscoveryDeferredUntil : undefined).toBe(recent.user.lastFetchedAt!.getTime() + 300001);
		expect(recent.renew).not.toHaveBeenCalled();
		const old = resolverFixture(300001);
		expect((await old.service.getAuthUserFromApId(uri, `${uri}#ed25519-key`))?.key?.keyId).toBe(`${uri}#ed25519-key`);
		expect(old.renew).toHaveBeenCalledWith(uri, 0, true);
		const absent = await resolverFixture(300001, false).service.getAuthUserFromApId(uri, `${uri}#ed25519-key`);
		expect(absent?.key).toBeNull();
		expect(absent).not.toHaveProperty('keyDiscoveryDeferredUntil');
		const fresh = resolverFixture(1000, false);
		fresh.resolve.mockImplementationOnce(async () => { fresh.user.lastFetchedAt = new Date(); return fresh.user; });
		expect(await fresh.service.getAuthUserFromApId(uri, `${uri}#ed25519-key`)).not.toHaveProperty('keyDiscoveryDeferredUntil');
	});

	test('cooldown without LD fallback waits, freshly absent or mismatched actors do not', async () => {
		const { user } = resolverFixture(1000);
		const pending = processorFixture({ user, key: null, keyDiscoveryDeferredUntil: Date.now() + 300000 });
		await expect(pending.processor.process(job())).rejects.toBeInstanceOf(InboxKeyDiscoveryDeferredError);
		expect(pending.perform).not.toHaveBeenCalled();
		await expect(processorFixture({ user, key: null }).processor.process(job())).rejects.toBeInstanceOf(Bull.UnrecoverableError);
		await expect(processorFixture(null).processor.process(job())).rejects.toBeInstanceOf(Bull.UnrecoverableError);
	});

	test('known-key bad signature is terminal and never triggers discovery', async () => {
		const { user } = resolverFixture(1000);
		const keypair = generateKeyPairSync('ed25519');
		const fixture = processorFixture({ user, key: mock<MiUserPublickey>({ keyId: `${uri}#ed25519-key`, keyPem: keypair.publicKey.export({ type: 'spki', format: 'pem' }).toString() }) });
		await expect(fixture.processor.process(job())).rejects.toBeInstanceOf(Bull.UnrecoverableError);
		expect(fixture.resolver.getAuthUserFromApId).toHaveBeenCalledTimes(1);
	});

	test.each(['cooldown', 'refresh failure', 'invalid Ed signature'] as const)('real RSA LD fallback verifies after %s and rejects tampering', async (failure) => {
		const { user } = resolverFixture(1000);
		const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 });
		const rsaPublicKey = rsa.publicKey.export({ type: 'spki', format: 'pem' }).toString();
		const http = mock<HttpRequestService>();
		http.send.mockRejectedValue(new Error('Unexpected context fetch: fixture must stay offline'));
		const jsonLdService = new JsonLdService(http);
		const signedActivity = await new JsonLd(http).signRsaSignature2017({
			'@context': 'https://www.w3.org/ns/activitystreams',
			id: 'https://sender.example/activity/1', type: 'Create', actor: uri,
			object: { id: 'https://sender.example/notes/1', type: 'Note', attributedTo: uri, content: 'signed content' },
		}, rsa.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(), `${uri}#main-key`);
		const ed = generateKeyPairSync('ed25519');
		const request = { method: 'POST', url: '/inbox', headers: { host: 'recipient.example', date: new Date().toUTCString() } };
		await signAsDraftToRequest(request, { keyId: `${uri}#ed25519-key`, privateKeyPem: ed.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString() }, ['(request-target)', 'host', 'date']);
		const parsed = parseRequestSignature(request);
		if (parsed.version !== 'draft') throw new Error('Expected Draft');
		parsed.value.signingString += 'tampered';
		expect(await verifyDraftSignature(parsed.value, ed.publicKey.export({ type: 'spki', format: 'pem' }).toString())).toBe(false);
		for (const tampered of [false, true]) {
			const fixture = processorFixture({ user, key: mock<MiUserPublickey>({ keyId: `${uri}#main-key`, keyPem: rsaPublicKey }) });
			Object.defineProperty(fixture.processor, 'jsonLdService', { value: jsonLdService });
			if (failure === 'refresh failure') {
				fixture.resolver.getAuthUserFromApId.mockRejectedValueOnce(new InboxKeyDiscoveryRefreshError(new Error('temporary refresh')));
			} else {
				fixture.resolver.getAuthUserFromApId.mockResolvedValueOnce(failure === 'cooldown'
					? { user, key: null, keyDiscoveryDeferredUntil: Date.now() + 300000 }
					: { user, key: mock<MiUserPublickey>({ keyId: `${uri}#ed25519-key`, keyPem: ed.publicKey.export({ type: 'spki', format: 'pem' }).toString() }) });
			}
			const activity = JSON.parse(JSON.stringify(signedActivity));
			if (tampered) activity.object.content = 'unsigned replacement';
			const queued = job();
			// Keep the signed JSON plain: deep mocks add a synthetic toJSON property.
			Object.defineProperty(queued, 'data', { value: { activity, signature: parsed.value } });
			if (tampered) {
				await expect(fixture.processor.process(queued)).rejects.toBeInstanceOf(Bull.UnrecoverableError);
				expect(fixture.perform).not.toHaveBeenCalled();
			} else {
				await expect(fixture.processor.process(queued)).resolves.toBe('ok');
				expect(fixture.perform).toHaveBeenCalledOnce();
			}
			expect(fixture.resolver.getAuthUserFromApId).toHaveBeenNthCalledWith(2, uri, `${uri}#main-key`);
			expect(fixture.jsonLd.verifyRsaSignature2017).not.toHaveBeenCalled();
		}
		expect(http.send).not.toHaveBeenCalled();
	});

	test('temporary strict key refresh failure without LD retains ordinary retry failure', async () => {
		const noLd = processorFixture(null);
		noLd.resolver.getAuthUserFromApId.mockRejectedValueOnce(new InboxKeyDiscoveryRefreshError(new Error('temporary refresh')));
		await expect(noLd.processor.process(job())).rejects.toThrow('temporary refresh');
	});

	test('temporary resolver errors propagate for ordinary attempts/backoff', async () => {
		const fixture = processorFixture(null);
		fixture.resolver.getAuthUserFromApId.mockRejectedValueOnce(new Error('temporary network error'));
		await expect(fixture.processor.process(job())).rejects.toThrow('temporary network error');
		const user = resolverFixture(300001).user;
		const person = Object.assign(Object.create(ApPersonService.prototype), { logger, userEntityService: { isRemoteUser: () => true } }) as ApPersonService;
		Object.defineProperty(person, 'fetchPerson', { value: async () => user });
		Object.defineProperty(person, 'updatePerson', { value: async () => { throw new Error('temporary refresh error'); } });
		await expect(person.fetchPersonWithRenewal(uri, 0, true)).rejects.toThrow('temporary refresh error');
		await expect(person.fetchPersonWithRenewal(uri, 0)).resolves.toBe(user);
	});

	test('discovery backoff uses the original fixed deadline and refuses an exhausted window', () => {
		vi.spyOn(Date, 'now').mockReturnValue(1000000);
		expect(inboxKeyDiscoveryBackoff(new InboxKeyDiscoveryDeferredError(1300001), { timestamp: 1000000 })).toBe(300001);
		expect(inboxKeyDiscoveryBackoff(new InboxKeyDiscoveryDeferredError(1900000), { timestamp: 1000000 })).toBe(-1);
		expect(inboxKeyDiscoveryBackoff(new InboxKeyDiscoveryDeferredError(1000001), { timestamp: 100000 })).toBe(-1);
		expect(inboxKeyDiscoveryBackoff(new InboxKeyDiscoveryDeferredError(NaN), { timestamp: 1000000 })).toBe(-1);
		expect(inboxKeyDiscoveryBackoff(new InboxKeyDiscoveryDeferredError(1300000))).toBe(-1);
		expect(inboxKeyDiscoveryBackoff(new InboxKeyDiscoveryDeferredError(1300000), { timestamp: 1000001 })).toBe(-1);
	});

	test('ingress freshness remains separate from queued Draft cryptographic verification', async () => {
		const keypair = generateKeyPairSync('ed25519');
		const key = { keyId: `${uri}#ed25519-key`, privateKeyPem: keypair.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString() };
		const now = new Date();
		const request = { method: 'POST', url: '/inbox', headers: { host: 'recipient.example', date: now.toUTCString() } };
		await signAsDraftToRequest(request, key, ['(request-target)', 'host', 'date']);
		const parsed = parseRequestSignature(request, { clockSkew: { now, forward: 300000, delay: 300000 } });
		if (parsed.version !== 'draft') throw new Error('Expected Draft');
		const persisted = JSON.parse(JSON.stringify(parsed.value));
		for (const delay of [301000, 901000]) {
			const later = new Date(now.getTime() + delay);
			expect(() => parseRequestSignature(request, { clockSkew: { now: later, forward: 300000, delay: 300000 } })).toThrow();
			vi.spyOn(Date, 'now').mockReturnValue(later.getTime());
			expect(await verifyDraftSignature(persisted, keypair.publicKey.export({ type: 'spki', format: 'pem' }).toString())).toBe(true);
		}
		persisted.signingString += 'tampered';
		expect(await verifyDraftSignature(persisted, keypair.publicKey.export({ type: 'spki', format: 'pem' }).toString())).toBe(false);
	});
});

// CI has its own Redis service. Local runs override the port with a task-owned Redis.
describe('actual BullMQ inbox discovery retries', () => {
	test.each([{ attempts: 1, expired: false }, { attempts: 2, expired: false }, { attempts: 8, expired: false }, { attempts: 8, expired: true }])('uses attempts=$attempts with expired=$expired and survives Worker restart', async ({ attempts, expired }) => {
		const keypair = generateKeyPairSync('ed25519');
		const publicKey = keypair.publicKey.export({ type: 'spki', format: 'pem' }).toString();
		const privateKey = keypair.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
		const request = { method: 'POST', url: '/inbox', headers: { host: 'recipient.example', date: new Date().toUTCString() } };
		await signAsDraftToRequest(request, { keyId: `${uri}#ed25519-key`, privateKeyPem: privateKey }, ['(request-target)', 'date', 'host']);
		const signature = parseRequestSignature(request);
		if (signature.version !== 'draft') throw new Error('Expected Draft');
		const resolved = resolverFixture(299000, true, publicKey);
		const fixture = processorFixture(null);
		Object.defineProperty(fixture.processor, 'apDbResolverService', { value: resolved.service });
		const data = { activity: { id: 'https://sender.example/activity/1', type: 'Create', actor: uri, object: { id: 'https://sender.example/notes/1', type: 'Note', attributedTo: uri } }, signature: signature.value };
		const connection = { host: '127.0.0.1', port: Number(process.env.INBOX_KEY_DISCOVERY_TEST_REDIS_PORT ?? 56312), maxRetriesPerRequest: null };
		const name = `inbox-key-discovery-${randomUUID()}`;
		const queue = new Bull.Queue<Parameters<InboxProcessorService['process']>[0]['data']>(name, { connection });
		const workers: Bull.Worker[] = [];
		const errors: Error[] = [];
		const createWorker = () => {
			const worker = new Bull.Worker(name, async queued => fixture.processor.process(queued), {
				connection, settings: { backoffStrategy: (_attempt, _type, error, queued) => error instanceof InboxKeyDiscoveryDeferredError ? inboxKeyDiscoveryBackoff(error, queued) : -1 },
			});
			worker.on('error', error => errors.push(error));
			workers.push(worker);
			return worker;
		};
		const waitFor = async (condition: () => Promise<boolean>) => {
			const deadline = Date.now() + 10000;
			while (!await condition()) {
				if (Date.now() >= deadline) throw new Error('Timed out waiting for isolated inbox queue');
				await new Promise(resolve => setTimeout(resolve, 20));
			}
		};
		try {
			await queue.waitUntilReady();
			const queued = await queue.add('activity', data, { attempts, backoff: { type: 'custom' }, ...(expired ? { timestamp: Date.now() - 15 * 60 * 1000 } : {}) });
			const worker = createWorker();
			await waitFor(async () => (await queued.getState()) === (attempts === 1 || expired ? 'failed' : 'delayed'));
			await worker.close();
			const afterFirst = await queue.getJob(queued.id!);
			expect(afterFirst?.attemptsMade).toBe(1);
			expect(afterFirst?.attemptsStarted).toBe(1);
			expect(afterFirst?.data).toEqual(JSON.parse(JSON.stringify(data)));
			expect(fixture.perform).not.toHaveBeenCalled();
			if (attempts === 1 || expired) {
				expect(afterFirst?.failedReason).toContain('discovery deferred');
				expect(resolved.renew).not.toHaveBeenCalled();
			} else {
				createWorker();
				await waitFor(async () => (await queued.getState()) === 'completed');
				const completed = await queue.getJob(queued.id!);
				expect(completed?.attemptsMade).toBe(2);
				expect(completed?.attemptsStarted).toBe(2);
				expect(completed?.timestamp).toBe(queued.timestamp);
				expect(resolved.renew).toHaveBeenCalledOnce();
				expect(fixture.perform).toHaveBeenCalledOnce();
			}
			expect(errors).toEqual([]);
		} finally {
			await Promise.all(workers.map(worker => worker.close()));
			await queue.obliterate({ force: true });
			await queue.close();
		}
	});
});
