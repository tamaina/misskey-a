/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { createApiProcedure } from '@features/api/backend/transport/api-procedure.js';

import { requirePrincipal } from '../../../../api/backend/transport/middleware.js';

import { pagesUpdateContract, pagesUpdateErrors } from './update.contract.js';
import type { DriveFilesRepository, MiDriveFile } from '@features/persistence/backend/repositories/models.js';
import { apiError } from '@features/api/backend/transport/orpc-error.js';
import { IdentifiableError } from '@features/runtime/backend/errors/identifiable-error.js';
import type { PageService } from '../../services/PageService.js';
import type { MiLocalUser } from '@features/users/backend/models/User.js';
export interface PagesUpdateDependencies {
	driveFilesRepository: Pick<DriveFilesRepository, 'findOneBy'>;
	pageService: Pick<PageService, 'update'>;
}
export function createPagesUpdateProcedure(deps: PagesUpdateDependencies) {
	return createApiProcedure<MiLocalUser>()(pagesUpdateContract)
		.use(requirePrincipal<MiLocalUser>())
		.handler(async ({ input: ps, context }) => {
			const me = context.principal;
			try {
				let eyeCatchingImage: MiDriveFile | null | undefined | string = ps.eyeCatchingImageId;
				if (eyeCatchingImage != null) {
					eyeCatchingImage = await deps.driveFilesRepository.findOneBy({
						id: eyeCatchingImage,
						userId: me.id,
					});
					if (eyeCatchingImage == null) {
						throw apiError(pagesUpdateErrors.noSuchFile);
					}
				}
				await deps.pageService.update(me, ps.pageId, {
					...ps,
					eyeCatchingImage,
				});
			} catch (err) {
				if (err instanceof IdentifiableError) {
					if (err.id === '66aefd3c-fdb2-4a71-85ae-cc18bea85d3f') throw apiError(pagesUpdateErrors.noSuchPage);
					if (err.id === 'd0017699-8256-46f1-aed4-bc03bed73616') throw apiError(pagesUpdateErrors.accessDenied);
					if (err.id === 'd05bfe24-24b6-4ea2-a3ec-87cc9bf4daa4') throw apiError(pagesUpdateErrors.nameAlreadyExists);
					if (err.id === '95fdfd37-1495-4d58-818b-eccec274f999') throw apiError(pagesUpdateErrors.tooManyBlocks);
					if (err.id === 'd5d17424-9781-4cdc-976e-0768d78d1c96') throw apiError(pagesUpdateErrors.invalidContent);
				}
				throw err;
			}
		});
}
