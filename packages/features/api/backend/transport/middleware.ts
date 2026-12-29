/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { os } from '@orpc/server';
import { preparedUpload } from './context.js';
import { apiError, internalError } from './orpc-error.js';
import type { ApiActor, ApiContext, ApiToken, BrowserSessionIdentity, RateLimit } from './context.js';

export function authentication<Actor extends ApiActor>() {
	return os.$context<ApiContext<Actor>>().middleware(async ({ context, next }) => {
		const upload = Object.hasOwn(context, preparedUpload) ? context[preparedUpload] : undefined;
		const [principal, token, browserSession] = upload?.identity ?? await context.services.authenticate(context.credential);
		return next({ context: { principal, token, browserSession } });
	});
}

export interface AuthenticatedContext<Actor extends ApiActor> extends ApiContext<Actor> {
	principal: Actor | null;
	token: ApiToken | null;
	browserSession?: BrowserSessionIdentity;
}

export interface ApiPolicy {
	name: string;
	secure?: boolean;
	requireCredential?: boolean;
	requireModerator?: boolean;
	requireAdmin?: boolean;
	prohibitMoved?: boolean;
	requiredRolePolicy?: string;
	kind?: string;
	limit?: Omit<RateLimit, 'key'> & { key?: string };
}

/** Preserve the existing secure, rate, credential, role, then token-scope ordering. */
export function apiPolicy<Actor extends ApiActor>(policy: ApiPolicy) {
	return os.$context<AuthenticatedContext<Actor>>().middleware(async ({ context, next }) => {
		await enforceApiPolicy(policy, context);
		return next();
	});
}

/** Run the same endpoint policy before staging a multipart file. */
export async function enforceApiPolicy<Actor extends ApiActor>(policy: ApiPolicy, context: AuthenticatedContext<Actor>): Promise<void> {
	const { principal, services } = context;
	assertSecurePolicy(policy, context);
	if (policy.limit && context[preparedUpload]?.name !== policy.name) {
		const actor = services.limitActor(principal, context.ip);
		const factor = principal ? await services.rateLimitFactor(principal) : 1;
		if (actor !== null && factor > 0) {
			const result = await services.limit({ ...policy.limit, key: policy.limit.key ?? policy.name }, actor, factor);
			if (result !== null) throw apiError({
				code: 'RATE_LIMIT_EXCEEDED', message: 'Rate limit exceeded. Please try again later.',
				id: 'd5826d14-3982-4d2e-8011-b9e9f02499ef', status: 429,
			}, result.info);
		}
	}
	await assertApiAuthorization(policy, context);
}

/** Static endpoint authorization only: no input/visibility checks or rate-limit consumption. */
export async function assertApiAuthorization<Actor extends ApiActor>(policy: ApiPolicy, context: AuthenticatedContext<Actor>): Promise<void> {
	const { principal, token } = context;
	if (principal?.isDeleted) throw apiError({
		code: 'USER_IS_DELETED', message: 'User is deleted.',
		id: 'e5b3b9f0-2b8f-4b9f-9c1f-8c5c1b2e1b1a', kind: 'permission',
	});
	assertSecurePolicy(policy, context);
	const requiresPrincipal = policy.requireCredential || policy.requireModerator || policy.requireAdmin;
	if (requiresPrincipal) {
		if (principal === null) throw credentialRequired();
		if (principal.isSuspended) throw apiError({
			code: 'YOUR_ACCOUNT_SUSPENDED', message: 'Your account has been suspended.',
			id: 'a8c724b3-6e9c-4b46-b1a8-bc3ed6258370', kind: 'permission',
		});
	}
	if (policy.prohibitMoved && principal?.movedToUri) throw apiError({
		code: 'YOUR_ACCOUNT_MOVED', message: 'You have moved your account.',
		id: '56f20ec9-fd06-4fa5-841b-edd6d7d4fa31', kind: 'permission',
	});
	if (policy.requireModerator || policy.requireAdmin || policy.requiredRolePolicy !== undefined) {
		if (principal === null && (policy.requireModerator || policy.requireAdmin)) throw credentialRequired();
		const authorization = context.authorization;
		if (!authorization) throw apiError(internalError);
		if (principal === null) {
			// 未ログイン時は既定ポリシーで判定
			if (policy.requiredRolePolicy !== undefined && !(await authorization.policyAllowed(null, policy.requiredRolePolicy))) throw apiError({
				code: 'ROLE_PERMISSION_DENIED', message: 'You are not assigned to a required role.',
				id: '7f86f06f-7e15-4057-8561-f4b6d4ac755a', kind: 'permission',
			});
		} else if (authorization.rootUserId() !== principal.id) {
			const roles = await authorization.roles(principal);
			if (policy.requireModerator && !roles.some(role => role.isModerator || role.isAdministrator)) throw apiError({
				code: 'ROLE_PERMISSION_DENIED', message: 'You are not assigned to a moderator role.',
				id: 'd33d5333-db36-423d-a8f9-1a2b9549da41', kind: 'permission',
			});
			if (policy.requireAdmin && !roles.some(role => role.isAdministrator)) throw apiError({
				code: 'ROLE_PERMISSION_DENIED', message: 'You are not assigned to an administrator role.',
				id: 'c3d38592-54c0-429d-be96-5636b0431a61', kind: 'permission',
			});
			if (policy.requiredRolePolicy !== undefined && !(await authorization.policyAllowed(principal, policy.requiredRolePolicy)) && !roles.some(role => role.isAdministrator)) throw apiError({
				code: 'ROLE_PERMISSION_DENIED', message: 'You are not assigned to a required role.',
				id: '7f86f06f-7e15-4057-8561-f4b6d4ac755a', kind: 'permission',
			});
		}
	}
	if (token && ((policy.kind && !token.permission.includes(policy.kind)) || (!policy.kind && requiresPrincipal))) throw apiError({
		code: 'PERMISSION_DENIED', message: 'Your app does not have the necessary permissions to use this endpoint.',
		id: '1370e5b7-d4eb-4566-bb1d-7748ee6a1838', kind: 'permission',
	});
}

function assertSecurePolicy(policy: ApiPolicy, { principal, token }: AuthenticatedContext<ApiActor>) {
	if (policy.secure && (principal === null || token !== null)) throw apiError({
		code: 'ACCESS_DENIED', message: 'Access denied.', id: '56f35758-7dd5-468b-8439-5d6fb8ec9b8e',
	});
}

function credentialRequired() {
	return apiError({ code: 'CREDENTIAL_REQUIRED', message: 'Credential required.',
																			id: '1384574d-a912-4b81-8601-c7b1c4085df1', status: 401 });
}

/** Explicit runtime proof keeps handlers' authenticated principal type honest. */
export function requirePrincipal<Actor extends ApiActor>() {
	return os.$context<AuthenticatedContext<Actor>>().middleware(({ context, next }) => {
		if (context.principal === null) throw credentialRequired();
		return next({ context: { principal: context.principal } });
	});
}

/** Decode declared GET query primitives after authorization; JSON POST values stay strict. */
export function decodeScalarInput<Actor extends ApiActor>(fields: Readonly<Record<string, 'number' | 'integer' | 'boolean'>>) {
	return os.$context<AuthenticatedContext<Actor>>().middleware(({ next, context, procedure }, input) => {
		if ((context.httpMethod ?? procedure['~orpc'].route.method) !== 'GET') return next();
		if (!isInputRecord(input)) return next();
		for (const [key, type] of Object.entries(fields)) {
			if (typeof input[key] !== 'string') continue;
			try { input[key] = JSON.parse(input[key]); } catch {
				throw apiError({ code: 'INVALID_PARAM', message: 'Invalid param.', id: '0b5f1631-7c1a-41a6-b399-cce335f34d85' },
					{ param: key, reason: `cannot cast to ${type}` });
			}
		}
		return next();
	});
}

function isInputRecord(input: unknown): input is Record<string, unknown> {
	return input !== null && typeof input === 'object' && !Array.isArray(input);
}
