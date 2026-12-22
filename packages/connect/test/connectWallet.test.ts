import { afterEach, expect, it } from 'bun:test'
import { connectWallet } from '../src/connectWallet'

const originals = {
	window: globalThis.window,
	document: globalThis.document,
}
const define = (name: string, value: unknown) =>
	Object.defineProperty(globalThis, name, {
		configurable: true,
		writable: true,
		value,
	})
afterEach(() => {
	for (const [name, value] of Object.entries(originals)) define(name, value)
})

it('closes the wallet window of a provider that lost the race', async () => {
	const walletWindow = {
		closed: false,
		location: { href: 'about:blank', replace() {} },
		postMessage() {},
		close() {
			this.closed = true
		},
	}
	define('window', {
		addEventListener() {},
		removeEventListener() {},
		location: { origin: 'https://app.example' },
		screen: { width: 400, height: 800 },
		open: () => walletWindow,
	})
	define('document', {})

	const won = await connectWallet({
		autoDetect: false,
		providers: [
			{ type: 'web', name: 'Web wallet', url: 'https://wallet.example' },
			{
				type: 'other',
				name: 'Other wallet',
				connect: async () => ({
					wallet: {} as never,
					provider: 'other',
					identityKey: 'key',
					disconnect: () => {},
				}),
			},
		],
	})
	expect(won?.provider).toBe('other')
	expect(walletWindow.closed).toBe(true)
})

it('leaves the wallet tab to someone who went to set up a wallet in it', async () => {
	const posted: { id?: string; call?: string }[] = []
	const walletWindow = {
		closed: false,
		location: { href: 'about:blank', replace() {} },
		postMessage: (message: { id?: string; call?: string }) =>
			posted.push(message),
		close() {
			this.closed = true
		},
	}
	let receive: (event: unknown) => void = () => {}
	define('window', {
		addEventListener: (type: string, handler: typeof receive) => {
			if (type === 'message') receive = handler
		},
		removeEventListener() {},
		location: { origin: 'https://setup.example' },
		screen: { width: 400, height: 800 },
		open: () => walletWindow,
	})
	define('document', {})
	const say = (data: unknown) =>
		receive({ origin: 'https://wallet.example', source: walletWindow, data })

	const connecting = connectWallet({
		autoDetect: false,
		providers: [
			{ type: 'web', name: 'Web wallet', url: 'https://wallet.example' },
		],
	})
	say({ type: 'CWI', cwiState: { status: 'no-wallet', instance: 'one' } })
	await Bun.sleep(0)
	const call = posted.find((message) => message.call)
	expect(call?.call).toBe('waitForAuthentication')

	// They tap "Set up a wallet": the page leaves and ends the open call.
	say({
		type: 'CWI',
		isInvocation: false,
		id: call?.id,
		status: 'error',
		code: 1,
		description: 'The wallet window was closed before this finished.',
		outcomeUnknown: true,
	})
	expect(await connecting).toBeNull()
	expect(walletWindow.closed).toBe(false)
})
