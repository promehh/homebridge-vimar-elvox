import { test } from 'node:test';
import { runChild } from './child.ts';

test('media', () => runChild('test/media.ts'));
