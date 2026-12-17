// test-db-sweep.ts — vitest globalSetup that drops released per-test databases.
//
// closeTestDb only ends a database's connections. Dropping it there made every
// afterAll wait on DROP DATABASE, which forces an immediate checkpoint of the
// whole cluster: it fsyncs every template copy the parallel workers created
// since the last checkpoint, so under a full parallel run one drop took 10 s at
// p50 and 82 s at worst, and afterAll hooks (60 s) and tests (30 s) timed out.
// This runs in vitest's main process instead, on no test's clock: it drops a
// database once the worker that made it has exited, every few seconds while the
// run goes on, then for at most FINAL_MS at the end. Whatever is left (another
// run's backlog, this run's last files) the next run's sweep drops in the
// background, so a short run never waits on it. With no local stack it does
// nothing.
// It also holds this checkout's template in-use lock for the whole run, so a
// parallel run's sweep in another checkout never drops the template it clones.
import { holdTemplateInUse, sweepTestDatabases, templateName } from './pg-template.ts';

const PAUSE_MS = 2_000;
const FINAL_MS = 15_000;

export default async function setup(): Promise<() => Promise<void>> {
  // In watch mode a migration edit changes the template name, so it is
  // re-read before every sweep, and each name this run has used stays held.
  const held = new Map<string, () => Promise<void>>();
  const current = async (): Promise<string> => {
    const name = templateName();
    if (!held.has(name)) held.set(name, await holdTemplateInUse(name).catch(() => async () => undefined));
    return name;
  };
  await current().catch(() => undefined);
  let running = true;
  let wake = (): void => undefined;
  const loop = (async () => {
    while (running) {
      await current().then((name) => sweepTestDatabases(() => !running, { current: name })).catch(() => 0);
      await new Promise<void>((resolve) => {
        wake = resolve;
        setTimeout(resolve, PAUSE_MS).unref();
      });
    }
  })();
  return async () => {
    running = false;
    wake();
    await loop;
    const deadline = Date.now() + FINAL_MS;
    await current().then((name) => sweepTestDatabases(() => Date.now() > deadline, { current: name })).catch(() => 0);
    await Promise.all([...held.values()].map((release) => release().catch(() => undefined)));
  };
}
