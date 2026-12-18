/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { Inject, Injectable } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { In } from 'typeorm';
import { DI } from '@/di-symbols.js';
import type { FollowRequestsRepository, NotesRepository, MiUser, UsersRepository } from '@features/persistence/backend/repositories/models.js';
import { awaitAll } from '@features/runtime/backend/async/await-all.js';
import type { MiGroupedNotification, MiNotification } from '../models/Notification.js';
import type { MiNote } from '@features/notes/backend/models/Note.js';
import type { Packed } from '@features/index/backend/packed.schema.js';
import { bindThis } from '@features/runtime/backend/decorators.js';
import { FilterUnionByProperty, groupedNotificationTypes } from '@features/runtime/backend/types.js';
import { CacheService } from '@features/users/backend/services/CacheService.js';
import { RoleEntityService } from '@features/roles/backend/serializers/RoleEntityService.js';
import { ChatEntityService } from '@features/chat/backend/serializers/ChatEntityService.js';
import type { OnModuleInit } from '@nestjs/common';
import type { UserEntityService } from '@features/users/backend/serializers/UserEntityService.js';
import type { NoteEntityService } from '@features/notes/backend/serializers/NoteEntityService.js';

const NOTE_REQUIRED_NOTIFICATION_TYPES = new Set([
	'note',
	'mention',
	'reply',
	'renote',
	'renote:grouped',
	'quote',
	'reaction',
	'reaction:grouped',
	'pollEnded',
	'scheduledNotePosted',
] as (typeof groupedNotificationTypes[number])[]);

@Injectable()
export class NotificationEntityService implements OnModuleInit {
	private userEntityService: UserEntityService;
	private noteEntityService: NoteEntityService;
	private roleEntityService: RoleEntityService;
	private chatEntityService: ChatEntityService;

	constructor(
		private moduleRef: ModuleRef,

		@Inject(DI.notesRepository)
		private notesRepository: NotesRepository,

		@Inject(DI.usersRepository)
		private usersRepository: UsersRepository,

		@Inject(DI.followRequestsRepository)
		private followRequestsRepository: FollowRequestsRepository,

		private cacheService: CacheService,
	) {
	}

	onModuleInit() {
		this.userEntityService = this.moduleRef.get('UserEntityService');
		this.noteEntityService = this.moduleRef.get('NoteEntityService');
		this.roleEntityService = this.moduleRef.get('RoleEntityService');
		this.chatEntityService = this.moduleRef.get('ChatEntityService');
	}

	/**
	 * 通知をパックする共通処理
	*/
	async #packInternal <T extends MiNotification | MiGroupedNotification> (
		src: T,
		meId: MiUser['id'],
		options: {
			checkValidNotifier?: boolean;
		},
		hint?: {
			packedNotes: Map<MiNote['id'], Packed<'Note'>>;
			packedUsers: Map<MiUser['id'], Packed<'UserLite'>>;
		},
	): Promise<Packed<'Notification'> | null> {
		const notification = src;

		if (options.checkValidNotifier !== false && !(await this.#isValidNotifier(notification, meId))) return null;

		const needsNote = NOTE_REQUIRED_NOTIFICATION_TYPES.has(notification.type) && 'noteId' in notification;
		const noteIfNeed = needsNote ? (
			hint?.packedNotes != null
				? hint.packedNotes.get(notification.noteId)
				: this.noteEntityService.pack(notification.noteId, { id: meId }, {
					detail: true,
				})
		) : undefined;
		// if the note has been deleted, don't show this notification
		if (needsNote && !noteIfNeed) return null;

		const needsUser = 'notifierId' in notification;
		const userIfNeed = needsUser ? (
			hint?.packedUsers != null
				? hint.packedUsers.get(notification.notifierId)
				: this.userEntityService.pack(notification.notifierId, { id: meId })
		) : undefined;
		// if the user has been deleted, don't show this notification
		if (needsUser && !userIfNeed) return null;

		const packedBase = {
			id: notification.id,
			createdAt: new Date(notification.createdAt).toISOString(),
		};
		const packedCommon = {
			...packedBase,
			// Every notifier-bearing branch supplies its narrowed notifierId below.
			userId: undefined,
			...(userIfNeed != null ? { user: userIfNeed } : {}),
			...(noteIfNeed != null ? { note: noteIfNeed } : {}),
		};

		//#region Grouped notifications
		if (notification.type === 'reaction:grouped') {
			if (noteIfNeed == null) return null;
			const reactions = (await Promise.all(notification.reactions.map(async reaction => {
				const user = hint?.packedUsers != null
					? hint.packedUsers.get(reaction.userId)
					: await this.userEntityService.pack(reaction.userId, { id: meId });
				if (user == null) return null;
				return {
					user,
					reaction: reaction.reaction,
				};
			}))).filter(r => r != null);
			// if all users have been deleted, don't show this notification
			if (reactions.length === 0) {
				return null;
			}

			return await awaitAll({
				...packedBase,
				type: notification.type,
				note: noteIfNeed,
				reactions,
			});
		} else if (notification.type === 'renote:grouped') {
			if (noteIfNeed == null) return null;
			const users = (await Promise.all(notification.userIds.map(userId => {
				const packedUser = hint?.packedUsers != null ? hint.packedUsers.get(userId) : null;
				if (packedUser) {
					return packedUser;
				}

				return this.userEntityService.pack(userId, { id: meId });
			}))).filter(x => x != null);
			// if all users have been deleted, don't show this notification
			if (users.length === 0) {
				return null;
			}

			return await awaitAll({
				...packedBase,
				type: notification.type,
				note: noteIfNeed,
				users,
			});
		}
		//#endregion
		switch (notification.type) {
			case 'note':
			case 'mention':
			case 'reply':
			case 'renote':
			case 'quote':
			case 'reaction':
			case 'pollEnded':
			case 'scheduledNotePosted': {
				if (noteIfNeed == null) return null;
				if (notification.type === 'scheduledNotePosted') {
					return await awaitAll({
						...packedCommon,
						type: 'scheduledNotePosted' as const,
						note: noteIfNeed,
					});
				}
				if (userIfNeed == null) return null;
				if (notification.type === 'reaction') {
					return await awaitAll({
						...packedCommon,
						type: 'reaction' as const,
						user: userIfNeed,
						userId: notification.notifierId,
						note: noteIfNeed,
						reaction: notification.reaction,
					});
				}
				return await awaitAll({
					...packedCommon,
					type: notification.type,
					user: userIfNeed,
					userId: notification.notifierId,
					note: noteIfNeed,
				});
			}
			case 'scheduledNotePostFailed':
				return await awaitAll({
					...packedCommon,
					type: 'scheduledNotePostFailed' as const,
				});
			case 'follow':
			case 'receiveFollowRequest': {
				if (userIfNeed == null) return null;
				return await awaitAll({
					...packedCommon,
					type: notification.type,
					user: userIfNeed,
					userId: notification.notifierId,
				});
			}
			case 'followRequestAccepted': {
				if (userIfNeed == null) return null;
				return await awaitAll({
					...packedCommon,
					type: 'followRequestAccepted' as const,
					user: userIfNeed,
					userId: notification.notifierId,
					message: notification.message,
				});
			}
			case 'roleAssigned': {
				const role = await this.roleEntityService.pack(notification.roleId);
				if (role == null) return null;
				return await awaitAll({
					...packedCommon,
					type: 'roleAssigned' as const,
					role,
				});
			}
			case 'chatRoomInvitationReceived': {
				if (userIfNeed == null) return null;
				const invitation = await this.chatEntityService.packRoomInvitation(notification.invitationId, { id: meId }).catch(() => null);
				if (invitation == null) return null;
				return await awaitAll({
					...packedCommon,
					type: 'chatRoomInvitationReceived' as const,
					user: userIfNeed,
					userId: notification.notifierId,
					invitation,
				});
			}
			case 'achievementEarned':
				return await awaitAll({
					...packedCommon,
					type: 'achievementEarned' as const,
					achievement: notification.achievement,
				});
			case 'exportCompleted':
				return await awaitAll({
					...packedCommon,
					type: 'exportCompleted' as const,
					exportedEntity: notification.exportedEntity,
					fileId: notification.fileId,
				});
			case 'app':
				return await awaitAll({
					...packedCommon,
					type: 'app' as const,
					body: notification.customBody,
					header: notification.customHeader,
					icon: notification.customIcon,
				});
			case 'login':
			case 'createToken':
				return { ...packedBase, type: notification.type };
			case 'test':
				return await awaitAll({
					...packedCommon,
					type: notification.type,
				});
		}
	}

	async #packManyInternal <T extends MiNotification | MiGroupedNotification>	(
		notifications: T[],
		meId: MiUser['id'],
	): Promise<Packed<'Notification'>[]> {
		if (notifications.length === 0) return [];

		let validNotifications = notifications;

		validNotifications = await this.#filterValidNotifier(validNotifications, meId);

		const noteIds = validNotifications.map(x => 'noteId' in x ? x.noteId : null).filter(x => x != null);
		const notes = noteIds.length > 0 ? await this.notesRepository.find({
			where: { id: In(noteIds) },
			relations: {
				user: true,
				reply: {
					user: true,
				},
				renote: {
					user: true,
				},
			},
		}) : [];
		const packedNotesArray = await this.noteEntityService.packMany(notes, { id: meId }, {
			detail: true,
		});
		const packedNotes = new Map(packedNotesArray.map(p => [p.id, p]));

		validNotifications = validNotifications.filter(x => !('noteId' in x) || packedNotes.has(x.noteId));

		const userIds = [];
		for (const notification of validNotifications) {
			if ('notifierId' in notification) userIds.push(notification.notifierId);
			if (notification.type === 'reaction:grouped') userIds.push(...notification.reactions.map(x => x.userId));
			if (notification.type === 'renote:grouped') userIds.push(...notification.userIds);
		}
		const users = userIds.length > 0 ? await this.usersRepository.find({
			where: { id: In(userIds) },
		}) : [];
		const packedUsersArray = await this.userEntityService.packMany(users, { id: meId });
		const packedUsers = new Map(packedUsersArray.map(p => [p.id, p]));

		// 既に解決されたフォローリクエストの通知を除外
		const followRequestNotifications = validNotifications.filter((x): x is FilterUnionByProperty<T, 'type', 'receiveFollowRequest'> => x.type === 'receiveFollowRequest');
		if (followRequestNotifications.length > 0) {
			const reqs = await this.followRequestsRepository.find({
				where: {
					followeeId: meId,
					followerId: In(followRequestNotifications.map(x => x.notifierId)),
				},
			});
			validNotifications = validNotifications.filter(x => (x.type !== 'receiveFollowRequest') || reqs.some(r => r.followerId === x.notifierId));
		}

		const packPromises = validNotifications.map(x => {
			return this.pack(
				x,
				meId,
				{ checkValidNotifier: false },
				{ packedNotes, packedUsers },
			);
		});

		return (await Promise.all(packPromises)).filter((x): x is Packed<'Notification'> => x != null);
	}

	@bindThis
	public async pack(
		src: MiNotification | MiGroupedNotification,
		meId: MiUser['id'],

		options: {
			checkValidNotifier?: boolean;
		},
		hint?: {
			packedNotes: Map<MiNote['id'], Packed<'Note'>>;
			packedUsers: Map<MiUser['id'], Packed<'UserLite'>>;
		},
	): Promise<Packed<'Notification'> | null> {
		return await this.#packInternal(src, meId, options, hint);
	}

	@bindThis
	public async packMany(
		notifications: MiNotification[],
		meId: MiUser['id'],
	): Promise<Packed<'Notification'>[]> {
		return await this.#packManyInternal(notifications, meId);
	}

	@bindThis
	public async packGroupedMany(
		notifications: MiGroupedNotification[],
		meId: MiUser['id'],
	): Promise<Packed<'Notification'>[]> {
		return await this.#packManyInternal(notifications, meId);
	}

	/**
	 * notifierが存在するか、ミュートされていないか、サスペンドされていないかを確認するvalidator
	 */
	#validateNotifier <T extends MiNotification | MiGroupedNotification> (
		notification: T,
		userIdsWhoMeMuting: Set<MiUser['id']>,
		userMutedInstances: Set<string>,
		notifiers: MiUser[],
	): boolean {
		if (!('notifierId' in notification)) return true;
		if (userIdsWhoMeMuting.has(notification.notifierId)) return false;

		const notifier = notifiers.find(x => x.id === notification.notifierId) ?? null;

		if (notifier == null) return false;
		if (notifier.host && userMutedInstances.has(notifier.host)) return false;

		if (this.userEntityService.isSuspendedEither(notifier)) return false;

		return true;
	}

	/**
	 * notifierが存在するか、ミュートされていないか、サスペンドされていないかを実際に確認する
	 */
	async #isValidNotifier(
		notification: MiNotification | MiGroupedNotification,
		meId: MiUser['id'],
	): Promise<boolean> {
		return (await this.#filterValidNotifier([notification], meId)).length === 1;
	}

	/**
	 * notifierが存在するか、ミュートされていないか、サスペンドされていないかを実際に複数確認する
	 */
	async #filterValidNotifier <T extends MiNotification | MiGroupedNotification> (
		notifications: T[],
		meId: MiUser['id'],
	): Promise<T[]> {
		const [
			userIdsWhoMeMuting,
			userMutedInstances,
		] = await Promise.all([
			this.cacheService.userMutingsCache.fetch(meId),
			this.cacheService.userProfileCache.fetch(meId).then(p => new Set(p.mutedInstances)),
		]);

		const notifierIds = notifications.map(notification => 'notifierId' in notification ? notification.notifierId : null).filter(x => x != null);
		const notifiers = notifierIds.length > 0 ? await this.usersRepository.find({
			where: { id: In(notifierIds) },
		}) : [];

		const filteredNotifications = ((await Promise.all(notifications.map(async (notification) => {
			const isValid = this.#validateNotifier(notification, userIdsWhoMeMuting, userMutedInstances, notifiers);
			return isValid ? notification : null;
		}))) as [T | null] ).filter(x => x != null);

		return filteredNotifications;
	}
}
