import { expect, test } from 'bun:test';
import { platformFrom } from '../frontend/platform';

test('the CEF platform string decides the host OS', () => {
	expect(platformFrom('Linux x86_64')).toBe('linux');
	expect(platformFrom('Win32')).toBe('windows');
	expect(platformFrom('MacIntel')).toBe('macos');
	for (const value of ['', 'FreeBSD amd64', undefined, null, 32]) expect(platformFrom(value)).toBe('unknown');
});
