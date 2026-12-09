// tools/config, minus the usage header that stays in the entrypoint.
import { readConfig, resetConfig, updateConfig } from '../host-client';
import { usageFromHeader } from '../snn';
import { printError, printResult, takeJsonFlag } from './output';

export async function main(entry: string): Promise<void> {
    const { json, args } = takeJsonFlag(process.argv.slice(2));
    const [verb, key, value] = args;
    try {
        if (verb === 'get' && args.length === 1) printResult(await readConfig(), json);
        else if (verb === 'set' && args.length === 3 && (value === 'true' || value === 'false')) printResult(await updateConfig({ [key!]: value === 'true' }), json);
        else if (verb === 'reset' && args.length === 1) printResult(await resetConfig(), json);
        else { console.log(usageFromHeader(entry)); process.exitCode = 2; }
    } catch (e) { printError(e, json); }
}
