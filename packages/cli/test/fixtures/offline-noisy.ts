/** Preload for a CLI run: no network, and every fetch logs to stdout. */
globalThis.fetch = (async () => {
	console.log('[noise] console.log')
	console.info('[noise] console.info')
	process.stdout.write('[noise] process.stdout\n')
	throw new Error('offline')
}) as unknown as typeof fetch

export {}
