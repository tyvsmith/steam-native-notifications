import { createDiagnosticLogger, diagnosticsVerbose } from '../shared/diagnostics';
import { hostMethod } from './host';
export { LOG_PREFIXES } from './logvocab';

/**
 * Diagnostics for the whole frontend, kept out of index so any module can log
 * without importing the capture path. The prefixes tools/capture reads are in
 * logvocab.ts; renaming a written prefix breaks tools/snn.test.ts until that
 * list follows.
 */
const logLine = hostMethod('Log');

/** Never throws: diagnostics must not take the notification path down. */
export const dlog = createDiagnosticLogger(line => logLine(line), diagnosticsVerbose);

/**
 * JSON.stringify throws outright on a BigInt, and Steam's decoded values can be
 * any protobuf scalar. A debug line that throws killed every notification once
 * already, so serialising for logs is done defensively.
 */
export function safeJson(value: unknown): string {
	try {
		return JSON.stringify(value, (_k, v) => (typeof v === 'bigint' ? `${v}n` : v)) ?? 'undefined';
	} catch (e) {
		return `<unserialisable: ${(e as Error)?.message ?? e}>`;
	}
}
