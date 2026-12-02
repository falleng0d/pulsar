/** A session link stays bound to the sharing revision the operator opened. */
export function sharedAddress(id: string, revision: number, prompt?: string) {
	return `shared:${revision}:${encodeURIComponent(id)}${prompt === undefined ? "" : `:${encodeURIComponent(prompt)}`}`;
}
