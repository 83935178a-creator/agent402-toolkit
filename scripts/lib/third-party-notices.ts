// THIRD_PARTY_NOTICES for a bundled npm package (queue 315, approval 105: pay-mcp's npm build is one esbuild bundle,
// so code from its dependencies is copied into our dist files and their licence texts must ship with it).
// Input: esbuild metafile input paths (relative to the build's working directory). Output: one text file listing every
// bundled package with version, licence, repository and licence text. Refuses licences outside the permissive list.
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

export interface BundledPackage {
  name: string;
  version: string;
  license: string;
  repository: string | null;
  licenseText: string | null;
}

/** Licence identifiers a bundled package may use (an SPDX expression may combine them with OR / AND). */
export const PERMISSIVE = ['MIT', 'Apache-2.0', 'ISC', 'BSD-2-Clause', 'BSD-3-Clause', '0BSD', 'CC0-1.0', 'Unlicense', 'BlueOak-1.0.0'] as const;

export function licenseAllowed(expr: string): boolean {
  const ids = expr.replace(/[()]/g, ' ').split(/\s+(?:OR|AND)\s+|\s+/).filter(Boolean);
  return ids.length > 0 && ids.every((id) => (PERMISSIVE as readonly string[]).includes(id));
}

/** Package root folders (as relative paths) of every node_modules input, deduplicated and sorted. */
export function packageRootsFromInputs(inputs: string[]): string[] {
  const roots = new Set<string>();
  for (const raw of inputs) {
    const p = raw.replace(/\\/g, '/');
    const i = p.lastIndexOf('node_modules/');
    if (i < 0) continue;
    const rest = p.slice(i + 'node_modules/'.length).split('/');
    const n = rest[0].startsWith('@') ? 2 : 1;
    if (rest.length <= n) continue;
    roots.add(p.slice(0, i + 'node_modules/'.length) + rest.slice(0, n).join('/'));
  }
  return [...roots].sort();
}

const LICENSE_FILE = /^(licen[cs]e|copying)([.-]|$)/i;

export function readBundledPackage(dir: string): BundledPackage {
  const pj = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as {
    name: string; version: string; license?: string | { type?: string }; licenses?: { type?: string }[]; repository?: string | { url?: string };
  };
  const license = typeof pj.license === 'string' ? pj.license : pj.license?.type ?? pj.licenses?.map((l) => l.type).filter(Boolean).join(' OR ') ?? '';
  const repository = typeof pj.repository === 'string' ? pj.repository : pj.repository?.url ?? null;
  const file = existsSync(dir) ? readdirSync(dir).filter((f) => LICENSE_FILE.test(f)).sort()[0] : undefined;
  const licenseText = file ? readFileSync(join(dir, file), 'utf8').replace(/\r\n/g, '\n').trim() : null;
  return { name: pj.name, version: pj.version, license, repository, licenseText };
}

/**
 * Notice text. Throws when a package has no licence, a licence outside PERMISSIVE, or (except Apache-2.0, whose full
 * text is this package's own LICENSE file) no licence file to copy.
 */
export function renderNotices(pkgName: string, pkgVersion: string, packages: BundledPackage[]): string {
  const seen = new Map<string, BundledPackage>();
  for (const p of packages) seen.set(`${p.name}@${p.version}`, p);
  const list = [...seen.values()].sort((a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version));
  const problems: string[] = [];
  for (const p of list) {
    if (!p.license) problems.push(`${p.name}@${p.version}: no licence in package.json`);
    else if (!licenseAllowed(p.license)) problems.push(`${p.name}@${p.version}: licence "${p.license}" is not on the permissive list`);
    else if (!p.licenseText && p.license !== 'Apache-2.0') problems.push(`${p.name}@${p.version}: ${p.license} without a licence file to copy`);
  }
  if (problems.length) throw new Error(`THIRD_PARTY_NOTICES: ${problems.join('; ')}`);
  const head = [
    `Third-party software notices for ${pkgName} ${pkgVersion}`,
    '',
    `The files in dist/ are a bundle: the build copies code from the ${list.length} open-source packages below into them.`,
    'Each package is listed with its version, licence and repository, followed by its licence text.',
    'Packages under Apache-2.0 that ship no licence file are covered by the Apache License 2.0 text in the LICENSE file of this package.',
    '',
  ];
  const body = list.map((p) => [
    '-'.repeat(72),
    `${p.name} ${p.version}`,
    `License: ${p.license}`,
    ...(p.repository ? [`Repository: ${p.repository.replace(/^git\+/, '')}`] : []),
    '',
    p.licenseText ?? 'No licence file in the package. Licence: Apache-2.0 (full text: LICENSE in this package).',
    '',
  ].join('\n'));
  return head.join('\n') + '\n' + body.join('\n');
}
