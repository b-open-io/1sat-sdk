import { afterEach, describe, expect, it } from 'bun:test'
import type { WalletInterface } from '@bsv/sdk'
import type {
	GroupedPermissionRequest,
	PermissionRequest,
	PermissionsManagerConfig,
} from '@bsv/wallet-toolbox-client'
import { InMemoryPermissionStore } from '../../src/permissions/in-memory-store'
import { permissionKeyFromRequest } from '../../src/permissions/key'
import { LocalWalletPermissionsManager } from '../../src/permissions/manager'

const ADMIN = 'admin.example'
// `localhost` manifests go through globalThis.fetch, which the group tests stub.
const APP = 'localhost:8100'
const LABEL = 'gib push'

type Answer = 'grant' | 'deny'

/** The wallet under the manager: holds no on-chain permission tokens. */
function underlyingWallet(): WalletInterface {
	return {
		async listOutputs() {
			return { totalOutputs: 0, outputs: [] }
		},
		async listActions() {
			return { totalActions: 0, actions: [] }
		},
		async createAction() {
			return { txid: 'ab'.repeat(32) }
		},
		async waitForAuthentication() {
			return { authenticated: true }
		},
	} as unknown as WalletInterface
}

function setup(
	options: {
		config?: PermissionsManagerConfig
		answer?: Answer
		expiry?: number
	} = {},
) {
	const store = new InMemoryPermissionStore()
	const manager = new LocalWalletPermissionsManager(
		underlyingWallet(),
		ADMIN,
		{
			encryptWalletMetadata: false,
			seekGroupedPermission: false,
			...options.config,
		},
		{ store },
	)
	const single: PermissionRequest[] = []
	const grouped: GroupedPermissionRequest[] = []
	manager.bindCallback(
		'onProtocolPermissionRequested',
		async (request: PermissionRequest & { requestID: string }) => {
			single.push(request)
			if (options.answer === 'deny') {
				await manager.denyPermission(request.requestID)
			} else {
				await manager.grantPermission({
					requestID: request.requestID,
					expiry: options.expiry,
				})
			}
		},
	)
	manager.bindCallback(
		'onGroupedPermissionRequested',
		async (request: GroupedPermissionRequest) => {
			grouped.push(request)
			await manager.grantGroupedPermission({
				requestID: request.requestID,
				granted: request.permissions,
			})
		},
	)
	const apply = (label = LABEL) =>
		manager.createAction({ description: 'label test', labels: [label] }, APP)
	const list = (label = LABEL) => manager.listActions({ labels: [label] }, APP)
	return { store, manager, single, grouped, apply, list }
}

const realFetch = globalThis.fetch
afterEach(() => {
	globalThis.fetch = realFetch
})

function serveManifest(groupPermissions: unknown): void {
	globalThis.fetch = (async () =>
		Response.json({
			metanet: { groupPermissions },
		})) as unknown as typeof fetch
}

describe('LocalWalletPermissionsManager action labels', () => {
	it('asks once: an approved label is not asked again on createAction or listActions', async () => {
		const { store, single, apply, list } = setup()
		await apply()
		expect(single).toHaveLength(1)
		expect(single[0].protocolID).toEqual([1, `action label ${LABEL}`])
		// The key written at grant time is the one the check reads.
		expect(
			await store.findGrant(permissionKeyFromRequest(single[0])),
		).not.toBeNull()

		await apply()
		await list()
		await apply()
		expect(single).toHaveLength(1)
	})

	it('raises a request for a label that was never approved', async () => {
		const { single, list } = setup()
		await list()
		expect(single).toHaveLength(1)
		expect(single[0].actionLabel).toEqual({ label: LABEL, operation: 'list' })
	})

	it('asks again after a denial', async () => {
		const { single, apply } = setup({ answer: 'deny' })
		await expect(apply()).rejects.toThrow('Permission denied')
		await expect(apply()).rejects.toThrow('Permission denied')
		expect(single).toHaveLength(2)
	})

	it('asks again for a different label', async () => {
		const { single, apply } = setup()
		await apply()
		await apply('other label')
		expect(single.map((r) => r.protocolID?.[1])).toEqual([
			`action label ${LABEL}`,
			'action label other label',
		])
	})

	const groupPermissions = {
		protocolPermissions: [
			{ protocolID: [1, `action label ${LABEL}`], description: 'label' },
		],
	}

	it('does not ask singly for a label approved in the group prompt at connect', async () => {
		serveManifest(groupPermissions)
		const { manager, single, grouped, apply, list } = setup({
			config: { seekGroupedPermission: true },
		})
		await manager.waitForAuthentication({}, APP)
		expect(grouped).toHaveLength(1)
		await apply()
		await list()
		expect(grouped).toHaveLength(1)
		expect(single).toHaveLength(0)
	})

	it('does not ask singly when the first use of the label raises the group prompt', async () => {
		serveManifest(groupPermissions)
		const { single, grouped, apply, list } = setup({
			config: { seekGroupedPermission: true },
		})
		await apply()
		await apply()
		await list()
		expect(grouped).toHaveLength(1)
		expect(single).toHaveLength(0)
	})

	it('still refuses an admin label, even with a stored grant', async () => {
		const { store, single, apply, list } = setup()
		await store.putGrant({
			key: permissionKeyFromRequest({
				type: 'protocol',
				originator: APP,
				protocolID: [1, 'action label admin secret'],
			}),
			expiry: 0,
			grantedAt: Date.now(),
		})
		await expect(apply('admin secret')).rejects.toThrow('admin-only')
		await expect(list('admin secret')).rejects.toThrow('admin-only')
		expect(single).toHaveLength(0)
	})

	it('lets the host permission policy refuse a label that has a stored grant', async () => {
		let decision: 'continue' | 'deny' = 'continue'
		const { apply } = setup({
			config: { permissionPolicy: async () => decision },
		})
		await apply()
		decision = 'deny'
		await expect(apply()).rejects.toThrow('Permission denied')
	})

	it('asks again once the stored grant has expired', async () => {
		const { single, apply } = setup({
			expiry: Math.floor(Date.now() / 1000) - 60,
		})
		await apply()
		await apply()
		expect(single).toHaveLength(2)
	})

	it('asks again as soon as the grant is removed from the store', async () => {
		const { store, single, apply } = setup()
		await apply()
		await apply()
		expect(single).toHaveLength(1)
		await store.deleteGrant(permissionKeyFromRequest(single[0]))
		await apply()
		expect(single).toHaveLength(2)
	})

	it('remembers per-operation grants when differentiateActionLabelOperations is set', async () => {
		const { store, single, apply, list } = setup({
			config: { differentiateActionLabelOperations: true },
		})
		await apply()
		await apply()
		expect(single).toHaveLength(1)
		await list()
		await list()
		expect(single.map((r) => r.protocolID?.[1])).toEqual([
			`admin label apply ${LABEL}`,
			`admin label list ${LABEL}`,
		])
		await store.deleteGrant(permissionKeyFromRequest(single[0]))
		await apply()
		expect(single).toHaveLength(3)
	})
})
