/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { call } from '@orpc/server';
import { testContext } from './native-context.js';
import { expect, test, vi } from 'vitest';
import { mockDeep } from 'vitest-mock-extended';
import { OpenAPIHandler } from '@orpc/openapi/fastify';
import Fastify from 'fastify';
import { misskeyErrorBody } from '@features/api/backend/transport/orpc-error.js';
import { registerPilotHttp } from '@features/api/backend/transport/pilot-http.js';
import * as v from 'valibot';
import bcrypt from 'bcryptjs';
import { createAuthRouter, type AuthRouterDependencies } from '../../backend/api.implementation.js';
import { toPackedSignin } from '../../backend/auth.schema.js';
import { authContract, AppShowContract, AdminCaptchaCurrentContract, I2faKeyDoneContract, IRevokeTokenContract } from '../../backend/api.definition.js';
import { createIRevokeTokenProcedure, type TokenRevocationRepository } from '../../backend/endpoints/i/revoke-token.js';
import { createI2faKeyDoneProcedure } from '../../backend/endpoints/i/2fa/key-done.js';
import { WebAuthnService } from '../../backend/services/WebAuthnService.js';
import type { ApiContext, ApiServices, ApiToken } from '../../../api/backend/transport/context.js';
import type { MiAccessToken } from '../../backend/models/AccessToken.js';
import type { MiLocalUser } from '../../../users/backend/models/User.js';
const settingsPaths = Object.keys(authContract).filter(path => path.startsWith('i/security/') || path.startsWith('i/sudo/'));
const actor = mockDeep<MiLocalUser>({ id: 'user123', isSuspended: false, isDeleted: false, movedToUri: null });

function harness() {
	const services = mockDeep<ApiServices<MiLocalUser>>();
	services.authenticate.mockResolvedValue([actor, null]);
	services.limitActor.mockReturnValue(actor.id);
	services.rateLimitFactor.mockResolvedValue(1);
	services.limit.mockResolvedValue(null);
	const operations = mockDeep<AuthRouterDependencies>();
	const context: ApiContext<MiLocalUser> = { services, credential: null, ip: '127.0.0.1', headers: {} };
	return { services, operations, context, router: createAuthRouter(operations) };
}

test('all native auth routes retain secure policy enforcement', async () => {
	expect(Object.keys(authContract)).toHaveLength(80);
	expect(settingsPaths).toHaveLength(27);
	for (const path of settingsPaths) expect(authContract[path as keyof typeof authContract]['~orpc'].meta).toMatchObject({ requestName: path, requireCredential: true, secure: true });
	for (const path of ['i/regenerate-token/passkey/start', 'i/regenerate-token/passkey/complete'] as const) {
		expect(authContract[path]['~orpc'].meta).toMatchObject({ requestName: path, requireCredential: true, secure: true, limit: { duration: 60_000, max: 10, key: 'fresh-token-regeneration' } });
	}
	for (const path of ['i/update-email/passkey/start', 'i/update-email/passkey/complete'] as const) {
		expect(authContract[path]['~orpc'].meta).toMatchObject({ requestName: path, requireCredential: true, secure: true, limit: path.endsWith('/complete') ? { duration: 3_600_000, max: 3, key: 'i/update-email' } : { duration: 60_000, max: 10, key: 'fresh-email-change' } });
	}
	const h = harness();
	h.services.authenticate.mockResolvedValue([actor, { permission: ['write:account'] }]);
	await expect(call(h.router['i/regenerate-token'], { password: 'old' }, { context: h.context })).rejects.toMatchObject({ code: 'ACCESS_DENIED', data: { id: '56f35758-7dd5-468b-8439-5d6fb8ec9b8e' } });
	expect(h.operations['i/regenerate-token'].userProfilesRepository.findOneByOrFail).not.toHaveBeenCalled();
	h.services.authenticate.mockResolvedValue([null, null]);
	await expect(call(h.router['i/2fa/key-done'], { password: 'password', name: '', credential: null }, { context: h.context })).rejects.toMatchObject({ code: 'ACCESS_DENIED' });
	for (const value of [undefined, null, 5, true, ['ignored'], { ignored: { future: true } }]) expect(v.safeParse(requiredSchema(AdminCaptchaCurrentContract['~orpc'].inputSchema), value).success).toBe(true);
});

test('deferred external-provider login has no public, settings or administrator HTTP routes', async () => {
	const h = harness();
	const handler = new OpenAPIHandler(h.router, { customErrorResponseBodyEncoder: misskeyErrorBody });
	const app = Fastify();
	await app.register(async api => registerPilotHttp(api, handler, {
		maxFileSize: 1024, context: () => h.context, runSpan: (_name, run) => run(),
	}), { prefix: '/api' });
	try {
		for (const path of ['oidc/providers', 'oidc/start', 'oidc/callback', 'oidc/status', 'oidc/cancel', 'oidc/login', 'oidc/onboarding', 'oidc/onboarding/verify', 'i/oidc/links', 'i/oidc/link/start', 'i/oidc/link/complete', 'i/oidc/unlink', 'admin/oidc/providers', 'admin/oidc/create', 'admin/oidc/update']) {
			expect(Object.hasOwn(authContract, path)).toBe(false);
			const response = await app.inject({ method: 'POST', url: `/api/${path}`, payload: {} });
			expect(response.statusCode, path).toBe(404);
		}
		expect(h.services.authenticate).not.toHaveBeenCalled();
	} finally { await app.close(); }
});

test('malformed HTTP inputs fail authentication and secure-token policy before input validation', async () => {
	const h = harness();
	const handler = new OpenAPIHandler(h.router, { customErrorResponseBodyEncoder: misskeyErrorBody });
	const app = Fastify();
	await app.register(async api => registerPilotHttp(api, handler, {
		maxFileSize: 1024, context: () => h.context, runSpan: (_name, run) => run(),
	}), { prefix: '/api' });
	try {
		h.services.authenticate.mockResolvedValue([actor, { permission: ['write:account'] }]);
		const secure = await app.inject({ method: 'POST', url: '/api/i/regenerate-token', payload: { password: 42, token: null } });
		expect(secure.statusCode).toBe(400);
		expect(secure.json()).toMatchObject({ error: { code: 'ACCESS_DENIED', id: '56f35758-7dd5-468b-8439-5d6fb8ec9b8e' } });
		for (const path of ['i/regenerate-token/passkey/start', 'i/regenerate-token/passkey/complete', 'i/update-email/passkey/start', 'i/update-email/passkey/complete', ...settingsPaths]) {
			const fresh = await app.inject({ method: 'POST', url: `/api/${path}`, payload: { currentPassword: 42, credential: null } });
			expect(fresh.statusCode).toBe(400);
			expect(fresh.json()).toMatchObject({ error: { code: 'ACCESS_DENIED', id: '56f35758-7dd5-468b-8439-5d6fb8ec9b8e' } });
		}
		h.services.authenticate.mockResolvedValue([null, null]);
		const anonymous = await app.inject({ method: 'POST', url: '/api/i/2fa/key-done', payload: { password: 42, name: false, credential: [] } });
		expect(anonymous.statusCode).toBe(400);
		expect(anonymous.json()).toMatchObject({ error: { code: 'ACCESS_DENIED' } });
		h.services.authenticate.mockResolvedValue([actor, null]);
		const authenticated = await app.inject({ method: 'POST', url: '/api/i/regenerate-token', payload: { password: 42, token: null } });
		expect(authenticated.statusCode).toBe(400);
		expect(authenticated.json()).toMatchObject({ error: { code: 'INVALID_PARAM' } });
		expect(h.services.authenticate).toHaveBeenCalledTimes(34);
		expect(h.operations['i/regenerate-token'].userProfilesRepository.findOneByOrFail).not.toHaveBeenCalled();
		expect(h.operations['i/2fa/key-done'].userProfilesRepository.findOneByOrFail).not.toHaveBeenCalled();
	} finally { await app.close(); }
});

test('token revocation preserves manual credentials, own-token restriction and competing selector precedence', async () => {
	const repository = mockDeep<TokenRevocationRepository>();
	const operation = createIRevokeTokenProcedure({ accessTokensRepository: repository, globalEventService: { publishInternalEvent: () => {} } });
	const me = mockDeep<MiLocalUser>({ id: actor.id, isSuspended: false, isDeleted: false, movedToUri: null });
	await expect(call(operation, { token: null }, { context: testContext(null, null) })).rejects.toMatchObject({ code: 'CREDENTIAL_REQUIRED', data: { id: '6f1f0d3a-3d5b-4b1f-9c3e-2a6d1e5b8c47' } });
	repository.findOneBy.mockResolvedValue(null);
	const competing = v.parse(requiredSchema(IRevokeTokenContract['~orpc'].inputSchema), { token: 'secret', tokenId: { legacy: true } });
	await call(operation, competing, { context: testContext(me, null) });
	expect(repository.findOneBy).toHaveBeenCalledWith({ id: { legacy: true }, userId: me.id });
	repository.findOneBy.mockResolvedValue(mockDeep<MiAccessToken>({ id: 'target123' }));
	await expect(call(operation, { token: 'secret' }, { context: testContext(me, { id: 'current123', permission: [] }) })).rejects.toMatchObject({ code: 'PERMISSION_DENIED', data: { id: 'fc20d118-5705-4462-b6c5-2b5b43092cf3' } });
	expect(repository.delete).not.toHaveBeenCalled();
	await call(operation, { token: 'secret' }, { context: testContext(me, { id: 'target123', permission: [] }) });
	expect(repository.delete).toHaveBeenCalledWith({ id: 'target123' });
});

test('malformed registration credentials retain password and stored challenge ordering', async () => {
	const profiles = mockDeep<Parameters<typeof createI2faKeyDoneProcedure>[0]['userProfilesRepository']>();
	const auth = mockDeep<Parameters<typeof createI2faKeyDoneProcedure>[0]['userAuthService']>();
	const redis = mockDeep<ConstructorParameters<typeof WebAuthnService>[2]>();
	const domain = new WebAuthnService(mockDeep<ConstructorParameters<typeof WebAuthnService>[0]>({ url: 'https://example.com', hostname: 'example.com', host: 'example.com' }), mockDeep<ConstructorParameters<typeof WebAuthnService>[1]>({ name: 'Fixture' }), redis, mockDeep());
	const operation = createI2faKeyDoneProcedure({ db: mockDeep(), userProfilesRepository: profiles, userSecurityKeysRepository: mockDeep(), webAuthnService: domain, userAuthService: auth, userEntityService: mockDeep(), globalEventService: mockDeep() });
	const me = mockDeep<MiLocalUser>({ id: actor.id, isSuspended: false, isDeleted: false, movedToUri: null });
	profiles.findOneByOrFail.mockResolvedValue(mockDeep<NonNullable<Awaited<ReturnType<Parameters<typeof createI2faKeyDoneProcedure>[0]['userProfilesRepository']['findOneByOrFail']>>>>({ userId: me.id, password: bcrypt.hashSync('password', 4), twoFactorEnabled: true }));
	const input = v.parse(requiredSchema(I2faKeyDoneContract['~orpc'].inputSchema), { password: 'wrong', token: 'totp', name: 'Key', credential: {} });
	await expect(call(operation, input, { context: testContext(me, null) })).rejects.toMatchObject({ code: 'INCORRECT_PASSWORD' });
	expect(redis.get).not.toHaveBeenCalled();
	redis.get.mockResolvedValue(null);
	await expect(call(operation, { ...input, password: 'password' }, { context: testContext(me, null) })).rejects.toMatchObject({ id: '7dbfb66c-9216-4e2b-9c27-cef2ac8efb84' });
	expect(redis.del).not.toHaveBeenCalled();
	redis.get.mockResolvedValue('challenge');
	vi.spyOn(console, 'error').mockImplementation(() => { });
	await expect(call(operation, { ...input, password: 'password' }, { context: testContext(me, null) })).rejects.toMatchObject({ id: '5c1446f8-8ca7-4d31-9f39-656afe9c5d87' });
	expect(redis.del).toHaveBeenCalledWith(`webauthn:registrationChallenge:${me.id}`);
});

function requiredSchema<Schema>(schema: Schema | undefined): Schema {
	if (schema === undefined) throw new Error('Contract must declare its schema');
	return schema;
}

test.each([
	{ label: 'owner native session', principal: actor, token: null, includeSecret: true },
	{ label: 'owner app token', principal: actor, token: mockDeep<ApiToken>({ permission: [] }), includeSecret: false },
	{ label: 'another native user', principal: mockDeep<MiLocalUser>({ id: 'other123', isSuspended: false, isDeleted: false, movedToUri: null }), token: null, includeSecret: false },
	{ label: 'anonymous', principal: null, token: null, includeSecret: false },
])('app/show selects finite fields and enforces secret ownership: $label', async ({ principal, token, includeSecret }) => {
	const h = harness();
	h.services.authenticate.mockResolvedValue([principal, token]);
	const app = mockDeep<NonNullable<Awaited<ReturnType<typeof h.operations['app/show']['appsRepository']['findOneBy']>>>>({ id: 'app123', userId: actor.id });
	h.operations['app/show'].appsRepository.findOneBy.mockResolvedValue(app);
	const produced = { id: 'app123', name: 'fixture', callbackUrl: null, permission: ['read:account'], secret: 'owner-secret', isAuthorized: true, sentinel: 'private' };
	h.operations['app/show'].appEntityService.pack.mockResolvedValue(produced);
	const output = requiredSchema(AppShowContract['~orpc'].outputSchema);
	const validator = vi.spyOn(output['~standard'], 'validate');
	try {
		const result = await call(h.router['app/show'], { appId: app.id }, { context: h.context });
		expect(result).toEqual({ id: produced.id, name: produced.name, callbackUrl: null, permission: produced.permission, isAuthorized: true, ...(includeSecret ? { secret: produced.secret } : {}) });
		expect(h.operations['app/show'].appEntityService.pack).toHaveBeenCalledWith(app, principal, { detail: true, includeSecret });
		expect(validator).not.toHaveBeenCalled();
	} finally { validator.mockRestore(); }
});

test('sign-in header business JSON retains reserved own keys at the wire boundary', () => {
	const headers: Record<string, string> = Object.fromEntries([['constructor', 'retained'], ['__proto__', 'retained'], ['prototype', 'retained']]);
	const output = toPackedSignin({ id: 'signin123', createdAt: '2026-10-09T00:00:00.000Z', ip: '127.0.0.1', success: true, headers, browserSessionId: null, browserSession: null });
	expect(output.headers).toEqual(headers);
	expect(Object.keys(output.headers)).toEqual(['constructor', '__proto__', 'prototype']);
});
