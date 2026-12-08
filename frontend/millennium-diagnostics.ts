import { reportDiagnostic } from './backend';
import { devControlActive, runDevControl } from './devfire';
import { safeJson } from './log';
import { currentHookState } from './runtime';
import { refreshSettings } from './settings';

let generation = 0;
let active = false;

/** Called through Millennium's plugin export table, in this plugin's isolated world. */
async function handleControl(payload: string): Promise<void> {
    const epoch = generation;
    try {
        const request = JSON.parse(payload);
        const live = () => active && epoch === generation && Number.isSafeInteger(request.deadline) && request.deadline > Date.now();
        if (!live() || typeof request.id !== 'string') return;
        if (request.kind === 'status') {
            let refresh: { settingsRefreshed?: boolean; error?: string } = {};
            if (request.command === 'refresh-settings') {
                try { await refreshSettings(); refresh = { settingsRefreshed: true }; }
                catch { refresh = { settingsRefreshed: false, error: 'Settings reload failed' }; }
            }
            if (!live()) return;
            await reportDiagnostic('status', safeJson({ id: request.id, hook: currentHookState(), control: devControlActive(), ...refresh }));
        } else if (request.kind === 'sample' || request.kind === 'dev') {
            const result = devControlActive() ? await runDevControl(request, request.kind === 'sample') : { ok: false, error: 'Frontend control unavailable' };
            if (live()) await reportDiagnostic('command', safeJson({ id: request.id, result }));
        }
    } catch { /* A failed push leaves the caller unconfirmed. */ }
}

export function startMillenniumDiagnostics(): () => void {
    const epoch = ++generation;
    active = true;
    return () => { if (epoch === generation) { active = false; generation++; } };
}

/** Return before frontend RPC reports back to the backend event loop. */
export function receiveControl(payload: string): void { void handleControl(payload); }
