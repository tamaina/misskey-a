/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { describe, expect, test } from 'vitest';
import { EmailTemplate } from '@features/email/backend/services/email-template.js';

const props = {
	subject: 'Notice & <details>',
	logoUrl: 'https://example.net/logo?size=2&variant=wide',
	bodyHtml: '<p>Read <a href="https://example.net/help" style="color: red">the guide</a>.</p><custom-tag>Plain text</custom-tag>',
	emailSettingUrl: 'https://example.net/settings/email',
	instanceUrl: 'https://example.net',
	instanceHost: 'example.net',
};

describe('EmailTemplate', () => {
	test('emits escaped header text and attributes in an inline-styled document', () => {
		const html = EmailTemplate(props);
		expect(html).toMatch(/^<!doctype html>/i);
		expect(html).toContain('Notice &amp; &lt;details>');
		expect(html).toContain('src="https://example.net/logo?size=2&amp;variant=wide"');
		expect(html).toContain('href="https://example.net/settings/email"');
		expect(html).toContain('max-width: 500px;');
	});

	test('sanitizes body HTML and applies the template link style', () => {
		const html = EmailTemplate(props);
		expect(html).toContain('<a href="https://example.net/help" style="text-decoration:none;color:#86b300">the guide</a>');
		expect(html).toContain('Plain text');
		expect(html).not.toContain('<custom-tag>');
		expect(html).not.toContain('color: red');
	});
});
