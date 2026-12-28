// Cloud Sync when the connection goes in the middle of a run, at every call: see fixtures/cloud-sync/story.mjs.
import './lib/isolate.mjs'
import test from 'node:test'
import { endsAnywhere } from './fixtures/cloud-sync/story.mjs'

test('the connection goes at any call: the next run is right as well', { timeout: 600_000 }, t => endsAnywhere(t, 'offline'))
