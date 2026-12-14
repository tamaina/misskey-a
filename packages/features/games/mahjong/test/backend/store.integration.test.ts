/*
 * SPDX-FileCopyrightText: misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { DataSource } from 'typeorm';
import { call } from '@orpc/server';
import { mockDeep } from 'vitest-mock-extended';
import { entities } from '@features/persistence/backend/postgres.js';
import { testContext } from '@features/auth/test/backend/native-context.js';
import { Mahjong1794828000000 } from '../../../../../backend/migration/1794828000000-mahjong.js';
import { MahjongRoomMemberIndex1795320000318 } from '../../../../../backend/migration/1795320000318-MahjongRoomMemberIndex.js';
import { MahjongStore } from '../../backend/store.js';
import { MiMahjongRoom } from '../../backend/models/MahjongRoom.js';
import { createMahjongProcedures } from '../../backend/endpoints/mahjong.js';
import type { MiLocalUser } from '@features/users/backend/models/User.js';

const socket = process.env.MAHJONG_TEST_SOCKET;
const users = ['alice', 'bob', 'carol', 'dave'];
describe.skipIf(!socket)('isolated PostgreSQL mahjong transport and concurrency', () => {
	const db = new DataSource({
		type: 'postgres', host: socket, port: 55473, username: 'mahjong', database: 'postgres', entities, synchronize: false,
		migrations: [Mahjong1794828000000, MahjongRoomMemberIndex1795320000318],
		migrationsTransactionMode: process.env.MISSKEY_MIGRATION_CREATE_INDEX_CONCURRENTLY === '1' ? 'each' : 'all',
	});
	const store = new MahjongStore(db);
	beforeAll(async () => {
		await db.initialize();
		await db.query('CREATE TABLE "user" (id varchar(32) PRIMARY KEY, host varchar NULL, "isSuspended" boolean NOT NULL DEFAULT false, "isDeleted" boolean NOT NULL DEFAULT false)');
		await db.query('CREATE TABLE blocking (id varchar PRIMARY KEY, "blockerId" varchar, "blockeeId" varchar)');
		expect(await db.runMigrations()).toHaveLength(2);
		await db.undoLastMigration();
		expect(await db.query('SELECT to_regclass($1) AS index_name', ['"IDX_mahjong_room_user_ids_gin"'])).toEqual([{ index_name: null }]);
		await db.undoLastMigration();
		expect(await db.runMigrations()).toHaveLength(2);
	});
	afterAll(async () => { if (db.isInitialized) await db.destroy(); });
	beforeEach(async () => {
		await db.query('TRUNCATE "user", mahjong_room, blocking CASCADE');
		for (const id of [...users, 'outsider']) await db.query('INSERT INTO "user" (id) VALUES ($1)', [id]);
	});

	async function start() {
		const room = await store.create(users[0], users.slice(1));
		await Promise.all(users.map(user => store.access(user, room.id, 'ready')));
		return store.access(users[0], room.id, 'show');
	}

	test('migration up/down/up, invitation checks, nonmembers and creation quota', async () => {
		await expect(store.create('alice', ['alice', 'bob', 'carol'])).rejects.toThrow('INVALID_ACTION');
		await db.query('INSERT INTO blocking VALUES ($1, $2, $3)', ['b', 'bob', 'alice']);
		await expect(store.create('alice', users.slice(1))).rejects.toThrow('INVALID_ACTION');
		await db.query('DELETE FROM blocking');
		// A private block between two invitees must not fail room creation for an unrelated inviter,
		// while blocking readiness for the involved participants.
		await db.query('INSERT INTO blocking VALUES ($1, $2, $3)', ['b2', 'bob', 'carol']);
		const thirdPartyBlockRoom = await store.create('alice', users.slice(1));
		await expect(store.access('bob', thirdPartyBlockRoom.id, 'ready')).rejects.toThrow('INVALID_ACTION');
		await expect(store.access('carol', thirdPartyBlockRoom.id, 'ready')).rejects.toThrow('INVALID_ACTION');
		await store.access('alice', thirdPartyBlockRoom.id, 'decline');
		await db.query('DELETE FROM blocking');
		const room = await store.create('alice', users.slice(1));
		await expect(store.access('outsider', room.id, 'show')).rejects.toThrow('NO_SUCH_ROOM');
		expect(await store.list('outsider')).toEqual([]);
		expect(await store.list('bob')).toEqual([
			expect.objectContaining({ id: room.id, status: 'waiting' }),
			expect.objectContaining({ id: thirdPartyBlockRoom.id, status: 'cancelled' }),
		]);
		const results = await Promise.allSettled([1, 2, 3, 4].map(() => store.create('alice', users.slice(1))));
		expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(2);
	});
	test('API-created unlimited rooms retain their timing across storage and reconnect', async () => {
		const api = createMahjongProcedures({ mahjong: store });
		const context = testContext(mockDeep<MiLocalUser>({ id: 'alice', isSuspended: false, movedToUri: null }));
		const created = await call(api.mahjongCreate, { invitees: users.slice(1), timeControl: 'unlimited' }, { context });
		expect(created).toMatchObject({ status: 'waiting', timeControl: 'unlimited', phase: null });
		await Promise.all(users.map(user => store.access(user, created.id, 'ready')));
		const reopened = await new MahjongStore(db).access('bob', created.id, 'show');
		expect(reopened).toMatchObject({ status: 'playing', timeControl: 'unlimited', phase: { deadline: null } });
	});
	test('creation retries share a single room across workers and still succeed at the room limit', async () => {
		const requestId = '938c3967-8e5a-43bd-a56b-4fea42dc01d4';
		const api = createMahjongProcedures({ mahjong: store });
		const context = testContext(mockDeep<MiLocalUser>({ id: 'alice', isSuspended: false, movedToUri: null }));
		const [created, concurrent] = await Promise.all([
			call(api.mahjongCreate, { invitees: users.slice(1), requestId }, { context }),
			new MahjongStore(db).create('alice', users.slice(1), 'standard', requestId),
		]);
		expect(concurrent.id).toBe(created.id);
		expect(created).not.toHaveProperty('createRequestId');
		await store.create('alice', users.slice(1));
		await store.create('alice', users.slice(1));
		await expect(store.create('alice', users.slice(1))).rejects.toThrow('ROOM_LIMIT');
		expect((await store.create('alice', users.slice(1), undefined, requestId)).id).toBe(created.id);
		await expect(store.create('alice', users.slice(1), 'fast', requestId)).rejects.toThrow('INVALID_ACTION');
		expect(await store.list('alice')).toHaveLength(3);
		expect((await store.create('outsider', users.slice(1), undefined, requestId)).id).not.toBe(created.id);
	});

	test('independent worker instances serialize duplicate actions and recover the same private state', async () => {
		const initial = await start();
		const row = await db.getRepository(MiMahjongRoom).findOneByOrFail({ id: initial.id });
		const player = row.state.phase!.menus.findIndex(menu => menu.some(action => action.kind === 'discard'));
		const input = { phaseId: row.state.phase!.id, actionId: row.state.phase!.menus[player][0].id, requestId: crypto.randomUUID() };
		const otherWorker = new MahjongStore(db);
		const results = await Promise.all([store.access(users[player], initial.id, 'submit', input), otherWorker.access(users[player], initial.id, 'submit', input)]);
		expect(results[0].revision).toBe(results[1].revision);
		const saved = await db.getRepository(MiMahjongRoom).findOneByOrFail({ id: initial.id });
		expect(saved.state.journal!.steps).toHaveLength(1);
		await expect(otherWorker.access(users[player], initial.id, 'submit', { ...input, requestId: crypto.randomUUID() })).rejects.toThrow('STALE_ACTION');
		for (const user of users) {
			const view = await new MahjongStore(db).access(user, initial.id, 'show');
			expect(view.snapshot!.seats.filter(seat => seat.concealedHand !== null).map(seat => seat.userId)).toEqual([user]);
		}
	});
	test('timeout commits even when a late client action is rejected', async () => {
		const initial = await start();
		const repo = db.getRepository(MiMahjongRoom);
		const row = await repo.findOneByOrFail({ id: initial.id });
		const phase = row.state.phase!;
		phase.deadline = Date.now() - 1;
		await repo.update(row.id, { state: row.state });
		await expect(store.access('alice', row.id, 'submit', { phaseId: phase.id, actionId: 'invalid', requestId: crypto.randomUUID() })).rejects.toThrow('STALE_ACTION');
		expect((await repo.findOneByOrFail({ id: row.id })).state.phase!.id).not.toBe(phase.id);
	});
	test('three abandoned started rooms do not permanently lock out their creator', async () => {
		const rooms = await Promise.all([start(), start(), start()]);
		await expect(store.create('alice', users.slice(1))).rejects.toThrow('ROOM_LIMIT');
		const repo = db.getRepository(MiMahjongRoom);
		const row = await repo.findOneByOrFail({ id: rooms[0].id });
		row.state.phase!.deadline = Date.now() - 86_400_000;
		await repo.update(row.id, { state: row.state });
		await expect(store.access('outsider', row.id, 'abort')).rejects.toThrow('NO_SUCH_ROOM');
		const cancelled = await store.access('bob', row.id, 'abort');
		expect(cancelled.status).toBe('cancelled');
		expect(cancelled.phase).toBeNull();
		const saved = await repo.findOneByOrFail({ id: row.id });
		expect(saved.state.journal).toEqual(row.state.journal); // No timeout discard before abort.
		for (const user of users) {
			const next = await new MahjongStore(db).access(user, row.id, 'show');
			expect(next.status).toBe('cancelled');
			expect(next.phase).toBeNull();
			expect(next.outcome).toBeNull();
		}
		const created = await Promise.allSettled([1, 2].map(() => new MahjongStore(db).create('alice', users.slice(1))));
		expect(created.filter(result => result.status === 'fulfilled')).toHaveLength(1);
		expect(await store.access('carol', row.id, 'abort')).toMatchObject({ status: 'cancelled', revision: cancelled.revision });
	});
	test('cancellation serializes with a concurrent action and remains terminal across workers', async () => {
		const initial = await start();
		const repo = db.getRepository(MiMahjongRoom);
		const row = await repo.findOneByOrFail({ id: initial.id });
		const phase = row.state.phase!;
		const player = phase.menus.findIndex(menu => menu.some(action => action.kind === 'discard'));
		const input = { phaseId: phase.id, actionId: phase.menus[player].find(action => action.kind === 'discard')!.id, requestId: crypto.randomUUID() };
		const results = await Promise.allSettled([
			store.access('bob', initial.id, 'abort'),
			new MahjongStore(db).access(users[player], initial.id, 'submit', input),
		]);
		expect(results[0].status).toBe('fulfilled');
		if (results[1].status === 'rejected') expect(results[1].reason).toMatchObject({ code: 'STALE_ACTION' });
		const saved = await repo.findOneByOrFail({ id: row.id });
		expect(saved.status).toBe('cancelled');
		expect(saved.state.phase).toBeNull();
		expect(saved.state.journal!.steps.length).toBeLessThanOrEqual(1);
		await expect(store.access(users[player], row.id, 'submit', { ...input, requestId: crypto.randomUUID() })).rejects.toThrow('STALE_ACTION');
		expect(await store.access('dave', row.id, 'ready')).toMatchObject({ status: 'cancelled', revision: saved.state.revision });
	});
	test('late invitation decline cannot turn into a live match abort', async () => {
		const room = await start();
		const api = createMahjongProcedures({ mahjong: new MahjongStore(db) });
		const context = testContext(mockDeep<MiLocalUser>({ id: 'bob', isSuspended: false, movedToUri: null }));
		await expect(call(api.mahjongCancel, { roomId: room.id, expectedStatus: 'waiting' }, { context })).rejects.toMatchObject({ code: 'STALE_ACTION' });
		expect(await store.access('bob', room.id, 'show')).toMatchObject({ status: 'playing', revision: room.revision });
		await expect(call(api.mahjongCancel, { roomId: room.id, expectedStatus: 'playing' }, { context })).resolves.toMatchObject({ status: 'cancelled' });
	});
	test('the lobby keeps occupied creator slots and others’ live games ahead of invitations, with older invitations reachable', async () => {
		const room = await start();
		const repo = db.getRepository(MiMahjongRoom);
		const template = await repo.findOneByOrFail({ id: room.id });
		const othersGame = crypto.randomUUID();
		await repo.insert({ ...template, id: othersGame, ownerId: 'bob', createdAt: new Date(0) });
		const waiting = await store.create('alice', users.slice(1));
		const invitation = await repo.findOneByOrFail({ id: waiting.id });
		const now = Date.now();
		const invitations = Array.from({ length: 35 }, () => crypto.randomUUID());
		for (const [index, id] of invitations.entries()) {
			await repo.insert({ ...invitation, id, ownerId: 'bob', createdAt: new Date(now + index) });
		}
		await repo.insert({
			...template, id: crypto.randomUUID(), ownerId: 'bob', userIds: ['alice2', 'bob', 'carol', 'dave'],
			createdAt: new Date(now + invitations.length),
		});
		const first = await store.list('alice');
		expect(first).toHaveLength(30);
		expect(first.slice(0, 2).map(row => row.id)).toEqual(expect.arrayContaining([room.id, waiting.id]));
		expect(first[2].id).toBe(othersGame);
		expect(first.slice(3).map(row => row.id)).toEqual(invitations.slice(-27).reverse());

		const second = await store.list('alice', 30);
		expect(second.map(row => row.id)).toEqual(invitations.slice(0, 8).reverse());
		await store.access('alice', room.id, 'abort');
		expect((await store.list('alice')).slice(0, 2).map(row => row.id)).toEqual([waiting.id, othersGame]);
	});
	test('the lobby membership query can use the GIN index', async () => {
		await store.create('alice', users.slice(1));
		const log = vi.spyOn(db.logger, 'logQuery');
		try {
			await store.list('alice');
			const call = log.mock.calls.find(([sql]) => sql.includes('FROM "mahjong_room"'));
			if (!call) throw new Error('Expected a lobby query');
			const [sql, parameters] = call;
			await db.transaction(async manager => {
				// The fixture is small enough that a table scan is normally cheaper.
				await manager.query('SET LOCAL enable_seqscan = off');
				const plan = await manager.query(`EXPLAIN (FORMAT JSON) ${sql}`, parameters);
				expect(JSON.stringify(plan)).toContain('IDX_mahjong_room_user_ids_gin');
			});
		} finally { log.mockRestore(); }
	});
	test('real procedures authenticate, deny spectators, and serialize only the requesting seat', async () => {
		const room = await start();
		const api = createMahjongProcedures({ mahjong: store });
		await expect(call(api.mahjongRooms, {}, { context: testContext(null) })).rejects.toThrow();
		await expect(call(api.mahjongShow, { roomId: room.id }, { context: testContext(null) })).rejects.toThrow();
		for (const id of [...users, 'outsider']) {
			const context = testContext(mockDeep<MiLocalUser>({ id, isSuspended: false, movedToUri: null }));
			const listed = await call(api.mahjongRooms, {}, { context });
			if (id === 'outsider') {
				expect(listed).toEqual([]);
				await expect(call(api.mahjongShow, { roomId: room.id }, { context })).rejects.toMatchObject({ code: 'NO_SUCH_ROOM' });
			} else {
				expect(listed).toEqual([{ id: room.id, users, status: 'playing', createdAt: expect.any(String) }]);
				const view = await call(api.mahjongShow, { roomId: room.id }, { context });
				expect(view.snapshot!.seats.filter(seat => seat.concealedHand !== null).map(seat => seat.userId)).toEqual([id]);
				expect(JSON.stringify(view)).not.toMatch(/journal|walls|_paipu|reply/);
			}
		}
	});
});
