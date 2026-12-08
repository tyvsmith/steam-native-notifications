/** One result shape for the dev tools: JSON with --json, indented text otherwise. */
export function takeJsonFlag(argv: string[]): { json: boolean; args: string[] } {
    return { json: argv.includes('--json'), args: argv.filter(arg => arg !== '--json') };
}
export function printResult(value: unknown, json: boolean): void {
    if (json) { console.log(JSON.stringify(value)); return; }
    const render = (item: any, depth = 0): string => {
        if (item === null || typeof item !== 'object') return String(item);
        if (Array.isArray(item)) return item.map(v => render(v, depth)).join('\n');
        return Object.entries(item).map(([key, v]) => `${'  '.repeat(depth)}${key}: ${v !== null && typeof v === 'object' ? '\n' + render(v, depth + 1) : String(v)}`).join('\n');
    };
    console.log(render(value));
}
export function printError(error: unknown, json: boolean): void {
    const message = error instanceof Error ? error.message : String(error);
    if (json) console.log(JSON.stringify({ ok: false, error: message }));
    else console.error(message);
    process.exitCode = 1;
}
