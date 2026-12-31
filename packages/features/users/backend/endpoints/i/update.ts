/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { createApiProcedure } from '@features/api/backend/transport/api-procedure.js';
import RE2 from 're2';
import * as mfm from 'mfm-js';
import { findOne } from 'domutils';
import { parseUntrustedHtmlStream } from '@features/markup/backend/utility/parse-untrusted-html.js';
import { extractCustomEmojisFromMfm, extractCustomEmojisFromProfileFields } from '@features/emojis/backend/utility/extract-custom-emojis-from-mfm.js';
import { MAX_USER_EMOJIS } from '../../user-validation.schema.js';
import { canSaveProfileFields, normalizeProfileFields } from '../../../shared/profile-fields.js';
import { extractHashtags } from '@features/discovery/backend/utility/extract-hashtags.js';
import * as Acct from '@features/federation/backend/utility/acct.js';
import { normalizeTag } from '@features/discovery/backend/utility/normalize-tag.js';
import { type GlobalEventPublishService } from '@features/runtime/backend/services/GlobalEventPublishService.js';
import { type UserFollowingService } from '@features/relationships/backend/services/UserFollowingService.js';
import { type UtilityService } from '@features/federation/backend/services/UtilityService.js';
import { type HashtagService } from '@features/discovery/backend/services/HashtagService.js';
import { type RolePolicies, type RoleService } from '@features/roles/backend/services/RoleService.js';
import { type RemoteUserResolveService } from '@features/federation/backend/services/RemoteUserResolveService.js';
import { type DriveFileEntityService } from '@features/drive/backend/serializers/DriveFileEntityService.js';
import { type HttpRequestService } from '@features/runtime/backend/services/HttpRequestService.js';
import { type AvatarDecorationService } from '@features/avatar-decorations/backend/services/AvatarDecorationService.js';
import { type ApiLoggerService } from '@features/api/backend/transport/ApiLoggerService.js';
import { apiError } from '@features/api/backend/transport/orpc-error.js';
import type { Config } from '@/config.js';
import { type CacheService } from '../../services/CacheService.js';
import { type AccountUpdateService } from '../../services/AccountUpdateService.js';
import { type UserEntityService } from '../../serializers/UserEntityService.js';
import { iUpdateErrors } from './update.contract.js';
import type { MiUserProfile } from '../../models/UserProfile.js';
import type { MiLocalUser, MiUser } from '../../models/User.js';
import type { UsersRepository, DriveFilesRepository, MiMeta, UserProfilesRepository, PagesRepository } from '@features/persistence/backend/repositories/models.js';
import type { UsersInputs } from '../../api.definition.js';
import type { ApiToken } from '@features/api/backend/transport/context.js';

/** Exact profile columns written by i/update; JSON columns remain their stored entity types. */
export type UserProfileUpdatePatch = Partial<Pick<MiUserProfile,
	| 'alwaysMarkNsfw'
	| 'autoAcceptFollowed'
	| 'followApprovalLocalSeconds'
	| 'followApprovalRemoteSeconds'
	| 'autoSensitive'
	| 'birthday'
	| 'carefulBot'
	| 'description'
	| 'emailNotificationTypes'
	| 'enableWordMute'
	| 'fields'
	| 'followedMessage'
	| 'followersVisibility'
	| 'followingVisibility'
	| 'hardMutedWords'
	| 'injectFeaturedNote'
	| 'lang'
	| 'location'
	| 'mutedInstances'
	| 'mutedWords'
	| 'noCrawle'
	| 'notificationRecieveConfig'
	| 'pinnedPageId'
	| 'preventAiLearning'
	| 'publicReactions'
	| 'receiveAnnouncementEmail'
	| 'verifiedLinks'
>>;

/** Preserve ordinary TypeORM calls without recursively treating stored JSON as ORM expressions. */
export type UserProfileUpdateRepository = Omit<UserProfilesRepository, 'update'> & {
	update(userId: string, patch: UserProfileUpdatePatch): Promise<import('typeorm').UpdateResult>;
};
import { iUpdateContract } from './update.contract.js';
import { requirePrincipal } from '@features/api/backend/transport/middleware.js';

import { toPackedUserDetailed } from '@features/users/backend/user.schema.js';
export interface IUpdateDependencies {
	config: Config;
	instanceMeta: MiMeta;
	usersRepository: UsersRepository;
	userProfilesRepository: UserProfileUpdateRepository;
	driveFilesRepository: DriveFilesRepository;
	pagesRepository: PagesRepository;
	userEntityService: UserEntityService;
	driveFileEntityService: DriveFileEntityService;
	globalEventService: GlobalEventPublishService;
	userFollowingService: UserFollowingService;
	accountUpdateService: AccountUpdateService;
	remoteUserResolveService: RemoteUserResolveService;
	apiLoggerService: ApiLoggerService;
	hashtagService: HashtagService;
	roleService: RoleService;
	cacheService: CacheService;
	httpRequestService: HttpRequestService;
	avatarDecorationService: AvatarDecorationService;
	utilityService: UtilityService;
}
export function createIUpdateProcedure(deps: IUpdateDependencies) {
	async function execute(ps: UsersInputs['i/update'], _user: MiLocalUser, token: ApiToken | null, _ip: string) {
		const user = await deps.usersRepository.findOneByOrFail({ id: _user.id });
		if (!isLocalUser(user)) throw new Error('Expected a local user');
		const isSecure = token == null;

		const updates: Partial<MiUser> = {};
		const profileUpdates: UserProfileUpdatePatch = {};

		const profile = await deps.userProfilesRepository.findOneByOrFail({ userId: user.id });
		let policies: RolePolicies | null = null;

		if (ps.name !== undefined) {
			if (ps.name === null) {
				updates.name = null;
			} else {
				const trimmedName = ps.name.trim();
				updates.name = trimmedName === '' ? null : trimmedName;
			}
		}
		if (ps.description !== undefined) profileUpdates.description = ps.description;
		if (ps.followedMessage !== undefined) profileUpdates.followedMessage = ps.followedMessage;
		if (ps.lang !== undefined) profileUpdates.lang = ps.lang;
		if (ps.location !== undefined) profileUpdates.location = ps.location;
		if (ps.birthday !== undefined) profileUpdates.birthday = ps.birthday;
		if (ps.followingVisibility !== undefined) profileUpdates.followingVisibility = ps.followingVisibility;
		if (ps.followersVisibility !== undefined) profileUpdates.followersVisibility = ps.followersVisibility;
		if (ps.chatScope !== undefined) updates.chatScope = ps.chatScope;

		function checkMuteWordCount(mutedWords: (string[] | string)[], limit: number) {
			const count = (arr: (string[] | string)[]) => {
				let length = 0;
				for (const item of arr) {
					if (typeof item === 'string') {
						length += item.length;
					} else if (Array.isArray(item)) {
						for (const subItem of item) {
							length += subItem.length;
						}
					}
				}
				return length;
			};
			const length = count(mutedWords);
			if (length > limit) {
				throw apiError(iUpdateErrors.tooManyMutedWords);
			}
		}

		function validateMuteWordRegex(mutedWords: (string[] | string)[]) {
			for (const mutedWord of mutedWords) {
				if (typeof mutedWord !== 'string') continue;

				const regexp = mutedWord.match(/^\/(.+)\/(.*)$/);
				if (!regexp) throw apiError(iUpdateErrors.invalidRegexp);

				try {
					new RE2(regexp[1], regexp[2]);
				} catch (_) {
					throw apiError(iUpdateErrors.invalidRegexp);
				}
			}
		}

		if (ps.mutedWords !== undefined) {
			policies ??= await deps.roleService.getUserPolicies(user.id);
			checkMuteWordCount(ps.mutedWords, policies.wordMuteLimit);
			validateMuteWordRegex(ps.mutedWords);

			profileUpdates.mutedWords = ps.mutedWords;
			profileUpdates.enableWordMute = ps.mutedWords.length > 0;
		}
		if (ps.hardMutedWords !== undefined) {
			policies ??= await deps.roleService.getUserPolicies(user.id);
			checkMuteWordCount(ps.hardMutedWords, policies.wordMuteLimit);
			validateMuteWordRegex(ps.hardMutedWords);
			profileUpdates.hardMutedWords = ps.hardMutedWords;
		}
		if (ps.mutedInstances !== undefined) profileUpdates.mutedInstances = ps.mutedInstances;
		if (ps.notificationRecieveConfig !== undefined) profileUpdates.notificationRecieveConfig = ps.notificationRecieveConfig;
		if (typeof ps.isLocked === 'boolean') updates.isLocked = ps.isLocked;
		if (typeof ps.isExplorable === 'boolean') updates.isExplorable = ps.isExplorable;
		if (typeof ps.hideOnlineStatus === 'boolean') updates.hideOnlineStatus = ps.hideOnlineStatus;
		if (typeof ps.publicReactions === 'boolean') profileUpdates.publicReactions = ps.publicReactions;
		if (typeof ps.isBot === 'boolean') updates.isBot = ps.isBot;
		if (typeof ps.carefulBot === 'boolean') profileUpdates.carefulBot = ps.carefulBot;
		if (typeof ps.autoAcceptFollowed === 'boolean') profileUpdates.autoAcceptFollowed = ps.autoAcceptFollowed;
		if (ps.followApprovalLocalSeconds !== undefined) profileUpdates.followApprovalLocalSeconds = ps.followApprovalLocalSeconds;
		if (ps.followApprovalRemoteSeconds !== undefined) profileUpdates.followApprovalRemoteSeconds = ps.followApprovalRemoteSeconds;
		if (typeof ps.noCrawle === 'boolean') profileUpdates.noCrawle = ps.noCrawle;
		if (typeof ps.preventAiLearning === 'boolean') profileUpdates.preventAiLearning = ps.preventAiLearning;
		if (typeof ps.requireSigninToViewContents === 'boolean') updates.requireSigninToViewContents = ps.requireSigninToViewContents;
		if ((typeof ps.makeNotesFollowersOnlyBefore === 'number') || (ps.makeNotesFollowersOnlyBefore === null)) updates.makeNotesFollowersOnlyBefore = ps.makeNotesFollowersOnlyBefore;
		if ((typeof ps.makeNotesHiddenBefore === 'number') || (ps.makeNotesHiddenBefore === null)) updates.makeNotesHiddenBefore = ps.makeNotesHiddenBefore;
		if (typeof ps.isCat === 'boolean') updates.isCat = ps.isCat;
		if (typeof ps.injectFeaturedNote === 'boolean') profileUpdates.injectFeaturedNote = ps.injectFeaturedNote;
		if (typeof ps.receiveAnnouncementEmail === 'boolean') profileUpdates.receiveAnnouncementEmail = ps.receiveAnnouncementEmail;
		if (typeof ps.alwaysMarkNsfw === 'boolean') {
			policies ??= await deps.roleService.getUserPolicies(user.id);
			if (policies.alwaysMarkNsfw) throw apiError(iUpdateErrors.restrictedByRole);
			profileUpdates.alwaysMarkNsfw = ps.alwaysMarkNsfw;
		}
		if (typeof ps.autoSensitive === 'boolean') profileUpdates.autoSensitive = ps.autoSensitive;
		if (ps.emailNotificationTypes !== undefined) profileUpdates.emailNotificationTypes = ps.emailNotificationTypes;

		if (ps.avatarId) {
			policies ??= await deps.roleService.getUserPolicies(user.id);
			if (!policies.canUpdateBioMedia) throw apiError(iUpdateErrors.restrictedByRole);

			const avatar = await deps.driveFilesRepository.findOneBy({ id: ps.avatarId });

			if (avatar == null || avatar.userId !== user.id) throw apiError(iUpdateErrors.noSuchAvatar);
			if (!avatar.type.startsWith('image/')) throw apiError(iUpdateErrors.avatarNotAnImage);
			if (avatar.isSensitive) throw apiError(iUpdateErrors.avatarIsSensitive);

			updates.avatarId = avatar.id;
			updates.avatarUrl = deps.driveFileEntityService.getPublicUrl(avatar, 'avatar');
			updates.avatarBlurhash = avatar.blurhash;
		} else if (ps.avatarId === null) {
			updates.avatarId = null;
			updates.avatarUrl = null;
			updates.avatarBlurhash = null;
		}

		if (ps.bannerId) {
			policies ??= await deps.roleService.getUserPolicies(user.id);
			if (!policies.canUpdateBioMedia) throw apiError(iUpdateErrors.restrictedByRole);

			const banner = await deps.driveFilesRepository.findOneBy({ id: ps.bannerId });

			if (banner == null || banner.userId !== user.id) throw apiError(iUpdateErrors.noSuchBanner);
			if (!banner.type.startsWith('image/')) throw apiError(iUpdateErrors.bannerNotAnImage);
			if (banner.isSensitive) throw apiError(iUpdateErrors.bannerIsSensitive);

			updates.bannerId = banner.id;
			updates.bannerUrl = deps.driveFileEntityService.getPublicUrl(banner);
			updates.bannerBlurhash = banner.blurhash;
		} else if (ps.bannerId === null) {
			updates.bannerId = null;
			updates.bannerUrl = null;
			updates.bannerBlurhash = null;
		}

		if (ps.avatarDecorations) {
			policies ??= await deps.roleService.getUserPolicies(user.id);
			const decorations = await deps.avatarDecorationService.getAll(true);
			const myRoles = await deps.roleService.getUserRoles(user.id);
			const allRoles = await deps.roleService.getRoles();
			const decorationIds = decorations
				.filter(d => d.roleIdsThatCanBeUsedThisDecoration.filter(roleId => allRoles.some(r => r.id === roleId)).length === 0 || myRoles.some(r => d.roleIdsThatCanBeUsedThisDecoration.includes(r.id)))
				.map(d => d.id);

			if (ps.avatarDecorations.length > policies.avatarDecorationLimit) throw apiError(iUpdateErrors.restrictedByRole);

			updates.avatarDecorations = ps.avatarDecorations.filter(d => decorationIds.includes(d.id)).map(d => ({
				id: d.id,
				angle: d.angle ?? 0,
				flipH: d.flipH ?? false,
				offsetX: d.offsetX ?? 0,
				offsetY: d.offsetY ?? 0,
			}));
		}

		if (ps.pinnedPageId) {
			const page = await deps.pagesRepository.findOneBy({ id: ps.pinnedPageId });

			if (page == null || page.userId !== user.id) throw apiError(iUpdateErrors.noSuchPage);

			profileUpdates.pinnedPageId = page.id;
		} else if (ps.pinnedPageId === null) {
			profileUpdates.pinnedPageId = null;
		}

		if (ps.fields) {
			const fields = normalizeProfileFields(ps.fields);
			if (!canSaveProfileFields(fields, profile.fields)) {
				throw apiError({
					code: 'INVALID_PARAM',
					message: 'New or changed profile fields must have a name of at most 256 characters and a value of at most 1500 characters.',
					id: '3d81ceae-475f-4600-b2a8-2bc116157532',
				});
			}
			profileUpdates.fields = fields;
		}

		if (ps.alsoKnownAs) {
			if (_user.movedToUri) {
				throw apiError({
					message: 'You have moved your account.',
					code: 'YOUR_ACCOUNT_MOVED',
					id: '56f20ec9-fd06-4fa5-841b-edd6d7d4fa31',
					status: 403,
				});
			}

			// Parse user's input into the old account
			const newAlsoKnownAs = new Set<string>();
			for (const line of ps.alsoKnownAs) {
				if (!line) throw apiError(iUpdateErrors.noSuchUser);
				const { username, host } = Acct.parse(line);

				// Retrieve the old account
				const knownAs = await deps.remoteUserResolveService.resolveUser(username, host).catch((e) => {
					deps.apiLoggerService.logger.warn(`failed to resolve dstination user: ${e}`);
					throw apiError(iUpdateErrors.noSuchUser);
				});
				if (knownAs.id === _user.id) throw apiError(iUpdateErrors.forbiddenToSetYourself);

				const toUrl = deps.userEntityService.getUserUri(knownAs);
				if (!toUrl) throw apiError(iUpdateErrors.uriNull);

				newAlsoKnownAs.add(toUrl);
			}

			updates.alsoKnownAs = newAlsoKnownAs.size > 0 ? Array.from(newAlsoKnownAs) : null;
		}

		//#region emojis/tags

		let emojis: string[] = [];
		let tags: string[] = [];

		const newName = updates.name === undefined ? user.name : updates.name;
		const newDescription = profileUpdates.description === undefined ? profile.description : profileUpdates.description;
		const newFields = profileUpdates.fields === undefined ? profile.fields : profileUpdates.fields;
		const newFollowedMessage = profileUpdates.followedMessage === undefined ? profile.followedMessage : profileUpdates.followedMessage;

		if (newName != null) {
			let hasProhibitedWords = false;
			if (!await deps.roleService.isModerator(user)) {
				hasProhibitedWords = deps.utilityService.isKeyWordIncluded(newName, deps.instanceMeta.prohibitedWordsForNameOfUser);
			}
			if (hasProhibitedWords) {
				throw apiError(iUpdateErrors.nameContainsProhibitedWords);
			}

			const tokens = mfm.parseSimple(newName);
			emojis = emojis.concat(extractCustomEmojisFromMfm(tokens));
		}

		if (newDescription != null) {
			const tokens = mfm.parse(newDescription);
			emojis = emojis.concat(extractCustomEmojisFromMfm(tokens));
			tags = extractHashtags(tokens).map(tag => normalizeTag(tag)).splice(0, 32);
		}

		emojis = emojis.concat(extractCustomEmojisFromProfileFields(newFields));

		if (newFollowedMessage != null) {
			const tokens = mfm.parse(newFollowedMessage);
			emojis = emojis.concat(extractCustomEmojisFromMfm(tokens));
		}

		updates.emojis = [...new Set(emojis)].slice(0, MAX_USER_EMOJIS);
		updates.tags = tags;

		// ハッシュタグ更新
		deps.hashtagService.updateUsertags(user, tags);
		//#endregion

		if (Object.keys(updates).length > 0) {
			await deps.usersRepository.update(user.id, updates);
			deps.globalEventService.publishInternalEvent('localUserUpdated', { id: user.id });
		}

		await deps.userProfilesRepository.update(user.id, {
			...profileUpdates,
			verifiedLinks: [],
		});

		const iObj = await deps.userEntityService.packSelf(user.id, {
			includeSecrets: isSecure,
		});

		const updatedProfile = await deps.userProfilesRepository.findOneByOrFail({ userId: user.id });

		deps.cacheService.userProfileCache.set(user.id, updatedProfile);

		// Publish meUpdated event
		deps.globalEventService.publishMainStream(user.id, 'meUpdated', iObj);

		// 鍵垢を解除したとき、溜まっていたフォローリクエストがあるならすべて承認
		if (user.isLocked && ps.isLocked === false) {
			await deps.userFollowingService.acceptAllFollowRequests(user);
		}

		// フォロワーにUpdateを配信
		deps.accountUpdateService.publishToFollowers(user.id);

		const urls = updatedProfile.fields.filter(x => x.value.startsWith('https://'));
		for (const url of urls) {
			verifyLink(url.value, user);
		}

		return iObj;
	}

	async function verifyLink(url: string, user: MiLocalUser) {
		if (!URL.canParse(url)) return;

		try {
			const res = await deps.httpRequestService.send(url, {
				method: 'GET',
				headers: {
					Accept: 'text/html, */*',
				},
				timeout: 5000,
			});

			const myLink = `${deps.config.url}/@${user.username}`;

			// 所有確認の根拠にするので、途中で打ち切らずに最後まで読めたページだけを対象にする
			// (途中切断・サイズ超過・深すぎるネストは throw される)
			const doc = await parseUntrustedHtmlStream(res.body ?? []);

			// a は rel="me" が無くてもよく、link は rel="me" が必要
			const verified = findOne(el =>
				el.attribs.href === myLink &&
				(el.name === 'a' || (el.name === 'link' && el.attribs.rel?.split(/\s+/).includes('me') === true)),
			doc) != null;

			if (verified) {
				await deps.userProfilesRepository.createQueryBuilder('profile').update()
					.where('userId = :userId', { userId: user.id })
					.set({
						verifiedLinks: () => 'array_append("verifiedLinks", :url)',
					})
					.setParameter('url', url)
					.execute();
			}
		} catch (_) {
			// なにもしない
		}
	}

	return createApiProcedure<MiLocalUser>()(iUpdateContract).use(requirePrincipal<MiLocalUser>())
		.handler(async ({ input, context }) => toPackedUserDetailed(await execute(input, context.principal, context.token, context.ip)));
}

function isLocalUser(user: MiUser): user is MiLocalUser { return user.host === null && user.uri === null; }
