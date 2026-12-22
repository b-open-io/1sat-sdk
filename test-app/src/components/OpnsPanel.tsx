import {
	buyOpns,
	listOpns,
	registerOpns,
	deregisterOpns,
	type ListOpnsResult,
	type OpnsOperationResponse,
} from '@1sat/actions'
import { readAssetIdTag } from '@1sat/types'
import { useState } from 'react'
import {
	card,
	heading,
	input,
	button,
	buttonDisabled,
	successText,
	errorText,
	label,
	mono,
} from './styles'
import { useLog } from './LogContext'
import { useActionFlags } from './useActionFlags'
import { useOneSatContext } from './useActions'

/**
 * OpNS list + publish — primary surface for testing gated permission cards.
 */
export function OpnsPanel() {
	const ctx = useOneSatContext()
	const flags = useActionFlags()
	const { log } = useLog()
	const [list, setList] = useState<ListOpnsResult | null>(null)
	const [id, setId] = useState('')
	const [domain, setDomain] = useState('1sat.name')
	const [opnsOverlay, setOpnsOverlay] = useState('')
	const [name, setName] = useState('')
	const [avatar, setAvatar] = useState('')
	const [buyOutpoint, setBuyOutpoint] = useState('')
	const [loading, setLoading] = useState(false)
	const [result, setResult] = useState<string | null>(null)
	const [error, setError] = useState<string | null>(null)

	async function handleList() {
		if (!ctx) return
		setLoading(true)
		setError(null)
		log('info', 'listOpns...')
		try {
			const res = await listOpns.execute(ctx, { limit: 50 })
			setList(res)
			log('success', `listOpns: ${res.outputs.length} name(s)`)
		} catch (err: unknown) {
			const msg = err instanceof Error ? err.message : String(err)
			setError(msg)
			log('error', `listOpns failed: ${msg}`)
		} finally {
			setLoading(false)
		}
	}

	/** What the name overlay said to the broadcast transaction. */
	function logOverlay({ overlay }: OpnsOperationResponse) {
		if (!overlay) return
		const said = overlay.note ?? overlay.error
		if (said) log('error', `name overlay: ${said}`)
		else log('success', `name overlay admitted: ${overlay.admitted.join(', ')}`)
	}

	async function handleRegister() {
		if (!ctx || !id || !opnsOverlay) return
		setLoading(true)
		setResult(null)
		setError(null)
		log(
			'info',
			`registerOpns: id=${id} domain=${domain}${name ? ` name=${name}` : ''}${avatar ? ` avatar=${avatar}` : ''}`,
		)
		try {
			const res = await registerOpns.execute(ctx, {
				id,
				opnsOverlay,
				profile: {
					domain,
					...(name && { name }),
					...(avatar && { avatar }),
				},
				...flags,
			})
			if (res.error) throw new Error(res.error)
			logOverlay(res)
			setResult(res.txid ?? 'no txid')
			log('success', `registerOpns txid: ${res.txid}`)
		} catch (err: unknown) {
			const msg = err instanceof Error ? err.message : String(err)
			setError(msg)
			log('error', `registerOpns failed: ${msg}`)
		} finally {
			setLoading(false)
		}
	}

	async function handleDeregister() {
		if (!ctx || !id || !opnsOverlay) return
		setLoading(true)
		setResult(null)
		setError(null)
		log('info', `deregisterOpns: id=${id}`)
		try {
			const res = await deregisterOpns.execute(ctx, {
				id,
				opnsOverlay,
				...flags,
			})
			if (res.error) throw new Error(res.error)
			logOverlay(res)
			setResult(res.txid ?? 'no txid')
			log('success', `deregisterOpns txid: ${res.txid}`)
		} catch (err: unknown) {
			const msg = err instanceof Error ? err.message : String(err)
			setError(msg)
			log('error', `deregisterOpns failed: ${msg}`)
		} finally {
			setLoading(false)
		}
	}

	async function handleBuy() {
		if (!ctx || !buyOutpoint || !opnsOverlay) return
		setLoading(true)
		setResult(null)
		setError(null)
		log('info', `buyOpns: ${buyOutpoint}`)
		try {
			const res = await buyOpns.execute(ctx, {
				outpoint: buyOutpoint,
				opnsOverlay,
				...flags,
			})
			if (res.error) throw new Error(res.error)
			logOverlay(res)
			setResult(res.txid ?? 'no txid')
			log('success', `buyOpns txid: ${res.txid}`)
		} catch (err: unknown) {
			const msg = err instanceof Error ? err.message : String(err)
			setError(msg)
			log('error', `buyOpns failed: ${msg}`)
		} finally {
			setLoading(false)
		}
	}

	const actDisabled = !ctx || loading || !id || !opnsOverlay

	return (
		<div style={card}>
			<div
				style={{
					display: 'flex',
					justifyContent: 'space-between',
					alignItems: 'center',
				}}
			>
				<div style={heading}>OpNS (permission test)</div>
				<button
					style={
						!ctx || loading
							? buttonDisabled
							: { ...button, fontSize: '0.75rem', padding: '0.3rem 0.6rem' }
					}
					disabled={!ctx || loading}
					onClick={handleList}
				>
					{loading ? '…' : 'Refresh'}
				</button>
			</div>
			<p style={{ color: '#888', fontSize: '0.75rem', margin: '0 0 0.75rem' }}>
				Publish should show one “Publish name” card (no bare Sign payload).
			</p>

			<label style={label} htmlFor="opns-overlay">
				Name overlay (required)
			</label>
			<input
				id="opns-overlay"
				style={input}
				placeholder="instance root URL, e.g. https://1sat.name"
				value={opnsOverlay}
				onChange={(e) => setOpnsOverlay(e.target.value)}
			/>
			<label style={label}>Asset id</label>
			<input
				style={input}
				placeholder="from list below"
				value={id}
				onChange={(e) => setId(e.target.value)}
			/>
			<label style={label} htmlFor="opns-domain">
				Domain (required)
			</label>
			<input
				id="opns-domain"
				style={input}
				placeholder="BRC-169 domain, e.g. 1sat.name"
				value={domain}
				onChange={(e) => setDomain(e.target.value)}
			/>
			<label style={label}>Name (optional)</label>
			<input
				style={input}
				placeholder="display name for paymail public-profile"
				value={name}
				onChange={(e) => setName(e.target.value)}
			/>
			<label style={label}>Avatar origin (optional)</label>
			<input
				style={input}
				placeholder="txid_vout of an image ordinal"
				value={avatar}
				onChange={(e) => setAvatar(e.target.value)}
			/>
			<div style={{ display: 'flex', gap: '0.5rem', marginBottom: '0.75rem' }}>
				<button
					style={actDisabled ? buttonDisabled : button}
					disabled={actDisabled}
					onClick={handleRegister}
				>
					Publish (register)
				</button>
				<button
					style={actDisabled ? buttonDisabled : { ...button, background: '#444' }}
					disabled={actDisabled}
					onClick={handleDeregister}
				>
					Unpublish
				</button>
			</div>

			<label style={label}>Buy listing (outpoint)</label>
			<input
				style={input}
				placeholder="txid.vout"
				value={buyOutpoint}
				onChange={(e) => setBuyOutpoint(e.target.value)}
			/>
			<button
				style={!ctx || loading || !buyOutpoint || !opnsOverlay ? buttonDisabled : button}
				disabled={!ctx || loading || !buyOutpoint || !opnsOverlay}
				onClick={handleBuy}
			>
				Buy Name
			</button>

			{result && <div style={successText}>TXID: {result}</div>}
			{error && <div style={errorText}>{error}</div>}

			<div style={{ maxHeight: 220, overflow: 'auto', marginTop: '0.5rem' }}>
				{list?.outputs.map((o) => {
					const assetId = readAssetIdTag(o.tags)
					const name = o.tags?.find((t) => t.startsWith('name:'))?.slice(5)
					const published = o.tags?.includes('opns:published')
					return (
						<button
							key={o.outpoint}
							type="button"
							onClick={() => assetId && setId(assetId)}
							style={rowBtn}
						>
							<div style={{ fontWeight: 600 }}>{name ?? '(unnamed)'}</div>
							{assetId && <div style={{ ...mono, color: '#7dd3fc' }}>id: {assetId}</div>}
							<div style={mono}>{o.outpoint}</div>
							<div style={{ color: '#888', fontSize: '0.7rem' }}>
								{published ? 'published' : 'unpublished'}
							</div>
						</button>
					)
				})}
				{list && list.outputs.length === 0 && (
					<p style={{ color: '#666', fontSize: '0.8rem' }}>No OpNS names in wallet</p>
				)}
			</div>
		</div>
	)
}

const rowBtn: React.CSSProperties = {
	display: 'block',
	width: '100%',
	textAlign: 'left',
	background: '#141414',
	border: '1px solid #2a2a2a',
	borderRadius: 6,
	padding: '0.5rem',
	marginBottom: 6,
	cursor: 'pointer',
	color: 'inherit',
}
