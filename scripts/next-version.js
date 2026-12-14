#!/usr/bin/env node
// Decides which version the publish workflow releases and exports it as VERSION (and TAG_EXISTS)
// to the following steps through $GITHUB_ENV.
//
//   1. The workflow was started by a version tag            → that tag.
//   2. A version was typed in "Run workflow"                → that version.
//   3. Otherwise (merge to develop, or the box left empty)  → highest released version, patch + 1.
//
// "Highest released version" looks at both npm and the git tags, so a release that reached only one
// of the two is never reused.

'use strict';

const {execFileSync} = require('node:child_process');
const fs = require('node:fs');

const SEMVER = /^(\d+)\.(\d+)\.(\d+)(-[0-9A-Za-z.-]+)?$/;
const STABLE = /^(\d+)\.(\d+)\.(\d+)$/;

function run(command, commandArguments) {
  try {
    return execFileSync(command, commandArguments, {encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore']}).trim();
  } catch {
    return '';
  }
}

function fail(message) {
  console.error(`::error::${message}`);
  process.exit(1);
}

function compareStable(first, second) {
  const firstParts = first.split('.').map(Number);
  const secondParts = second.split('.').map(Number);
  for (let index = 0; index < 3; index += 1) {
    if (firstParts[index] !== secondParts[index]) return firstParts[index] - secondParts[index];
  }
  return 0;
}

const packageName = require('../package.json').name;

const publishedVersions = (() => {
  const output = run('npm', ['view', packageName, 'versions', '--json']);
  if (!output) return [];
  const parsed = JSON.parse(output);
  return Array.isArray(parsed) ? parsed : [parsed];
})();

const tagVersions = run('git', ['tag', '--list'])
  .split('\n')
  .map((tagName) => tagName.trim().replace(/^v/, ''))
  .filter(Boolean);

function nextPatch() {
  const stableVersions = [...publishedVersions, ...tagVersions].filter((version) => STABLE.test(version));
  if (stableVersions.length === 0) return '1.0.0';
  const [major, minor, patch] = stableVersions.sort(compareStable).at(-1).split('.').map(Number);
  return `${major}.${minor}.${patch + 1}`;
}

const startedByTag = process.env.GITHUB_REF_TYPE === 'tag';
const requestedVersion = (process.env.REQUESTED_VERSION ?? '').trim().replace(/^v/, '');

let version;
let source;
if (startedByTag) {
  version = (process.env.GITHUB_REF_NAME ?? '').replace(/^v/, '');
  source = 'the pushed tag';
} else if (requestedVersion) {
  version = requestedVersion;
  source = 'the version typed in "Run workflow"';
} else {
  version = nextPatch();
  source = 'the next patch after the highest released version';
}

if (!SEMVER.test(version)) {
  fail(`"${version}" is not a version like 1.2.0 or 1.2.0-beta.1.`);
}
if (publishedVersions.includes(version)) {
  fail(`${packageName}@${version} is already on npm. Use a new version number.`);
}

const tagExists = startedByTag || tagVersions.includes(version);

console.log(`Publishing ${packageName}@${version} (${source}).`);
if (process.env.GITHUB_ENV) {
  fs.appendFileSync(process.env.GITHUB_ENV, `VERSION=${version}\nTAG_EXISTS=${tagExists}\n`);
}
