# @opal/plugin-sdk

A plugin is one program that OPAL starts and stops. It reads OPAL data through the API.
It can show panels in OPAL pages and receive webhooks.

## Files

A plugin repository has these files:

- `manifest.json`: the id, name, version, `main`, permissions, settings and panels.
- `src/plugin.ts`: the source.
- `dist/plugin.js`: the bundle. `main` in the manifest names this file.

Commit `dist/`. OPAL installs the repository as it is and does not build it.

## Write a plugin

```ts
import { definePlugin, html, panelPage, userOf, verifyHmac } from '@opal/plugin-sdk';

export default definePlugin({
	start: async (ctx) => ctx.log('started', ctx.id),
	events: {
		record_changed: async (event, ctx) => ctx.log(event.data)
	},
	reconcile: { everyMinutes: 10, run: async (ctx) => {} },
	routes(app, ctx) {
		app.get('/panel/issue', (c) =>
			c.html(panelPage({ title: 'Tasks', theme: c.req.query('theme'), body: html`<p>${c.req.query('number')}</p>` }))
		);
		app.post('/hooks/task', async (c) => {
			const ok = verifyHmac(String(ctx.settings.secret), await c.req.text(), c.req.header('x-signature'));
			return ok ? c.json({ ok: true }) : c.json({ error: 'bad_signature' }, 401);
		});
	}
});
```

`definePlugin` starts the plugin at once. Do not call another start function.

## Context

| Field | Meaning |
|---|---|
| `id` | The plugin id. |
| `api` | The typed OPAL client. It is the same client as in the frontend. |
| `settings` | The setting values. Secrets are included. |
| `dataDir` | A folder the plugin owns. OPAL keeps it when the plugin is updated or disabled, and deletes it when the plugin is removed. |
| `log(...)` | Writes one line to stdout. |
| `opalUrl` | The base URL of OPAL. |

An API call that fails throws `OpalApiError` with `status`, `code` and `message`.

## Environment

OPAL sets these variables. The plugin fails at start when one is missing.

- `OPAL_URL`: base URL of OPAL, without a trailing slash.
- `OPAL_TOKEN`: API token of the plugin user. It is limited to the permissions in the manifest.
- `OPAL_PLUGIN_ID`: the manifest id.
- `OPAL_PLUGIN_PORT`: the port to listen on. The host is `127.0.0.1`.
- `OPAL_PLUGIN_DATA`: the data folder.
- `OPAL_SETTINGS`: JSON with all setting values.

The server passes these, `BUN_BE_BUN`, and only the basics from its own environment: `PATH`, home and
temp folders, locale, time zone, proxy settings and extra CA certificates. It does not pass its own
secrets or `OPAL_DATA_DIR`. Put what a plugin needs in its settings.

## Trust

The token limits a plugin's API calls. What limits its process depends on the system, and on macOS, on Windows and on Linux without Landlock nothing does: the plugin has shell-level access, runs as the same user as OPAL and can read the database. Where Linux could confine it but a check fails, the plugin does not start. The README in the OPAL repository has the table. Install only plugins you would trust with a login on that machine.

## Running confined

On Linux a plugin normally runs confined. Write it to work both ways:

- Keep files in `dataDir`. It is the only place a plugin can write. `HOME` and `TMPDIR` point inside it, and `/tmp` is out of reach. OPAL makes `TMPDIR` before each start; while anything but a folder is there, the plugin does not start.
- Everything the plugin loads must be in its own repository. Parent folders are out of reach, so bundle dependencies into `dist/`.
- System programs under `/usr` run, and they inherit the same limits. OPAL stops only the plugin's own process, so end each program you started when the plugin gets `SIGTERM`.
- Network connections work. Unix sockets do not, and neither do `chmod` and `chown` by path, kernel keyrings or `io_uring`. Set a new file's mode when you create it.

## Permissions

`permissions.ops` in the manifest lists the operations the plugin's token may call: `issues.list`, `issues.*`.
Files and images are not operations, but they need a permission too:

- `attachments.download` (or `attachments.list`): the bytes of an attachment or a blob.
- `users.getAvatar`: a user's photo.

- `plugins.proxy`: calling `/plugins/<id>/...` with the token, for any plugin. Without it, the token is refused there. A plugin needs this only to call another plugin.

## HTTP

The SDK serves `GET /__health` and then your routes. OPAL reaches them at `/plugins/<id>/<path>`.
Webhooks use `/hooks/<id>/<path>` and reach your `/hooks/<path>` route. They carry no login.
Always check the signature of a webhook with `verifyHmac`.

A redirect must stay on the plugin's own paths. Use a relative address or one that starts with `/plugins/<id>/`. OPAL answers any other redirect with status 502.
The answer to an action or an `optionsFrom` request must not be a redirect.

In the manifest, the `path` of a panel or an action and `optionsFrom` are paths the plugin serves. They start with `/` and have no `.` or `..` segment and no `\`.

`userOf(c)` returns the signed-in person from the `X-Opal-User` header, or `null`.

## Events and reconcile

The SDK reads the event stream and calls `events[type]`. An error in a handler is logged. It never stops the plugin.
The SDK reconnects after a failure. After each connection, and every `everyMinutes`, it runs `reconcile`.
Two reconcile runs never overlap. Use reconcile to repair what you missed while the stream was down.

## Panels

`panelPage({ title, body, theme })` returns a full HTML page with the OPAL colours.
Build `body` with `html`. It escapes every value you insert. Use `raw(text)` only for HTML you trust.

In a panel page, `window.opal.params` holds the query parameters and `window.opal.fetch(path, init)`
calls your plugin with the panel token. The page sends its height to OPAL by itself.

## Build

```bash
bun build src/plugin.ts --target=bun --outfile dist/plugin.js
```

The bundle holds hono, zod and the SDK. Nothing else is needed at run time.

## Test

Pass `{ env, signals: false }` as the second argument of `definePlugin` to run it in a test.
The returned handle has `port`, `ready` and `stop()`.
