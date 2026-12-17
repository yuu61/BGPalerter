# More information for developers

To start development see how to install the source [here](installation.md#running-bgpalerter-from-the-source-code).


## All npm commands

* `npm run serve` to run the application from the source code

* `npm run test` to run the tests

* `npm run typecheck` to check the types (the build doesn't check them)

* `npm run lint` to check the code style and the common mistakes with [Biome](https://biomejs.dev/), `npm run lint-fix` to format the code and apply the safe fixes

* `npm run inspect` to run the application with the inspect flag, which allows profiling in Chrome (chrome://inspect).

* `npm run build` to compile and build OS native applications

* `npm run generate-prefixes -- --a ASN(S) --o OUTPUT_FILE` to generate the monitored prefixes file

## TypeScript notes

The source code and the tests are written in TypeScript. Babel removes the types and generates the JavaScript code, while `tsc` is used only to check the types.

* Use `declare` for class fields without an initial value (e.g., `declare count: number;`). Without it, the field of a subclass overwrites with `undefined` the value set by the constructor of the superclass.
* `tsc` doesn't check if the fields with `declare` are initialized. If the constructor doesn't set a field, declare it as optional (e.g., `declare timer?: NodeJS.Timeout;`).
* Use `import type` when you import only types.
* Use `override` for the fields and methods that replace the ones of the superclass.
* An element of an array or of a dictionary can be `undefined` (`noUncheckedIndexedAccess`). Use `!` only if the code nearby guarantees that the element exists.
* An optional property cannot be explicitly set to `undefined` (`exactOptionalPropertyTypes`). If it can be, add `| undefined` to its type, but first check that the `undefined` doesn't overwrite a default value (e.g., with `Object.assign`).
* Two checks are not enabled on purpose: `noUnusedParameters`, since many parameters document the signature to implement, and `erasableSyntaxOnly`, since it doesn't allow `export =`.
* The types shared by connectors, monitors, and reports are in `src/types.ts`. The declarations of the dependencies without types are in `types/`.

In the tests:

* Load `index` and `src/env` with `require`, after setting the `EXTERNAL_*` variables and preparing the files (e.g., `const worker: Worker = require("../index");`). They read the configuration while they are loaded, and an `import` is always executed before the rest of the file. The other modules can be imported.
* If a test needs a value that the types don't allow (e.g., a mistake in `prefixes.yml`), convert the type of the value and not the value itself. For example, `path as PathRule`.
* The globals of mocha are declared only in `tests/tsconfig.json`, so that the sources cannot use them.

## Biome notes

Biome formats and checks the `.ts` and `.js` files, the configuration is in `biome.jsonc`. The CI fails if there are errors or warnings.

* All the stable rules are enabled as errors, except for the ones turned off in `biome.jsonc`. The reason is written next to each of them.
* If a rule reports a problem, fix the code. Use `// biome-ignore <rule>: <reason>` only if the code cannot be written in another way.
* If a rule would need many suppressions, or if it only makes the code more complex without making it safer, turn it off in `biome.jsonc` and write the reason.
* To merge the changes of the original repository, use `git merge -Xignore-cr-at-eol`. Many of its files have CRLF line endings, while here the `.ts` and `.js` files have LF: without the option, almost every change is a conflict.
* Review the fixes before using `--unsafe`: some of them change the behavior (e.g., the ones replacing `==` and `isNaN`).

## Composition notes

You can compose the tool with 3 main components: connectors, monitors, and reports.

> **Important:**
All connectors MUST extend the class Connector. Monitors extend the class Monitor. Reports extend the class Report.
From the superclass they will inherit various generic methods while some have to be implemented.

Reports don't receive only alerts but also the data that provoked such alerts (so you can store the data and replay the accident later).
