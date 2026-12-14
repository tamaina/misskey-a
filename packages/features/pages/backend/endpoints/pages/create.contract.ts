/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import type { Meta } from '@orpc/contract';
import type { ApiProcedureMetadata } from '../../../../api/backend/transport/policy.types.js';
import { oc } from '@orpc/contract';
import * as v from 'valibot';
import { commonErrors, apiErrorData } from '../../../../api/backend/transport/errors.schema.js';
import { packedPageSchema } from '../../../../users/backend/page.schema.js';
import { packedJsonObjectSchema } from '../../../../users/backend/json-value.schema.js';
import { objectInput } from '../../../../api/backend/transport/input.schema.js';
import { jsonString } from '../../../../api/backend/transport/string.schema.js';
const misskeyId = v.pipe(v.string(), v.regex(/^[a-zA-Z0-9]+$/));

export const MAX_PAGE_BLOCKS = 1024; // 入れ子を含む
export const MAX_PAGE_BLOCK_DEPTH = 6; // 最上位のセクションの見出しはh2のため、h6のセクションの中身まで

export const pagesCreateErrors = {
	noSuchFile: { message: 'No such file.', code: 'NO_SUCH_FILE', id: 'b7b97489-0f66-4b12-a5ff-b21bd63f6e1c' },
	nameAlreadyExists: { message: 'Specified name already exists.', code: 'NAME_ALREADY_EXISTS', id: '4650348e-301c-499a-83c9-6aa988c66bc1' },
	tooManyBlocks: { message: 'The page has too many blocks or they are nested too deeply.', code: 'TOO_MANY_BLOCKS', id: '882bec8b-adc7-4e73-898e-ece40be6a00a' },
	invalidContent: { message: 'The page content is invalid.', code: 'INVALID_CONTENT', id: 'eb2230d1-2f65-4bdf-9c18-c40b9ede4216' },
} as const;

const requestName = 'pages/create';
export const pagesCreateContract = oc.$meta({
	requestName: requestName,
	requireCredential: true,
	kind: 'write:pages',
	prohibitMoved: true,
	limit: { duration: 3_600_000, max: 10 },
} as const satisfies Meta & ApiProcedureMetadata)
	.route({ method: 'POST', path: `/${requestName}`, tags: ['pages'], spec: current => ({ ...current, security: [{ bearerAuth: [] }] }), })
	.errors({ ...commonErrors, NO_SUCH_FILE: { status: 400, data: apiErrorData }, NAME_ALREADY_EXISTS: { status: 400, data: apiErrorData }, TOO_MANY_BLOCKS: { status: 400, data: apiErrorData }, INVALID_CONTENT: { status: 400, data: apiErrorData } })
	.input(objectInput({
		"title": v.string(),
		"name": jsonString({
			minLength: 1,
			pattern: /^[^\s:\/?#\[\]@!$&'()*+,;=\\%\x00-\x20]{1,256}$/.source,
		}),
		"summary": v.exactOptional(v.nullable(v.string())),
		"content": v.pipe(v.array(packedJsonObjectSchema), v.maxLength(MAX_PAGE_BLOCKS)),
		"variables": v.array(packedJsonObjectSchema),
		"script": v.string(),
		"eyeCatchingImageId": v.exactOptional(v.nullable(misskeyId)),
		"font": v.optional(v.picklist(["serif", "sans-serif"]), "sans-serif"),
		"alignCenter": v.optional(v.boolean(), false),
		"hideTitleWhenPinned": v.optional(v.boolean(), false),
	}))
	.output(packedPageSchema);
