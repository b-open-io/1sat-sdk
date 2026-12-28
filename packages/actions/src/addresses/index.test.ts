import { describe, expect, it } from 'bun:test'
import {
	LEGACY_ONESAT_PROTOCOL,
	ONESAT_PROTOCOL,
	ONESAT_V0_PROTOCOL,
} from '@1sat/types'
import {
	PrivateKey,
	ProtoWallet,
	PublicKey,
	type WalletProtocol,
} from '@bsv/sdk'
import { createContext } from '../types.js'
import { deriveDepositAddresses } from './index.js'

const wallet = new ProtoWallet(new PrivateKey(4201))
const ctx = createContext(wallet)

async function expectedAddress(protocolID: WalletProtocol): Promise<string> {
	const { publicKey } = await wallet.getPublicKey({
		protocolID,
		keyID: '1sat 0',
		forSelf: true,
	})
	return PublicKey.fromString(publicKey).toAddress(ctx.chain)
}

describe('deriveDepositAddresses protocol defaults', () => {
	it('uses level 1 for new addresses', async () => {
		expect(ONESAT_PROTOCOL).toEqual([1, 'onesat'])

		const { derivations } = await deriveDepositAddresses.execute(ctx, {
			startIndex: 0,
			count: 1,
		})

		expect(derivations).toHaveLength(1)
		expect(derivations[0].address).toBe(await expectedAddress(ONESAT_PROTOCOL))
		expect(derivations[0].address).not.toBe(
			await expectedAddress(ONESAT_V0_PROTOCOL),
		)
	})

	it('retains explicit previous derivations for recovery', async () => {
		for (const protocolID of [ONESAT_V0_PROTOCOL, LEGACY_ONESAT_PROTOCOL]) {
			const { derivations } = await deriveDepositAddresses.execute(ctx, {
				startIndex: 0,
				count: 1,
				protocolID,
			})

			expect(derivations[0].address).toBe(await expectedAddress(protocolID))
		}
	})
})
