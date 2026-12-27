/** install.sh on a system with wget and no curl, against a wget that answers from this file. */
import { afterAll, expect, test } from 'bun:test';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const SCRIPT = join(import.meta.dir, '../../install.sh');
const dir = mkdtempSync(join(tmpdir(), 'opal-install-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

/** GNU wget: with -S it prints each header to stderr, indented by two spaces. */
const WGET = `#!/bin/sh
out=; url=; headers=
while [ $# -gt 0 ]; do
	case "$1" in
		-O) out="$2"; shift ;;
		-S) headers=1 ;;
		http*) url="$1" ;;
	esac
	shift
done
case "$url" in
	*/releases/latest)
		[ -n "$headers" ] && printf '  HTTP/1.1 302 Found\\r\\n  Location: https://github.com/amorphous-engineering/OPAL/releases/tag/v2.0.7\\r\\n  HTTP/1.1 200 OK\\r\\n' >&2 ;;
	*/download/v2.0.7/SHA256SUMS) cat "$FAKE/SHA256SUMS" ;;
	*/download/v2.0.7/opal-*) cp "$FAKE/program" "$out" ;;
	*) exit 8 ;;
esac
`;

test.skipIf(process.platform === 'win32')('with only wget, the installer finds the Latest release and installs it', () => {
	const bin = join(dir, 'bin');
	const home = join(dir, 'home');
	mkdirSync(bin);
	mkdirSync(home);
	for (const tool of ['sh', 'uname', 'awk', 'tr', 'wc', 'cut', 'cat', 'cp', 'mv', 'rm', 'mkdir', 'mktemp', 'chmod', 'basename', 'sha256sum', 'shasum']) {
		const path = Bun.which(tool);
		if (path) symlinkSync(path, join(bin, tool));
	}
	writeFileSync(join(bin, 'wget'), WGET);
	chmodSync(join(bin, 'wget'), 0o755);
	const program = 'x'.repeat(4096);
	writeFileSync(join(dir, 'program'), program);
	const hash = new Bun.CryptoHasher('sha256').update(program).digest('hex');
	const assets = ['macos-x86_64', 'macos-arm64', 'linux-x86_64', 'linux-arm64'];
	writeFileSync(join(dir, 'SHA256SUMS'), assets.map((a) => `${hash}  opal-${a}\n`).join(''));

	const run = Bun.spawnSync(['sh', SCRIPT], { env: { PATH: bin, HOME: home, TMPDIR: dir, FAKE: dir } });
	expect(run.stderr.toString()).not.toContain('error');
	expect(run.stdout.toString()).toContain('OPAL v2.0.7 installed');
	const installed = join(home, '.local/bin/opal');
	expect(existsSync(installed) && readFileSync(installed, 'utf8')).toBe(program);
});
