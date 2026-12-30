/** Starts the service: builds the page once, serves it, and looks for new episodes. */
import { mkdir, rm } from "node:fs/promises";
import { join, normalize } from "node:path";
import { createApp } from "./app.ts";
import { listedHosts } from "./guard.ts";
import type { Meter } from "./library.ts";
import { Store } from "./store.ts";
import { MAX_BYTES } from "./uploads.ts";

const root = join(import.meta.dir, "../..");

/** A start that cannot work. Its message is one plain sentence for the log, not a stack trace. */
export class StartError extends Error {}
/** Everything is kept in the data folder, so nothing works without writing to it. With Docker that is the usual stumbling block of a mounted folder. */
async function writable(dir: string): Promise<void> {
  const probe = join(dir, `.write-test-${process.pid}`), user = `${process.getuid?.() ?? "?"}:${process.getgid?.() ?? "?"}`;
  try { await mkdir(dir, { recursive: true }); await Bun.write(probe, ""); await rm(probe, { force: true }); }
  catch (error) { throw new StartError(`TeddyGator cannot write to its data folder ${dir} (${(error as NodeJS.ErrnoException).code ?? (error as Error).message}). It runs as user and group ${user}. Give the folder to that user, for example with "chown -R ${user} <folder>" on the host, or use a Docker volume instead of a folder. Then start it again.`); }
}

export async function serve(options: { port: number; dataDir: string; env?: Record<string, string | undefined>; watchMinutes?: number; /** Only the demo replaces these. */ ardApi?: string; radioApi?: string; measure?: Meter }) {
  const env = options.env ?? process.env;
  await writable(options.dataDir);
  const built = await Bun.build({ entrypoints: [join(root, "src/web/main.tsx")], minify: true, target: "browser", jsx: { runtime: "automatic", importSource: "preact", development: false }, define: { "process.env.NODE_ENV": '"production"' } });
  if (!built.success) throw new AggregateError(built.logs, "The page could not be built");
  const script = await built.outputs[0]!.text();
  const styles = (await Promise.all(["tokens.css", "styles.css"].map((name) => Bun.file(join(root, "src/web", name)).text()))).join("\n");
  const version = Bun.hash(script + styles).toString(36);
  const html = (await Bun.file(join(root, "src/web/index.html")).text()).replaceAll("{{version}}", version);
  const page = (body: string, type: string, cache = "no-cache") => new Response(body, { headers: { "Content-Type": `${type}; charset=utf-8`, "Cache-Control": cache, "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer", "X-Frame-Options": "SAMEORIGIN" } });

  const store = new Store(join(options.dataDir, "teddygator.sqlite"), {
    teddycloudUrl: env.TEDDYCLOUD_URL, audiobookshelfUrl: env.AUDIOBOOKSHELF_URL, audiobookshelfToken: env.AUDIOBOOKSHELF_TOKEN,
    navidromeUrl: env.NAVIDROME_URL, navidromeUser: env.NAVIDROME_USER, navidromePassword: env.NAVIDROME_PASSWORD,
  });
  const app = createApp({
    store, workDir: join(options.dataDir, "work"), uploadDir: join(options.dataDir, "uploads"), coverDir: join(options.dataDir, "covers"), ardApi: options.ardApi, radioApi: options.radioApi, liveChips: env.LIVE_CHIPS === "1", publicUrl: env.PUBLIC_URL, allowedHosts: listedHosts(env.PUBLIC_URL, env.ALLOWED_HOSTS), measure: options.measure,
    async assets(path) {
      if (path === "/") return page(html, "text/html");
      if (path === "/app.js") return page(script, "text/javascript", "public, max-age=31536000, immutable");
      if (path === "/app.css") return page(styles, "text/css", "public, max-age=31536000, immutable");
      if (!path.startsWith("/assets/") || path !== normalize(path)) return null;
      const file = Bun.file(join(root, path));
      return (await file.exists()) ? new Response(file, { headers: { "Cache-Control": "public, max-age=604800" } }) : null;
    },
  });
  await app.library.cleanWorkDir();
  const look = async () => {
    try { const found = await app.library.watch(); if (found) console.log(`${found} new episodes`); } catch (error) { console.error(`Looking for new episodes failed: ${(error as Error).message}`); }
    try { await app.notices.check(); } catch (error) { console.error(`Sending a message failed: ${(error as Error).message}`); }
    void app.library.work();
    void app.warmCovers().then((found) => { if (found) console.log(`${found} covers fetched ahead`); }, (error) => console.error(`Fetching covers failed: ${(error as Error).message}`));
  };
  void look();
  const timer = setInterval(look, (options.watchMinutes ?? 30) * 60_000);
  const server = Bun.serve({ port: options.port, hostname: "0.0.0.0", idleTimeout: 120, maxRequestBodySize: MAX_BYTES + 1024, fetch: (request, server) => app.fetch(request, server) });
  console.log(`TeddyGator listens on port ${server.port}`);
  return { app, server, stop: () => { clearInterval(timer); app.broadcaster.stop(); app.covers.stop(); server.stop(true); } };
}

if (import.meta.main) try { await serve({ port: Number(process.env.PORT) || 8099, dataDir: process.env.DATA_DIR || join(root, "data") }); } catch (error) {
  if (!(error instanceof StartError)) throw error;
  console.error(error.message);
  process.exit(1);
}
