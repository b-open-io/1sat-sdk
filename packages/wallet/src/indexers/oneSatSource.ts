/**
 * The input a 1-sat output's satoshi comes from (BRC-159 first-satoshi
 * ordering): the input whose satoshi range starts at the output's first
 * satoshi and holds exactly 1 satoshi. Undefined when there is none: a new
 * origin for an ordinal, or a name whose satoshi went elsewhere (burned).
 *
 * @param inputSatoshis - satoshis of each input, in input order
 * @param outputSatoshis - satoshis of each output, in output order
 * @param vout - the output asked about
 * @returns the input index
 */
export function oneSatSourceInput(
	inputSatoshis: readonly (number | bigint)[],
	outputSatoshis: readonly (number | bigint)[],
	vout: number,
): number | undefined {
	let outSat = 0n
	for (let i = 0; i < vout; i++) outSat += BigInt(outputSatoshis[i] ?? 0)
	let satsIn = 0n
	for (let i = 0; i < inputSatoshis.length; i++) {
		const sats = BigInt(inputSatoshis[i] ?? 0)
		if (satsIn === outSat && sats === 1n) return i
		satsIn += sats
		if (satsIn > outSat) return undefined
	}
	return undefined
}
