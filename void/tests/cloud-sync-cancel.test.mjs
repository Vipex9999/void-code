// Cloud Sync when the user stops a run, at every place: see fixtures/cloud-sync/story.mjs.
import './lib/isolate.mjs'
import test from 'node:test'
import { endsAnywhere } from './fixtures/cloud-sync/story.mjs'

test('the user stops at any step: the next run is right as well', { timeout: 600_000 }, t => endsAnywhere(t, 'cancel'))
