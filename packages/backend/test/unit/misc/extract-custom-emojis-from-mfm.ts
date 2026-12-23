/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { describe, expect, test } from 'vitest';
import { extractCustomEmojisFromProfileFields } from '@features/emojis/backend/utility/extract-custom-emojis-from-mfm.js';
import { FIELD_NAME_MAX_LENGTH, FIELD_VALUE_MAX_LENGTH } from '@features/users/backend/user-validation.schema.js';

describe('extractCustomEmojisFromProfileFields', () => {
	test('extracts emojis from names and values', () => {
		expect(extractCustomEmojisFromProfileFields([
			{ name: ':a:', value: ':b: :c:' },
			{ name: 'x', value: ':d:' },
		])).toEqual(['a', 'b', 'c', 'd']);
	});

	test('ignores emojis beyond the length limits in fields saved before the limits', () => {
		const name = 'x'.repeat(FIELD_NAME_MAX_LENGTH - 3) + ':a:' + ':b:';
		const value = 'x'.repeat(FIELD_VALUE_MAX_LENGTH - 3) + ':c:' + ':d:';
		expect(extractCustomEmojisFromProfileFields([{ name, value }])).toEqual(['a', 'c']);
	});

	test('counts the length limits in code points', () => {
		expect(extractCustomEmojisFromProfileFields([
			{ name: '🌱'.repeat(127) + ':ok:', value: '🌱'.repeat(FIELD_VALUE_MAX_LENGTH - 4) + ':ng:' },
		])).toEqual(['ok', 'ng']);
		expect(extractCustomEmojisFromProfileFields([
			{ name: '🌱'.repeat(FIELD_NAME_MAX_LENGTH - 3) + ':ok:', value: '' },
		])).toEqual([]);
	});
});
