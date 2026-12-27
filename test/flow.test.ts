import { test } from 'node:test';
import { runChild } from './child.ts';

test('flow', () => runChild('test/flow.ts'));
