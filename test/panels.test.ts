import { test } from 'node:test';
import { runChild } from './child.ts';

test('panels', () => runChild('test/panels.ts'));
