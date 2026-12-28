/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import * as v from 'valibot';

// アンテナはすべての新着ノートに対して評価されるため、キーワードやユーザーの指定数に上限を設ける
export const ANTENNA_KEYWORD_GROUPS_MAX = 100;
export const ANTENNA_KEYWORDS_PER_GROUP_MAX = 16;
export const ANTENNA_KEYWORD_LENGTH_MAX = 128;
export const ANTENNA_USERS_MAX = 1000;

/** 本家の JSON Schema (Ajv) と同じく、UTF-16 単位ではなく Unicode コードポイント数で数える。 */
const maxCodePoints = (max: number) => v.check((value: string) => [...value].length <= max, `Expected at most ${max} Unicode code points`);

export const antennaKeywordsInputSchema = v.pipe(
	v.array(v.pipe(v.array(v.pipe(v.string(), maxCodePoints(ANTENNA_KEYWORD_LENGTH_MAX))), v.maxLength(ANTENNA_KEYWORDS_PER_GROUP_MAX))),
	v.maxLength(ANTENNA_KEYWORD_GROUPS_MAX),
);
export const antennaUsersInputSchema = v.pipe(
	v.array(v.pipe(v.string(), maxCodePoints(1024))),
	v.maxLength(ANTENNA_USERS_MAX),
);

export const packedAntennaSchema = v.strictObject({
	'id': v.pipe(v.string(), v.metadata({ 'format': 'id' })),
	'createdAt': v.pipe(v.string(), v.metadata({ 'format': 'date-time' })),
	'name': v.string(),
	'keywords': v.array(v.array(v.string())),
	'excludeKeywords': v.array(v.array(v.string())),
	'src': v.picklist(['home', 'all', 'users', 'list', 'users_blacklist']),
	'userListId': v.pipe(v.nullable(v.string()), v.metadata({ 'format': 'id' })),
	'users': v.array(v.string()),
	'caseSensitive': v.pipe(v.boolean(), v.metadata({ 'default': false })),
	'localOnly': v.pipe(v.boolean(), v.metadata({ 'default': false })),
	'excludeBots': v.pipe(v.boolean(), v.metadata({ 'default': false })),
	'withReplies': v.pipe(v.boolean(), v.metadata({ 'default': false })),
	'withFile': v.boolean(),
	'isActive': v.boolean(),
	'hasUnreadNote': v.pipe(v.boolean(), v.metadata({ 'default': false })),
	'notify': v.pipe(v.boolean(), v.metadata({ 'default': false })),
	'excludeNotesInSensitiveChannel': v.pipe(v.boolean(), v.metadata({ 'default': false })),
});

export type PackedAntenna = v.InferOutput<typeof packedAntennaSchema>;

/** Select the finite public antenna DTO without output validation. */
export function toPackedAntenna(value: PackedAntenna): PackedAntenna {
	return {
		id: value.id,
		createdAt: value.createdAt,
		name: value.name,
		keywords: value.keywords,
		excludeKeywords: value.excludeKeywords,
		src: value.src,
		userListId: value.userListId,
		users: value.users,
		caseSensitive: value.caseSensitive,
		localOnly: value.localOnly,
		excludeBots: value.excludeBots,
		withReplies: value.withReplies,
		withFile: value.withFile,
		isActive: value.isActive,
		hasUnreadNote: value.hasUnreadNote,
		notify: value.notify,
		excludeNotesInSensitiveChannel: value.excludeNotesInSensitiveChannel,
	};
}
