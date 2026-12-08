import { setVerboseDiagnostics } from '../shared/diagnostics';
import { pluginConfig, subscribePluginConfig } from 'millennium';
import { DEFAULTS, isSettingKey, normalizeSettings, validateSettingsPatch, type Settings } from '../shared/settings';
export { DEFAULTS } from '../shared/settings';
export type { Settings } from '../shared/settings';

// Millennium can miss config pushes into the plugin's isolated world. Publish
// completed reads and writes locally so the panel and delivery use one snapshot.
let current: Settings = { ...DEFAULTS };
let revision = 0;

function publish(next: Settings): Settings {
	current = next;
	setVerboseDiagnostics(current.verboseDiagnostics);
	return current;
}

/**
 * Read the whole store. A config event that lands mid-read bumps the revision,
 * and the read is retried rather than letting the older answer overwrite it.
 */
export async function refreshSettings(): Promise<Settings> {
	for (let attempt = 0; attempt < 5; attempt++) {
		const before = revision;
		const next = normalizeSettings(await pluginConfig.getAll());
		if (revision === before) return publish(next);
	}
	throw new Error('Settings changed during read; retry the operation');
}

/** Validate, write each key, then publish what the store holds. Throws on failure. */
export async function writeSettings(raw: Partial<Settings>): Promise<Settings> {
	const patch = validateSettingsPatch(raw);
	try {
		for (const [key, value] of Object.entries(patch)) await pluginConfig.set(key, value as any);
		const next = normalizeSettings(await pluginConfig.getAll());
		revision++;
		return publish(next);
	} catch (error) {
		throw new Error(`Settings write failed: ${String(error)}`);
	}
}

/** Every config change, from any writer. Starlight binds direct SDK calls only. */
export function subscribeSettings(listener: (key: string, value: unknown) => void): () => void {
	return subscribePluginConfig(listener);
}

export function settings(): Settings {
	return current;
}

/** Keep removal and malformed-value behavior aligned with the panel defaults. */
function absorb(key: string, value: unknown): void {
	if (isSettingKey(key)) {
		revision++;
		publish({ ...current, [key]: typeof value === 'boolean' ? value : DEFAULTS[key] });
	}
}

let subscribed = false;
let loading: Promise<Settings> | null = null;
let loaded = false;

/** True once the first load settled; until then settings() holds the defaults. */
export function settingsLoaded(): boolean {
	return loaded;
}

/** The first load's result. A toast captured during startup waits for it. */
export function settingsReady(): Promise<Settings> {
	return loading ?? loadSettings();
}

/**
 * pluginConfig talks to Millennium's own config store, not this plugin's
 * backend, so the backend race the old document load retried around cannot
 * happen; the short retry covers only the first frames of a cold start.
 */
export function loadSettings(): Promise<Settings> {
	const attempt = readSettings().finally(() => { loaded = true; });
	loading ??= attempt;
	return attempt;
}

async function readSettings(): Promise<Settings> {
	if (!subscribed) {
		subscribed = true;
		subscribePluginConfig((key, value) => absorb(key, value));
	}
	for (let attempt = 0; attempt < 5; attempt++) {
		try {
			return await refreshSettings();
		} catch {
			/* store not up yet; retry below */
		}
		await new Promise((resolve) => setTimeout(resolve, 500));
	}
	return current;
}
