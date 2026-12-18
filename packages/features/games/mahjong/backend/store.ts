/*
 * SPDX-FileCopyrightText: misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { randomUUID } from 'node:crypto';
import { In, IsNull } from 'typeorm';
import { MiUser } from '@features/users/backend/models/User.js';
import { MiBlocking } from '@features/relationships/backend/models/Blocking.js';
import { MiMahjongRoom } from './models/MahjongRoom.js';
import { cancelRoom, createRoom, expireRoom, projectRoom, readyRoom, RoomError, submitRoom } from './room.js';
import type { DataSource } from 'typeorm';
import { defaultTimeControl } from '../shared/rules.js';
import { roomListPageSize } from '../shared/view.schema.js';
import type { TimeControl } from '../shared/view.schema.js';
import type { Four } from './reply-gate.js';

export class MahjongStore {
	constructor(private readonly db: DataSource) {}

	async create(user: string, invitees: string[], timeControl?: TimeControl, requestId?: string) {
		const createRequestId = requestId?.toLowerCase();
		if (invitees.length !== 3) throw new RoomError('INVALID_ACTION');
		const users: Four<string> = [user, invitees[0], invitees[1], invitees[2]];
		if (new Set(users).size !== 4) throw new RoomError('INVALID_ACTION');
		return this.db.transaction(async manager => {
			// Serialize per-owner room creation, including across backend workers.
			await manager.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`mahjong:create:${user}`]);
			const repo = manager.getRepository(MiMahjongRoom);
			if (createRequestId) {
				const existing = await repo.createQueryBuilder('room')
					.where(`room."ownerId" = :user AND room.state->>'createRequestId' = :createRequestId`, { user, createRequestId })
					.getOne();
				if (existing) {
					if (existing.userIds.some((id, i) => id !== users[i])
						|| (existing.state.timeControl ?? defaultTimeControl) !== (timeControl ?? defaultTimeControl)) throw new RoomError('INVALID_ACTION');
					return projectRoom(existing.id, existing.state, user, Date.now());
				}
			}
			const local = await manager.getRepository(MiUser).countBy({ id: In([...users]), host: IsNull(), isSuspended: false, isDeleted: false });
			if (local !== 4) throw new RoomError('INVALID_ACTION');
			// Check only blocks involving the inviter so invitation creation cannot act as an oracle
			// for private block relationships between invitees.
			const blocked = await manager.getRepository(MiBlocking).countBy([
				{ blockerId: user, blockeeId: In(invitees) },
				{ blockerId: In(invitees), blockeeId: user },
			]);
			if (blocked) throw new RoomError('INVALID_ACTION');
			if (await repo.countBy({ ownerId: user, status: In(['waiting', 'playing']) }) >= 3) throw new RoomError('ROOM_LIMIT');
			const now = Date.now();
			const row = repo.create({ id: randomUUID(), ownerId: user, userIds: [...users], createdAt: new Date(now), updatedAt: new Date(now), status: 'waiting', state: createRoom(users, timeControl) });
			if (createRequestId) row.state.createRequestId = createRequestId;
			await repo.insert(row);
			return projectRoom(row.id, row.state, user, now);
		});
	}

	async list(user: string, offset = 0) {
		const rows = await this.db.getRepository(MiMahjongRoom).createQueryBuilder('room')
			.select(['room.id', 'room.userIds', 'room.status', 'room.createdAt'])
			.where('room."userIds" @> ARRAY[:user]::varchar[]', { user })
			// Keep occupied creator slots reachable and favor ongoing games over untouched invitations.
			.orderBy(`CASE WHEN room."ownerId" = :user AND room.status IN ('waiting', 'playing') THEN 0
				WHEN room.status = 'playing' THEN 1 WHEN room.status = 'waiting' THEN 2 ELSE 3 END`, 'ASC')
			.addOrderBy('room.createdAt', 'DESC')
			.addOrderBy('room.id', 'DESC').skip(offset).take(roomListPageSize).getMany();
		return rows.map(row => ({ id: row.id, users: row.userIds, status: row.status, createdAt: row.createdAt.toISOString() }));
	}

	async access(user: string, id: string, operation: 'show' | 'ready' | 'decline' | 'abort' | 'submit', input?: { phaseId: string; actionId: string; requestId: string }) {
		return this.db.transaction(async manager => {
			const repo = manager.getRepository(MiMahjongRoom);
			const row = await repo.createQueryBuilder('room').where('room.id = :id AND :user = ANY(room."userIds")', { id, user })
				.setLock('pessimistic_write').getOne();
			if (!row) throw new RoomError('NO_SUCH_ROOM');
			if (row.state.version !== '9k-invite-v1') throw new Error('Unsupported mahjong rule version');
			const expiryCheckedAt = Date.now();
			let actionTime = expiryCheckedAt;
			const before = row.state.revision;
			// Timeouts are system decisions, processed before a participant's next request.
			// A disconnected room consumes no background timers; a newly opened phase gets a full deadline.
			// Explicit cancellation must not advance a timed-out hand first.
			if (operation !== 'decline' && operation !== 'abort') expireRoom(row.state, expiryCheckedAt);
			let rejected: RoomError | null = null;
			try {
				if (operation === 'ready' && row.state.status === 'waiting') {
					const others = row.userIds.filter(member => member !== user);
					const starting = row.state.ready.every((ready, index) => ready || row.state.users[index] === user);
					// Recheck all pairs under the room lock before moving to playing; never identify the pair.
					const blocked = await manager.getRepository(MiBlocking).countBy(starting
						? { blockerId: In(row.userIds), blockeeId: In(row.userIds) }
						: [{ blockerId: user, blockeeId: In(others) }, { blockerId: In(others), blockeeId: user }]);
					if (blocked) throw new RoomError('INVALID_ACTION');
					actionTime = Date.now();
					readyRoom(row.state, user, actionTime);
				}
				if (operation === 'decline' || operation === 'abort') cancelRoom(row.state, user, operation === 'decline' ? 'waiting' : 'playing');
				if (operation === 'submit' && input) submitRoom(row.state, user, input.phaseId, input.actionId, input.requestId, actionTime);
			} catch (error) {
				if (!(error instanceof RoomError)) throw error;
				rejected = error;
			}
			if (row.state.revision !== before) await repo.update(row.id, { state: row.state, status: row.state.status, updatedAt: new Date(actionTime) });
			return { view: projectRoom(row.id, row.state, user, actionTime), rejected };
		}).then(({ view, rejected }) => { if (rejected) throw rejected; return view; });
	}
}
