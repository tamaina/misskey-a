/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import * as fs from 'node:fs';
import { Inject, Injectable } from '@nestjs/common';
import { In } from 'typeorm';
import { formatDateTimeForFilename } from '@/misc/format-date.js';
import { DI } from '@/di-symbols.js';
import type { UserListMembershipsRepository, UserListsRepository, UsersRepository } from '@features/persistence/backend/repositories/models.js';
import type { Logger } from '@features/runtime/backend/logging/logger.js';
import { DriveService } from '@features/drive/backend/services/DriveService.js';
import { createTemp } from '@features/runtime/backend/io/create-temp.js';
import { UtilityService } from '@features/federation/backend/services/UtilityService.js';
import { NotificationService } from '@features/notifications/backend/services/NotificationService.js';
import { bindThis } from '@features/runtime/backend/decorators.js';
import { QueueLoggerService } from '@features/runtime/backend/queue/QueueLoggerService.js';
import type * as Bull from 'bullmq';
import type { DbJobDataWithUser } from '@features/runtime/backend/queue/types.js';

@Injectable()
export class ExportUserListsProcessorService {
	private logger: Logger;

	constructor(
		@Inject(DI.usersRepository)
		private usersRepository: UsersRepository,

		@Inject(DI.userListsRepository)
		private userListsRepository: UserListsRepository,

		@Inject(DI.userListMembershipsRepository)
		private userListMembershipsRepository: UserListMembershipsRepository,

		private utilityService: UtilityService,
		private driveService: DriveService,
		private queueLoggerService: QueueLoggerService,
		private notificationService: NotificationService,
	) {
		this.logger = this.queueLoggerService.logger.createSubLogger('export-user-lists');
	}

	@bindThis
	public async process(job: Bull.Job<DbJobDataWithUser>): Promise<void> {
		this.logger.info(`Exporting user lists of ${job.data.user.id} ...`);

		const user = await this.usersRepository.findOneBy({ id: job.data.user.id });
		if (user == null) {
			return;
		}

		const lists = await this.userListsRepository.findBy({
			userId: user.id,
		});

		// Create temp file
		const [path, cleanup] = await createTemp();

		this.logger.info(`Temp file is ${path}`);

		try {
			const stream = fs.createWriteStream(path, { flags: 'a' });

			for (const list of lists) {
				const memberships = await this.userListMembershipsRepository.findBy({ userListId: list.id });
				const users = await this.usersRepository.findBy({
					id: In(memberships.map(j => j.userId)),
				});
				const usersWithReplies = new Set(memberships.filter(m => m.withReplies).map(m => m.userId));

				for (const u of users) {
					const acct = this.utilityService.getFullApAccount(u.username, u.host);
					// 3rd column and later will be key=value pairs
					const content = `${list.name},${acct},withReplies=${usersWithReplies.has(u.id)}`;
					await new Promise<void>((res, rej) => {
						stream.write(content + '\n', err => {
							if (err) {
								this.logger.error(err);
								rej(err);
							} else {
								res();
							}
						});
					});
				}
			}

			stream.end();
			this.logger.succ(`Exported to: ${path}`);

			const fileName = 'user-lists-' + formatDateTimeForFilename(new Date()) + '.csv';
			const driveFile = await this.driveService.addFile({ user, path, name: fileName, force: true, ext: 'csv' });

			this.logger.succ(`Exported to: ${driveFile.id}`);

			this.notificationService.createNotification(user.id, 'exportCompleted', {
				exportedEntity: 'userList',
				fileId: driveFile.id,
			});
		} finally {
			cleanup();
		}
	}
}
