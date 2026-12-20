/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { releaseStable } from './lib/release-stable.mjs';

function fixture(options = {}) {
	const repo = { owner: 'tamaina', repo: 'misskey-a' };
	const repoRef = { full_name: 'tamaina/misskey-a' };
	const calls = [];
	let merged = options.merged ?? false;
	let tag = options.tag;
	const wrap = data => ({ data });
	const notFound = () => { throw Object.assign(new Error('Not found'), { status: 404 }); };
	const gitRef = sha => wrap({ object: { type: 'commit', sha } });
	const rest = {
		pulls: {
			get: () => wrap({
				head: { ref: 'develop', sha: 'head', repo: repoRef }, base: { ref: 'main', sha: 'base', repo: repoRef },
				title: 'Release: 9000.0.0', draft: false, state: merged ? 'closed' : 'open', merged,
				merge_commit_sha: merged && !options.unconfirmed ? 'merge' : null,
			}),
			merge: args => {
				assert.equal(args.sha, 'head');
				assert.equal(args.merge_method, 'merge');
				calls.push('merge');
				if (options.blocked) throw new Error('GitHub blocked the merge');
				merged = true;
				return wrap({ merged: true, sha: 'merge' });
			},
		},
		git: {
			getRef: ({ ref }) => ref === 'heads/main' ? gitRef('merge') : tag ? gitRef(tag) : notFound(),
			createRef: ({ ref, sha }) => {
				assert.equal(ref, 'refs/tags/9000.0.0');
				assert.equal(sha, 'merge');
				assert.equal(merged, true);
				tag = sha;
				calls.push('tag');
			},
		},
		repos: {
			getContent: ({ path }) => wrap({
				type: 'file', encoding: 'base64',
				content: Buffer.from(path === 'CHANGELOG.md' ? '## 9000.0.0\n\nRelease notes\n\n## Old\n\nOld notes'
					: JSON.stringify({ version: options.version ?? '9000.0.0' })).toString('base64'),
			}),
			compareCommitsWithBasehead: () => wrap({ merge_base_commit: { sha: options.diverged ? 'old' : 'base' } }),
			getCommit: ({ ref }) => wrap({
				parents: [{ sha: 'base' }, { sha: 'head' }],
				commit: { tree: { sha: ref === 'merge' && options.differentTree ? 'changed' : 'tree' } },
			}),
			getReleaseByTag: () => options.release ? wrap({ html_url: 'release' }) : notFound(),
			createRelease: args => {
				assert.equal(args.target_commitish, 'merge');
				assert.equal(args.body, 'Release notes');
				assert.equal(args.prerelease, false);
				assert.equal(tag, 'merge');
				calls.push('publish');
				return wrap({ html_url: 'release' });
			},
		},
		actions: {
			listWorkflowRuns: args => {
				assert.equal(args.head_sha, 'head');
				assert.equal(args.event, 'push');
				return wrap({ workflow_runs: [{ head_sha: 'head', conclusion: options.ci ?? 'success' }] });
			},
		},
	};
	return {
		calls,
		run: () => releaseStable({
			github: { rest }, repo, prNumber: 192, stableBranch: 'main', sourceBranch: 'develop',
			sourceSha: options.sha ?? 'head', checkPullRequest: () => calls.push('checks'), log: () => {},
		}),
	};
}

test('normal merge after checks, then tag and publish', async () => {
	const f = fixture();
	await f.run();
	assert.deepEqual(f.calls, ['checks', 'merge', 'tag', 'publish']);
});

for (const [options, error, calls] of [
	[{ version: '9000.0.0-beta.28' }, /Set package.json/, []],
	[{ sha: 'old' }, /head changed/, []],
	[{ ci: 'failure' }, /Production build must pass/, []],
	[{ diverged: true }, /Merge the current stable branch back/, []],
	[{ tag: 'other' }, /already exists/, []],
	[{ blocked: true }, /blocked the merge/, ['checks', 'merge']],
	[{ unconfirmed: true }, /did not confirm/, ['checks', 'merge']],
	[{ differentTree: true }, /tree differs/, ['checks', 'merge']],
	[{ merged: true, tag: 'other' }, /does not point/, []],
]) {
	test('without publishing: ' + error.source, async () => {
		const f = fixture(options);
		await assert.rejects(f.run(), error);
		assert.deepEqual(f.calls, calls);
	});
}

test('retry after tagging publishes without merging or retagging', async () => {
	const f = fixture({ merged: true, tag: 'merge' });
	await f.run();
	assert.deepEqual(f.calls, ['publish']);
});

test('retry after publication does not mutate', async () => {
	const f = fixture({ merged: true, tag: 'merge', release: true });
	await f.run();
	assert.deepEqual(f.calls, []);
});
