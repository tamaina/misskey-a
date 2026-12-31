/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { cleanup, render } from '@testing-library/vue';
import { afterEach, beforeAll, expect, test, vi } from 'vitest';
import { ref } from 'vue';
import { createInternationalization } from 'virtual:vite-vue-internationalization';
import Navbar from '@features/navigation/frontend/ui/_common_/navbar.vue';

vi.mock('@features/navigation/frontend/ui/_common_/common.js', () => ({ openInstanceMenu: vi.fn() }));
vi.mock('@features/ui/frontend/os.js', () => ({}));
vi.mock('@features/navigation/frontend/navbar.js', () => ({ navbarItemDef: {} }));
vi.mock('@features/instance/frontend/instance.js', () => ({ instance: {} }));
vi.mock('@features/auth/frontend/i.js', () => ({ $i: null }));
vi.mock('@features/auth/frontend/accounts.js', () => ({ getAccountMenu: vi.fn() }));
vi.mock('@features/navigation/frontend/router.js', () => ({ useRouter: () => ({}) }));
vi.mock('@features/preferences/frontend/store.js', () => ({ store: { r: { menuDisplay: ref('sideFull'), realtimeMode: ref(true) } } }));
vi.mock('@features/preferences/frontend/preferences.js', () => ({ prefer: { r: { menu: ref([]), showNavbarSubButtons: ref(false) } } }));

const internationalization = createInternationalization({ initialLocale: 'ja-JP' });
beforeAll(async () => {
	await internationalization.ready;
});

afterEach(() => {
	cleanup();
	vi.restoreAllMocks();
});

test('closing the navigation drawer releases its resize listener', () => {
	const readWidth = vi.spyOn(window, 'innerWidth', 'get');
	for (let i = 0; i < 10; i++) {
		const view = render(Navbar, {
			props: { asDrawer: true },
			global: {
				plugins: [internationalization],
				directives: { tooltip: {} },
				stubs: { MkA: true, MkAvatar: true, MkAcct: true },
			},
		});
		readWidth.mockClear();
		window.dispatchEvent(new Event('resize'));
		expect(readWidth).toHaveBeenCalledTimes(1);
		view.unmount();
	}
	readWidth.mockClear();
	window.dispatchEvent(new Event('resize'));
	expect(readWidth).not.toHaveBeenCalled();
});
