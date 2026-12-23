/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { Inject, Injectable } from '@nestjs/common';
import * as Redis from 'ioredis';
import * as v from 'valibot';
import { ModuleRef } from '@nestjs/core';
import { In } from 'typeorm';
import { DI } from '@/di-symbols.js';
import type { Config } from '@/config.js';
import type { Packed } from '@features/index/backend/packed.schema.js';
import type { NativeUserLite, NativeUserDetailedNotMe, NativeMeDetailed, NativeUserDetailed, NativePackedUser, UserPackSchema } from './native-user.js';
import type { MiAnnouncement } from '@features/announcements/backend/models/Announcement.js';
import type { MiUserSecurityKey } from '@features/auth/backend/models/UserSecurityKey.js';
import type { Promiseable } from '@features/runtime/backend/async/await-all.js';
import { awaitAll } from '@features/runtime/backend/async/await-all.js';
import { USER_ACTIVE_THRESHOLD, USER_ONLINE_THRESHOLD } from '../presence-constants.js';
import type { MiLocalUser, MiPartialLocalUser, MiPartialRemoteUser, MiRemoteUser, MiUser } from '../models/User.js';
import {
	birthdaySchema,
	descriptionSchema,
	localUsernameSchema,
	locationSchema,
	nameSchema,
	passwordSchema,
} from '../user-validation.schema.js';
import type {
	BlockingsRepository,
	FollowingsRepository,
	FollowRequestsRepository,
	MiFollowing,
	MiMeta,
	MiUserNotePining,
	MiUserProfile,
	MutingsRepository,
	RenoteMutingsRepository,
	UserMemoRepository,
	UserNotePiningsRepository,
	UserProfilesRepository,
	UserSecurityKeysRepository,
	UsersRepository,
} from '@features/persistence/backend/repositories/models.js';
import { bindThis } from '@features/runtime/backend/decorators.js';
import { RoleService } from '@features/roles/backend/services/RoleService.js';
import { ApPersonService } from '@features/federation/backend/services/ApPersonService.js';
import { FederatedInstanceService } from '@features/federation/backend/services/FederatedInstanceService.js';
import { IdService } from '@features/runtime/backend/services/IdService.js';
import type { AnnouncementService } from '@features/announcements/backend/services/AnnouncementService.js';
import type { CustomEmojiService } from '@features/emojis/backend/services/CustomEmojiService.js';
import { AvatarDecorationService } from '@features/avatar-decorations/backend/services/AvatarDecorationService.js';
import { packRemoteAvatarDecorations } from '@features/avatar-decorations/backend/remote-avatar-decorations.js';
import { ChatService } from '@features/chat/backend/services/ChatService.js';
import type { OnModuleInit } from '@nestjs/common';
import type { NoteEntityService } from '@features/notes/backend/serializers/NoteEntityService.js';
import type { PageEntityService } from '@features/pages/backend/serializers/PageEntityService.js';
import { toArray } from '@features/runtime/backend/data/array.js';

function isLocalUser(user: MiUser): user is MiLocalUser;
function isLocalUser<T extends { host: MiUser['host'] }>(user: T): user is (T & { host: null; });

function isLocalUser(user: MiUser | { host: MiUser['host'] }): boolean {
	return user.host == null;
}

function isRemoteUser(user: MiUser): user is MiRemoteUser;
function isRemoteUser<T extends { host: MiUser['host'] }>(user: T): user is (T & { host: string; });

function isRemoteUser(user: MiUser | { host: MiUser['host'] }): boolean {
	return !isLocalUser(user);
}

function isSuspendedEither(user: Pick<MiUser, 'isSuspended' | 'isRemoteSuspended'>): boolean {
	return user.isSuspended || user.isRemoteSuspended;
}

export type UserRelation = {
	id: MiUser['id']
	following: MiFollowing | null,
	isFollowing: boolean
	isFollowed: boolean
	hasPendingFollowRequestFromYou: boolean
	hasPendingFollowRequestToYou: boolean
	isBlocking: boolean
	isBlocked: boolean
	isMuted: boolean
	isRenoteMuted: boolean
};

type UserPackHints = {
	userProfile?: MiUserProfile;
	userRelations?: Map<MiUser['id'], UserRelation>;
	userMemos?: Map<MiUser['id'], string | null>;
	pinNotes?: Map<MiUser['id'], MiUserNotePining[]>;
};
type UserPackOptions<S extends UserPackSchema> = UserPackHints & { schema: S; includeSecrets?: false };

@Injectable()
export class UserEntityService implements OnModuleInit {
	private apPersonService: ApPersonService;
	private noteEntityService: NoteEntityService;
	private pageEntityService: PageEntityService;
	private customEmojiService: CustomEmojiService;
	private announcementService: AnnouncementService;
	private roleService: RoleService;
	private federatedInstanceService: FederatedInstanceService;
	private idService: IdService;
	private avatarDecorationService: AvatarDecorationService;
	private chatService: ChatService;

	constructor(
		private moduleRef: ModuleRef,

		@Inject(DI.config)
		private config: Config,

		@Inject(DI.meta)
		private meta: MiMeta,

		@Inject(DI.redis)
		private redisClient: Redis.Redis,

		@Inject(DI.usersRepository)
		private usersRepository: UsersRepository,

		@Inject(DI.userSecurityKeysRepository)
		private userSecurityKeysRepository: UserSecurityKeysRepository,

		@Inject(DI.followingsRepository)
		private followingsRepository: FollowingsRepository,

		@Inject(DI.followRequestsRepository)
		private followRequestsRepository: FollowRequestsRepository,

		@Inject(DI.blockingsRepository)
		private blockingsRepository: BlockingsRepository,

		@Inject(DI.mutingsRepository)
		private mutingsRepository: MutingsRepository,

		@Inject(DI.renoteMutingsRepository)
		private renoteMutingsRepository: RenoteMutingsRepository,

		@Inject(DI.userNotePiningsRepository)
		private userNotePiningsRepository: UserNotePiningsRepository,

		@Inject(DI.userProfilesRepository)
		private userProfilesRepository: UserProfilesRepository,

		@Inject(DI.userMemosRepository)
		private userMemosRepository: UserMemoRepository,
	) {
	}

	onModuleInit() {
		this.apPersonService = this.moduleRef.get('ApPersonService');
		this.noteEntityService = this.moduleRef.get('NoteEntityService');
		this.pageEntityService = this.moduleRef.get('PageEntityService');
		this.customEmojiService = this.moduleRef.get('CustomEmojiService');
		this.announcementService = this.moduleRef.get('AnnouncementService');
		this.roleService = this.moduleRef.get('RoleService');
		this.federatedInstanceService = this.moduleRef.get('FederatedInstanceService');
		this.idService = this.moduleRef.get('IdService');
		this.avatarDecorationService = this.moduleRef.get('AvatarDecorationService');
		this.chatService = this.moduleRef.get('ChatService');
	}

	//#region Validators
	public validateLocalUsername = (value: unknown): boolean => v.safeParse(localUsernameSchema, value).success;
	public validatePassword = (value: unknown): boolean => v.safeParse(passwordSchema, value).success;
	public validateName = (value: unknown): boolean => v.safeParse(nameSchema, value).success;
	public validateDescription = (value: unknown): boolean => v.safeParse(descriptionSchema, value).success;
	public validateLocation = (value: unknown): boolean => v.safeParse(locationSchema, value).success;
	public validateBirthday = (value: unknown): boolean => v.safeParse(birthdaySchema, value).success;
	//#endregion

	public isLocalUser = isLocalUser;
	public isRemoteUser = isRemoteUser;
	public isSuspendedEither = isSuspendedEither;

	@bindThis
	public async getRelation(me: MiUser['id'], target: MiUser['id']): Promise<UserRelation> {
		const [
			following,
			isFollowed,
			hasPendingFollowRequestFromYou,
			hasPendingFollowRequestToYou,
			isBlocking,
			isBlocked,
			isMuted,
			isRenoteMuted,
		] = await Promise.all([
			this.followingsRepository.findOneBy({
				followerId: me,
				followeeId: target,
				isFollowerSuspended: false,
			}),
			this.followingsRepository.exists({
				where: {
					followerId: target,
					followeeId: me,
					isFollowerSuspended: false,
				},
			}),
			this.followRequestsRepository.exists({
				where: {
					followerId: me,
					followeeId: target,
				},
			}),
			this.followRequestsRepository.exists({
				where: {
					followerId: target,
					followeeId: me,
				},
			}),
			this.blockingsRepository.exists({
				where: {
					blockerId: me,
					blockeeId: target,
				},
			}),
			this.blockingsRepository.exists({
				where: {
					blockerId: target,
					blockeeId: me,
				},
			}),
			this.mutingsRepository.exists({
				where: {
					muterId: me,
					muteeId: target,
				},
			}),
			this.renoteMutingsRepository.exists({
				where: {
					muterId: me,
					muteeId: target,
				},
			}),
		]);

		return {
			id: target,
			following,
			isFollowing: following != null,
			isFollowed,
			hasPendingFollowRequestFromYou,
			hasPendingFollowRequestToYou,
			isBlocking,
			isBlocked,
			isMuted,
			isRenoteMuted,
		};
	}

	@bindThis
	public async getRelations(me: MiUser['id'], targets: MiUser['id'][]): Promise<Map<MiUser['id'], UserRelation>> {
		const [
			followers,
			followees,
			followersRequests,
			followeesRequests,
			blockers,
			blockees,
			muters,
			renoteMuters,
		] = await Promise.all([
			this.followingsRepository.findBy({ followerId: me, isFollowerSuspended: false })
				.then(f => new Map(f.map(it => [it.followeeId, it]))),
			this.followingsRepository.createQueryBuilder('f')
				.select('f.followerId')
				.where('f.followeeId = :me', { me })
				.andWhere('f.isFollowerSuspended = false')
				.getRawMany<{ f_followerId: string }>()
				.then(it => it.map(it => it.f_followerId)),
			this.followRequestsRepository.createQueryBuilder('f')
				.select('f.followeeId')
				.where('f.followerId = :me', { me })
				.getRawMany<{ f_followeeId: string }>()
				.then(it => it.map(it => it.f_followeeId)),
			this.followRequestsRepository.createQueryBuilder('f')
				.select('f.followerId')
				.where('f.followeeId = :me', { me })
				.getRawMany<{ f_followerId: string }>()
				.then(it => it.map(it => it.f_followerId)),
			this.blockingsRepository.createQueryBuilder('b')
				.select('b.blockeeId')
				.where('b.blockerId = :me', { me })
				.getRawMany<{ b_blockeeId: string }>()
				.then(it => it.map(it => it.b_blockeeId)),
			this.blockingsRepository.createQueryBuilder('b')
				.select('b.blockerId')
				.where('b.blockeeId = :me', { me })
				.getRawMany<{ b_blockerId: string }>()
				.then(it => it.map(it => it.b_blockerId)),
			this.mutingsRepository.createQueryBuilder('m')
				.select('m.muteeId')
				.where('m.muterId = :me', { me })
				.getRawMany<{ m_muteeId: string }>()
				.then(it => it.map(it => it.m_muteeId)),
			this.renoteMutingsRepository.createQueryBuilder('m')
				.select('m.muteeId')
				.where('m.muterId = :me', { me })
				.getRawMany<{ m_muteeId: string }>()
				.then(it => it.map(it => it.m_muteeId)),
		]);

		return new Map(
			targets.map(target => {
				const following = followers.get(target) ?? null;

				return [
					target,
					{
						id: target,
						following: following,
						isFollowing: following != null,
						isFollowed: followees.includes(target),
						hasPendingFollowRequestFromYou: followersRequests.includes(target),
						hasPendingFollowRequestToYou: followeesRequests.includes(target),
						isBlocking: blockers.includes(target),
						isBlocked: blockees.includes(target),
						isMuted: muters.includes(target),
						isRenoteMuted: renoteMuters.includes(target),
					},
				];
			}),
		);
	}

	@bindThis
	public async getHasUnreadAntenna(userId: MiUser['id']): Promise<boolean> {
		/*
		const myAntennas = (await this.antennaService.getAntennas()).filter(a => a.userId === userId);

		const isUnread = (myAntennas.length > 0 ? await this.antennaNotesRepository.exists({
			where: {
				antennaId: In(myAntennas.map(x => x.id)),
				read: false,
			},
		}) : false);

		return isUnread;
		*/
		return false; // TODO
	}

	@bindThis
	public async getNotificationsInfo(userId: MiUser['id']): Promise<{
		hasUnread: boolean;
		unreadCount: number;
	}> {
		const response = {
			hasUnread: false,
			unreadCount: 0,
		};

		const latestReadNotificationId = await this.redisClient.get(`latestReadNotification:${userId}`);

		if (!latestReadNotificationId) {
			response.unreadCount = await this.redisClient.xlen(`notificationTimeline:${userId}`);
		} else {
			const latestNotificationIdsRes = await this.redisClient.xrevrange(
				`notificationTimeline:${userId}`,
				'+',
				latestReadNotificationId,
			);

			response.unreadCount = (latestNotificationIdsRes.length - 1 >= 0) ? latestNotificationIdsRes.length - 1 : 0;
		}

		if (response.unreadCount > 0) {
			response.hasUnread = true;
		}

		return response;
	}

	@bindThis
	public async getHasPendingReceivedFollowRequest(userId: MiUser['id']): Promise<boolean> {
		const count = await this.followRequestsRepository.countBy({
			followeeId: userId,
		});

		return count > 0;
	}

	@bindThis
	public getOnlineStatus(user: MiUser): 'unknown' | 'online' | 'active' | 'offline' {
		if (user.hideOnlineStatus) return 'unknown';
		if (user.lastActiveDate == null) return 'unknown';
		const elapsed = Date.now() - user.lastActiveDate.getTime();
		return (
			elapsed < USER_ONLINE_THRESHOLD ? 'online' :
			elapsed < USER_ACTIVE_THRESHOLD ? 'active' :
			'offline'
		);
	}

	@bindThis
	public getIdenticonUrl(user: MiUser): string {
		if ((user.host == null || user.host === this.config.host) && user.username.includes('.') && this.meta.iconUrl) { // ローカルのシステムアカウントの場合
			return this.meta.iconUrl;
		} else {
			return `${this.config.url}/identicon/${user.username.toLowerCase()}@${user.host ?? this.config.host}`;
		}
	}

	@bindThis
	public getUserUri(user: MiLocalUser | MiPartialLocalUser | MiRemoteUser | MiPartialRemoteUser): string {
		return this.isRemoteUser(user)
			? user.uri : this.genLocalUserUri(user.id);
	}

	@bindThis
	public genLocalUserUri(userId: string): string {
		return `${this.config.url}/users/${userId}`;
	}

	public pack(src: MiUser['id'] | MiUser, me?: { id: MiUser['id'] } | null, options?: UserPackHints & { schema?: 'UserLite'; includeSecrets?: false }): Promise<NativeUserLite>;
	public pack<S extends UserPackSchema, Viewer extends { id: MiUser['id'] } | null | undefined>(
		src: MiUser['id'] | MiUser,
		me: Viewer,
		options: UserPackOptions<S>,
	): Promise<NativePackedUser<S, Viewer>>;
	public pack(src: MiUser['id'] | MiUser, me?: { id: MiUser['id'] } | null, options?: UserPackHints & { schema?: UserPackSchema; includeSecrets?: false }): Promise<NativeUserLite | NativeUserDetailed> {
		return this.packInternal(src, me, { ...options, mode: 'general', schema: options?.schema ?? 'UserLite', includeSecrets: options?.includeSecrets ?? false });
	}

	/** Explicit self capability; every secret-producing caller supplies its authenticated/created user. */
	public async packSelf(src: MiUser['id'] | MiUser, options?: UserPackHints & { includeSecrets?: boolean }): Promise<NativeMeDetailed> {
		const user = typeof src === 'object' ? src : await this.usersRepository.findOneByOrFail({ id: src });
		return this.packInternal(user, user, { ...options, mode: 'self', schema: 'MeDetailed', includeSecrets: options?.includeSecrets ?? false });
	}

	private packInternal(src: MiUser['id'] | MiUser, me: { id: MiUser['id'] } | null | undefined, opts: UserPackHints & { mode: 'self'; schema: 'MeDetailed'; includeSecrets: boolean }): Promise<NativeMeDetailed>;
	private packInternal(src: MiUser['id'] | MiUser, me: { id: MiUser['id'] } | null | undefined, opts: UserPackHints & { mode: 'general'; schema: UserPackSchema; includeSecrets: false }): Promise<NativeUserLite | NativeUserDetailed>;
	private async packInternal(
		src: MiUser['id'] | MiUser,
		me: { id: MiUser['id'] } | null | undefined,
		opts: UserPackHints & { mode: 'self' | 'general'; schema: UserPackSchema; includeSecrets: boolean },
	): Promise<NativeUserLite | NativeUserDetailed> {
		const user = typeof src === 'object' ? src : await this.usersRepository.findOneByOrFail({ id: src });

		const isDetailed = opts.schema !== 'UserLite';
		const meId = me ? me.id : null;
		const isMe = meId === user.id;
		const iAmModerator = me ? await this.roleService.isModerator(me) : false;

		const profile = isDetailed
			? (opts.userProfile ?? await this.userProfilesRepository.findOneByOrFail({ userId: user.id }))
			: null;

		let relation: UserRelation | null = null;
		if (meId && !isMe && isDetailed) {
			if (opts.userRelations) {
				relation = opts.userRelations.get(user.id) ?? null;
			} else {
				relation = await this.getRelation(meId, user.id);
			}
		}

		let memo: string | null = null;
		if (isDetailed && meId) {
			if (opts.userMemos) {
				memo = opts.userMemos.get(user.id) ?? null;
			} else {
				memo = await this.userMemosRepository.findOneBy({ userId: meId, targetUserId: user.id })
					.then(row => row?.memo ?? null);
			}
		}

		let pins: MiUserNotePining[] = [];
		if (isDetailed) {
			if (opts.pinNotes) {
				pins = opts.pinNotes.get(user.id) ?? [];
			} else {
				pins = await this.userNotePiningsRepository.createQueryBuilder('pin')
					.where('pin.userId = :userId', { userId: user.id })
					.innerJoinAndSelect('pin.note', 'note')
					.orderBy('pin.id', 'DESC')
					.getMany();
			}
		}

		const followingCount = profile == null ? null :
			(profile.followingVisibility === 'public') || isMe || iAmModerator ? user.followingCount :
			(profile.followingVisibility === 'followers') && (relation && relation.isFollowing) ? user.followingCount :
			null;

		const followersCount = profile == null ? null :
			(profile.followersVisibility === 'public') || isMe || iAmModerator ? user.followersCount :
			(profile.followersVisibility === 'followers') && (relation && relation.isFollowing) ? user.followersCount :
			null;

		const isModerator = isMe && isDetailed ? this.roleService.isModerator(user) : undefined;
		const isAdmin = isMe && isDetailed ? this.roleService.isAdministrator(user) : undefined;
		const unreadAnnouncements = isMe && isDetailed ?
			(await this.announcementService.getUnreadAnnouncements(user)).map((announcement: Omit<MiAnnouncement, 'user'>) => ({
				createdAt: this.idService.parse(announcement.id).date.toISOString(),
				id: announcement.id, updatedAt: announcement.updatedAt,
				title: announcement.title, text: announcement.text, imageUrl: announcement.imageUrl,
				icon: announcement.icon, display: announcement.display,
				needConfirmationToRead: announcement.needConfirmationToRead, silence: announcement.silence,
				isActive: announcement.isActive, forExistingUsers: announcement.forExistingUsers, userId: announcement.userId,
			})) : null;

		const notificationsInfo = isMe && isDetailed ? await this.getNotificationsInfo(user.id) : null;

		const base = {
			id: user.id,
			name: user.name,
			username: user.username,
			host: user.host,
			avatarUrl: (user.avatarId == null ? null : user.avatarUrl) ?? this.getIdenticonUrl(user),
			avatarBlurhash: (user.avatarId == null ? null : user.avatarBlurhash),
			avatarDecorations: user.host != null ? packRemoteAvatarDecorations(user.avatarDecorations, this.config.mediaProxy) : user.avatarDecorations.length > 0 ? this.avatarDecorationService.getAll().then(decorations => user.avatarDecorations.filter(ud => decorations.some(d => d.id === ud.id)).map(ud => ({
				id: ud.id,
				angle: ud.angle || undefined,
				flipH: ud.flipH || undefined,
				offsetX: ud.offsetX || undefined,
				offsetY: ud.offsetY || undefined,
				url: decorations.find(d => d.id === ud.id)!.url,
			}))) : [],
			isBot: user.isBot,
			isCat: user.isCat,
			requireSigninToViewContents: user.requireSigninToViewContents === false ? undefined : true,
			makeNotesFollowersOnlyBefore: user.makeNotesFollowersOnlyBefore ?? undefined,
			makeNotesHiddenBefore: user.makeNotesHiddenBefore ?? undefined,
			instance: user.host ? this.federatedInstanceService.federatedInstanceCache.fetch(user.host).then(instance => instance ? {
				name: instance.name,
				softwareName: instance.softwareName,
				softwareVersion: instance.softwareVersion,
				iconUrl: instance.iconUrl,
				faviconUrl: instance.faviconUrl,
				themeColor: instance.themeColor,
			} : undefined) : undefined,
			emojis: this.customEmojiService.populateEmojis(user.emojis, user.host),
			onlineStatus: this.getOnlineStatus(user),
			// パフォーマンス上の理由で、明示的に設定しない場合はローカルユーザーのみ取得
			badgeRoles: (this.meta.showRoleBadgesOfRemoteUsers || user.host == null) ? this.roleService.getUserBadgeRoles(user.id).then((rs) => rs
				.filter((r) => r.isPublic || iAmModerator)
				.sort((a, b) => b.displayOrder - a.displayOrder)
				.map((r) => ({
					name: r.name,
					iconUrl: r.iconUrl,
					displayOrder: r.displayOrder,
				})),
			) : undefined,
		} satisfies Promiseable<NativeUserLite>;
		if (!isDetailed) return await awaitAll(base);
		if (profile === null) throw new Error('Detailed user serialization requires its fetched profile');

		const detailed = {
			...base,
			url: profile!.url,
			uri: user.uri,
			movedTo: user.movedToUri ? this.apPersonService.resolvePerson(user.movedToUri).then(user => user.id).catch(() => null) : null,
			alsoKnownAs: user.alsoKnownAs ?
				Promise.all(toArray(user.alsoKnownAs).map(uri => this.apPersonService.fetchPerson(uri).then(user => user?.id).catch(() => null)))
			.then(xs => xs.length === 0 ? null : xs.filter(x => x != null))
			: null,
			createdAt: this.idService.parse(user.id).date.toISOString(),
			updatedAt: user.updatedAt ? user.updatedAt.toISOString() : null,
			lastFetchedAt: user.lastFetchedAt ? user.lastFetchedAt.toISOString() : null,
			bannerUrl: user.bannerId == null ? null : user.bannerUrl,
			bannerBlurhash: user.bannerId == null ? null : user.bannerBlurhash,
			isLocked: user.isLocked,
			isSilenced: this.roleService.getUserPolicies(user.id).then(r => !r.canPublicNote),
			isSuspended: this.isSuspendedEither(user),
			description: profile!.description,
			location: profile!.location,
			birthday: profile!.birthday,
			lang: profile!.lang,
			fields: profile!.fields,
			verifiedLinks: profile!.verifiedLinks,
			followersCount: followersCount ?? 0,
			followingCount: followingCount ?? 0,
			notesCount: user.notesCount,
			pinnedNoteIds: pins.map(pin => pin.noteId),
			pinnedNotes: this.noteEntityService.packMany(pins.map(pin => pin.note!), me, {
				detail: true,
			}),
			pinnedPageId: profile!.pinnedPageId,
			pinnedPage: profile!.pinnedPageId ? this.pageEntityService.pack(profile!.pinnedPageId, me) : null,
			publicReactions: this.isLocalUser(user) ? profile!.publicReactions : false, // https://github.com/misskey-dev/misskey/issues/12964
			followersVisibility: profile!.followersVisibility,
			followingVisibility: profile!.followingVisibility,
			chatScope: user.chatScope,
			canChat: this.roleService.getUserPolicies(user.id).then(r => r.chatAvailability === 'available'),
			roles: this.roleService.getUserRoles(user.id).then(roles => roles.filter(role => role.isPublic).sort((a, b) => b.displayOrder - a.displayOrder).map(role => ({
				id: role.id,
				name: role.name,
				color: role.color,
				iconUrl: role.iconUrl,
				description: role.description,
				isModerator: role.isModerator,
				isAdministrator: role.isAdministrator,
				displayOrder: role.displayOrder,
			}))),
			memo: memo,
			moderationNote: iAmModerator ? (profile!.moderationNote ?? '') : undefined,
		} satisfies Promiseable<NativeUserDetailedNotMe>;
		const relationFields = {
			...(relation ? {
				isFollowing: relation.isFollowing,
				isFollowed: relation.isFollowed,
				hasPendingFollowRequestFromYou: relation.hasPendingFollowRequestFromYou,
				hasPendingFollowRequestToYou: relation.hasPendingFollowRequestToYou,
				isBlocking: relation.isBlocking,
				isBlocked: relation.isBlocked,
				isMuted: relation.isMuted,
				isRenoteMuted: relation.isRenoteMuted,
				notify: relation.following?.notify ?? 'none',
				withReplies: relation.following?.withReplies ?? false,
				followedMessage: relation.isFollowing ? profile!.followedMessage : undefined,
			} : {}),
		};
		const securityFields = () => ({
			twoFactorEnabled: profile!.twoFactorEnabled,
			usePasswordLessLogin: profile!.usePasswordLessLogin,
			securityKeys: profile!.twoFactorEnabled
				? this.userSecurityKeysRepository.countBy({ userId: user.id }).then(result => result >= 1)
				: false,
		});
		if (!isMe) {
			return await awaitAll(iAmModerator ? { ...detailed, ...securityFields(), ...relationFields } : { ...detailed, ...relationFields });
		}
		if (unreadAnnouncements === null || notificationsInfo === null || isModerator === undefined || isAdmin === undefined) {
			throw new Error('Self user serialization requires its fetched self state');
		}
		const self = {
			...detailed,
			...securityFields(),
			avatarId: user.avatarId,
			bannerId: user.bannerId,
			followedMessage: profile!.followedMessage,
			isModerator: isModerator,
			isAdmin: isAdmin,
			injectFeaturedNote: profile!.injectFeaturedNote,
			receiveAnnouncementEmail: profile!.receiveAnnouncementEmail,
			alwaysMarkNsfw: profile!.alwaysMarkNsfw,
			autoSensitive: profile!.autoSensitive,
			carefulBot: profile!.carefulBot,
			autoAcceptFollowed: profile!.autoAcceptFollowed,
			followApprovalLocalSeconds: profile!.followApprovalLocalSeconds,
			followApprovalRemoteSeconds: profile!.followApprovalRemoteSeconds,
			noCrawle: profile!.noCrawle,
			preventAiLearning: profile!.preventAiLearning,
			isExplorable: user.isExplorable,
			isDeleted: user.isDeleted,
			twoFactorBackupCodesStock: profile?.twoFactorBackupSecret?.length === 5 ? 'full' : (profile?.twoFactorBackupSecret?.length ?? 0) > 0 ? 'partial' : 'none',
			hideOnlineStatus: user.hideOnlineStatus,
			hasUnreadSpecifiedNotes: false, // 後方互換性のため
			hasUnreadMentions: false, // 後方互換性のため
			hasUnreadChatMessages: this.chatService.hasUnreadMessages(user.id),
			hasUnreadAnnouncement: unreadAnnouncements!.length > 0,
			unreadAnnouncements,
			hasUnreadAntenna: this.getHasUnreadAntenna(user.id),
			hasUnreadChannel: false, // 後方互換性のため
			hasUnreadNotification: notificationsInfo?.hasUnread, // 後方互換性のため
			hasPendingReceivedFollowRequest: this.getHasPendingReceivedFollowRequest(user.id),
			unreadNotificationsCount: notificationsInfo?.unreadCount,
			mutedWords: profile!.mutedWords,
			hardMutedWords: profile!.hardMutedWords,
			mutedInstances: profile!.mutedInstances,
			mutingNotificationTypes: [], // 後方互換性のため
			notificationRecieveConfig: profile!.notificationRecieveConfig,
			emailNotificationTypes: profile!.emailNotificationTypes,
			achievements: profile!.achievements,
			loggedInDays: profile!.loggedInDates.length,
			policies: this.roleService.getUserPolicies(user.id),
			...(opts.includeSecrets ? {
				email: profile!.email,
				emailVerified: profile!.emailVerified,
				securityKeysList: profile!.twoFactorEnabled
					? this.fetchSelectedSecurityKeys(user.id)
					: [],
			} : {}),
		} satisfies Promiseable<NativeMeDetailed>;
		return await awaitAll(self);
	}

	/** The query selects these three columns; native unselected own keys are retained unchanged. */
	private fetchSelectedSecurityKeys(userId: MiUser['id']): Promise<Pick<MiUserSecurityKey, 'id' | 'name' | 'lastUsed'>[]> {
		return this.userSecurityKeysRepository.find({ where: { userId }, select: { id: true, name: true, lastUsed: true } });
	}

	public packMany(users: (MiUser['id'] | MiUser)[], me?: { id: MiUser['id'] } | null, options?: UserPackHints & { schema?: 'UserLite'; includeSecrets?: false }): Promise<NativeUserLite[]>;
	public packMany<S extends UserPackSchema, Viewer extends { id: MiUser['id'] } | null | undefined>(
		users: (MiUser['id'] | MiUser)[],
		me: Viewer,
		options: UserPackOptions<S>,
	): Promise<NativePackedUser<S, Viewer>[]>;
	public async packMany(
		users: (MiUser['id'] | MiUser)[],
		me?: { id: MiUser['id'] } | null,
		options?: UserPackHints & { schema?: UserPackSchema; includeSecrets?: false },
	): Promise<(NativeUserLite | NativeUserDetailed)[]> {
		// -- IDのみの要素を補完して完全なエンティティ一覧を作る

		// DBからの取得結果は順序が保証されないため、引数で渡された順序に並べ直す
		const idsToFetch = new Set(users.filter((user): user is string => typeof user === 'string'));
		const fetchedUsers = idsToFetch.size > 0
			? new Map((await this.usersRepository.findBy({ id: In([...idsToFetch]) })).map(u => [u.id, u]))
			: new Map<MiUser['id'], MiUser>();

		const _users: MiUser[] = [];
		for (const user of users) {
			if (typeof user !== 'string') {
				_users.push(user);
				continue;
			}

			const fetchedUser = fetchedUsers.get(user);
			if (fetchedUser != null) {
				_users.push(fetchedUser);
				// 同じIDが複数回指定されても結果に含めるのは1回だけ
				fetchedUsers.delete(user);
			}
		}
		const _userIds = _users.map(u => u.id);

		// -- 実行者の有無や指定スキーマの種別によって要否が異なる値群を取得

		let profilesMap: Map<MiUser['id'], MiUserProfile> = new Map();
		let userRelations: Map<MiUser['id'], UserRelation> = new Map();
		let userMemos: Map<MiUser['id'], string | null> = new Map();
		let pinNotes: Map<MiUser['id'], MiUserNotePining[]> = new Map();

		const schema = options?.schema ?? 'UserLite';
		if (schema !== 'UserLite') {
			profilesMap = await this.userProfilesRepository.findBy({ userId: In(_userIds) })
				.then(profiles => new Map(profiles.map(p => [p.userId, p])));

			const meId = me ? me.id : null;
			if (meId) {
				if (_userIds.length > 0) {
					userMemos = await this.userMemosRepository.findBy({ userId: meId, targetUserId: In(_userIds) })
						.then(memos => new Map(memos.map(memo => [memo.targetUserId, memo.memo])));

					userRelations = await this.getRelations(meId, _userIds);
					pinNotes = await this.userNotePiningsRepository.createQueryBuilder('pin')
						.where('pin.userId IN (:...userIds)', { userIds: _userIds })
						.innerJoinAndSelect('pin.note', 'note')
						.getMany()
						.then(pinsNotes => {
							const map = new Map<MiUser['id'], MiUserNotePining[]>();
							for (const note of pinsNotes) {
								const notes = map.get(note.userId) ?? [];
								notes.push(note);
								map.set(note.userId, notes);
							}
							for (const [, notes] of map.entries()) {
								// pack側ではDESCで取得しているので、それに合わせて降順に並び替えておく
								notes.sort((a, b) => b.id.localeCompare(a.id));
							}
							return map;
						});
				}
			}
		}

		return Promise.all(
			_users.map(u => this.pack(
				u,
				me,
				{
					...options,
					schema,
					userProfile: profilesMap?.get(u.id),
					userRelations: userRelations,
					userMemos: userMemos,
					pinNotes: pinNotes,
				},
			)),
		);
	}
}
