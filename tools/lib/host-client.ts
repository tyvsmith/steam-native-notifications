import { join } from 'node:path';
import { probeMillennium, millenniumReadiness, millenniumCommand, refreshMillenniumSettings } from './millennium-control';
import { preferenceDefaults } from '../../frontend/settings-schema';
import { normalizeSettings, validateSettingsPatch, type Settings } from '../../frontend/settings-schema';
import { validateDevCommand } from '../../frontend/devcommand';
import { mepCall } from './mep';
import { captureReport } from './cli/capture-millennium';
import { PLUGIN_ID } from './snn';

const repoRoot = join(import.meta.dir, '..', '..');
async function millennium(method: string, params: Record<string, any> = {}): Promise<any> {
    const reply = await mepCall(method, params, { timeoutMs: 1000 });
    if (reply.error !== null && reply.error !== undefined) throw new Error(String(reply.error));
    return reply.result;
}
type Capabilities = { settingsWrite: boolean; sample: boolean; developerCommands: boolean };
export interface ConfigSnapshot { values: Settings; error: string | null }
export type ConfigUpdate = ConfigSnapshot & { runtime: Awaited<ReturnType<typeof refreshMillenniumSettings>> };

/** Backend liveness plus a correlated frontend reply; capture and banner visibility stay unmeasured. */
export async function status() {
    try {
        const plugin = await millennium('plugin.status', { name: PLUGIN_ID });
        const running = plugin?.running === true || plugin?.backend?.running === true;
        const measured = running ? millenniumReadiness(await probeMillennium())
            : { state: 'stopped', hook: 'unknown', control: false, action: 'Enable the plugin and restart Steam', capabilities: { settingsWrite: true, sample: false, developerCommands: false } };
        // Millennium's manifest record names the installed build.
        const config = (await millennium('plugin.get', { name: PLUGIN_ID }).catch((): null => null))?.config;
        return { present: true as boolean | null, status: plugin, version: config?.version || null, sourceCommit: config?.sourceCommit || null,
            ...measured, error: undefined as string | undefined };
    } catch (e: any) {
        const absent = e.code === 'ENOENT' || e.code === 'ECONNREFUSED';
        return { present: absent ? false : null, state: absent ? 'unavailable' : 'unknown', error: String(e.message), capabilities: undefined as Capabilities | undefined, action: undefined as string | null | undefined };
    }
}
async function requireReady(operation: 'sample' | 'developerCommands'): Promise<void> {
    const current = await status();
    if (!(current.present === true && current.capabilities?.[operation] === true && current.state === 'ready'))
        throw new Error(current.action ?? current.error ?? 'Millennium is not ready');
}
export async function readConfig(): Promise<ConfigSnapshot> {
    return { values: normalizeSettings((await millennium('plugin.config.get_all', { name: PLUGIN_ID })).config), error: null };
}
/** Write each key, read the store back, then ask the running frontend to refresh; never retry a write. */
export async function updateConfig(patch: unknown): Promise<ConfigUpdate> {
    const values = validateSettingsPatch(patch);
    try {
        for (const [key, value] of Object.entries(values)) await millennium('plugin.config.set', { name: PLUGIN_ID, key, value });
    } catch (error) {
        const runtime = await refreshMillenniumSettings();
        throw new Error(`Settings write interrupted; some values may have been saved. Live reload ${runtime.refreshed ? 'confirmed' : 'unconfirmed'}. ${String(error)}`);
    }
    let snapshot: ConfigSnapshot;
    try { snapshot = await readConfig(); }
    catch (error) {
        const runtime = await refreshMillenniumSettings();
        throw new Error(`Settings saved, but readback failed. Live reload ${runtime.refreshed ? 'confirmed' : 'unconfirmed'}. ${String(error)}`);
    }
    return { ...snapshot, runtime: await refreshMillenniumSettings() };
}
export function resetConfig(): Promise<ConfigUpdate> {
    return updateConfig(preferenceDefaults(process.platform === 'win32' ? 'windows' : process.platform === 'linux' ? 'linux' : 'unknown'));
}
export async function fire(command: unknown): Promise<unknown> {
    const validated = validateDevCommand(command);
    await requireReady('developerCommands');
    if (!(await readConfig()).values.devFire) throw new Error('Developer commands are disabled');
    return millenniumCommand(validated, false);
}
export async function sample(): Promise<unknown> {
    await requireReady('sample');
    return millenniumCommand(undefined, true);
}
export async function capture(count = 8): Promise<unknown> {
    if (!Number.isSafeInteger(count) || count < 0 || count > 100) throw new Error('Capture count must be 0–100');
    return { status: await status(), lines: await captureReport(join(repoRoot, 'tools/capture'), count), evidence: 'Historical logs; hook freshness and banner visibility unmeasured' };
}
