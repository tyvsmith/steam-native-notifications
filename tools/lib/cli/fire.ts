// tools/fire, minus the usage header that stays in the entrypoint.
import { planFire } from '../devtools';
import { fire, sample } from '../host-client';
import { usageFromHeader } from '../snn';
import { printError, printResult, takeJsonFlag } from './output';

/** Validate the arguments, then send the sample or developer command to Millennium. */
export async function developerCommand(args: string[]): Promise<unknown> {
    if (args.length === 1 && args[0] === '--sample') return sample();
    const plan = planFire(args);
    if (plan.kind !== 'queue') throw new Error(plan.kind === 'error' ? plan.message : 'Missing developer command');
    return fire(plan.command);
}
export async function main(entry: string): Promise<void> {
    const { json, args } = takeJsonFlag(process.argv.slice(2));
    try {
        if (!args.length || ['--help', '-h'].includes(args[0]!)) { console.log(usageFromHeader(entry)); process.exitCode = 2; return; }
        printResult(await developerCommand(args), json);
    } catch (e) { printError(e, json); }
}
