/**
 * The one test entrypoint. Bun suites share a process unless they install
 * module mocks, which leak across files and so get a process each. Lua suites
 * run under LuaJIT, the runtime Millennium hosts the backend in.
 */
import { readFileSync } from 'node:fs';

const bun = process.execPath;
const root = import.meta.dir + '/..';
const linuxOnly = ['tools/wayland-focus-protocol.test.ts'];
// Glob answers with the platform's separator; the lists here use '/'.
const suites = [...new Bun.Glob('tools/*.test.ts').scanSync(root)].map(file => file.replaceAll('\\', '/')).sort().filter(file => !linuxOnly.includes(file));
const mocked = suites.filter(file => readFileSync(`${root}/${file}`, 'utf8').includes('mock.module('));
const shared = [
    [bun, 'test', ...suites.filter(file => !mocked.includes(file)).map(file => `./${file}`)],
    ...mocked.map(file => [bun, 'test', `./${file}`]),
];
const linux = [
    ['luajit', 'tools/test-backend'],
    [bun, 'test', ...linuxOnly.map(file => `./${file}`)],
    ...['game-focus', 'gamescope-focus', 'wayland-abi', 'windows-focus-adapter'].map(name => ['luajit', `tools/${name}.test.lua`]),
];
const windows = [
    ['powershell.exe', '-NoProfile', '-File', 'tools/test-windows-notify-lifecycle.ps1'],
    ['powershell.exe', '-NoProfile', '-File', 'tools/test-windows-focus.ps1'],
    ['powershell.exe', '-NoProfile', '-File', 'tools/test-windows-notify-action.ps1', '-Offline'],
    ['powershell.exe', '-NoProfile', '-File', 'tools/test-game-focus.ps1'],
];
const group = process.argv[2] ?? 'all';
if (process.argv.length > 3 || !['all', 'shared', 'linux', 'windows'].includes(group)) {
    throw new Error('Usage: bun tools/test.ts [all|shared|linux|windows]');
}
if ((group === 'linux' && process.platform !== 'linux') || (group === 'windows' && process.platform !== 'win32')) {
    throw new Error(`${group} checks require their native platform`);
}
const native = process.platform === 'linux' ? linux : process.platform === 'win32' ? windows : null;
if (group === 'all' && !native) throw new Error('Use shared checks on unsupported platforms');
const commands = group === 'shared' ? shared : group === 'linux' ? linux : group === 'windows' ? windows : [...shared, ...native!];
for (const command of commands) {
    console.log(`\n> ${command.slice(1).join(' ')}`);
    const child = Bun.spawn(command, { cwd: root, stdin: 'inherit', stdout: 'inherit', stderr: 'inherit' });
    const code = await child.exited;
    if (code !== 0) process.exit(code || 1);
}
export {};
