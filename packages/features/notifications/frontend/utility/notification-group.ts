/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import type * as Misskey from 'misskey-js';

export function getNotificationGroupKey(notification: Misskey.entities.Notification): string | null {
	if (!('note' in notification) || notification.note == null) return null;
	if (notification.type === 'reaction' || notification.type === 'reaction:grouped') {
		return `reaction:${notification.note.id}`;
	}
	if (notification.type === 'renote' || notification.type === 'renote:grouped') {
		const targetNoteId = notification.note.renoteId;
		return targetNoteId != null ? `renote:${targetNoteId}` : null;
	}
	return null;
}

export function isSameNotificationGroup(a: Misskey.entities.Notification, b: Misskey.entities.Notification): boolean {
	if (a.id === b.id) return true;
	const aKey = getNotificationGroupKey(a);
	const bKey = getNotificationGroupKey(b);
	return aKey != null && aKey === bKey;
}

/** 同じグループのまま代表IDや内容が変化したかを返す */
export function hasNotificationGroupChanged(a: Misskey.entities.Notification, b: Misskey.entities.Notification): boolean {
	if (a.id !== b.id) return true;
	if (a.type !== b.type) return true;
	if (a.type === 'reaction:grouped' && b.type === 'reaction:grouped') {
		if (a.reactions.length !== b.reactions.length) return true;
		const aKeys = a.reactions.map(r => `${r.user.id}:${r.reaction}`).sort();
		const bKeys = b.reactions.map(r => `${r.user.id}:${r.reaction}`).sort();
		return aKeys.some((key, i) => key !== bKeys[i]);
	}
	if (a.type === 'renote:grouped' && b.type === 'renote:grouped') {
		if (a.users.length !== b.users.length) return true;
		const aKeys = a.users.map(u => u.id).sort();
		const bKeys = b.users.map(u => u.id).sort();
		return aKeys.some((key, i) => key !== bKeys[i]);
	}
	if (a.type === 'reaction' && b.type === 'reaction') {
		return a.user.id !== b.user.id || a.reaction !== b.reaction;
	}
	if (a.type === 'renote' && b.type === 'renote') {
		return a.user.id !== b.user.id;
	}
	return false;
}

/** ストリーミングで届いた通知が、APIのグループ化済み通知に含まれているかを返す */
export function isDuplicateNotificationInGroup(apiItem: Misskey.entities.Notification, streamItem: Misskey.entities.Notification): boolean {
	if (apiItem.id === streamItem.id) return true;
	if (!isSameNotificationGroup(apiItem, streamItem)) return false;
	if (apiItem.type === 'reaction:grouped' && streamItem.type === 'reaction') {
		return apiItem.reactions.some(r => r.user.id === streamItem.user.id && r.reaction === streamItem.reaction);
	}
	if (apiItem.type === 'renote:grouped' && streamItem.type === 'renote') {
		return apiItem.users.some(u => u.id === streamItem.user.id);
	}
	if (apiItem.type === 'reaction' && streamItem.type === 'reaction') {
		return apiItem.user.id === streamItem.user.id && apiItem.reaction === streamItem.reaction;
	}
	if (apiItem.type === 'renote' && streamItem.type === 'renote') {
		return apiItem.user.id === streamItem.user.id;
	}
	return false;
}
