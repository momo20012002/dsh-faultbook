/**
 * Loaded before every test process by `package.json`'s test scripts, through `node --import`.
 *
 * It flips the one switch the plugin keeps off: a book that is not there yet is not made by being opened. The
 * tests are about a table that exists, and most of them name a fresh workspace and go straight to it, so the
 * switch is turned on here, once, for all of them.
 *
 * The rule the switch protects is not tested through this path: the case that a workspace must not grow a book
 * turns the switch off again and back on, in `test/auto-create.test.ts`.
 *
 * It also gives the process a home of its own. The setting file lives in the machine's `~/.dsh`, most suites
 * switch books, and without this they rewrite the reader's own entry for this workspace on every run.
 */
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { setAutoCreateForTests } from '../../src/book/store.ts'

setAutoCreateForTests(true)

process.env.DSH_HOME ??= mkdtempSync(join(tmpdir(), 'faultbook-test-home-'))
