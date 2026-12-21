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
	let merged = false;
	let tag;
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
					: JSON.stringify({ version: '9000.0.0' })).toString('base64'),
			}),
			compareCommitsWithBasehead: () => wrap({ merge_base_commit: { sha: 'base' } }),
			getCommit: () => wrap({
				parents: [{ sha: 'base' }, { sha: 'head' }],
				commit: { tree: { sha: 'tree' } },
			}),
			getReleaseByTag: notFound,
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
			sourceSha: 'head', checkPullRequest: () => calls.push('checks'), log: () => {},
		}),
	};
}

test('normal merge after checks, then tag and publish', async () => {
	const f = fixture();
	await f.run();
	assert.deepEqual(f.calls, ['checks', 'merge', 'tag', 'publish']);
});

test('failed CI stops before merge or publication', async () => {
	const f = fixture({ ci: 'failure' });
	await assert.rejects(f.run(), /Production build must pass/);
	assert.deepEqual(f.calls, []);
});

test('an unconfirmed merge is never tagged or published', async () => {
	const f = fixture({ unconfirmed: true });
	await assert.rejects(f.run(), /did not confirm/);
	assert.deepEqual(f.calls, ['checks', 'merge']);
});
