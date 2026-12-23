# @openfolia/project-config

The project configuration (`openfolia.yaml`) with every component's section, composed once (#992):
the content model's core sections (`@openfolia/content-model`, "Config"), then the sections of
the components that define their own.

<!-- kit:techdoc -->

These are the iiRDS export's `iirds` (`@openfolia/iirds`) and the DITA import's `dita`
(`@openfolia/dita/config`).

<!-- /kit:techdoc -->

```ts
import {
  parseConfig,
  printConfig,
  ProjectConfig,
  StrictProjectConfig,
} from '@openfolia/project-config';
```

- `ProjectConfig` reads the file (unknown keys dropped), `StrictProjectConfig` checks a
  configuration sent to be stored (unknown keys refused at every level); the same output type.
  Both carry their names for the OpenAPI document and the configuration reference.
- `parseConfig` and `printConfig` read and write the file (canonical YAML, the core's sections then
  each component's; `printConfig(parseConfig(t)) === t` for every `t` it prints).
- `CONFIG_SECTIONS`: the sections, in order. The API's `GET /config` serves each one's check
  (`issues`) in its `meta`, in this order (#999).

Whatever reads or writes the file takes it from here: the API (the content repository's snapshots,
working copies, change sets, the routes and their OpenAPI), the editor's settings, the import
connectors' tools, the demo and scale generators and the docs generator's `openfolia.yaml`
reference. The content model's own `parseConfig` and `printConfig` know only the core's sections
(lint refuses them outside tests, `CORE_CONFIG_IMPORTS`).

**Adding a section.** The component that reads it defines it with `defineConfigSection`
(`@openfolia/content-model`, "Config sections") in its own package, and `src/index.ts` here adds it
at the end of the list: the order is the file's, the schema's and the reference's. Composing
refuses a key a core section or another section has, or that is not a plain name, and a section a
configuration cannot leave out, so the API and the tools do not start with one.
