/**
 * dsh-agentic-pet — the pet-surface bundle's runtime glue plugin plus
 * the bundle patch (`cordis.patch.yml`, declared by the `dsh.bundle.patch`
 * manifest field). The plugin owns the pet-surface glue: it resolves the built
 * pet renderer dist (workspace knowledge of this bundle, never user config)
 * and registers the `/pet` prefix route over the web composition, serving the
 * desktop pet's page through Connection's browser authentication — the same
 * token/cookie chain the Web GUI uses, so the desktop pet attaches to dsh as
 * an authenticated client (`interactions=answer`) rather than a file-bridge
 * observer. The route registers in the raw `handler` form and adapts to Fetch
 * at the edge, because resource-typed routes postdate the installed 0.2.1-rc.3
 * desktop webserver; Connection's authorizeIndex has the same version split
 * and is branched on a webserver capability probe. The dist location follows
 * the `@deepseek-ai/dsh-web-frontend` precedent: anchored on the app package
 * manifest, never configured.
 * @module dsh-agentic-pet
 */
import { execFileSync, spawn } from 'node:child_process';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { appendFileSync, existsSync, readFileSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { mkdir, readFile, unlink, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { createRequire } from 'node:module';
import { dirname, extname, join, normalize, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { planSummon } from "./carrier-summon.js";
import { admitSummon, instanceSlotOf, isExtraInstanceId, nextInstanceId, PRIMARY_PET_ID, readInstancePlan, withInstancePlanLock } from "./instances.js";
import { installPetDriver } from "./driver.js";
import { installLockStale, isProcessAlive, parseInstallLock } from "./electron-lock.js";
import { writeElectronRuntimeStatus } from "./electron-runtime-status.js";
import { installSettingsPage } from "./settings-page.js";
import { installPetService, petHome } from "./service.js";
import { destroyPetData, WHALE_DIR } from "./petdata.js";
/** Stable Cordis plugin name. */
export const name = 'pet-surface';
/**
 * Services required before the `/pet` route can register. `sessionController`
 * is a SIBLING plugin row's service (the api-session-controller row in the
 * same composition): a command-style ctx.get from this row's fiber never sees
 * it (the petTools/petService precedent), while static inject is resolved by
 * the Loader ACROSS rows and waits for that row to mount — the webServer
 * precedent. Every profile mounting this bundle mounts the web-app rows too,
 * so the dependency is always satisfiable.
 */
export const inject = ['webServer', 'connection', 'sessionController', 'workspaceController'];
/** The URL path prefix the pet renderer is served under. No trailing slash. */
export const PET_PATH_PREFIX = '/whale598';
// ↑ 前缀含专属标识（whale598）：'/pet' 太通用，易与其他插件的路由注册撞车。
/**
 * Locator file naming this runtime's authenticated root for the pet carrier.
 * The desktop shell keeps its authenticated URL in process memory only, so a
 * bundle inside that runtime is the only component positioned to publish it.
 * The carrier prefers the env override, then this file's freshest live
 * publisher, then falls back to spawning its own profile.
 */
export function petLocatorPath() {
    // whale598/ 命名空间（与注册表/数据仓库一致）；载体 readLocatorUrl 双路读取
    return join(process.env.DSH_HOME ?? join(homedir(), '.dsh'), 'whale598', 'pet-surface-url.json');
}
const HTML_MIME = 'text/html; charset=utf-8';
const MIME = {
    '.html': HTML_MIME,
    '.js': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.png': 'image/png',
    '.svg': 'image/svg+xml',
    '.webp': 'image/webp',
    '.ico': 'image/x-icon',
    '.json': 'application/json',
    '.map': 'application/json',
    '.webmanifest': 'application/manifest+json',
    '.woff2': 'font/woff2',
};
const STATIC_MISS_CODES = new Set([
    'ENOENT',
    'EISDIR',
    'ENOTDIR',
]);
/**
 * Dist location is workspace knowledge of this bundle: anchored on the pet app
 * package manifest, not configured. Existence is a request-time concern — the
 * route reads files per request, so a composition whose pet page is never
 * visited boots without the dist being built.
 */
function resolveDistIndex() {
    const require = createRequire(import.meta.url);
    try {
        // Source/暂装 layout: the renderer package's dist (canonical, freshly
        // built by every deploy).
        return join(dirname(require.resolve('@deepseek-ai/dsh-pet/package.json')), 'dist-renderer', 'index.html');
    }
    catch {
        // Installed-from-registry layout: @deepseek-ai/dsh-pet is not a
        // dependency of the published package — the tgz ships the same dist
        // inside carrier/ (files: carrier/**), one directory up from lib/.
        const shipped = join(dirname(fileURLToPath(import.meta.url)), '..', 'carrier', 'dist-renderer', 'index.html');
        if (existsSync(shipped))
            return shipped;
        throw new Error('pet-app: the pet renderer dist is not resolvable from this composition (neither @deepseek-ai/dsh-pet nor the shipped carrier dist)');
    }
}
/** A Response body that is `bytes` itself, without the copy a buffer body gets. */
function bytesBody(bytes) {
    return new ReadableStream({
        start(controller) {
            controller.enqueue(bytes);
            controller.close();
        },
    });
}
/**
 * Answer one GET or HEAD `/pet` request. The URL path is the full server
 * pathname (`/pet` prefix included); it must be exactly the prefix or stay
 * under it. The index entry (`/whale598`, `/whale598/`, `/whale598/index.html`) passes
 * Connection's browser authentication; every other file is public with a weak
 * ETag and `cache-control: no-cache`, answering a matching `If-None-Match`
 * with 304. Traversal outside the dist root is 403, missing paths are 404, a
 * malformed percent-escape rejects (the adapter answers 400 over HTTP), and
 * non-GET/HEAD is 405. The index serves raw, deliberately NOT through
 * webServer.renderIndex: the web boot injections (opaque boot background,
 * module-system bootstrap) are Web-GUI concerns that would paint the
 * transparent pet window opaque.
 */
export async function servePetStatic(request, distRoot, distIndex, authorizeIndex) {
    const pathname = decodeURIComponent(new URL(request.url).pathname);
    // Prefix guard: anything not under PET_PATH_PREFIX is an ordinary miss.
    // (The webserver only routes the prefix here, but servePetStatic is also
    // unit-driven — and a path SHORTER than the prefix would degenerate the
    // slice below into serving the index to a foreign path.)
    if (!(pathname === PET_PATH_PREFIX || pathname.startsWith(`${PET_PATH_PREFIX}/`))) {
        return new Response(null, { status: 404 });
    }
    const relative = pathname === PET_PATH_PREFIX || pathname === `${PET_PATH_PREFIX}/`
        ? '/'
        : pathname.slice(PET_PATH_PREFIX.length);
    const target = resolve(normalize(join(distRoot, relative)));
    // Traversal rejection: the target must be distRoot itself (`/`) or stay
    // under it. `sep`, not '/': resolve() emits backslash paths on Windows,
    // where a '/' suffix would reject every legitimate subpath as traversal.
    if (target !== distRoot && !target.startsWith(distRoot + sep))
        return new Response(null, { status: 403 });
    let body;
    let headers;
    try {
        if (target === distRoot || target === distIndex) {
            const refusal = authorizeIndex();
            if (refusal !== undefined)
                return refusal;
            body = await readFile(distIndex, 'utf8');
            headers = { 'content-type': HTML_MIME };
        }
        else {
            body = await readFile(target);
            // Weak: gzip changes the transferred bytes.
            const cache = { 'cache-control': 'no-cache', etag: `W/"${createHash('sha1').update(body).digest('base64url')}"` };
            if (request.headers.get('if-none-match') === cache.etag)
                return new Response(null, { status: 304, headers: cache });
            headers = { 'content-type': MIME[extname(target)] ?? 'application/octet-stream', ...cache };
        }
    }
    catch (error) {
        // Only absent or non-file targets are 404; other filesystem failures reach
        // the adapter, which answers 400 over HTTP.
        if (!STATIC_MISS_CODES.has(error.code))
            throw error;
        return new Response(null, { status: 404 });
    }
    if (request.method === 'HEAD')
        return new Response(null, { status: 200, headers });
    return new Response(typeof body === 'string' ? body : bytesBody(body), { status: 200, headers });
}
/**
 * The pet surface's own credential on the dsh 0.3 Connection (Cordis 4.2):
 * `authorizeIndex` / `authenticatedUrl` are gone, WebServer routes demand auth
 * by default, and Connection adjudicates them through `webserver/authorize`
 * plus the registered authentication providers. The plugin registers a
 * provider and carries a per-process token in the carrier URL: the first page
 * load presents it as `?pet_session=…` and is answered with a cookie that the
 * carrier's Electron session keeps for the /whale598 page and every
 * /api/pet-settings/* fetch.
 */
const PET_SURFACE_COOKIE = 'dsh-pet-surface';
const PET_SESSION_QUERY = 'pet_session';
function timingSafeEqualString(left, right) {
    const a = Buffer.from(left, 'utf8');
    const b = Buffer.from(right, 'utf8');
    return a.length === b.length && timingSafeEqual(a, b);
}
/** One cookie value from Fetch `Headers` or node:http request headers. */
function cookieValue(headers, name) {
    let raw;
    if (headers instanceof Headers) {
        raw = headers.get('cookie') ?? undefined;
    }
    else if (typeof headers === 'object' && headers !== null) {
        const value = headers.cookie;
        if (Array.isArray(value))
            raw = value.filter((part) => typeof part === 'string').join('; ');
        else if (typeof value === 'string')
            raw = value;
    }
    if (raw === undefined)
        return undefined;
    for (const part of raw.split(';')) {
        const at = part.indexOf('=');
        if (at < 0 || part.slice(0, at).trim() !== name)
            continue;
        return part.slice(at + 1).trim();
    }
    return undefined;
}
/** Whether one Connection admission request carries the surface token — in the
 * cookie after the first navigation, or in the URL query on that first load. */
export function surfaceCredentialValid(request, token) {
    if (typeof request !== 'object' || request === null)
        return false;
    const record = request;
    const cookie = cookieValue(record.headers, PET_SURFACE_COOKIE);
    if (cookie !== undefined && timingSafeEqualString(cookie, token))
        return true;
    if (typeof record.url !== 'string')
        return false;
    try {
        const value = new URL(record.url).searchParams.get(PET_SESSION_QUERY);
        return value !== null && timingSafeEqualString(value, token);
    }
    catch {
        return false;
    }
}
/** Set-Cookie value for the carrier's first page load (query carries the token). */
export function surfaceCookieHeader(requestUrl, token) {
    if (typeof requestUrl !== 'string')
        return undefined;
    let value;
    try {
        value = new URL(requestUrl, 'http://127.0.0.1').searchParams.get(PET_SESSION_QUERY);
    }
    catch {
        return undefined;
    }
    if (value === null || !timingSafeEqualString(value, token))
        return undefined;
    return `${PET_SURFACE_COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax`;
}
/** The environment minus Electron's Node-mode flag, so a spawned GUI child is a GUI child. */
function stripRunAsNode(env) {
    const clean = { ...env };
    delete clean.ELECTRON_RUN_AS_NODE;
    return clean;
}
/** One raw webserver handler request's absolute URL. */
function absoluteUrl(req) {
    return `http://${req.headers.host ?? '127.0.0.1'}${req.url ?? '/'}`;
}
/** Normalize a node header value (string | string[] | undefined) for Fetch. */
function headerValue(value) {
    return Array.isArray(value) ? value.join(', ') : value;
}
/**
 * Register the `/pet` prefix route with a raw handler serving the pet renderer
 * dist, and publish the locator. The handler form predates resource-typed
 * routes, so one code path serves both the installed 0.2.1-rc.3 desktop
 * webserver and current builds; authorizeIndex branches on whether the
 * webserver carries the resource API (`readResource` arrived with it).
 * @param ctx - plugin context carrying the webServer and connection services.
 */
export function apply(ctx) {
    const distIndex = resolveDistIndex();
    const distRoot = dirname(distIndex);
    const authorizeIndex = ctx.connection;
    const supportsResourceApi = typeof ctx.webServer.readResource === 'function';
    // dsh 0.3 (Cordis 4.2 + the Connection authentication registry) removed
    // Connection.authorizeIndex / Connection.authenticatedUrl; every WebServer
    // route now demands auth by default and Connection adjudicates it through
    // `webserver/authorize` + registered providers. Probe that face; when present
    // the pet surface registers its own provider and mints a per-process token
    // for the carrier URL instead of the old authorizeIndex flow.
    const connectionFace = ctx.connection;
    // Reading `ctx.connection.authentication` as a property trips Cordis's
    // traceable-proxy inject check (`cannot get property
    // "connection.authentication" without inject`) — the sub-service is only
    // reachable through ctx.get (statical inject would break older hosts that
    // never provide it).
    const authRegistry = ctx.get('connection.authentication');
    const surfaceAuth = typeof authRegistry?.register === 'function' && typeof connectionFace.createPeer === 'function';
    const surfaceToken = randomBytes(32).toString('base64url');
    if (surfaceAuth && authRegistry !== undefined && connectionFace.createPeer !== undefined) {
        const peer = connectionFace.createPeer({ principal: { kind: 'owner' } });
        ctx.effect(() => authRegistry.register({
            authenticate: (request) => (surfaceCredentialValid(request, surfaceToken) ? peer : undefined),
        }), 'pet-surface: carrier authentication provider');
    }
    const authorizeToResponse = (req) => {
        // dsh 0.3: the WebServer's own auth gate (default required) + Connection's
        // webserver/authorize already admitted the request through our provider.
        if (surfaceAuth)
            return undefined;
        if (supportsResourceApi) {
            // Current Connection writes its refusal through a Fetch adapter. The
            // synthetic Request carries the audience (Host) and the admission
            // cookie: audience mismatches reject an otherwise valid cookie.
            let status = 401;
            let headers = {};
            let body;
            const requestHeaders = {};
            const host = headerValue(req.headers.host);
            if (host !== undefined)
                requestHeaders.host = host;
            const cookie = headerValue(req.headers.cookie);
            if (cookie !== undefined)
                requestHeaders.cookie = cookie;
            const admitted = authorizeIndex.authorizeIndex(new Request(absoluteUrl(req), { headers: requestHeaders }), {
                writeHead(nextStatus, nextHeaders) {
                    status = nextStatus;
                    headers = nextHeaders;
                },
                end(text) { body = text; },
            });
            return admitted ? undefined : new Response(body ?? '', { status, headers });
        }
        // Pre-resource Connection form: authorizeIndex answers a refusal by
        // writing the raw response itself; capture that write as a Response.
        let status = 401;
        let headers = {};
        let body;
        const capture = {
            writeHead(nextStatus, nextHeaders) {
                status = nextStatus;
                headers = nextHeaders ?? {};
            },
            setHeader(name, value) { headers[name] = String(value); },
            end(text) { if (text !== undefined)
                body = String(text); },
        };
        const admitted = authorizeIndex.authorizeIndex(req, capture);
        return admitted ? undefined : new Response(body ?? '', { status, headers });
    };
    ctx.effect(() => ctx.webServer.register({
        kind: 'prefix',
        path: PET_PATH_PREFIX,
        handler: async (req, res) => {
            const ifNoneMatch = headerValue(req.headers['if-none-match']);
            const request = new Request(absoluteUrl(req), {
                method: req.method ?? 'GET',
                ...(ifNoneMatch === undefined ? {} : { headers: { 'if-none-match': ifNoneMatch } }),
            });
            const response = await servePetStatic(request, distRoot, distIndex, () => authorizeToResponse(req));
            const responseHeaders = Object.fromEntries(response.headers.entries());
            const setCookie = surfaceAuth ? surfaceCookieHeader(req.url, surfaceToken) : undefined;
            if (setCookie !== undefined)
                responseHeaders['set-cookie'] = setCookie;
            res.writeHead(response.status, responseHeaders);
            if (req.method === 'HEAD' || response.body === null) {
                res.end();
                return;
            }
            res.end(Buffer.from(await response.arrayBuffer()));
        },
    }), 'pet-surface: /pet route');
    // Publish the locator after the tree settles (the webserver's port is part
    // of the boot the Loader still owns mid-activation), mirroring how web-app
    // times its URL line. A hand-built tree without a Loader is already whole.
    const authenticatedRoot = () => {
        if (ctx.get('webServer') === undefined || ctx.get('connection') === undefined)
            return undefined;
        const root = `${ctx.webServer.protocol}//127.0.0.1:${String(ctx.webServer.port)}`;
        // dsh 0.3: no Connection.authenticatedUrl — the carrier URL carries our
        // provider token (query) and the first page load trades it for a cookie.
        if (surfaceAuth)
            return `${root}${PET_PATH_PREFIX}/?${PET_SESSION_QUERY}=${surfaceToken}`;
        return ctx.connection.authenticatedUrl(root);
    };
    const publishLocator = (url) => {
        const record = `${JSON.stringify({ url, since: Date.now(), pid: process.pid })}\n`;
        void mkdir(dirname(petLocatorPath()), { recursive: true })
            .then(() => writeFile(petLocatorPath(), record, 'utf8'))
            .catch((error) => {
            console.error(`pet-surface: could not write the locator file: ${error instanceof Error ? error.message : String(error)}`);
        });
    };
    /** Carrier spawn diagnostics; the packaged host's stderr is not visible. */
    const logCarrier = (line) => {
        try {
            appendFileSync(join(dirname(petLocatorPath()), 'carrier-spawn.log'), `${new Date().toISOString()} ${line}\n`, 'utf8');
        }
        catch { /* diagnostics stay best-effort */ }
    };
    /**
     * The desktop profile directory is Low-integrity (inheritable), so an
     * electron.exe installed into it by pnpm inherits Low and Chromium crashes
     * on spawn (exit 0x80000003). The host itself runs at Medium, so raising
     * the label in place is enough; a later pnpm install that re-creates the
     * files is healed the same way on the next activation.
     */
    const ensureElectronUsable = (binary) => {
        if (process.platform !== 'win32')
            return binary;
        try {
            const acl = execFileSync('icacls', [binary], { encoding: 'utf8', windowsHide: true });
            if (!/Low Mandatory Level/i.test(acl))
                return binary;
            execFileSync('icacls', [dirname(binary), '/setintegritylevel', '(OI)(CI)M', '/T'], {
                windowsHide: true, stdio: 'ignore', timeout: 30_000,
            });
            logCarrier(`raised electron integrity to Medium: ${dirname(binary)}`);
        }
        catch (error) {
            logCarrier(`could not raise electron integrity: ${error instanceof Error ? error.message : String(error)}`);
        }
        return binary;
    };
    /**
     * Locate the npm `electron` package WITHOUT loading it. Loading the module
     * (`require('electron')`) runs its lazy installer synchronously — a ~250 MB
     * download inside the host's event loop — so only the manifest is resolved
     * here; installing is a separate, background step.
     */
    const findNpmElectronPackage = () => {
        try {
            const require = createRequire(import.meta.url);
            const pkgDir = dirname(require.resolve('electron/package.json'));
            if (existsSync(join(pkgDir, 'package.json')))
                return pkgDir;
        }
        catch { /* no package.json export; fall back to the walk-up */ }
        try {
            let dir = dirname(fileURLToPath(import.meta.url));
            for (let i = 0; i < 8; i += 1) {
                const pkgDir = join(dir, 'node_modules', 'electron');
                if (existsSync(join(pkgDir, 'package.json')))
                    return pkgDir;
                const parent = dirname(dir);
                if (parent === dir)
                    break;
                dir = parent;
            }
        }
        catch { /* electron dependency not found on disk */ }
        return undefined;
    };
    const npmElectronBinary = (pkgDir) => {
        try {
            const exe = readFileSync(join(pkgDir, 'path.txt'), 'utf8').trim();
            const binary = join(pkgDir, 'dist', exe);
            return existsSync(binary) ? binary : undefined;
        }
        catch {
            return undefined;
        }
    };
    const installLockPath = (pkgDir) => join(pkgDir, '.dsh-pet-install.lock');
    const acquireInstallLock = (pkgDir) => {
        const lock = installLockPath(pkgDir);
        const write = () => { writeFileSync(lock, JSON.stringify({ pid: process.pid, at: Date.now() }), { flag: 'wx' }); };
        try {
            write();
            return true;
        }
        catch { /* the lock already exists; inspect its owner */ }
        let raw;
        let mtimeMs = 0;
        try {
            raw = readFileSync(lock, 'utf8');
            mtimeMs = statSync(lock).mtimeMs;
        }
        catch {
            // The lock vanished between the failed create and this read: try to own it.
            try {
                write();
                return true;
            }
            catch {
                return false;
            }
        }
        const owner = raw === undefined ? undefined : parseInstallLock(raw)?.pid;
        const ownerPid = typeof owner === 'number' ? owner : undefined;
        if (!installLockStale(raw, mtimeMs, Date.now())) {
            logCarrier(ownerPid === undefined
                ? `electron install lock unreadable but fresh; waiting: ${lock}`
                : `electron install lock held by pid ${String(ownerPid)} (alive); waiting: ${lock}`);
            return false;
        }
        const dead = ownerPid !== undefined && !isProcessAlive(ownerPid);
        logCarrier(`electron install lock stale (${ownerPid === undefined ? 'unreadable' : `pid ${String(ownerPid)} ${dead ? 'dead' : 'expired'}`}); taking over: ${lock}`);
        try {
            unlinkSync(lock);
        }
        catch { /* another activation removed it first */ }
        try {
            write();
            return true;
        }
        catch {
            return false;
        }
    };
    const releaseInstallLock = (pkgDir) => {
        const lock = installLockPath(pkgDir);
        try {
            const owner = parseInstallLock(readFileSync(lock, 'utf8'))?.pid;
            // A takeover after the absolute cap may have replaced our lock; never
            // delete the new owner's file on the way out.
            if (typeof owner === 'number' && owner !== process.pid)
                return;
        }
        catch { /* unreadable or already gone: fall through to cleanup */ }
        try {
            unlinkSync(lock);
        }
        catch { /* already gone */ }
    };
    const NPMMIRROR_ELECTRON = 'https://npmmirror.com/mirrors/electron/';
    const INSTALL_TIMEOUT_MS = 20 * 60_000;
    let activeInstallChild;
    const writeRuntimeStatus = (status) => {
        writeElectronRuntimeStatus(petHome(), status);
    };
    /**
     * Install the npm electron binary off the activation path. The package's
     * lazy installer is a large download; running it synchronously (which
     * `require('electron')` does) freezes the host, so it runs as a child with
     * progress in the spawn log. The lock is owner-liveness based: a host that
     * dies mid-download never blocks the next activation.
     */
    const installNpmElectron = async (pkgDir, attempt) => {
        const installer = join(pkgDir, 'install.js');
        if (!existsSync(installer)) {
            logCarrier(`electron binary missing and install.js not found: ${pkgDir}`);
            writeRuntimeStatus({ state: 'unavailable', updatedAt: Date.now(), error: `install.js not found in ${pkgDir}` });
            return { kind: 'unavailable', error: `install.js not found in ${pkgDir}` };
        }
        if (!acquireInstallLock(pkgDir)) {
            writeRuntimeStatus({ state: 'busy', updatedAt: Date.now() });
            return { kind: 'busy' };
        }
        const explicitMirror = (process.env.ELECTRON_MIRROR ?? process.env.npm_config_electron_mirror ?? '').trim();
        const mirror = explicitMirror !== ''
            ? explicitMirror
            : attempt % 2 === 0 ? NPMMIRROR_ELECTRON : undefined;
        const source = explicitMirror !== '' ? 'explicit' : mirror === undefined ? 'github' : 'npmmirror';
        const startedAt = Date.now();
        writeRuntimeStatus({ state: 'downloading', updatedAt: startedAt, startedAt, attempt: attempt + 1, source });
        logCarrier(`electron binary missing; installing in background (attempt ${String(attempt + 1)}, source=${source}): ${pkgDir}`);
        return await new Promise((resolveInstall) => {
            let settled = false;
            let timeout = undefined;
            const finish = (result) => {
                if (settled)
                    return;
                settled = true;
                if (timeout !== undefined)
                    clearTimeout(timeout);
                activeInstallChild = undefined;
                releaseInstallLock(pkgDir);
                if (result.kind === 'installed') {
                    writeRuntimeStatus({ state: 'ready', updatedAt: Date.now(), startedAt, finishedAt: Date.now(), attempt: attempt + 1, source });
                }
                else if (result.kind === 'failed') {
                    writeRuntimeStatus({ state: 'failed', updatedAt: Date.now(), startedAt, attempt: attempt + 1, source, error: result.error });
                }
                resolveInstall(result);
            };
            let stderr = '';
            let stdout = '';
            let lastProgress = 0;
            const env = { ...process.env, ELECTRON_RUN_AS_NODE: '1' };
            if (mirror === undefined) {
                delete env.ELECTRON_MIRROR;
                delete env.npm_config_electron_mirror;
            }
            else {
                env.ELECTRON_MIRROR = mirror;
            }
            let child;
            try {
                child = spawn(process.execPath, [installer], {
                    cwd: pkgDir,
                    env,
                    stdio: ['ignore', 'pipe', 'pipe'],
                    windowsHide: true,
                });
            }
            catch (error) {
                const message = error instanceof Error ? error.message : String(error);
                logCarrier(`electron install failed to start: ${message}`);
                finish({ kind: 'failed', error: message });
                return;
            }
            activeInstallChild = child;
            timeout = setTimeout(() => {
                logCarrier(`electron install timed out after ${String(INSTALL_TIMEOUT_MS / 60_000)} min (source=${source}); killing pid=${String(child.pid ?? 'unknown')}`);
                child.kill();
                finish({ kind: 'failed', error: `timed out after ${String(INSTALL_TIMEOUT_MS / 60_000)} min` });
            }, INSTALL_TIMEOUT_MS);
            child.stdout?.setEncoding('utf8');
            child.stdout?.on('data', (chunk) => {
                stdout = `${stdout}${chunk}`.slice(-2_000);
                const now = Date.now();
                if (now - lastProgress > 5_000) {
                    lastProgress = now;
                    const line = stdout.split(/\r?\n/).map(part => part.trim()).filter(Boolean).pop();
                    if (line !== undefined)
                        logCarrier(`electron install: ${line}`);
                }
            });
            child.stderr?.setEncoding('utf8');
            child.stderr?.on('data', (chunk) => { stderr = `${stderr}${chunk}`.slice(-2_000); });
            child.on('error', (error) => {
                logCarrier(`electron install failed to start: ${error.message}`);
                finish({ kind: 'failed', error: error.message });
            });
            child.on('exit', (code) => {
                if (code !== 0) {
                    const detail = stderr.trim() || 'no stderr';
                    logCarrier(`electron install failed (exit ${String(code)}, source=${source}): ${detail}`);
                    finish({ kind: 'failed', error: `exit ${String(code)}: ${detail}` });
                    return;
                }
                const binary = npmElectronBinary(pkgDir);
                if (binary === undefined) {
                    logCarrier(`electron install exited 0 but the binary is still missing: ${pkgDir}`);
                    finish({ kind: 'failed', error: 'binary still missing after a successful install' });
                    return;
                }
                logCarrier(`electron installed: ${binary}`);
                finish({ kind: 'installed', binary: ensureElectronUsable(binary) });
            });
        });
    };
    /**
     * Auto-start the pet window. A bare Electron binary runs any app directory
     * (`electron.exe <dir>`), but a PACKAGED one (the installed desktop) loads
     * its own app and dies on its single-instance lock instead — so the
     * resolution order is an explicit env override, a binary staged beside this
     * package, then the `electron` npm dependency. The carrier's single-instance
     * lock collapses duplicates.
     */
    const resolveElectron = () => {
        const override = process.env.DSH_PET_ELECTRON;
        if (override !== undefined && override !== '') {
            if (existsSync(override))
                return { binary: override };
            logCarrier(`DSH_PET_ELECTRON is set but missing, falling back: ${override}`);
        }
        const pkgRoot = resolve(join(dirname(fileURLToPath(import.meta.url)), '..'));
        const staged = join(pkgRoot, 'electron-bin', process.platform === 'win32' ? 'electron.exe'
            : process.platform === 'darwin' ? join('Electron.app', 'Contents', 'MacOS', 'Electron')
                : 'electron');
        if (existsSync(staged))
            return { binary: staged };
        const npmPackageDir = findNpmElectronPackage();
        if (npmPackageDir !== undefined) {
            const binary = npmElectronBinary(npmPackageDir);
            if (binary !== undefined)
                return { binary: ensureElectronUsable(binary) };
            return { npmPackageDir };
        }
        logCarrier('no electron binary: no staged electron-bin, no npm electron dependency, and DSH_PET_ELECTRON is unset');
        return {};
    };
    const launchCarrier = (url, carrierDir, electronBinary, petId = PRIMARY_PET_ID) => {
        // Escape hatch, never a default: some security suites refuse to let
        // Electron initialise its Chromium sandbox, and the carrier then dies
        // before a line of app code runs. Probing and quietly downgrading would put
        // every user on a sandbox-less renderer the moment a probe misfires, so the
        // plugin launches what the caller asked for; an operator who needs the
        // workaround sets DSH_PET_NO_SANDBOX=1 deliberately.
        const launchArgs = [carrierDir];
        // Per-instance machine scope (multi-pet design §3): the single-instance
        // lock and Chromium caches scope to userData, so one directory per pet
        // id turns the global one-carrier lock into a per-instance lock. The
        // directory lives beside pet-http.d/ — machine layer, not pet state.
        launchArgs.push(`--user-data-dir=${join(petHome(), WHALE_DIR, 'carrier-instances', petId, 'userdata')}`);
        if (process.env.DSH_PET_NO_SANDBOX === '1')
            launchArgs.push('--no-sandbox');
        // A packaged desktop host has no visible stderr, so the spawn decision and
        // whatever the child manages to say before dying go to a file next to the
        // locator.
        logCarrier(`spawn binary=${electronBinary} args=${JSON.stringify(launchArgs)} pid=${String(process.pid)}`);
        const child = (() => {
            try {
                return spawn(electronBinary, launchArgs, {
                    // The host often runs inside its own Electron binary in Node mode
                    // (ELECTRON_RUN_AS_NODE=1, e.g. the desktop's host child); inheriting
                    // that flag would boot the carrier headless in Node mode too.
                    env: {
                        ...stripRunAsNode(process.env),
                        DSH_PET_URL: url,
                        // The carrier's identity: scopes its per-pet state files
                        // (pet-window/pet-world under whale598/<id>/) and its registry
                        // manifest name (pet-http.d/<id>.json). Multi-instance passes
                        // distinct ids; the primary keeps the electron identity.
                        DSH_PET_ID: petId,
                        // Desktop placement stagger for fresh instances (no saved
                        // position): the slot ordinal offsets the default spawn point.
                        DSH_PET_SLOT: String(instanceSlotOf(petId)),
                        // The carrier's liveness anchor: dispose-time kill never runs when
                        // the runtime is terminated (only on graceful shutdown), and a
                        // detached child escapes OS tree-kills — the carrier polls this pid
                        // itself.
                        DSH_PET_RUNTIME_PID: String(process.pid),
                    },
                    detached: true,
                    stdio: ['ignore', 'pipe', 'pipe'],
                });
            }
            catch (error) {
                logCarrier(`spawn threw: ${error instanceof Error ? error.message : String(error)}`);
                return undefined;
            }
        })();
        if (child === undefined)
            return undefined;
        logCarrier(`spawned pet=${petId} pid=${String(child.pid ?? 'unknown')}`);
        let stderrTail = '';
        // Piped, not ignored: the carrier's diagnostics (control-interface calls,
        // load failures) are the only visibility into an auto-started pet.
        child.stdout?.setEncoding('utf8');
        child.stdout?.on('data', (chunk) => { process.stdout.write(`[pet-carrier] ${chunk}`); });
        child.stderr?.setEncoding('utf8');
        child.stderr?.on('data', (chunk) => {
            stderrTail = (stderrTail + chunk).slice(-2_000);
            process.stderr.write(`[pet-carrier] ${chunk}`);
        });
        child.on('error', (error) => { logCarrier(`child error pet=${petId}: ${error.message}`); });
        child.on('exit', (code, signal) => {
            logCarrier(`child exit pet=${petId} code=${String(code)} signal=${String(signal)} stderr=${JSON.stringify(stderrTail.slice(-700))}`);
            // A quit or a crash frees the one-shot gate (primary) / the instance
            // table (extras), so a settings-page summon may relaunch; the disposed
            // guard still covers the unload path, where the shutdown kill below is
            // what triggers this exit.
            carrierLaunched = false;
            carrierInstances.delete(petId);
        });
        child.unref();
        ctx.effect(() => () => { child.kill(); }, `pet-surface: carrier shutdown (${petId})`);
        return child;
    };
    const RETRY_DELAYS_MS = [30_000, 60_000, 120_000, 300_000];
    let disposed = false;
    let carrierLaunched = false;
    /** Live extra instances (petId → child). The primary is tracked by
     * `carrierLaunched`; extras are summoned on demand and die by kill/quit. */
    const carrierInstances = new Map();
    let installInFlight = false;
    let installAttempt = 0;
    let retryTimer;
    const launchOnce = (url, carrierDir, binary) => {
        if (disposed || carrierLaunched)
            return;
        carrierLaunched = true;
        if (retryTimer !== undefined) {
            clearTimeout(retryTimer);
            retryTimer = undefined;
        }
        launchCarrier(url, carrierDir, binary);
    };
    const ensureCarrier = async (url, carrierDir, pkgDir) => {
        if (disposed || carrierLaunched)
            return;
        // Re-resolve on every attempt: another runtime may have finished the install.
        const resolution = resolveElectron();
        if (resolution.binary !== undefined) {
            writeRuntimeStatus({ state: 'ready', updatedAt: Date.now() });
            launchOnce(url, carrierDir, resolution.binary);
            return;
        }
        const nextPkgDir = resolution.npmPackageDir ?? pkgDir;
        if (installInFlight)
            return;
        installInFlight = true;
        const attempt = installAttempt;
        installAttempt += 1;
        const result = await installNpmElectron(nextPkgDir, attempt).catch((error) => ({
            kind: 'failed',
            error: error instanceof Error ? error.message : String(error),
        }));
        installInFlight = false;
        if (disposed || carrierLaunched)
            return;
        if (result.kind === 'installed') {
            launchOnce(url, carrierDir, result.binary);
            return;
        }
        if (result.kind === 'unavailable') {
            logCarrier(`electron auto-install unavailable: ${result.error}`);
            return;
        }
        const reason = result.kind === 'busy' ? 'blocked by another activation' : `failed (${result.error})`;
        const delay = RETRY_DELAYS_MS[Math.min(installAttempt - 1, RETRY_DELAYS_MS.length - 1)] ?? 30_000;
        logCarrier(`electron install ${reason}; retrying in ${String(delay / 1_000)}s`);
        if (retryTimer !== undefined)
            clearTimeout(retryTimer);
        retryTimer = setTimeout(() => { void ensureCarrier(url, carrierDir, nextPkgDir); }, delay);
    };
    const spawnPetCarrier = (url) => {
        const carrierDir = resolve(join(dirname(fileURLToPath(import.meta.url)), '..', 'carrier'));
        if (process.env.DSH_PET_NO_SPAWN === '1' || !existsSync(join(carrierDir, 'package.json')))
            return;
        const resolution = resolveElectron();
        if (resolution.binary !== undefined) {
            writeRuntimeStatus({ state: 'ready', updatedAt: Date.now() });
            launchOnce(url, carrierDir, resolution.binary);
            return;
        }
        if (resolution.npmPackageDir === undefined) {
            logCarrier('no electron binary and no npm electron package; cannot auto-install');
            writeRuntimeStatus({ state: 'unavailable', updatedAt: Date.now(), error: 'electron package not installed' });
            return;
        }
        void ensureCarrier(url, carrierDir, resolution.npmPackageDir);
    };
    /** Spawn one extra instance by petId (multi-pet design §3). The carrier
     * app is shared; only env/args differ. Live tracking happens in the map
     * insert here + the exit handler cleanup in launchCarrier. */
    const spawnPetInstance = (url, petId) => {
        if (disposed)
            return { started: false, reason: 'disposed' };
        if (carrierInstances.has(petId))
            return { started: false, reason: 'already-running' };
        if (process.env.DSH_PET_NO_SPAWN === '1')
            return { started: false, reason: 'spawn-disabled' };
        const carrierDir = resolve(join(dirname(fileURLToPath(import.meta.url)), '..', 'carrier'));
        if (!existsSync(join(carrierDir, 'package.json')))
            return { started: false, reason: 'carrier-missing' };
        const resolution = resolveElectron();
        if (resolution.binary === undefined) {
            return { started: false, reason: resolution.npmPackageDir !== undefined ? 'electron-installing' : 'electron-unavailable' };
        }
        const child = launchCarrier(url, carrierDir, resolution.binary, petId);
        if (child === undefined)
            return { started: false, reason: 'spawn-failed' };
        carrierInstances.set(petId, child);
        return { started: true };
    };
    /** Desired-set instances spawn at activation alongside the primary. The
     * plan read is async — a slow read only delays the extras, never the
     * primary. */
    const spawnDesiredInstances = (url) => {
        void (async () => {
            const plan = await readInstancePlan(petHome());
            for (const petId of plan.instances) {
                const result = spawnPetInstance(url, petId);
                if (!result.started && result.reason !== 'already-running') {
                    logCarrier(`desired instance ${petId} not spawned: ${result.reason ?? 'unknown'}`);
                }
            }
        })();
    };
    const settledReady = () => {
        const url = authenticatedRoot();
        if (url === undefined)
            return;
        publishLocator(url);
        // Multi-pet: the registry decides who is driven. The electron carrier
        // still auto-spawns (it IS this bundle's pet); the user's settings-page
        // close control and the pure pet's own supervision govern the rest. The
        // old activePet gate retired with the single-manifest design. Desired
        // extra instances (multi-instances.json) come up right after the
        // primary — their plan read is async and only delays the extras.
        spawnPetCarrier(url);
        spawnDesiredInstances(url);
    };
    const settled = ctx.get('loader')?.await();
    if (settled === undefined)
        settledReady();
    else
        void settled.then(settledReady).catch(() => { });
    // The DSH-knowledge half (§7.2): converge this runtime's in-process events
    // into pet operations over the control interface. Installed regardless of
    // spawning — a manually launched pet is driven through the same manifest.
    // The pet capability seam first: discovery, liveness, and /status
    // normalization live behind it. The INSTANCE is passed to the imperative
    // consumers below — ctx.petService GETTER access from the same tick does
    // not wait for queued plugin fibers and threw "not found", failing the
    // whole apply (routes rolled back, locator withdrawn, carrier killed).
    // Future external plugins can still inject: ['petService'].
    // The dsh home (~/.dsh) is the one base every petdata/global helper joins
    // WHALE_DIR onto. NEVER derive it from the locator file's dirname — that
    // coupling silently rebased the whole driver when the locator moved under
    // whale598/ and doubled every path (whale598/whale598/).
    const home = petHome();
    const pet = installPetService(ctx, home);
    const petDriver = installPetDriver(ctx, home, pet);
    // The summon face (settings-page POST /api/pet-settings/summon): brings the
    // carrier back after the user quit it — activation spawns once, and nothing
    // else respawns a dead carrier until the host restarts. The decision is pure
    // (carrier-summon, unit-tested); the act reuses the activation machinery,
    // where the exit handler has already freed the one-shot gate. The carrier's
    // single-instance lock keeps a double summon harmless.
    const summonCarrier = () => {
        const url = authenticatedRoot();
        if (url === undefined)
            return { ok: false, started: false, reason: 'no-webserver' };
        const carrierDir = resolve(join(dirname(fileURLToPath(import.meta.url)), '..', 'carrier'));
        const resolution = resolveElectron();
        const plan = planSummon({
            url,
            noSpawn: process.env.DSH_PET_NO_SPAWN === '1',
            carrierDirExists: existsSync(join(carrierDir, 'package.json')),
            electronBinaryReady: resolution.binary !== undefined,
            electronInstallable: resolution.npmPackageDir !== undefined,
        });
        if (plan.action === 'skip') {
            return { ok: false, started: false, ...(plan.reason === undefined ? {} : { reason: plan.reason }) };
        }
        spawnPetCarrier(url);
        return { ok: true, started: true };
    };
    // The instance face (multi-pet design §4): per-pet summon/dismiss from the
    // settings page. petId 'new' allocates the next free instance id and adds
    // it to the desired set; dismiss kills the child and removes it. The
    // primary is not dismissible — it IS this bundle's carrier. The carrier's
    // per-instance userData keeps a double summon collapsing to the live
    // window (same lock scope).
    const instanceControl = {
        async summonInstance(petId) {
            const url = authenticatedRoot();
            if (url === undefined)
                return { ok: false, started: false, reason: 'no-webserver' };
            if (petId === undefined || petId === PRIMARY_PET_ID) {
                return { ...summonCarrier(), petId: PRIMARY_PET_ID };
            }
            if (petId !== 'new' && !isExtraInstanceId(petId)) {
                return { ok: false, started: false, reason: 'unknown-instance', petId };
            }
            const plan = await readInstancePlan(petHome());
            const candidate = petId === 'new'
                ? nextInstanceId([PRIMARY_PET_ID, ...plan.instances, ...carrierInstances.keys()])
                : petId;
            const admission = admitSummon(plan, carrierInstances.keys(), candidate);
            if (!admission.ok)
                return { ok: false, started: false, reason: admission.reason, petId: candidate };
            const result = spawnPetInstance(url, candidate);
            if (!result.started) {
                return {
                    ok: false,
                    started: false,
                    ...(result.reason === undefined ? {} : { reason: result.reason }),
                    petId: candidate,
                };
            }
            // Desired-set RMW rides the plan lock (并发防呆): a lost update here
            // would silently forget a summoned instance across desktop restarts.
            await withInstancePlanLock(petHome(), (locked) => {
                const instances = locked.instances.includes(candidate)
                    ? locked.instances
                    : [...locked.instances, candidate];
                return { value: undefined, plan: { maxInstances: locked.maxInstances, instances } };
            });
            void petDriver.refreshPetIds?.();
            return { ok: true, started: true, petId: candidate };
        },
        async dismissInstance(petId) {
            if (petId === PRIMARY_PET_ID)
                return { ok: false, reason: 'primary' };
            if (!isExtraInstanceId(petId))
                return { ok: false, reason: 'unknown-instance' };
            const child = carrierInstances.get(petId);
            if (child !== undefined)
                child.kill();
            carrierInstances.delete(petId);
            await withInstancePlanLock(petHome(), (locked) => ({
                value: undefined,
                plan: {
                    maxInstances: locked.maxInstances,
                    instances: locked.instances.filter(id => id !== petId),
                },
            }));
            // A killed carrier cannot run its before-quit withdrawal — clear the
            // stale manifest here (readers also filter dead pids; this keeps the
            // registry tidy).
            try {
                await unlink(join(petHome(), WHALE_DIR, 'pet-http.d', `${petId}.json`));
            }
            catch { /* absent is fine */ }
            void petDriver.refreshPetIds?.();
            return { ok: true };
        },
        async destroyInstance(petId) {
            // 销毁 = 送走 + 数据抹除：杀进程（在线时）→ 驱动侧遗忘全部内存账 →
            // rm -rf 宠物数据目录 → 清 desired/manifest/配置键。与送走的差别只在
            // 「还能不能复活」——销毁后 再来一只 分配的是全新个体。
            if (petId === PRIMARY_PET_ID)
                return { ok: false, reason: 'primary' };
            if (!isExtraInstanceId(petId))
                return { ok: false, reason: 'unknown-instance' };
            const child = carrierInstances.get(petId);
            if (child !== undefined) {
                child.kill();
                // 等进程真退出（≤5s）：载体退出路径会写自己的状态文件，删早了会被
                // 临终写回。超时不等了——文件竞争由后续 rm 兜底。
                await new Promise((resolve) => {
                    const timer = setTimeout(resolve, 5_000);
                    child.once('exit', () => { clearTimeout(timer); resolve(); });
                });
            }
            carrierInstances.delete(petId);
            await petDriver.forgetPet?.(petId);
            await destroyPetData(petHome(), petId);
            await withInstancePlanLock(petHome(), (locked) => ({
                value: undefined,
                plan: {
                    maxInstances: locked.maxInstances,
                    instances: locked.instances.filter(id => id !== petId),
                },
            }));
            try {
                await unlink(join(petHome(), WHALE_DIR, 'pet-http.d', `${petId}.json`));
            }
            catch { /* absent is fine */ }
            // 配置文件里按宠的键（手绑会话 / 按宠预设）——销毁后残留会指向一只
            // 永不存在的宠，下次 refresh 白查。
            try {
                const settingsPath = join(petHome(), WHALE_DIR, 'pet-settings.json');
                const raw = JSON.parse(await readFile(settingsPath, 'utf8'));
                let dirty = false;
                const inner = raw.innerVoice;
                if (inner !== undefined) {
                    if (inner.boundSessions !== undefined && petId in inner.boundSessions) {
                        Reflect.deleteProperty(inner.boundSessions, petId);
                        dirty = true;
                    }
                    if (inner.presets !== undefined && petId in inner.presets) {
                        Reflect.deleteProperty(inner.presets, petId);
                        dirty = true;
                    }
                }
                if (dirty)
                    await writeFile(settingsPath, `${JSON.stringify(raw, null, 2)}
`, 'utf8');
            }
            catch { /* settings hygiene is best-effort */ }
            void petDriver.refreshPetIds?.();
            logCarrier(`destroyed instance pet=${petId} — data wiped`);
            return { ok: true };
        },
    };
    // The model-expression tools moved behind the pet preset (presets/pet.patch.yml
    // composes the ./tools entry) — sessions mounting other presets keep a clean
    // tool catalog. The host-side glue above stays unconditional.
    // The desktop sidebar settings page's host half (client half: ./client/).
    installSettingsPage(ctx, home, pet, petDriver, summonCarrier, instanceControl);
    // Stop the retry loop and our install child when this runtime unloads. If
    // the process dies before the exit handler runs, the lock's owner liveness
    // lets the next activation take over instead of waiting out a grace period.
    ctx.effect(() => () => {
        disposed = true;
        if (retryTimer !== undefined)
            clearTimeout(retryTimer);
        activeInstallChild?.kill();
    }, 'pet-surface: electron install cleanup');
    // Withdraw on dispose while still our own entry, so a shut-down runtime does
    // not shadow a live publisher's file.
    ctx.effect(() => () => {
        void readFile(petLocatorPath(), 'utf8').then((raw) => {
            const record = JSON.parse(raw);
            if (record.pid === process.pid)
                return unlink(petLocatorPath());
            return undefined;
        }).catch(() => { });
    }, 'pet-surface: locator withdrawal');
}
//# sourceMappingURL=index.js.map