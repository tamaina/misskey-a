/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

process.env.NODE_ENV = 'test';

import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { In } from 'typeorm';
import type { Mocked } from 'vitest';
import { Test } from '@nestjs/testing';
import { setTimeout } from 'node:timers/promises';
import type { TestingModule } from '@nestjs/testing';
import { GlobalModule } from '@features/boot/backend/assembly/GlobalModule.js';
import { UserSuspendService } from '@features/moderation/backend/services/UserSuspendService.js';
import {
	MiFollowing,
	MiUser,
	FollowingsRepository,
	FollowRequestsRepository,
	UsersRepository,
} from '@features/persistence/backend/repositories/models.js';
import { DI } from '@/di-symbols.js';
import { UserEntityService } from '@features/users/backend/serializers/UserEntityService.js';
import { QueueService } from '@features/runtime/backend/services/QueueService.js';
import { GlobalEventPublishService } from '@features/runtime/backend/services/GlobalEventPublishService.js';
import { ApRendererService } from '@features/federation/backend/services/ApRendererService.js';
import { ModerationLogService } from '@features/moderation/backend/services/ModerationLogService.js';
import { AccountUpdateService } from '@features/users/backend/services/AccountUpdateService.js';
import { secureRndstr } from '@features/auth/backend/utility/secure-rndstr.js';
import { randomString } from '../utils.js';
import { ApDeliverManagerService } from '@features/federation/backend/services/ApDeliverManagerService.js';
import { UserKeypairService } from '@features/federation/backend/services/UserKeypairService.js';
import { RelayService } from '@features/federation/backend/services/RelayService.js';
import { ApLoggerService } from '@features/federation/backend/services/ApLoggerService.js';

function genHost() {
	return randomString() + '.example.com';
}

describe('UserSuspendService', () => {
	let app: TestingModule;
	let userSuspendService: UserSuspendService;
	let usersRepository: UsersRepository;
	let followingsRepository: FollowingsRepository;
	let followRequestsRepository: FollowRequestsRepository;
	let userEntityService: Mocked<UserEntityService>;
	let queueService: Mocked<QueueService>;
	let globalEventService: Mocked<GlobalEventPublishService>;
	let apRendererService: Mocked<ApRendererService>;
	let moderationLogService: Mocked<ModerationLogService>;
	const createdUserIds: string[] = [];

	async function createUser(data: Partial<MiUser> = {}): Promise<MiUser> {
		const user = {
			id: secureRndstr(16),
			username: secureRndstr(16),
			usernameLower: secureRndstr(16).toLowerCase(),
			host: null,
			isSuspended: false, isDeleted: false,
			isRemoteSuspended: false,
			...data,
		} as MiUser;

		await usersRepository.insert(user);
		createdUserIds.push(user.id);
		return user;
	}

	async function createFollowing(follower: MiUser, followee: MiUser, data: Partial<MiFollowing> = {}): Promise<MiFollowing> {
		const following = {
			id: secureRndstr(16),
			followerId: follower.id,
			followeeId: followee.id,
			isFollowerSuspended: false,
			isFollowerHibernated: false,
			withReplies: false,
			notify: null,
			followerHost: follower.host,
			followerInbox: null,
			followerSharedInbox: null,
			followeeHost: followee.host,
			followeeInbox: null,
			followeeSharedInbox: null,
			...data,
		} as MiFollowing;

		await followingsRepository.insert(following);
		return following;
	}

	beforeAll(async () => {
		app = await Test.createTestingModule({
			imports: [GlobalModule],
			providers: [
				UserSuspendService,
				AccountUpdateService,
				ApDeliverManagerService,
				{
					provide: UserKeypairService,
					useValue: {
						refreshAndPrepareEd25519KeyPair: vi.fn<UserKeypairService['refreshAndPrepareEd25519KeyPair']>().mockResolvedValue(undefined),
					},
				},
				{
					provide: UserEntityService,
					useFactory: () => ({
						isLocalUser: vi.fn(),
						genLocalUserUri: vi.fn(),
					}),
				},
				{
					provide: QueueService,
					useFactory: () => ({
						deliverMany: vi.fn(),
						deliver: vi.fn(),
					}),
				},
				{
					provide: GlobalEventPublishService,
					useFactory: () => ({
						publishInternalEvent: vi.fn(),
					}),
				},
				{
					provide: ModerationLogService,
					useFactory: () => ({
						log: vi.fn(),
					}),
				},
				{
					provide: RelayService,
					useFactory: () => ({
						deliverToRelays: vi.fn(),
					}),
				},
				{
					provide: ApRendererService,
					useFactory: () => ({
						renderDelete: vi.fn(),
						renderUndo: vi.fn(),
						renderPerson: vi.fn(),
						renderUpdate: vi.fn(),
						addContext: vi.fn(),
					}),
				},
				{
					provide: ApLoggerService,
					useFactory: () => ({
						logger: {
							createSubLogger: vi.fn().mockReturnValue({
								info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn(),
							}),
						},
					}),
				},
			],
		}).compile();

		app.enableShutdownHooks();

		userSuspendService = app.get<UserSuspendService>(UserSuspendService);
		usersRepository = app.get<UsersRepository>(DI.usersRepository);
		followingsRepository = app.get<FollowingsRepository>(DI.followingsRepository);
		followRequestsRepository = app.get<FollowRequestsRepository>(DI.followRequestsRepository);
		userEntityService = app.get<UserEntityService>(UserEntityService) as Mocked<UserEntityService>;
		queueService = app.get<QueueService>(QueueService) as Mocked<QueueService>;
		globalEventService = app.get<GlobalEventPublishService>(GlobalEventPublishService) as Mocked<GlobalEventPublishService>;
		apRendererService = app.get<ApRendererService>(ApRendererService) as Mocked<ApRendererService>;
		moderationLogService = app.get<ModerationLogService>(ModerationLogService) as Mocked<ModerationLogService>;
	});

	beforeEach(() => {
		vi.clearAllMocks();
		userEntityService.isLocalUser.mockReturnValue(false);
	});

	afterAll(async () => {
		await followingsRepository.delete([{ followerId: In(createdUserIds) }, { followeeId: In(createdUserIds) }]);
		await usersRepository.delete({ id: In(createdUserIds) });
		await app.close();
	});

	describe('suspend', () => {
		test('should suspend user and update database', async () => {
			const user = await createUser();
			const moderator = await createUser();

			await userSuspendService.suspend(user, moderator);

			// ユーザーが凍結されているかチェック
			const suspendedUser = await usersRepository.findOneBy({ id: user.id });
			expect(suspendedUser?.isSuspended).toBe(true);

			// モデレーションログが記録されているかチェック
			expect(moderationLogService.log).toHaveBeenCalledWith(moderator, 'suspend', {
				userId: user.id,
				userUsername: user.username,
				userHost: user.host,
			});
		});

		test('should mark follower relationships as suspended', async () => {
			const user = await createUser();
			const followee1 = await createUser();
			const followee2 = await createUser();
			const moderator = await createUser();

			// ユーザーがフォローしている関係を作成
			await createFollowing(user, followee1);
			await createFollowing(user, followee2);

			await userSuspendService.suspend(user, moderator);
			await setTimeout(250);

			// フォロー関係が論理削除されているかチェック
			const followings = await followingsRepository.find({
				where: { followerId: user.id },
			});

			expect(followings).toHaveLength(2);
			followings.forEach(following => {
				expect(following.isFollowerSuspended).toBe(true);
			});
		});

		test('should publish internal event for suspension', async () => {
			const user = await createUser();
			const moderator = await createUser();

			await userSuspendService.suspend(user, moderator);
			await setTimeout(250);

			// 内部イベントが発行されているかチェック（非同期処理のため少し待つ）
			await setTimeout(100);

			expect(globalEventService.publishInternalEvent).toHaveBeenCalledWith(
				'userChangeSuspendedState',
				{ id: user.id, isSuspended: true },
			);
		});
	});

	describe('unsuspend', () => {
		test('should unsuspend user and update database', async () => {
			const user = await createUser({ isSuspended: true });
			const moderator = await createUser();

			await userSuspendService.unsuspend(user, moderator);
			await setTimeout(250);

			// ユーザーの凍結が解除されているかチェック
			const unsuspendedUser = await usersRepository.findOneBy({ id: user.id });
			expect(unsuspendedUser?.isSuspended).toBe(false);

			// モデレーションログが記録されているかチェック
			expect(moderationLogService.log).toHaveBeenCalledWith(moderator, 'unsuspend', {
				userId: user.id,
				userUsername: user.username,
				userHost: user.host,
			});
		});

		test('should restore follower relationships', async () => {
			const user = await createUser({ isSuspended: true });
			const followee1 = await createUser();
			const followee2 = await createUser();
			const moderator = await createUser();

			// 凍結状態のフォロー関係を作成
			await createFollowing(user, followee1, { isFollowerSuspended: true });
			await createFollowing(user, followee2, { isFollowerSuspended: true });

			await userSuspendService.unsuspend(user, moderator);
			await setTimeout(250);

			// フォロー関係が復元されているかチェック
			const followings = await followingsRepository.find({
				where: { followerId: user.id },
			});

			expect(followings).toHaveLength(2);
			followings.forEach(following => {
				expect(following.isFollowerSuspended).toBe(false);
			});
		});

		test('should publish internal event for unsuspension', async () => {
			const user = await createUser({ isSuspended: true });
			const moderator = await createUser();

			await userSuspendService.unsuspend(user, moderator);
			await setTimeout(250);

			// 内部イベントが発行されているかチェック（非同期処理のため少し待つ）
			await setTimeout(100);

			expect(globalEventService.publishInternalEvent).toHaveBeenCalledWith(
				'userChangeSuspendedState',
				{ id: user.id, isSuspended: false },
			);
		});
	});

	describe('integration test: suspend and unsuspend cycle', () => {
		test('should preserve follow relationships through suspend/unsuspend cycle', async () => {
			const user = await createUser();
			const followee1 = await createUser();
			const followee2 = await createUser();
			const moderator = await createUser();

			// 初期のフォロー関係を作成
			await createFollowing(user, followee1);
			await createFollowing(user, followee2);

			// 初期状態の確認
			let followings = await followingsRepository.find({
				where: { followerId: user.id },
			});
			expect(followings).toHaveLength(2);
			followings.forEach(following => {
				expect(following.isFollowerSuspended).toBe(false);
			});

			// 凍結
			await userSuspendService.suspend(user, moderator);
			await setTimeout(250);

			// 凍結後の状態確認
			followings = await followingsRepository.find({
				where: { followerId: user.id },
			});
			expect(followings).toHaveLength(2);
			followings.forEach(following => {
				expect(following.isFollowerSuspended).toBe(true);
			});

			// 凍結解除
			const suspendedUser = await usersRepository.findOneByOrFail({ id: user.id });
			await userSuspendService.unsuspend(suspendedUser, moderator);
			await setTimeout(250);

			// 凍結解除後の状態確認
			followings = await followingsRepository.find({
				where: { followerId: user.id },
			});
			expect(followings).toHaveLength(2);
			followings.forEach(following => {
				expect(following.isFollowerSuspended).toBe(false);
			});
		});
	});

	describe('ActivityPub delivery', () => {
		test('should deliver Update Person activity on suspend of local user', async () => {
			const localUser = await createUser({ host: null });
			const moderator = await createUser();

			userEntityService.isLocalUser.mockReturnValue(true);
			userEntityService.genLocalUserUri.mockReturnValue(`https://example.com/users/${localUser.id}`);
			apRendererService.renderPerson.mockResolvedValue({ type: 'Person' } as any);
			apRendererService.renderUpdate.mockReturnValue({ type: 'Update' } as any);
			apRendererService.addContext.mockReturnValue({ '@context': '...', type: 'Update' } as any);

			await userSuspendService.suspend(localUser, moderator);
			await vi.waitFor(() => expect(queueService.deliverMany).toHaveBeenCalledWith(
				{ id: localUser.id }, expect.objectContaining({ type: 'Update' }), expect.any(Map), true,
			));

			// ActivityPub配信が呼ばれているかチェック
			expect(userEntityService.isLocalUser).toHaveBeenCalledWith(expect.objectContaining({ id: localUser.id, host: null }));
			expect(apRendererService.renderPerson).toHaveBeenCalled();
			expect(apRendererService.renderUpdate).toHaveBeenCalled();
			expect(apRendererService.renderDelete).not.toHaveBeenCalled();
			expect(apRendererService.addContext).toHaveBeenCalled();
			expect(apRendererService.renderPerson).toHaveBeenCalledWith(expect.objectContaining({ id: localUser.id, isSuspended: true }));
		});

		test('should deliver Update Person activity on unsuspend of local user', async () => {
			const localUser = await createUser({ host: null, isSuspended: true });
			const moderator = await createUser();

			userEntityService.isLocalUser.mockReturnValue(true);
			userEntityService.genLocalUserUri.mockReturnValue(`https://example.com/users/${localUser.id}`);
			apRendererService.renderPerson.mockResolvedValue({ type: 'Person' } as any);
			apRendererService.renderUpdate.mockReturnValue({ type: 'Update' } as any);

			apRendererService.addContext.mockReturnValue({ '@context': '...', type: 'Update' } as any);

			await userSuspendService.unsuspend(localUser, moderator);
			await vi.waitFor(() => expect(queueService.deliverMany).toHaveBeenCalledWith(
				{ id: localUser.id }, expect.objectContaining({ type: 'Update' }), expect.any(Map), true,
			));

			// ActivityPub配信が呼ばれているかチェック
			expect(userEntityService.isLocalUser).toHaveBeenCalledWith(expect.objectContaining({ id: localUser.id, host: null }));
			expect(apRendererService.renderPerson).toHaveBeenCalled();
			expect(apRendererService.renderUpdate).toHaveBeenCalled();
			expect(apRendererService.renderDelete).not.toHaveBeenCalled();
			expect(apRendererService.renderUndo).not.toHaveBeenCalled();
			expect(apRendererService.addContext).toHaveBeenCalled();
			expect(apRendererService.renderPerson).toHaveBeenCalledWith(expect.objectContaining({ id: localUser.id, isSuspended: false }));
		});

		test('should not deliver any activity on suspend of remote user', async () => {
			const remoteUser = await createUser({ host: 'remote.example.com' });
			const moderator = await createUser();

			userEntityService.isLocalUser.mockReturnValue(false);

			await userSuspendService.suspend(remoteUser, moderator);
			await setTimeout(250);

			// ActivityPub配信が呼ばれていないことをチェック
			expect(userEntityService.isLocalUser).toHaveBeenCalledWith(remoteUser);
			expect(apRendererService.renderDelete).not.toHaveBeenCalled();
			expect(queueService.deliver).not.toHaveBeenCalled();
			expect(queueService.deliverMany).not.toHaveBeenCalled();
		});
	});

	describe('remote user suspension', () => {
		test('should suspend remote user without AP delivery', async () => {
			const remoteUser = await createUser({ host: genHost() });
			const moderator = await createUser();

			await userSuspendService.suspend(remoteUser, moderator);
			await setTimeout(250);

			// ユーザーが凍結されているかチェック
			const suspendedUser = await usersRepository.findOneBy({ id: remoteUser.id });
			expect(suspendedUser?.isSuspended).toBe(true);

			// モデレーションログが記録されているかチェック
			expect(moderationLogService.log).toHaveBeenCalledWith(moderator, 'suspend', {
				userId: remoteUser.id,
				userUsername: remoteUser.username,
				userHost: remoteUser.host,
			});

			// ActivityPub配信が呼ばれていないことを確認
			expect(queueService.deliver).not.toHaveBeenCalled();
			expect(queueService.deliverMany).not.toHaveBeenCalled();
		});
	});

	describe('remote user unsuspension', () => {
		test('should unsuspend remote user without AP delivery', async () => {
			const remoteUser = await createUser({ host: genHost(), isSuspended: true });
			const moderator = await createUser();

			await userSuspendService.unsuspend(remoteUser, moderator);

			await setTimeout(250);

			// ユーザーの凍結が解除されているかチェック
			const unsuspendedUser = await usersRepository.findOneBy({ id: remoteUser.id });
			expect(unsuspendedUser?.isSuspended).toBe(false);

			// モデレーションログが記録されているかチェック
			expect(moderationLogService.log).toHaveBeenCalledWith(moderator, 'unsuspend', {
				userId: remoteUser.id,
				userUsername: remoteUser.username,
				userHost: remoteUser.host,
			});

			// ActivityPub配信が呼ばれていないことを確認
			expect(queueService.deliver).not.toHaveBeenCalled();
			expect(queueService.deliverMany).not.toHaveBeenCalled();
		});
	});
	describe('remote suspension flags and events', () => {
		test('repeated remote suspension reconciles rows without duplicate events or request deletion', async () => {
			const actor = await createUser({ host: genHost() });
			const target = await createUser();
			if (actor.host == null) throw new Error('remote fixture required');
			const remote = { id: actor.id, host: actor.host };
			const following = await createFollowing(actor, target);
			const deleteRequests = vi.spyOn(followRequestsRepository, 'delete');
			try {
				await userSuspendService.suspendFromRemote(remote);
				await vi.waitFor(() => expect(globalEventService.publishInternalEvent).toHaveBeenCalledWith('userChangeSuspendedState', { id: actor.id, isRemoteSuspended: true }));
				await followingsRepository.update(following.id, { isFollowerSuspended: false });
				await userSuspendService.suspendFromRemote(remote);
				expect((await followingsRepository.findOneByOrFail({ id: following.id })).isFollowerSuspended).toBe(true);
				expect(globalEventService.publishInternalEvent).toHaveBeenCalledTimes(1);
				expect(deleteRequests).not.toHaveBeenCalled();
				expect(moderationLogService.log).not.toHaveBeenCalled();
				expect(queueService.deliverMany).not.toHaveBeenCalled();
				await userSuspendService.unsuspendFromRemote(remote);
				await userSuspendService.unsuspendFromRemote(remote);
				expect((await usersRepository.findOneByOrFail({ id: actor.id })).isRemoteSuspended).toBe(false);
				expect(globalEventService.publishInternalEvent).toHaveBeenCalledTimes(2);
			} finally { deleteRequests.mockRestore(); }
		});

		test('missing IDs and spoofed local-row actors have no remote suspension side effects', async () => {
			const local = await createUser();
			for (const id of [secureRndstr(16), local.id]) {
				await userSuspendService.suspendFromRemote({ id, host: genHost() });
				await userSuspendService.unsuspendFromRemote({ id, host: genHost() });
			}
			expect((await usersRepository.findOneByOrFail({ id: local.id })).isRemoteSuspended).toBe(false);
			expect(globalEventService.publishInternalEvent).not.toHaveBeenCalled();
			expect(moderationLogService.log).not.toHaveBeenCalled();
		});
	});
});
