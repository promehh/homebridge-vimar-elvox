import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { rmSync } from 'node:fs';
import { test } from 'node:test';
import { makeCa } from './cloud.ts';

/** The CA must be known to Node from the start of the process, hence the child. */
test('flow', () => {
  const tls = makeCa();
  const { NODE_TEST_CONTEXT: _, ...env } = process.env;
  const r = spawnSync(process.execPath, ['--test-force-exit', '--test-reporter=spec', 'test/flow.ts'], {
    encoding: 'utf8', timeout: 100_000, env: { ...env, NODE_EXTRA_CA_CERTS: tls.ca, TEST_CERT: tls.cert, TEST_KEY: tls.key },
  });
  rmSync(tls.dir, { recursive: true });
  console.log(r.stdout);
  assert.equal(r.status, 0, r.stdout + r.stderr);
});
