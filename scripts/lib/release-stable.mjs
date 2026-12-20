/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { execFileSync } from 'node:child_process';

export function checkPullRequest(repo, number) {
	// gh checks the PR's current status rollup, including checks on its test merge.
	execFileSync('gh', ['pr', 'checks', String(number), '--repo', `${repo.owner}/${repo.repo}`], { stdio: 'inherit' });
}

async function optional(call) {
	try {
		return (await call()).data;
	} catch (error) {
		if (error.status !== 404) throw error;
	}
}

function assertTag(tag, sha) {
	if (tag?.object.type !== 'commit' || tag.object.sha !== sha) {
		throw new Error('Release tag already exists but does not point to the expected merge commit');
	}
}

export async function releaseStable({ github, repo, prNumber, stableBranch, sourceBranch, sourceSha, checkPullRequest, log }) {
	if (!Number.isSafeInteger(prNumber) || prNumber <= 0) throw new Error('Set stable_pr to a release PR number');
	if (sourceBranch !== 'develop' || !stableBranch || stableBranch === sourceBranch) {
		throw new Error('Run stable release from develop with STABLE_BRANCH configured');
	}

	const { actions, git, pulls, repos } = github.rest;
	const getPr = async () => (await pulls.get({ ...repo, pull_number: prNumber })).data;
	let pr = await getPr();
	const repoName = `${repo.owner}/${repo.repo}`;
	if (pr.base.ref !== stableBranch || pr.head.ref !== sourceBranch ||
		pr.base.repo?.full_name !== repoName || pr.head.repo?.full_name !== repoName ||
		pr.draft || (pr.state !== 'open' && !pr.merged)) {
		throw new Error('Expected a ready release PR from this repository’s develop into the stable branch');
	}
	const version = /^Release: ((?:[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*))$/u.exec(pr.title)?.[1];
	if (!version || !Number.isSafeInteger(Number(version.split('.')[0])) || Number(version.split('.')[0]) < 9000) {
		throw new Error('Expected a Release: <stable 9k version> pull request');
	}

	const head = pr.head.sha;
	if (head !== sourceSha) throw new Error('Release PR head changed since dispatch; verify CI and dispatch again');
	const read = async (path, ref) => {
		const { data } = await repos.getContent({ ...repo, path, ref });
		if (data.type !== 'file' || data.encoding !== 'base64') throw new Error(`Cannot read ${path} at ${ref}`);
		return Buffer.from(data.content, 'base64').toString('utf8');
	};
	const manifests = ['package.json', 'packages/misskey-js/package.json'];
	const changelogPath = 'CHANGELOG.md';
	const releaseFiles = [...manifests, changelogPath];
	const snapshot = await Promise.all(releaseFiles.map(path => read(path, head)));
	for (const [i, path] of manifests.entries()) {
		if (JSON.parse(snapshot[i]).version !== version) {
			throw new Error(`Set ${path} version to ${version} on develop and let CI run before dispatching again`);
		}
	}
	const lines = snapshot.at(-1).split(/\r?\n/u);
	const start = lines.indexOf(`## ${version}`);
	const length = lines.slice(start + 1).findIndex(line => line.startsWith('## '));
	const notes = lines.slice(start + 1, length < 0 ? undefined : start + 1 + length).join('\n').trim();
	if (start < 0 || !notes) throw new Error('Missing stable release notes in CHANGELOG.md');

	const getTag = () => optional(() => git.getRef({ ...repo, ref: `tags/${version}` }));
	const getRelease = () => optional(() => repos.getReleaseByTag({ ...repo, tag: version }));
	const priorTag = await getTag();
	const priorRelease = await getRelease();
	if (!pr.merged && (priorTag || priorRelease)) throw new Error('Release or tag already exists; refusing to merge');

	const { data: { workflow_runs: [production] } } = await actions.listWorkflowRuns({
		...repo, workflow_id: 'test-production.yml', branch: sourceBranch, head_sha: head, event: 'push', per_page: 1,
	});
	if (production?.head_sha !== head || production.conclusion !== 'success') {
		throw new Error('Production build must pass on the exact versioned develop commit before release');
	}

	if (!pr.merged) {
		const comparison = await repos.compareCommitsWithBasehead({ ...repo, basehead: pr.base.sha + '...' + head, per_page: 1 });
		if (comparison.data.merge_base_commit.sha !== pr.base.sha) {
			throw new Error('Merge the current stable branch back into develop and run CI before releasing');
		}
		await checkPullRequest(repo, prNumber);
		// Use the ordinary API, not --admin or a ruleset-bypass App. Pin the tested head.
		const { data: merge } = await pulls.merge({ ...repo, pull_number: prNumber, sha: head, merge_method: 'merge' });
		if (!merge.merged) throw new Error(`GitHub did not merge the release PR: ${merge.message}`);
		pr = await getPr();
		if (pr.merge_commit_sha !== merge.sha) throw new Error('GitHub did not confirm the recorded merge commit');
	}
	const merged = pr.merge_commit_sha;
	if (!pr.merged || !merged || pr.head.sha !== head) throw new Error('GitHub did not confirm the tested release was merged');
	if (priorTag) assertTag(priorTag, merged);
	if (priorRelease) {
		if (!priorTag || priorRelease.draft || priorRelease.prerelease) throw new Error('Existing release needs manual inspection');
		log(`Already published: ${priorRelease.html_url}`);
		return;
	}

	const { data: stable } = await git.getRef({ ...repo, ref: `heads/${stableBranch}` });
	if (stable.object.sha !== merged) throw new Error('The merge commit is no longer the stable branch tip');
	const { data: commit } = await repos.getCommit({ ...repo, ref: merged });
	if (commit.parents.length !== 2 || commit.parents[1]?.sha !== head) throw new Error('Expected a normal merge of the tested head');
	const { data: tested } = await repos.getCommit({ ...repo, ref: head });
	if (commit.commit.tree.sha !== tested.commit.tree.sha) {
		throw new Error('Merged tree differs from the tested develop commit; refusing to publish');
	}

	if (!priorTag) await git.createRef({ ...repo, ref: `refs/tags/${version}`, sha: merged });
	assertTag(await getTag(), merged);
	// The repository GITHUB_TOKEN intentionally does not trigger inherited
	// Docker/npm publication workflows targeting upstream-owned registries.
	const { data: release } = await repos.createRelease({
		...repo, tag_name: version, target_commitish: merged, name: version, body: notes, draft: false, prerelease: false,
	});
	log(`Published: ${release.html_url}`);
}
