/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

export const FIELD_NAME_MAX_LENGTH = 256;
export const FIELD_VALUE_MAX_LENGTH = 1500;

type ProfileField = Readonly<{ name: string; value: string }>;

export function normalizeProfileFields(fields: readonly ProfileField[]): ProfileField[] {
	return fields.map(({ name, value }) => ({ name: name.trim(), value: value.trim() }))
		.filter(({ name, value }) => name !== '' && value !== '');
}

function exceedsLimit(value: string, max: number): boolean {
	let count = 0;
	for (const _ of value) {
		if (++count > max) return true;
	}
	return false;
}

/** Old oversized fields may be kept or removed, but not edited or duplicated. */
export function canSaveProfileFields(fields: readonly ProfileField[], original: readonly ProfileField[]): boolean {
	const available = [...original];
	for (const { name, value } of fields) {
		if (!exceedsLimit(name, FIELD_NAME_MAX_LENGTH) && !exceedsLimit(value, FIELD_VALUE_MAX_LENGTH)) continue;
		const index = available.findIndex(field => field.name === name && field.value === value);
		if (index === -1) return false;
		available.splice(index, 1);
	}
	return true;
}
