/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { describe, expect, test } from 'vitest';
import { sliceCodePoints, sliceCodeUnits } from '@features/runtime/backend/formatting/slice-code-points.js';

describe('sliceCodeUnits', () => {
	test('does not split a surrogate pair', () => {
		expect(sliceCodeUnits('a🌱b', 2)).toBe('a');
		expect(sliceCodeUnits('a🌱b', 3)).toBe('a🌱');
		expect(sliceCodeUnits('abc', 5)).toBe('abc');
	});
});

describe('sliceCodePoints', () => {
	test('slices by Unicode code points', () => {
		expect(sliceCodePoints('a🌱b', 2)).toBe('a🌱');
		expect(sliceCodePoints('a🌱b', 1)).toBe('a');
		expect(sliceCodePoints('abc', 5)).toBe('abc');
	});
});
