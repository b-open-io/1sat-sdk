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
