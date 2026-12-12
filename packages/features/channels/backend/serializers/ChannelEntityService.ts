/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { In } from 'typeorm';
import type {
	ChannelFavoritesRepository,
	ChannelFollowingsRepository, ChannelMutingRepository,
	ChannelsRepository,
	DriveFilesRepository,
	MiDriveFile,
	MiNote,
	NotesRepository,
} from '@features/persistence/backend/repositories/models.js';
import type { Packed } from '@features/index/backend/packed.schema.js';
import type { MiUser } from '@features/users/backend/models/User.js';
import type { MiChannel } from '../models/Channel.js';
import { bindThis } from '@features/runtime/backend/decorators.js';
import type { IdService } from '@features/runtime/backend/services/IdService.js';
import type { DriveFileEntityService } from '@features/drive/backend/serializers/DriveFileEntityService.js';
import type { NoteEntityService } from '@features/notes/backend/serializers/NoteEntityService.js';
import { MAX_CHANNEL_PINNED_NOTES } from '../endpoints/channels/update.contract.js';

function getPinnedNoteIds(channel: MiChannel): string[] {
	// 上限の導入前に保存されたチャンネルでは、ピン留めされたノートの件数が上限を超えている場合がある。
	return [...new Set(channel.pinnedNoteIds.slice(0, MAX_CHANNEL_PINNED_NOTES))];
}

export class ChannelEntityService {
	constructor(
		private channelsRepository: ChannelsRepository,
		private channelFollowingsRepository: ChannelFollowingsRepository,
		private channelFavoritesRepository: ChannelFavoritesRepository,
		private channelMutingRepository: ChannelMutingRepository,
		private notesRepository: NotesRepository,
		private driveFilesRepository: DriveFilesRepository,
		private noteEntityService: Pick<NoteEntityService, 'packMany'>,
		private driveFileEntityService: Pick<DriveFileEntityService, 'getPublicUrl'>,
		private idService: Pick<IdService, 'parse'>,
	) {
	}

	@bindThis
	public async pack(
		src: MiChannel['id'] | MiChannel,
		me?: { id: MiUser['id'] } | null | undefined,
		detailed?: boolean,
		opts?: {
			bannerFiles?: Map<MiDriveFile['id'], MiDriveFile>;
			followings?: Set<MiChannel['id']>;
			favorites?: Set<MiChannel['id']>;
			muting?: Set<MiChannel['id']>;
			pinnedNotes?: Map<MiNote['id'], MiNote>;
		},
	): Promise<Packed<'Channel'>> {
		const channel = typeof src === 'object' ? src : await this.channelsRepository.findOneByOrFail({ id: src });

		let bannerFile: MiDriveFile | null = null;
		if (channel.bannerId) {
			bannerFile = opts?.bannerFiles?.get(channel.bannerId)
				?? await this.driveFilesRepository.findOneByOrFail({ id: channel.bannerId });
		}

		let isFollowing = false;
		let isFavorited = false;
		let isMuting = false;
		if (me) {
			isFollowing = opts?.followings?.has(channel.id) ?? await this.channelFollowingsRepository.exists({
				where: {
					followerId: me.id,
					followeeId: channel.id,
				},
			});

			isFavorited = opts?.favorites?.has(channel.id) ?? await this.channelFavoritesRepository.exists({
				where: {
					userId: me.id,
					channelId: channel.id,
				},
			});

			isMuting = opts?.muting?.has(channel.id) ?? await this.channelMutingRepository.exists({
				where: {
					userId: me.id,
					channelId: channel.id,
				},
			});
		}

		const pinnedNoteIds = getPinnedNoteIds(channel);
		let pinnedNotes: Packed<'Note'>[] | undefined;
		if (detailed) {
			const notesById = opts?.pinnedNotes ?? new Map(
				(pinnedNoteIds.length > 0 ? await this.notesRepository.findBy({ id: In(pinnedNoteIds) }) : [])
					.map(note => [note.id, note]),
			);
			const orderedNotes = pinnedNoteIds.map(id => notesById.get(id)).filter(note => note != null);
			const packedById = new Map((await this.noteEntityService.packMany(orderedNotes, me)).map(note => [note.id, note]));
			pinnedNotes = pinnedNoteIds.map(id => packedById.get(id)).filter(note => note != null);
		}

		return {
			id: channel.id,
			createdAt: this.idService.parse(channel.id).date.toISOString(),
			lastNotedAt: channel.lastNotedAt ? channel.lastNotedAt.toISOString() : null,
			name: channel.name,
			description: channel.description,
			userId: channel.userId,
			bannerUrl: bannerFile ? this.driveFileEntityService.getPublicUrl(bannerFile) : null,
			bannerId: channel.bannerId,
			pinnedNoteIds,
			color: channel.color,
			isArchived: channel.isArchived,
			usersCount: channel.usersCount,
			notesCount: channel.notesCount,
			isSensitive: channel.isSensitive,
			allowRenoteToExternal: channel.allowRenoteToExternal,

			...(me ? {
				isFollowing,
				isFavorited,
				isMuting,
				hasUnreadNote: false, // 後方互換性のため
			} : {}),

			...(pinnedNotes !== undefined ? { pinnedNotes } : {}),
		};
	}

	@bindThis
	public async packMany(
		src: MiChannel['id'][] | MiChannel[],
		me?: { id: MiUser['id'] } | null | undefined,
		detailed?: boolean,
	): Promise<Packed<'Channel'>[]> {
		// IDのみの要素がある場合、DBからオブジェクトを取得して補う
		const channels = src.filter(it => typeof it === 'object') as MiChannel[];
		channels.push(
			...(await this.channelsRepository.find({
				where: {
					id: In(src.filter(it => typeof it !== 'object') as MiChannel['id'][]),
				},
			})),
		);
		channels.sort((a, b) => a.id.localeCompare(b.id));

		const bannerFiles = await this.driveFilesRepository
			.findBy({
				id: In(channels.map(it => it.bannerId).filter(it => it != null)),
			})
			.then(it => new Map(it.map(it => [it.id, it])));

		const followings = me
			? await this.channelFollowingsRepository
				.findBy({
					followerId: me.id,
					followeeId: In(channels.map(it => it.id)),
				})
				.then(it => new Set(it.map(it => it.followeeId)))
			: new Set<MiChannel['id']>();

		const favorites = me
			? await this.channelFavoritesRepository
				.findBy({
					userId: me.id,
					channelId: In(channels.map(it => it.id)),
				})
				.then(it => new Set(it.map(it => it.channelId)))
			: new Set<MiChannel['id']>();

		const muting = me
			? await this.channelMutingRepository
				.findBy({
					userId: me.id,
					channelId: In(channels.map(it => it.id)),
				})
				.then(it => new Set(it.map(it => it.channelId)))
			: new Set<MiChannel['id']>();

		const pinnedNoteIds = detailed ? [...new Set(channels.flatMap(getPinnedNoteIds))] : [];
		const pinnedNotes = pinnedNoteIds.length > 0
			? await this.notesRepository.find({ where: { id: In(pinnedNoteIds) } })
				.then(notes => new Map(notes.map(note => [note.id, note])))
			: undefined;

		return Promise.all(channels.map(it => this.pack(it, me, detailed, {
			bannerFiles,
			followings,
			favorites,
			muting,
			pinnedNotes,
		})));
	}
}
