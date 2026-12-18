/**
 * The signed-in user's steamid64, read from Steam's own client state each
 * time a route needs it, so no startup load can race the first toast.
 * Routing rules read it from here rather than threading it through every
 * call; without it, "my"-page routes come back null rather than broken.
 */
export function steamId(): string | null {
	try {
		const id: unknown = Reflect.get(globalThis, 'App')?.GetCurrentUser?.()?.strSteamID;
		return typeof id === 'string' && /^\d{17}$/.test(id) ? id : null;
	} catch {
		return null;
	}
}

/**
 * The community path addressing the signed-in user: `profiles/<steamid64>`.
 * This is also what Steam's `%mystuff%` template alias resolves to from
 * outside a logged-in session (routes.ts, fillMyStuff).
 */
export function myProfilePath(): string | null {
	const id = steamId();
	return id ? `profiles/${id}` : null;
}
