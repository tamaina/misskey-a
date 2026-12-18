/*
 * SPDX-FileCopyrightText: misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { call } from '@orpc/server';
import { expect, test, vi } from 'vitest';
import { mockDeep } from 'vitest-mock-extended';
import { testContext } from '@features/auth/test/backend/native-context.js';
import { createMahjongProcedures } from '../../backend/endpoints/mahjong.js';
import { createRoom, projectRoom } from '../../backend/room.js';
import type { MiLocalUser } from '@features/users/backend/models/User.js';

const user = mockDeep<MiLocalUser>({ id: 'alice', isSuspended: false, movedToUri: null });
const roomId = '10e19ed2-b2ab-4f4a-851f-e2907c9f99a2';

test('Mahjong list and mutations use independent delegated permissions', async () => {
	const list = vi.fn(async () => []);
	const access = vi.fn(async () => projectRoom(roomId, createRoom(['alice', 'bob', 'carol', 'dave']), 'alice', 0));
	const api = createMahjongProcedures({ mahjong: { list, access, create: access } });
	const read = testContext(user, { permission: ['read:mahjong'] });
	const write = testContext(user, { permission: ['write:mahjong'] });

	await expect(call(api.mahjongRooms, {}, { context: write })).rejects.toMatchObject({ code: 'PERMISSION_DENIED' });
	await expect(call(api.mahjongReady, { roomId }, { context: read })).rejects.toMatchObject({ code: 'PERMISSION_DENIED' });
	expect(list).not.toHaveBeenCalled();
	expect(access).not.toHaveBeenCalled();

	await expect(call(api.mahjongRooms, {}, { context: read })).resolves.toEqual([]);
	await expect(call(api.mahjongReady, { roomId }, { context: write })).resolves.toMatchObject({ id: roomId });
	await expect(call(api.mahjongRooms, {}, { context: testContext(user) })).resolves.toEqual([]);
	expect(list).toHaveBeenCalledTimes(2);
	expect(access).toHaveBeenCalledTimes(1);
});
