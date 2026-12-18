import { type OneSatContext, createContext } from '@1sat/actions'
import { PrivateKey, ProtoWallet, type WalletInterface } from '@bsv/sdk'

/**
 * A context on a fresh in-memory key, for actions that only derive keys,
 * sign or encrypt. ProtoWallet implements exactly those wallet calls, so no
 * storage server or funded key is needed.
 */
export function createLocalContext(): OneSatContext {
	const wallet = new ProtoWallet(PrivateKey.fromRandom())
	return createContext(wallet as unknown as WalletInterface)
}
