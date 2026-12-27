/** Stand-in for `opal serve`: bun fake-child.ts <port> [--host address] [--localhost-only 1] [--crash-after ms] [--bad-if-file path]. */
import { readFileSync } from 'node:fs';

const [portArg, ...rest] = process.argv.slice(2);
const opt = (name: string) => {
	const i = rest.indexOf(name);
	return i >= 0 ? rest[i + 1] : undefined;
};
const badFile = opt('--bad-if-file');
if (badFile && readFileSync(badFile, 'utf8').includes('BAD')) {
	console.error('bad binary');
	process.exit(3);
}
const localhostOnly = opt('--localhost-only') !== undefined;
Bun.serve({
	port: Number(portArg),
	hostname: opt('--host') ?? '127.0.0.1',
	fetch: (req) =>
		localhostOnly && req.headers.get('host') !== `localhost:${portArg}`
			? new Response(null, { status: 421 })
			: Response.json({ ok: true })
});
console.log(`fake child listening on ${portArg}`);
console.error('fake child stderr line');
const crash = opt('--crash-after');
if (crash) setTimeout(() => process.exit(7), Number(crash));
process.on('SIGTERM', () => process.exit(0));
