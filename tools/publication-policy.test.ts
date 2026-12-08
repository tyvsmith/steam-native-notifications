import { expect, test } from 'bun:test';
import { readFileSync, readdirSync } from 'node:fs';

const star = 'me.tysmith.steam-native-notifications.star';
const workflowDirectory = new URL('../.github/workflows/', import.meta.url);
const workflows = Object.fromEntries(readdirSync(workflowDirectory)
  .filter(name => /\.ya?ml$/.test(name))
  .map(name => [
    name.replace(/\.ya?ml$/, ''),
    Bun.YAML.parse(readFileSync(new URL(name, workflowDirectory), 'utf8')) as any,
  ]));
const buildSteps = workflows.build.jobs.build.steps;

test('one job packs the bare checkout before installing anything, then tests', () => {
  expect(Object.keys(workflows.build.jobs)).toEqual(['build']);
  const runs = buildSteps.map((step: any) => step.run ?? '');
  const pack = runs.findIndex((run: string) => run.includes('--release --source-commit'));
  const install = runs.indexOf('bun install --frozen-lockfile');
  expect(pack).toBeGreaterThan(-1);
  expect(install).toBeGreaterThan(pack);
  expect(runs).toContain('bun run test');
  expect(runs.some((run: string) => run.includes('git status --porcelain'))).toBe(true);
});

test('the build uploads exactly one asset, the verified .star', () => {
  const uploads = buildSteps.filter((step: any) => step.uses?.startsWith('actions/upload-artifact@'));
  expect(uploads).toHaveLength(1);
  expect(uploads[0].if).toBe('${{ inputs.upload || inputs.millennium_release }}');
  expect(uploads[0].with.path).toBe(`dist/${star}`);
});

test('the rolling release publishes only the .star', () => {
  const latest = workflows.ci.jobs.latest.steps;
  const downloads = latest.filter((step: any) => step.uses?.startsWith('actions/download-artifact@'));
  expect(downloads.map((step: any) => step.with.name)).toEqual([star]);
  const publish = latest.find((step: any) => step.name === 'Publish the plugin under the latest pre-release');
  expect(publish.run).toContain('assets=("$star")');
  expect(JSON.stringify(latest)).not.toContain('.tgz');
});

test('numbered releases create a draft with the verified .star', () => {
  expect(workflows.release.jobs.build.with).toEqual({ millennium_release: true });
  const release = workflows.release.jobs.release.steps;
  const downloads = release.filter((step: any) => step.uses?.startsWith('actions/download-artifact@'));
  expect(downloads.map((step: any) => step.with.name)).toEqual([star]);
  const publish = release.find((step: any) => step.name === 'Create the GitHub release draft');
  expect(publish.run).toContain(`gh release create "$TAG" dist/${star}`);
  expect(publish.run).toContain('--draft --verify-tag');
  expect(publish.run).not.toContain('.tgz');
  expect(publish.run).toContain('--notes-file dist/release-notes.md');
  expect(publish.run).not.toContain('--generate-notes');
});

test('dry-run publication remains disabled by default', () => {
  expect(workflows.release.on.workflow_dispatch.inputs.dry_run.default).toBe(true);
  const publish = workflows.release.jobs.release.steps.find((step: any) => step.name === 'Create the GitHub release draft');
  expect(publish.if).toBe('${{ !inputs.dry_run }}');
});
