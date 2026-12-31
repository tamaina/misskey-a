/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { legacyManagementOnly } from '../../../legacy-management.js';
import { createApiProcedure } from '@features/api/backend/transport/api-procedure.js';
import bcrypt from 'bcryptjs';
import type { DataSource } from 'typeorm';
import { MiUserSecurityKey } from '../../../models/UserSecurityKey.js';
import { assertLegacyMfaManagement } from '../../../mfa-policy.js';
import { withLockedMfaProfile } from '../../../locked-mfa-profile.js';
import { UserEntityService } from '@features/users/backend/serializers/UserEntityService.js';
import { GlobalEventPublishService } from '@features/runtime/backend/services/GlobalEventPublishService.js';
import type { UserProfilesRepository, UserSecurityKeysRepository } from '@features/persistence/backend/repositories/models.js';
import { WebAuthnService } from '../../../services/WebAuthnService.js';
import { apiError } from '@features/api/backend/transport/orpc-error.js';
import { UserAuthService } from '../../../services/UserAuthService.js';

import { I2faKeyDoneContract } from '../../../api.definition.js';
import type { MiLocalUser } from '@features/users/backend/models/User.js';

import { requirePrincipal } from '@features/api/backend/transport/middleware.js';

export const meta = {

	errors: {
		incorrectPassword: {
			message: 'Incorrect password.',
			code: 'INCORRECT_PASSWORD',
			id: '0d7ec6d2-e652-443e-a7bf-9ee9a0cd77b0',
		},

		twoFactorNotEnabled: {
			message: '2fa not enabled.',
			code: 'TWO_FACTOR_NOT_ENABLED',
			id: '798d6847-b1ed-4f9c-b1f9-163c42655995',
		},
	},
} as const;
export interface I2faKeyDoneDependencies {
	db: DataSource;
	userProfilesRepository: UserProfilesRepository;
	userSecurityKeysRepository: UserSecurityKeysRepository;
	webAuthnService: Pick<WebAuthnService, 'verifyRegistration'>;
	userAuthService: Pick<UserAuthService, 'twoFactorAuthenticate'>;
	userEntityService: Pick<UserEntityService, 'packSelf'>;
	globalEventService: Pick<GlobalEventPublishService, 'publishMainStream'>;
}
export function createI2faKeyDoneProcedure(deps: I2faKeyDoneDependencies) {
	return createApiProcedure<MiLocalUser>()(I2faKeyDoneContract).use(requirePrincipal<MiLocalUser>()).use(legacyManagementOnly()).handler(async ({ input, context }) => {
		const ps = input;
		const me = context.principal;
		const result = await (async () => {
			const token = ps.token;
			const profile = await deps.userProfilesRepository.findOneByOrFail({ userId: me.id });
			assertLegacyMfaManagement(profile);

			if (profile.twoFactorEnabled) {
				if (token == null) {
					throw new Error('authentication failed');
				}

				try {
					await deps.userAuthService.twoFactorAuthenticate(profile, token);
				} catch (_) {
					throw new Error('authentication failed');
				}
			}

			const passwordMatched = await bcrypt.compare(ps.password, profile.password ?? '');
			if (!passwordMatched) {
				throw apiError(meta.errors.incorrectPassword);
			}

			if (!profile.twoFactorEnabled) {
				throw apiError(meta.errors.twoFactorNotEnabled);
			}

			const keyInfo = await deps.webAuthnService.verifyRegistration(me.id, ps.credential);
			const keyId = keyInfo.credentialID;

			await withLockedMfaProfile(deps.db, me.id, profile, async (locked, manager) => {
				assertLegacyMfaManagement(locked);
				await manager.getRepository(MiUserSecurityKey).insert({
					id: keyId,
					userId: me.id,
					name: ps.name,
					publicKey: Buffer.from(keyInfo.credentialPublicKey).toString('base64url'),
					counter: keyInfo.counter,
					credentialDeviceType: keyInfo.credentialDeviceType,
					credentialBackedUp: keyInfo.credentialBackedUp,
					transports: keyInfo.transports,
				});
			});

			// Publish meUpdated event
			deps.globalEventService.publishMainStream(me.id, 'meUpdated', await deps.userEntityService.packSelf(me.id, {
				includeSecrets: true,
			}));

			return {
				id: keyId,
				name: ps.name,
			};
		})();
		return result;
	});
}
