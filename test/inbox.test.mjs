import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { Worker } from 'node:worker_threads';
import { settingsDir, takeInbox } from '../src/state.mjs';

function fixture(t) {
  const home = mkdtempSync(join(tmpdir(), 'nudge-inbox-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  return { home, lock: join(settingsDir(home), 'inbox.lock') };
}

const deadPid = 2147483646;
function deadOwner(lock, legacy = false) {
  mkdirSync(legacy ? dirname(lock) : lock, { recursive: true });
  const ticket = deadPid + '-' + randomUUID();
  if (legacy) writeFileSync(lock, ticket);
  else writeFileSync(join(lock, ticket), '');
}

test('an empty abandoned lock can be reclaimed, but a live owner keeps an old ticket', t => {
  const { home, lock } = fixture(t);
  mkdirSync(lock, { recursive: true });
  const release = takeInbox(home);
  const [ticket] = readdirSync(lock);
  utimesSync(join(lock, ticket), 1, 1);
  utimesSync(lock, 1, 1);
  assert.equal(takeInbox(home), undefined);
  release();
  assert.ok(!existsSync(lock));
});

test('release tolerates disappearance and never clears a later owner in the same process', t => {
  const { home, lock } = fixture(t);
  const first = takeInbox(home);
  rmSync(lock, { recursive: true });
  first();
  const second = takeInbox(home);
  first();
  assert.equal(takeInbox(home), undefined);
  second();
  second();
  assert.ok(!existsSync(lock));
});

for (const legacy of [false, true]) {
  test('a stale ' + (legacy ? 'file' : 'directory') + ' check cannot evict an intervening owner', t => {
    const { home, lock } = fixture(t);
    deadOwner(lock, legacy);
    let release;
    const check = t.mock.method(process, 'kill', (pid, signal) => {
      assert.equal(pid, deadPid);
      assert.equal(signal, 0);
      // Another waiter wins while this one is still checking the previous owner.
      rmSync(lock, { recursive: true });
      release = takeInbox(home);
      throw Object.assign(new Error('No such process'), { code: 'ESRCH' });
    });
    assert.equal(takeInbox(home), undefined);
    check.mock.restore();
    assert.equal(takeInbox(home), undefined);
    release();
    assert.ok(!existsSync(lock));
  });
}

test('concurrent recovery of one dead owner grants exactly one worker the inbox', async t => {
  const { home, lock } = fixture(t);
  deadOwner(lock);
  const gate = new Int32Array(new SharedArrayBuffer(4));
  const source = `
    import { parentPort, workerData } from 'node:worker_threads';
    import { takeInbox } from ${JSON.stringify(new URL('../src/state.mjs', import.meta.url).href)};
    const { gate, home } = workerData;
    parentPort.postMessage('ready');
    Atomics.wait(gate, 0, 0, 10000);
    const release = takeInbox(home);
    parentPort.postMessage(Boolean(release));
    Atomics.wait(gate, 0, 1, 10000);
    release?.();
  `;
  const workers = Array.from({ length: 8 }, () =>
    new Worker(new URL('data:text/javascript,' + encodeURIComponent(source)), { workerData: { gate, home } }));
  try {
    await Promise.all(workers.map(worker => once(worker, 'message')));
    const results = Promise.all(workers.map(worker => once(worker, 'message')));
    Atomics.store(gate, 0, 1);
    Atomics.notify(gate, 0);
    assert.equal((await results).flat().filter(Boolean).length, 1);
    assert.equal(takeInbox(home), undefined);
    assert.deepEqual(readdirSync(settingsDir(home)), ['inbox.lock']);
    const exits = Promise.all(workers.map(worker => once(worker, 'exit')));
    Atomics.store(gate, 0, 2);
    Atomics.notify(gate, 0);
    await exits;
    assert.ok(!existsSync(lock));
  } finally {
    await Promise.all(workers.map(worker => worker.terminate()));
  }
});
