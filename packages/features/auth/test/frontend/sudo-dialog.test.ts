/*
 * SPDX-FileCopyrightText: misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { afterEach, beforeAll, beforeEach, expect, test, vi } from 'vitest';
import { createApp, defineComponent, h, nextTick, ref } from 'vue';
import { createInternationalization } from 'virtual:vite-vue-internationalization';
import Dialog from '../../frontend/components/MkSudoDialog.vue';
import { misskeyApi } from '@features/api/frontend/utility/misskey-api.js';
import { browserSupportsWebAuthn, startAuthentication, WebAuthnAbortService } from '@simplewebauthn/browser';
const fixture = vi.hoisted(() => ({ actor: { id: 'synthetic-owner', token: 'bs_synthetic' }, close: vi.fn() }));
vi.mock('@features/auth/frontend/i.js', () => ({ ensureSignin: () => fixture.actor }));
vi.mock('@features/auth/frontend/accounts.js', () => ({ adoptBrowserSession: vi.fn().mockResolvedValue(true) }));
vi.mock('@features/api/frontend/utility/misskey-api.js', () => ({ misskeyApi: vi.fn() }));
vi.mock('@simplewebauthn/browser', () => ({ browserSupportsWebAuthn: vi.fn(() => true), startAuthentication: vi.fn(), WebAuthnAbortService: { cancelCeremony: vi.fn() } }));
vi.mock('@features/ui/frontend/components/MkModalWindow.vue', () => ({ default: defineComponent({ setup: (_, { slots, expose }) => { expose({ close: fixture.close }); return () => h('div', slots.default?.()); } }) }));
vi.mock('@features/ui/frontend/components/MkButton.vue', () => ({ default: defineComponent({ props: ['disabled', 'type'], setup: (props, { slots }) => () => h('button', { disabled: props.disabled, type: props.type }, slots.default?.()) }) }));
vi.mock('@features/ui/frontend/components/MkInput.vue', () => ({ default: defineComponent({ props: ['modelValue', 'type'], emits: ['update:modelValue'], setup: (props, { emit }) => () => h('input', { value: props.modelValue, type: props.type, onInput: (event: Event) => emit('update:modelValue', (event.target as HTMLInputElement).value) }) }) }));
vi.mock('@features/ui/frontend/components/MkInfo.vue', () => ({ default: defineComponent({ setup: (_, { slots }) => () => h('aside', slots.default?.()) }) }));
const internationalization = createInternationalization({ initialLocale: 'ja-JP' });
const defaultState = { totpEnabled: true, passkeyMfaEnabled: false, passkeyCount: 1, passwordLoginDisabled: false };
const state = { ...defaultState };
const options = { challenge: 'synthetic', userVerification: 'preferred' as const };
const credential = { id: 'synthetic-key' };
const grantId = 'g'.repeat(43);
const expiresAt = '2026-10-18T00:05:00.000Z';
const current = ref(true); const done = vi.fn();
let app: ReturnType<typeof createApp>; let element: HTMLDivElement;
beforeAll(async () => { await internationalization.ready; await internationalization.loadLocale('ja-JP'); });
beforeEach(async () => {
	vi.clearAllMocks(); current.value = true; fixture.actor.token = 'bs_synthetic';
	vi.mocked(browserSupportsWebAuthn).mockReturnValue(true);
	vi.mocked(startAuthentication).mockReset().mockResolvedValue(credential as never);
	vi.mocked(misskeyApi).mockReset().mockImplementation(async route => route === 'i/security/state' ? { ...state } as never : { status: 'elevated', expiresAt, grantId } as never);
	element = window.document.createElement('div'); app = createApp({ render: () => h(Dialog, { isCurrent: () => current.value, onDone: done }) }); app.use(internationalization); app.mount(element);
	await vi.waitFor(() => expect(element.querySelector('form')).not.toBeNull());
});
afterEach(() => { app.unmount(); element.remove(); Object.assign(state, defaultState); });

function input(type: string, value: string) { const field = element.querySelector<HTMLInputElement>(`input[type=${type}]`)!; field.value = value; field.dispatchEvent(new Event('input')); }

function submit() { element.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true })); }

function cancel() { [...element.querySelectorAll('button')].find(button => button.textContent === 'キャンセル')!.click(); }

test('TOTP is the initial choice when passkey MFA is off', async () => {
	expect(element.querySelector('select')).toBeNull(); expect(element.querySelector('[aria-checked=true]')?.textContent).toContain('認証アプリのコード'); expect(element.querySelector('form ._buttons')?.textContent).toContain('キャンセル'); input('password', 'synthetic-password'); input('text', '123456'); submit();
	await vi.waitFor(() => expect(done).toHaveBeenCalledWith(true));
	expect(misskeyApi).toHaveBeenCalledWith('i/sudo/start', { password: 'synthetic-password', usePasskey: false, token: '123456' }); expect(startAuthentication).not.toHaveBeenCalled();
	expect([...element.querySelectorAll<HTMLInputElement>('input:not([type=radio])')].every(field => !field.value)).toBe(true);
});

async function enablePasskeyMfa() {
	app.unmount(); done.mockClear(); state.passkeyMfaEnabled = true;
	app = createApp({ render: () => h(Dialog, { isCurrent: () => current.value, onDone: done }) }); app.use(internationalization); app.mount(element);
	await vi.waitFor(() => expect(element.querySelector('form')).not.toBeNull());
}

test('passkey is first and selected by default when both it and TOTP are available', async () => {
	await enablePasskeyMfa();
	vi.mocked(misskeyApi).mockResolvedValueOnce({ status: 'passkey-required', ticket: 'synthetic-ticket', options } as never).mockResolvedValueOnce({ expiresAt, grantId } as never);
	const choices = [...element.querySelectorAll<HTMLElement>('[aria-checked]')];
	expect(choices.map(option => option.textContent?.trim())).toEqual(['パスキー・セキュリティキー', '認証アプリのコード', '復旧コード']);
	expect(choices[0]?.getAttribute('aria-checked')).toBe('true');
	expect(element.querySelector('input[type=text]')).toBeNull();
	input('password', 'synthetic-password'); submit();
	expect(misskeyApi).toHaveBeenCalledWith('i/sudo/start', { password: 'synthetic-password', usePasskey: true });
	await vi.waitFor(() => expect(done).toHaveBeenCalledWith(true)); expect(startAuthentication).toHaveBeenCalledWith({ optionsJSON: options });
	expect(misskeyApi).toHaveBeenCalledWith('i/sudo/complete', { ticket: 'synthetic-ticket', credential });
});
test('cancellation while native proof waits aborts the ceremony and prevents completion', async () => {
	await enablePasskeyMfa();
	vi.mocked(misskeyApi).mockResolvedValueOnce({ status: 'passkey-required', ticket: 'synthetic-ticket', options } as never);
	let release!: (value: never) => void; vi.mocked(startAuthentication).mockReturnValue(new Promise(resolve => { release = resolve; }));
	input('password', 'synthetic-password'); [...element.querySelectorAll<HTMLElement>('[aria-checked]')].find(option => option.textContent?.includes('パスキー・セキュリティキー'))!.click(); await nextTick(); submit();
	await vi.waitFor(() => expect(startAuthentication).toHaveBeenCalledOnce()); cancel(); release(credential as never); await nextTick();
	expect(WebAuthnAbortService.cancelCeremony).toHaveBeenCalledOnce(); expect(done).toHaveBeenCalledExactlyOnceWith(false);
	expect(vi.mocked(misskeyApi).mock.calls.some(([route]) => route === 'i/sudo/complete')).toBe(false);
});
test('an abandoned start cleans only its exact elevation using the original session credential', async () => {
	let release!: (value: never) => void; vi.mocked(misskeyApi).mockReturnValueOnce(new Promise(resolve => { release = resolve; }));
	input('password', 'synthetic-password'); input('text', '123456'); submit(); current.value = false; fixture.actor.token = 'bs_replacement'; await nextTick();
	release({ status: 'elevated', expiresAt, grantId } as never);
	await vi.waitFor(() => expect(misskeyApi).toHaveBeenCalledWith('i/sudo/exit', { expiresAt, grantId }, 'bs_synthetic'));
	expect(done).toHaveBeenCalledExactlyOnceWith(false);
});
test('server rejection clears entered secrets and never changes authentication purpose', async () => {
	vi.mocked(misskeyApi).mockRejectedValueOnce(new Error('Synthetic rejected proof')); input('password', 'synthetic-password'); input('text', '123456'); submit();
	await vi.waitFor(() => expect(element.querySelector('[role=alert]')).not.toBeNull());
	expect([...element.querySelectorAll<HTMLInputElement>('input:not([type=radio])')].every(field => !field.value)).toBe(true); expect(done).not.toHaveBeenCalled(); expect(startAuthentication).not.toHaveBeenCalled();
	expect(vi.mocked(misskeyApi).mock.calls.map(([route]) => route)).toEqual(['i/security/state', 'i/sudo/start']);
});

test('recovery radio sends the chosen recovery code to sudo', async () => {
	input('password', 'synthetic-password');
	[...element.querySelectorAll<HTMLElement>('[aria-checked]')].find(option => option.textContent?.includes('復旧コード'))!.click();
	await nextTick(); input('text', 'synthetic-recovery'); submit();
	await vi.waitFor(() => expect(done).toHaveBeenCalledWith(true));
	expect(misskeyApi).toHaveBeenCalledWith('i/sudo/start', { password: 'synthetic-password', usePasskey: false, token: 'synthetic-recovery' });
});

test('password-login-disabled sudo keeps the strict passkey path without password or method radios', async () => {
	app.unmount(); state.passwordLoginDisabled = true;
	app = createApp({ render: () => h(Dialog, { isCurrent: () => current.value, onDone: done }) }); app.use(internationalization); app.mount(element);
	await vi.waitFor(() => expect(element.querySelector('form')).not.toBeNull());
	expect(element.querySelector('input[type=password]')).toBeNull(); expect(element.querySelector('[aria-checked]')).toBeNull();
	vi.mocked(misskeyApi).mockResolvedValueOnce({ status: 'passkey-required', ticket: 'synthetic-ticket', options } as never).mockResolvedValueOnce({ expiresAt, grantId } as never);
	submit();
	await vi.waitFor(() => expect(startAuthentication).toHaveBeenCalledOnce());
	expect(misskeyApi).toHaveBeenCalledWith('i/sudo/start', { usePasskey: true });
	await vi.waitFor(() => expect(done).toHaveBeenLastCalledWith(true));
});

test('an issued session token is adopted before the dialog reports success', async () => {
	const { adoptBrowserSession } = await import('../../frontend/accounts.js');
	const issued = `bs_${'A'.repeat(43)}`;
	vi.mocked(misskeyApi).mockImplementation(async (endpoint: string) => endpoint === 'i/security/state' ? { ...state } : { status: 'elevated', expiresAt, grantId, token: issued });
	input('password', 'synthetic-password'); input('text', '123456'); submit();
	await vi.waitFor(() => expect(adoptBrowserSession).toHaveBeenCalledExactlyOnceWith(issued, 'bs_synthetic'));
	expect(done).toHaveBeenCalledExactlyOnceWith(true);
});

test('a delayed passkey-required response after cancel cannot start WebAuthn', async () => {
	let release!: (value: never) => void;
	vi.mocked(misskeyApi).mockReturnValueOnce(new Promise(resolve => { release = resolve; }));
	input('password', 'synthetic-password'); input('text', '123456'); submit(); cancel();
	release({ status: 'passkey-required', ticket: 'late', options } as never);
	await nextTick(); await nextTick();
	expect(startAuthentication).not.toHaveBeenCalled();
	expect(done).toHaveBeenCalledExactlyOnceWith(false);
});

test('a delayed native grant cannot replace the session adopted by a retry', async () => {
	const { adoptBrowserSession } = await import('../../frontend/accounts.js');
	let release!: (value: never) => void;
	vi.mocked(misskeyApi).mockReturnValueOnce(new Promise(resolve => { release = resolve; }));
	input('password', 'synthetic-password'); input('text', '123456'); submit(); cancel();
	const replacement = `bs_${'B'.repeat(43)}`; fixture.actor.token = replacement;
	const stale = `bs_${'A'.repeat(43)}`;
	release({ status: 'elevated', expiresAt, grantId, token: stale } as never);
	await vi.waitFor(() => expect(misskeyApi).toHaveBeenCalledWith('i/sudo/exit', { expiresAt, grantId }, stale));
	expect(adoptBrowserSession).not.toHaveBeenCalled();
	expect(fixture.actor.token).toBe(replacement);
	expect(done).toHaveBeenCalledExactlyOnceWith(false);
});

test('retained keys with passkey MFA off offer only TOTP and recovery for password sudo', () => {
	const choices = [...element.querySelectorAll<HTMLElement>('[aria-checked]')].map(option => option.textContent);
	expect(choices).toHaveLength(2);
	expect(choices.some(text => text?.includes('認証アプリのコード'))).toBe(true);
	expect(choices.some(text => text?.includes('復旧コード'))).toBe(true);
	expect(choices.some(text => text?.includes('パスキー・セキュリティキー'))).toBe(false);
});

test.each([
	{ supportsPasskey: false, passkeyCount: 1 },
	{ supportsPasskey: true, passkeyCount: 0 },
])('falls back to TOTP when passkey cannot be used (%j)', async ({ supportsPasskey, passkeyCount }) => {
	vi.mocked(browserSupportsWebAuthn).mockReturnValue(supportsPasskey);
	state.passkeyCount = passkeyCount;
	await enablePasskeyMfa();
	const choices = [...element.querySelectorAll<HTMLElement>('[aria-checked]')];
	expect(choices.map(option => option.textContent?.trim())).toEqual(['認証アプリのコード', '復旧コード']);
	expect(choices[0]?.getAttribute('aria-checked')).toBe('true');
});

test('falls back to recovery when neither passkey nor TOTP is available in password MFA mode', async () => {
	state.totpEnabled = false;
	vi.mocked(browserSupportsWebAuthn).mockReturnValue(false);
	await enablePasskeyMfa();
	expect(element.querySelector('[aria-checked=true]')?.textContent).toContain('復旧コード');
});
