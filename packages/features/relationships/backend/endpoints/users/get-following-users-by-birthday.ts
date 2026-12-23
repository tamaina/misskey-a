/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { toPackedUserLite } from '@features/users/backend/user.schema.js';
import { createApiProcedure } from '@features/api/backend/transport/api-procedure.js';

import type { MiLocalUser } from '@features/users/backend/models/User.js';
import { requirePrincipal } from '@features/api/backend/transport/middleware.js';
import { relationshipsContract } from '../relationships.contract.js';
import type { RelationshipsDependencies } from '../../api.implementation.js';
import { Brackets } from 'typeorm';
import { readBirthdayDate } from '../birthday.schema.js';
import type { RelationshipsOutputs } from '../relationships.contract.js';
export function createUsersGetFollowingUsersByBirthdayProcedure<Actor extends MiLocalUser>(deps: Pick<RelationshipsDependencies, 'followingsRepository' | 'userProfilesRepository' | 'userEntityService'>) {
	return createApiProcedure<Actor>()(relationshipsContract["users/get-following-users-by-birthday"]).use(requirePrincipal<Actor>())
		.handler(async ({ input, context }) => {
			const ps = input;
			const me = context.principal;
			const query = deps.followingsRepository
				.createQueryBuilder('following')
				.andWhere('following.followerId = :userId', { userId: me.id })
				.innerJoin(deps.userProfilesRepository.metadata.targetName, 'followeeProfile', 'followeeProfile.userId = following.followeeId');
			query.select('following.followeeId', 'user_id');
			query.addSelect('get_birthday_date(followeeProfile.birthday)', 'birthday_date');

			if ('begin' in ps.birthday && 'end' in ps.birthday) {
				const range = { begin: readBirthdayDate(ps.birthday.begin), end: readBirthdayDate(ps.birthday.end) };

				// 誕生日は mmdd の形式の最大4桁の数字（例: 8月30日 → 830）でインデックスが効くようになっているので、その形式に変換
				const begin = range.begin.month * 100 + range.begin.day;
				const end = range.end.month * 100 + range.end.day;

				if (begin <= end) {
					query.andWhere('get_birthday_date(followeeProfile.birthday) BETWEEN :begin AND :end', { begin, end });
					query.orderBy('birthday_date', 'ASC');
				} else {
					// 12/31 から 1/1 の範囲を取得するために OR で対応
					query.andWhere(new Brackets(qb => {
						qb.where('get_birthday_date(followeeProfile.birthday) BETWEEN :begin AND 1231', { begin });
						qb.orWhere('get_birthday_date(followeeProfile.birthday) BETWEEN 101 AND :end', { end });
					}));

					// 年をまたぐので、単純に mmdd の昇順にすると翌年の分 (1/1 など) が今年の分 (12/31 など) より先に来てしまう。
					// 今年の分 (begin 以降) を先に、翌年の分を後にしてから mmdd の昇順に並べる
					query.addSelect('CASE WHEN get_birthday_date(followeeProfile.birthday) >= :begin THEN 0 ELSE 1 END', 'birthday_year_offset');
					query.orderBy('birthday_year_offset', 'ASC');
					query.addOrderBy('birthday_date', 'ASC');
				}
			} else {
				const { month, day } = readBirthdayDate(ps.birthday);
				// なぜか get_birthday_date() = :birthday だとインデックスが効かないので、BETWEEN で対応
				query.andWhere('get_birthday_date(followeeProfile.birthday) BETWEEN :birthday AND :birthday', { birthday: month * 100 + day });
				query.orderBy('birthday_date', 'ASC');
			}

			const birthdayUsers = await query
				.offset(ps.offset).limit(ps.limit)
				.getRawMany<{
					birthday_date: number;
					user_id: string;
				}>();
			const users = new Map<string, RelationshipsOutputs['users/get-following-users-by-birthday'][number]['user']>((await deps.userEntityService.packMany(birthdayUsers.map(u => u.user_id), me, { schema: 'UserLite' })).map(u => [u.id, toPackedUserLite(u)]));
			return birthdayUsers
				.map(item => {
					const birthday = new Date();
					birthday.setHours(0, 0, 0, 0);
					// item.birthday_date は mmdd の形式の最大4桁の数字（例: 8月30日 → 830）で出力されるので、日付に戻してDateオブジェクトに設定
					birthday.setMonth(Math.floor(item.birthday_date / 100) - 1, item.birthday_date % 100);

					if (birthday.getTime() < new Date().setHours(0, 0, 0, 0)) {
						birthday.setFullYear(new Date().getFullYear() + 1);
					}

					const birthdayStr = `${birthday.getFullYear()}-${(birthday.getMonth() + 1).toString().padStart(2, '0')}-${(birthday.getDate()).toString().padStart(2, '0')}`;
					return {
						id: item.user_id,
						birthday: birthdayStr,
						user: users.get(item.user_id),
					};
				})
				.filter((item): item is RelationshipsOutputs['users/get-following-users-by-birthday'][number] => item.user != null);
		});
}
