// Loaded in front of every test file of a release (node --test --import): one that is still there after its time ends as
// failed, with its name and with what kept it. Without this the whole job runs into its limit and names no file, since
// Node's own --test-timeout does not end a file whose tests are done but whose process stays.
import path from 'node:path'

const minutes = Number(process.env.VOID_TEST_MINUTES ?? 15)
// Only in the process of a test file: the one that runs them all has this module too, and takes as long as they do.
if (process.env.NODE_TEST_CONTEXT) {
  setTimeout(() => {
    console.error(`${path.basename(process.argv[1] ?? 'a test file')} is still running after ${minutes} minutes, kept by: ${[...new Set(process.getActiveResourcesInfo())].join(', ') || 'a test that never ends'}`)
    process.exit(1)
  }, minutes * 60_000).unref()
}
