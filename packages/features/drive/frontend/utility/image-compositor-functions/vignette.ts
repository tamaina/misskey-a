/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import shader from './vignette.glsl';
import type { ImageEffectorUiDefinition } from '../image-effector/ImageEffector.js';
import { defineImageCompositorFunction } from '@features/drive/frontend/utility/ImageCompositor.js';
import { getImageEffectorMessages } from './locale.js';

const messages = getImageEffectorMessages();

export const fn = defineImageCompositorFunction<{
	strength: number;
	radius: number;
}>({
	shader,
	main: ({ gl, u, params }) => {
		gl.uniform1f(u.strength, params.strength);
		gl.uniform1f(u.radius, params.radius);
	},
});

export const uiDefinition = {
	name: messages._imageEffector._fxs.vignette,
	params: {
		strength: {
			label: messages._imageEffector._fxProps.strength,
			type: 'number',
			default: 0.7,
			min: 0,
			max: 1,
			step: 0.01,
			toViewValue: v => Math.round(v * 100) + '%',
		},
		radius: {
			label: messages._imageEffector._fxProps.radius,
			type: 'number',
			default: 0.5,
			min: 0,
			max: 1,
			step: 0.01,
			toViewValue: v => Math.round(v * 100) + '%',
		},
	},
} satisfies ImageEffectorUiDefinition<typeof fn>;
