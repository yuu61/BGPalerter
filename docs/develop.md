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

## Architecture

The code in `src/` is organized in four layers, following Domain-Driven Design. The application can import only the domain. The presentation and the infrastructure can import the application and the domain, but not each other.

| Layer | Content |
|---|---|
| `src/domain/` | The rules about BGP and RPKI monitoring. No I/O, timers, logs, or configuration: the current time is always a parameter. |
| `src/application/` | What BGPalerter does with these rules: the pipeline (`connectorFactory`, `lossyBuffer`, `pubSub`, `consumer`), the monitors, and the generation of the prefix list. The external services are described by the interfaces in `ports/`. |
| `src/infrastructure/` | The implementation of the ports and everything else that communicates with the outside: connectors, reports, inputs (`prefixes.yml`), process monitors, configuration files, HTTP, RPKI data, and storage. |
| `src/presentation/` | The interaction with the user, only in the terminal (`cli/`): the options of the command line, the help, and the questions of the auto configuration. |

`index.ts`, `src/env.ts`, and `src/worker.ts` are the composition root: they know all the layers, load the components listed in `config.yml`, and pass them the same `env`. No other file in `src/` imports them.

The domain is divided by subject:

| Directory | Content |
|---|---|
| `bgp/` | Autonomous systems, AS paths, announcements and withdrawals. |
| `monitoring/` | What the user monitors: prefixes, ASes, path rules, and the prefix list (format, validation, conversion, and merge). |
| `detection/` | When a BGP message is an anomaly: unexpected origin, new more specific, loss of visibility, path rules, new neighbors. |
| `alerting/` | The alerts and the life cycle of their groups: when they are sent, repeated, truncated, or dropped (fade-off). |
| `rpki/` | RPKI results, routes that were valid, ROAs, trust anchors, and differences between two VRP lists. |
| `shared/` | Functions without a business meaning. |

Where to put the changes:

* A new connector, report, or process monitor goes next to the existing ones in `src/infrastructure/`, a new monitor in `src/application/monitors/`. These directories contain only components and their base class, since `config.yml` refers to them by file name.
* A monitor selects the messages, applies the thresholds, writes the text of the alerts, and publishes them. The condition that makes a message an anomaly goes in `src/domain/detection/`, the ones about ROAs and trust anchors in `src/domain/rpki/`. `monitorAS` and `monitorRPKI` still decide by themselves, with a few lines.
* If the application needs something from outside, add an interface to `src/application/ports/`, implement it in `src/infrastructure/` (or in `src/presentation/`, if it's something to ask the user), declare it in `Env` (`src/application/environment.ts`), and create it in `src/env.ts`. The generation of the prefix list works also without `env`, hence it receives its ports as parameters. The domain doesn't use the ports, it receives only data.
* A new option of the command line goes in `src/presentation/cli/arguments.ts`. The ones of `generate` are converted in `generateParameters.ts`.
* The REST API (`/status` and `/alerts`) is in `src/infrastructure/`, since `uptimeApi` and `reportPullAPI` are components listed in `config.yml`.
* Import each symbol from the file that declares it. There are no `index.ts` files in `src/`, and no re-exports.

Biome reports the imports that don't respect the layers, types included (see `noRestrictedImports` in `biome.jsonc`). To use a new library in the domain or in the application, add it to the list, but only if it has no I/O. Biome doesn't check `require` (use it only in `index.ts`, `src/env.ts`, and `src/worker.ts`), the types written as `import("...")`, and the files outside the four layers: don't create other directories in `src/`.

The names `Env`, `Input`, `Connector`, and `Report` exist twice. The ones in `src/application/` are interfaces, use them for the parameters and the fields. The ones in `src/infrastructure/` are the base classes to extend, while `Env` in `src/types.ts` is the actual environment created by `src/env.ts`.

`src/reports/email_templates/` is not in `src/infrastructure/` on purpose: it is a path relative to the working directory, where the users customize the templates.

## TypeScript notes

The source code and the tests are written in TypeScript. Babel removes the types and generates the JavaScript code, while `tsc` is used only to check the types.

* Use `declare` for class fields without an initial value (e.g., `declare count: number;`). Without it, the field of a subclass overwrites with `undefined` the value set by the constructor of the superclass.
* `tsc` doesn't check if the fields with `declare` are initialized. If the constructor doesn't set a field, declare it as optional (e.g., `declare timer?: NodeJS.Timeout;`).
* Use `import type` when you import only types.
* Use `override` for the fields and methods that replace the ones of the superclass.
* An element of an array or of a dictionary can be `undefined` (`noUncheckedIndexedAccess`). Use `!` only if the code nearby guarantees that the element exists.
* An optional property cannot be explicitly set to `undefined` (`exactOptionalPropertyTypes`). If it can be, add `| undefined` to its type, but first check that the `undefined` doesn't overwrite a default value (e.g., with `Object.assign`).
* Two checks are not enabled on purpose: `noUnusedParameters`, since many parameters document the signature to implement, and `erasableSyntaxOnly`, since it doesn't allow `export =`.
* Each type is declared in the layer it belongs to (see [Architecture](#architecture)), and `src/types.ts` has only the ones of `src/env.ts` and `src/worker.ts`. The declarations of the dependencies without types are in `types/`.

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
