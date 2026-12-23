/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { createInternationalization } from 'virtual:vite-vue-internationalization';
import { cleanup, fireEvent, render, waitFor, within, type RenderResult } from '@testing-library/vue';
import { afterEach, expect, test, vi } from 'vitest';
import { defineComponent, h } from 'vue';
import { file, folder } from '../../.storybook/fakes.js';
import MkDrive from '@features/drive/frontend/components/MkDrive.vue';
import MkDriveFileSelectDialog from '@features/drive/frontend/components/MkDriveFileSelectDialog.vue';
import MkStickyContainer from '@features/ui/frontend/components/global/MkStickyContainer.vue';
import { apiWithDialog, contextMenu, popupMenu } from '@features/ui/frontend/os.js';
import FeatureLocaleMessages from '@features/drive/frontend/ts-messages.vue';
import type { MenuSwitch } from '@features/navigation/frontend/types/menu.js';

vi.mock('@features/ui/frontend/os.js', () => ({ contextMenu: vi.fn(), popupMenu: vi.fn(), apiWithDialog: vi.fn() }));
vi.mock('@features/preferences/frontend/preferences.js', () => ({ prefer: { s: {}, r: { enableInfiniteScroll: { value: false } } } }));
vi.mock('@features/drive/frontend/utility/drive.js', () => ({ selectDriveFolder: vi.fn().mockResolvedValue({ canceled: false, folders: [null] }) }));

const subfolder = folder('subfolder', 'Subfolder');
const rootFile = { ...file(), id: 'root-file', name: 'Root file', type: 'text/plain' };
const secondRootFile = { ...rootFile, id: 'second-file', name: 'Second file' };
const nestedFile = { ...rootFile, id: 'nested-file', name: 'Nested file', folderId: subfolder.id };

async function driveRenderOptions() {
	const i18n = createInternationalization({ initialLocale: 'en-US' });
	await i18n.ready;
	await i18n.loadLocale('en-US');
	vi.spyOn(window, 'fetch').mockImplementation(async (input, init) => {
		const request = new Request(input, init);
		const { folderId } = await request.json() as { folderId: string | null };
		const { pathname } = new URL(request.url);
		switch (pathname) {
			case '/api/drive/folders/show': return Response.json(subfolder);
			case '/api/drive/folders': return Response.json(folderId ? [] : [subfolder]);
			case '/api/drive/files': return Response.json(folderId ? [nestedFile] : [rootFile, secondRootFile]);
			default: throw new Error(`Unexpected request: ${pathname}`);
		}
	});
	return {
		plugins: [i18n],
		components: { MkStickyContainer },
		directives: { anim: {}, appear: {} },
		stubs: {
			MkLoading: true,
			MkTip: true,
			MkDriveFileThumbnail: true,
			MkModalWindow: defineComponent({
				props: { okButtonDisabled: Boolean },
				emits: ['ok', 'click', 'close', 'closed'],
				setup(props, { slots, emit, expose }) {
					expose({ close() {} });
					return () => h('div', [
						slots.default?.(),
						h('button', { disabled: props.okButtonDisabled, onClick: () => emit('ok') }, 'Confirm selection'),
					]);
				},
			}),
		},
	};
}

async function renderDrive(select: 'file' | null = null): Promise<RenderResult> {
	return render(MkDrive, {
		props: { select, multiple: select === 'file' },
		global: await driveRenderOptions(),
	});
}

async function editSwitch(drive: RenderResult) {
	await fireEvent.click(within(drive.getByRole('navigation')).getByRole('button'));
	const edit = vi.mocked(popupMenu).mock.lastCall?.[0].find((item): item is MenuSwitch => item != null && 'type' in item && item.type === 'switch');
	if (!edit) throw new Error('Edit switch is missing');
	return edit.ref;
}

afterEach(() => {
	cleanup();
	vi.restoreAllMocks();
	vi.clearAllMocks();
});

test('Exiting Drive edit mode clears the selection before moving files from another folder', async () => {
	const drive = await renderDrive();
	const menuButton = drive.getByRole('button');
	await fireEvent.click(menuButton);
	const edit = vi.mocked(popupMenu).mock.lastCall?.[0].find((item): item is MenuSwitch => item != null && 'type' in item && item.type === 'switch');
	if (!edit) throw new Error('Edit switch is missing');

	edit.ref.value = true;
	await fireEvent.click(await drive.findByText(rootFile.name));
	edit.ref.value = false;
	await fireEvent.click(drive.getByTitle(subfolder.name));
	const fileInSubfolder = await drive.findByText(nestedFile.name);
	edit.ref.value = true;
	await fireEvent.click(fileInSubfolder);
	await fireEvent.contextMenu(fileInSubfolder);
	const move = vi.mocked(contextMenu).mock.lastCall?.[0].find(item => item && 'action' in item && 'text' in item && item.text === FeatureLocaleMessages.$locale.move);
	if (!move || !('action' in move)) throw new Error('Move action is missing');
	move.action(new PointerEvent('click'));

	await waitFor(() => expect(apiWithDialog).toHaveBeenCalledWith('drive/files/move-bulk', { fileIds: [nestedFile.id], folderId: null }));
});

test('The file picker keeps files selected across folders', async () => {
	const drive = await renderDrive('file');

	await fireEvent.click(await drive.findByText(rootFile.name));
	await fireEvent.click(drive.getByTitle(subfolder.name));
	await fireEvent.click(await drive.findByText(nestedFile.name));

	expect(drive.emitted('changeSelectedFiles')?.at(-1)).toEqual([[rootFile, nestedFile]]);
});

test.each([
	{ multiple: true, exitEdit: true, expected: [rootFile, secondRootFile] },
	{ multiple: false, exitEdit: true, expected: [secondRootFile] },
	{ multiple: false, exitEdit: false, expected: [secondRootFile] },
])('The picker returns the intended selection (multiple: $multiple, exit edit mode: $exitEdit)', async ({ multiple, exitEdit, expected }) => {
	const drive = render(MkDriveFileSelectDialog, { props: { multiple }, global: await driveRenderOptions() });

	await fireEvent.click(await drive.findByText(rootFile.name));
	await fireEvent.click(drive.getByText(secondRootFile.name), { shiftKey: true });
	const editing = await editSwitch(drive);
	expect(editing.value).toBe(true);
	if (exitEdit) editing.value = false;

	await fireEvent.click(drive.getByRole('button', { name: 'Confirm selection' }));
	expect(drive.emitted('done')).toEqual([[expected]]);
});
