/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { describe, expect, test } from 'vitest';
import {
	parseUntrustedHtml,
	UNTRUSTED_HTML_MAX_DEPTH,
	UNTRUSTED_HTML_MAX_LENGTH,
	UNTRUSTED_HTML_MAX_TAG_NAME_LENGTH,
	UntrustedHtmlLimitError,
} from '@features/markup/backend/utility/parse-untrusted-html.js';

describe(parseUntrustedHtml, () => {
	test('parses well-formed HTML', () => {
		const doc = parseUntrustedHtml('<html><head><link rel="redirect_uri" href="https://example.com/cb"></head><body><div class="h-app"><a class="p-name u-url" href="/">App</a></div></body></html>');
		expect(doc.querySelectorAll('link[rel=redirect_uri][href]').map(el => el.attributes.href)).toEqual(['https://example.com/cb']);
		expect(doc.querySelector('.h-app .p-name')?.textContent).toBe('App');
	});

	test('keeps unclosed elements instead of removing them', () => {
		const doc = parseUntrustedHtml('<body><div class="h-app"><a class="p-name" href="/">App</a></body>');
		expect(doc.querySelector('.h-app')).not.toBeNull();
		expect(doc.querySelector('.h-app .p-name')?.textContent).toBe('App');
	});

	test('enforces maxLength option and default limit', () => {
		expect(() => parseUntrustedHtml('123456', { maxLength: 5 })).toThrow(UntrustedHtmlLimitError);
		expect(() => parseUntrustedHtml('a'.repeat(UNTRUSTED_HTML_MAX_LENGTH + 1))).toThrow(UntrustedHtmlLimitError);
	});

	test('enforces maxDepth option and default limit', () => {
		expect(parseUntrustedHtml('<div><div>x</div></div>', { maxDepth: 2 }).textContent).toBe('x');
		expect(() => parseUntrustedHtml('<div><div><div>x</div></div></div>', { maxDepth: 2 })).toThrow(UntrustedHtmlLimitError);
		expect(UNTRUSTED_HTML_MAX_DEPTH).toBe(512);
	});

	test('keeps comments and CDATA sections that have a terminator', () => {
		const doc = parseUntrustedHtml('<p>a<!-- comment -->b<!---->c<![CDATA[d]]>e</p>');
		expect(doc.querySelector('p')?.textContent).toBe('ab' + 'c' + '<![CDATA[d]]>' + 'e');
	});

	test('treats unterminated comment and CDATA openers as text', () => {
		const doc = parseUntrustedHtml('<p>a<!-- b --> c <!-- d<a href="/x">e</a> f <![CDATA[ g</p>');
		expect(doc.querySelector('p')?.textContent).toBe('a c <!-- de f <![CDATA[ g');
		expect(doc.querySelector('a')?.attributes.href).toBe('/x');
	});

	test('keeps self-closing tags whose unquoted attribute value ends with an unterminated opener', () => {
		const doc = parseUntrustedHtml('<div><a title=x<!--/>b</div>');
		expect(doc.querySelector('a')?.attributes.title).toBe('x<!--');
		expect(doc.querySelector('a')?.childNodes.length).toBe(0);
		expect(doc.querySelector('div')?.textContent).toBe('b');
	});

	test('closes a comment with a terminator that overlaps a later opener', () => {
		expect(parseUntrustedHtml('<!--a<!-->b').textContent).toBe('b');
	});

	test('keeps unterminated openers inside raw text elements', () => {
		const doc = parseUntrustedHtml('<pre><code><!-- &amp; <![CDATA[</code></pre>');
		expect(doc.querySelector('pre')?.textContent).toBe('<code><!-- & <![CDATA[</code>');
	});

	test('accepts tag names up to the length limit and rejects longer ones', () => {
		const validName = 'a'.repeat(UNTRUSTED_HTML_MAX_TAG_NAME_LENGTH);
		expect(parseUntrustedHtml(`<p>x<${validName}>y</${validName}></p>`).querySelector('p')?.textContent).toBe('xy');

		const invalidName = 'a'.repeat(UNTRUSTED_HTML_MAX_TAG_NAME_LENGTH + 1);
		expect(() => parseUntrustedHtml(`<p>x<${invalidName}>y</p>`)).toThrow(UntrustedHtmlLimitError);
	});
});
