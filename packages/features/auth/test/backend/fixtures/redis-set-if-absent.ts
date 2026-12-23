/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { vi } from 'vitest';
import type { Redis } from 'ioredis';

type SetIfAbsent = (key: string, value: string, expiry: 'EX', seconds: number, condition: 'NX') => Promise<'OK' | null>;

// Redis SET has several overloads; a generic mock takes its last (unconditional) signature.
export function mockSetIfAbsent(set: Redis['set']) {
	return vi.mocked<SetIfAbsent>(set);
}
