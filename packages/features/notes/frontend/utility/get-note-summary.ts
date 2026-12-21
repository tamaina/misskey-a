/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { useLocale } from 'virtual:vite-vue-internationalization';
import * as Misskey from 'misskey-js';
import FeatureLocaleMessages from '@features/notes/frontend/ts-messages.vue';
import { interpolateLocaleParameters } from '@features/runtime/frontend/interpolate-locale-parameters.js';
import type { Locale } from 'i18n';

function getGlobalLocale() {
	return useLocale<Locale>(import.meta.url).value.env;
}

/**
 * 投稿を表す文字列を取得します。
 * @param {*} note (packされた)投稿
 */
export const getNoteSummary = (note?: Misskey.entities.Note | Misskey.entities.NoteDraft | null, opts?: {
	/**
	 * ファイルの数を表示するかどうか
	 */
	showFiles?: boolean;
	/**
	 * 投票の有無を表示するかどうか
	 */
	showPoll?: boolean;
	/**
	 * 返信の有無を表示するかどうか
	 */
	showReply?: boolean;
	/**
	 * Renoteの有無を表示するかどうか
	 */
	showRenote?: boolean;
	/**
	 * ミュートしているかどうかを判定する関数。ミュートしている投稿 (リプライ先・Renote先を含む) は本文の代わりに「〇〇が何かを言いました」と表示する
	 */
	isMuted?: (note: Pick<Misskey.entities.Note, 'userId' | 'text' | 'cw'>) => boolean;
}): string => {
	const _opts = Object.assign({
		showFiles: true,
		showPoll: true,
		showReply: true,
		showRenote: true,
	}, opts);

	if (note == null) {
		return '';
	}

	if ('deletedAt' in note && note.deletedAt) {
		return `(${getGlobalLocale().deletedNote})`;
	}

	if ('isHidden' in note && note.isHidden) {
		return `(${FeatureLocaleMessages.$locale.invisibleNote})`;
	}

	if ('user' in note && _opts.isMuted?.(note)) {
		return interpolateLocaleParameters(getGlobalLocale().userSaysSomething, { name: note.user.name ?? note.user.username });
	}

	let summary = '';

	// 本文
	if (note.cw != null) {
		summary += note.cw;
	} else {
		summary += note.text ? note.text : '';
	}

	// ファイルが添付されているとき
	if (_opts.showFiles && (note.files || []).length !== 0) {
		summary += ` (${interpolateLocaleParameters(getGlobalLocale().withNFiles, { n: note.files!.length })})`;
	}

	// 投票が添付されているとき
	if (_opts.showPoll && note.poll) {
		summary += ` (${getGlobalLocale().poll})`;
	}

	// 返信のとき
	if (_opts.showReply && note.replyId) {
		if (note.reply) {
			summary += `\n\nRE: ${getNoteSummary(note.reply, { isMuted: _opts.isMuted })}`;
		} else {
			summary += '\n\nRE: ...';
		}
	}

	// Renoteのとき
	if (_opts.showRenote && note.renoteId) {
		if (note.renote) {
			summary += `\n\nRN: ${getNoteSummary(note.renote, { isMuted: _opts.isMuted })}`;
		} else {
			summary += '\n\nRN: ...';
		}
	}

	return summary.trim();
};
