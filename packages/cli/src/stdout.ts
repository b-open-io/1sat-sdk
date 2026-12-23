/**
 * What owns stdout. Under `--json` stdout carries only what a command prints
 * with {@link printDocument}; everything else written to it (console.log in
 * the packages the CLI loads, prompts) goes to stderr.
 */

import { Console } from 'node:console'

let writeDocument: ((text: string) => void) | undefined

/** Keep stdout for {@link printDocument}. Call before loading anything that logs. */
export function reserveStdout(): void {
	if (writeDocument) return
	const write = process.stdout.write.bind(process.stdout)
	writeDocument = (text) => {
		write(text)
	}
	process.stdout.write = process.stderr.write.bind(
		process.stderr,
	) as typeof process.stdout.write
	// Bun's console does not go through process.stdout.
	const toStderr = new Console({
		stdout: process.stderr,
		stderr: process.stderr,
	})
	for (const method of [
		'log',
		'info',
		'debug',
		'dir',
		'dirxml',
		'table',
		'group',
		'groupCollapsed',
		'groupEnd',
		'count',
		'timeEnd',
		'timeLog',
	] as const) {
		console[method] = toStderr[method].bind(toStderr)
	}
}

/** Print one line (or a whole JSON document) on the real stdout. */
export function printDocument(text: string): void {
	if (writeDocument) writeDocument(`${text}\n`)
	else console.log(text)
}
