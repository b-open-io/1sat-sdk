import { useChat } from '@ai-sdk/react'
import { DefaultChatTransport, isToolUIPart } from 'ai'
import {
	ArrowUp,
	Bot,
	ChevronDown,
	Loader2,
	Settings,
	Sparkles,
} from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Message, MessageContent } from '@/components/ai-elements/message'
import {
	Reasoning,
	ReasoningContent,
	ReasoningTrigger,
} from '@/components/ai-elements/reasoning'
import { Tool, ToolHeader } from '@/components/ai-elements/tool'
import { Button } from '@/components/ui/button'
import { Empty } from '@/components/ui/empty'
import { cn } from '@/lib/utils'
import { WALLET_HTTP_URL } from '../../../shared/constants'

const MONO = 'font-[family-name:var(--font-mono)]'
const SANS = 'font-[family-name:var(--font-sans)]'

/** Available models — fetched dynamically from backend */
interface ModelInfo {
	name: string
	size: string
}

function useAvailableModels() {
	const [models, setModels] = useState<ModelInfo[]>([])
	const [loading, setLoading] = useState(true)

	useEffect(() => {
		async function fetchModels() {
			try {
				const res = await fetch(`${WALLET_HTTP_URL}/api/models`)
				if (res.ok) {
					const data = await res.json()
					setModels(
						(data.models ?? []).map((m: { name: string; size: number }) => ({
							name: m.name,
							size: `${(m.size / 1e9).toFixed(1)} GB`,
						})),
					)
				}
			} catch {
				// Provider not running or wallet server not started
			} finally {
				setLoading(false)
			}
		}
		fetchModels()
	}, [])

	return { models, loading }
}

function ModelSelector({
	value,
	onChange,
	models,
}: {
	value: string
	onChange: (model: string) => void
	models: ModelInfo[]
}) {
	const [open, setOpen] = useState(false)

	return (
		<div className="relative">
			<button
				type="button"
				onClick={() => setOpen(!open)}
				className={cn(
					'flex items-center gap-1.5 px-2 py-1 text-[10px] hover:bg-muted/50 transition-colors',
					MONO,
				)}
				style={{ borderRadius: 4 }}
			>
				<Sparkles size={10} className="text-muted-foreground" />
				<span className={cn('text-muted-foreground', !value && 'italic')}>
					{value ? value.replace(':latest', '') : 'Select model'}
				</span>
				<ChevronDown size={8} className="text-muted-foreground" />
			</button>
			{open && (
				<>
					<button
						type="button"
						className="fixed inset-0 z-40"
						onClick={() => setOpen(false)}
						onKeyDown={(e) => {
							if (e.key === 'Escape') setOpen(false)
						}}
						tabIndex={-1}
						aria-label="Close model picker"
					/>
					<div
						className="absolute top-full left-0 mt-1 z-50 border border-border bg-card shadow-lg min-w-[180px]"
						style={{ borderRadius: 4 }}
					>
						{models.map((m) => (
							<button
								key={m.name}
								type="button"
								onClick={() => {
									onChange(m.name)
									setOpen(false)
								}}
								className={cn(
									'flex items-center justify-between w-full px-3 py-1.5 text-[10px] hover:bg-muted/50 transition-colors',
									m.name === value
										? 'text-foreground'
										: 'text-muted-foreground',
									MONO,
								)}
							>
								<span>{m.name.replace(':latest', '')}</span>
								<span className="text-muted-foreground/60">{m.size}</span>
							</button>
						))}
						{models.length === 0 && (
							<div className="px-3 py-2 text-[10px] text-muted-foreground">
								No models found. Is your AI provider running?
							</div>
						)}
					</div>
				</>
			)}
		</div>
	)
}

interface AiChatViewProps {
	initialQuery?: string
	pageContext?: { url?: string; content?: string }
	onNavigate?: (url: string) => void
}

export function AiChatView({
	initialQuery,
	pageContext,
	onNavigate,
}: AiChatViewProps) {
	const { models, loading } = useAvailableModels()

	// Load AI settings — re-read on mount
	const [aiSettings, setAiSettings] = useState<{
		provider?: string
		baseUrl?: string
		apiKey?: string
		model?: string
	}>({})
	useEffect(() => {
		try {
			const raw = localStorage.getItem('1sat-ai-settings')
			if (raw) setAiSettings(JSON.parse(raw))
		} catch {}
	}, [])

	const selectedModel = aiSettings.model ?? ''
	const [modelOverride, setModelOverride] = useState<string | null>(null)
	const activeModel = modelOverride ?? selectedModel

	const [input, setInput] = useState(initialQuery ?? '')
	const scrollRef = useRef<HTMLDivElement>(null)
	const inputRef = useRef<HTMLTextAreaElement>(null)

	const transport = useMemo(
		() =>
			new DefaultChatTransport({
				api: `${WALLET_HTTP_URL}/api/chat`,
				headers: { 'X-Requested-With': '1SatBrowser' },
				body: {
					model: activeModel,
					context: pageContext,
					provider: aiSettings.provider,
					baseUrl: aiSettings.baseUrl,
					apiKey: aiSettings.apiKey,
				},
			}),
		[
			activeModel,
			pageContext,
			aiSettings.provider,
			aiSettings.baseUrl,
			aiSettings.apiKey,
		],
	)

	const { messages, sendMessage, status, error } = useChat({ transport })

	// Auto-scroll on new messages
	const messageCount = messages.length
	useEffect(() => {
		if (messageCount && scrollRef.current) {
			scrollRef.current.scrollTop = scrollRef.current.scrollHeight
		}
	}, [messageCount])

	// Send initial query exactly once
	const sentInitialRef = useRef(false)
	useEffect(() => {
		if (initialQuery && !sentInitialRef.current) {
			sentInitialRef.current = true
			sendMessage({ text: initialQuery })
		}
	}, [initialQuery, sendMessage])

	const inputValueRef = useRef(input)
	inputValueRef.current = input

	const handleSubmit = useCallback(() => {
		const text = inputValueRef.current.trim()
		if (!text || status !== 'ready') return
		sendMessage({ text })
		setInput('')
	}, [status, sendMessage])

	const handleKeyDown = useCallback(
		(e: React.KeyboardEvent<HTMLTextAreaElement>) => {
			if (e.key === 'Enter' && !e.shiftKey) {
				e.preventDefault()
				handleSubmit()
			}
		},
		[handleSubmit],
	)

	const isStreaming = status === 'streaming'

	if (!activeModel) {
		return (
			<div className="flex flex-col h-full items-center justify-center bg-background">
				<Empty
					icon={Bot}
					title="No AI model configured"
					description="Set up a local AI provider to start chatting."
					action={{
						label: 'Open AI Settings',
						onClick: () => onNavigate?.('1sat://settings/ai'),
					}}
				/>
			</div>
		)
	}

	return (
		<div className="flex flex-col h-full min-h-0 bg-background overflow-hidden">
			{/* Header */}
			<div className="flex items-center justify-between px-4 py-2 border-b border-border shrink-0">
				<div className="flex items-center gap-2">
					<div
						className="flex items-center justify-center w-6 h-6"
						style={{
							borderRadius: 12,
							background: 'hsl(var(--primary))',
						}}
					>
						<Bot size={12} className="text-primary-foreground" />
					</div>
					<span className={cn('text-xs font-semibold text-foreground', SANS)}>
						AI Chat
					</span>
					<ModelSelector
						value={activeModel}
						onChange={setModelOverride}
						models={models}
					/>
				</div>
				<Button
					variant="ghost"
					size="icon-xs"
					onClick={() => onNavigate?.('1sat://settings/ai')}
					aria-label="AI Settings"
				>
					<Settings size={13} className="text-muted-foreground" />
				</Button>
			</div>

			{/* Page context banner */}
			{pageContext?.url && (
				<div className="flex items-center gap-2 px-4 py-1.5 bg-primary/5 border-b border-primary/20 shrink-0">
					<span className={cn('text-[9px] text-primary', MONO)}>
						Context: {pageContext.url}
					</span>
				</div>
			)}

			{/* Messages */}
			<div
				ref={scrollRef}
				className="flex-1 overflow-y-auto px-4 py-3 space-y-4"
			>
				{!activeModel &&
					models.length === 0 &&
					!loading &&
					messages.length === 0 && (
						<Empty
							icon={Sparkles}
							title="Set up AI to get started"
							description="Configure an AI provider in settings to start chatting."
							action={{
								label: 'Open AI Settings',
								onClick: () => onNavigate?.('1sat://settings?tab=ai'),
							}}
							className="h-full"
						/>
					)}

				{messages.length === 0 && !initialQuery && (
					<div className="flex flex-col items-center justify-center h-full gap-3 text-center">
						<div
							className="flex items-center justify-center w-12 h-12"
							style={{
								borderRadius: 24,
								background: 'hsl(var(--primary))',
							}}
						>
							<Bot size={24} className="text-primary-foreground" />
						</div>
						<p className={cn('text-sm font-medium text-foreground', SANS)}>
							Ask anything
						</p>
						<p
							className={cn(
								'text-xs text-muted-foreground max-w-[280px]',
								SANS,
							)}
						>
							Powered by local AI via Ollama. Your conversations stay on your
							machine.
						</p>
					</div>
				)}

				{messages.map((message) => (
					<Message key={message.id} from={message.role} className="text-[11px]">
						<MessageContent>
							{message.parts.map((part, i) => {
								if (part.type === 'text') {
									return (
										<span
											// biome-ignore lint/suspicious/noArrayIndexKey: message parts carry no id and only ever append, so position within the message is stable
											key={`${message.id}-${i}`}
											className="whitespace-pre-wrap"
										>
											{part.text}
										</span>
									)
								}
								if (part.type === 'reasoning') {
									return (
										<Reasoning
											// biome-ignore lint/suspicious/noArrayIndexKey: message parts carry no id and only ever append, so position within the message is stable
											key={`${message.id}-${i}`}
											isStreaming={isStreaming}
										>
											<ReasoningTrigger />
											<ReasoningContent>{part.text}</ReasoningContent>
										</Reasoning>
									)
								}
								if (isToolUIPart(part)) {
									return (
										// biome-ignore lint/suspicious/noArrayIndexKey: message parts carry no id and only ever append, so position within the message is stable
										<Tool key={`${message.id}-${i}`}>
											{part.type === 'dynamic-tool' ? (
												<ToolHeader
													type={part.type}
													state={part.state}
													toolName={part.toolName}
												/>
											) : (
												<ToolHeader type={part.type} state={part.state} />
											)}
										</Tool>
									)
								}
								return null
							})}
						</MessageContent>
					</Message>
				))}

				{isStreaming && messages[messages.length - 1]?.role !== 'assistant' && (
					<div className="flex items-center gap-2 text-muted-foreground">
						<Loader2 size={12} className="animate-spin" />
						<span className="text-[10px]">Thinking...</span>
					</div>
				)}
			</div>

			{/* Error */}
			{error &&
				(error.message.includes('Ollama is not running') ||
				error.message.includes('ECONNREFUSED') ? (
					<div className="px-4 shrink-0 border-t border-border">
						<Empty
							icon={Sparkles}
							title="AI provider not reachable"
							description="Could not connect to your AI provider. Check that it's running or update your settings."
							action={{
								label: 'Open AI Settings',
								onClick: () => onNavigate?.('1sat://settings?tab=ai'),
							}}
						/>
					</div>
				) : (
					<div className="px-4 py-2 border-t border-destructive/30 bg-destructive/5 shrink-0">
						<p className="text-[10px] text-destructive">{error.message}</p>
					</div>
				))}

			{/* Input */}
			<div className="px-4 py-3 border-t border-border shrink-0">
				<div className="flex items-end gap-2">
					<textarea
						ref={inputRef}
						value={input}
						onChange={(e) => setInput(e.target.value)}
						onKeyDown={handleKeyDown}
						placeholder="Ask anything..."
						rows={1}
						className={cn(
							'flex-1 resize-none bg-muted/40 border border-border px-3 py-2 text-xs text-foreground placeholder:text-muted-foreground outline-none',
							SANS,
						)}
						style={{ borderRadius: 6, maxHeight: 120 }}
						disabled={status === 'submitted'}
					/>
					<button
						type="button"
						onClick={handleSubmit}
						disabled={!input.trim() || status !== 'ready'}
						className="flex items-center justify-center w-8 h-8 shrink-0 bg-primary disabled:opacity-30 transition-opacity"
						style={{ borderRadius: 16 }}
						aria-label="Send"
					>
						<ArrowUp size={14} className="text-primary-foreground" />
					</button>
				</div>
			</div>
		</div>
	)
}
