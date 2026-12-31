/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

const isConcurrentIndexMigrationEnabled = process.env.MISSKEY_MIGRATION_CREATE_INDEX_CONCURRENTLY === '1';

const indexName = 'IDX_347fec870eafea7b26c8a73bac';

// 列ごとに name グループ内の ID 配列を重複なくまとめる一時テーブルを作る
const arrayColumns = [
	['mentionedUserIds', '_hashtag_m1'],
	['mentionedLocalUserIds', '_hashtag_m2'],
	['mentionedRemoteUserIds', '_hashtag_m3'],
	['attachedUserIds', '_hashtag_a1'],
	['attachedLocalUserIds', '_hashtag_a2'],
	['attachedRemoteUserIds', '_hashtag_a3'],
];

export class HashtagNameUniqueIndex1798729411702 {
	name = 'HashtagNameUniqueIndex1798729411702';
	transaction = isConcurrentIndexMigrationEnabled ? false : undefined;

	async up(queryRunner) {
		// hashtag.name の unique index が失われている環境では重複行ができており、
		// HashtagService の ON CONFLICT ("name") が失敗し続ける。重複を1行に統合してから index を作り直す。
		await queryRunner.query(`DROP TABLE IF EXISTS _hashtag_dup`);
		for (const [, tempTable] of arrayColumns) {
			await queryRunner.query(`DROP TABLE IF EXISTS ${tempTable}`);
		}

		await queryRunner.query(`
			CREATE TEMP TABLE _hashtag_dup AS
			SELECT "name", min("id") AS keep_id
			FROM "hashtag"
			GROUP BY "name"
			HAVING count(*) > 1
		`);

		for (const [column, tempTable] of arrayColumns) {
			await queryRunner.query(`
				CREATE TEMP TABLE ${tempTable} AS
				SELECT d."name", coalesce(array_agg(DISTINCT u ORDER BY u), '{}') AS arr
				FROM _hashtag_dup d
				JOIN "hashtag" h ON h."name" = d."name"
				LEFT JOIN LATERAL unnest(h."${column}") AS u ON true
				GROUP BY d."name"
			`);
		}

		// 残す行に ID 配列の和集合とその件数を書き込み、残りの行を削除する
		await queryRunner.query(`
			UPDATE "hashtag" h SET
				"mentionedUserIds" = m1.arr,
				"mentionedUsersCount" = cardinality(m1.arr),
				"mentionedLocalUserIds" = m2.arr,
				"mentionedLocalUsersCount" = cardinality(m2.arr),
				"mentionedRemoteUserIds" = m3.arr,
				"mentionedRemoteUsersCount" = cardinality(m3.arr),
				"attachedUserIds" = a1.arr,
				"attachedUsersCount" = cardinality(a1.arr),
				"attachedLocalUserIds" = a2.arr,
				"attachedLocalUsersCount" = cardinality(a2.arr),
				"attachedRemoteUserIds" = a3.arr,
				"attachedRemoteUsersCount" = cardinality(a3.arr)
			FROM _hashtag_dup d
			JOIN _hashtag_m1 m1 ON m1."name" = d."name"
			JOIN _hashtag_m2 m2 ON m2."name" = d."name"
			JOIN _hashtag_m3 m3 ON m3."name" = d."name"
			JOIN _hashtag_a1 a1 ON a1."name" = d."name"
			JOIN _hashtag_a2 a2 ON a2."name" = d."name"
			JOIN _hashtag_a3 a3 ON a3."name" = d."name"
			WHERE h."id" = d.keep_id
		`);

		await queryRunner.query(`
			DELETE FROM "hashtag" h
			USING _hashtag_dup d
			WHERE h."name" = d."name" AND h."id" <> d.keep_id
		`);

		for (const [column, tempTable] of arrayColumns) {
			await queryRunner.query(`DROP TABLE IF EXISTS ${tempTable}`);
		}
		await queryRunner.query(`DROP TABLE IF EXISTS _hashtag_dup`);

		if (isConcurrentIndexMigrationEnabled) {
			const hasValidIndex = await queryRunner.query(`SELECT indisvalid FROM pg_index INNER JOIN pg_class ON pg_index.indexrelid = pg_class.oid WHERE pg_class.relname = '${indexName}'`);
			if (hasValidIndex.length === 0 || hasValidIndex[0].indisvalid !== true) {
				await queryRunner.query(`DROP INDEX IF EXISTS "${indexName}"`);
				await queryRunner.query(`CREATE UNIQUE INDEX CONCURRENTLY "${indexName}" ON "hashtag" ("name")`);
			}
		} else {
			await queryRunner.query(`CREATE UNIQUE INDEX IF NOT EXISTS "${indexName}" ON "hashtag" ("name")`);
		}
	}

	async down(queryRunner) {
		const concurrently = isConcurrentIndexMigrationEnabled ? 'CONCURRENTLY' : '';
		await queryRunner.query(`DROP INDEX ${concurrently} IF EXISTS "${indexName}"`);
	}
}
