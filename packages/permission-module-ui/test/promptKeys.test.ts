import { expect, it } from 'bun:test'
import { answerForKey } from '../src/OneSatPermissionPrompt'

const key = (key: string, repeat = false) => ({ key, repeat })

it('rejects on Escape and approves on no key', () => {
	expect(answerForKey(key('Escape'))).toBe('reject')
	// Enter anywhere in the window used to approve, even while it was held down
	// from before the prompt appeared or while Reject had the focus.
	for (const name of ['Enter', ' ', 'a'])
		for (const repeat of [false, true])
			expect(answerForKey(key(name, repeat))).toBeUndefined()
})
