# @openfolia/iirds

The iiRDS export's vocabulary and its section of `openfolia.yaml` (#431): the standard's names a
project's mapping may use, the mapping itself, and what it leaves out. The API's iiRDS export
(`backend/api`, `src/iirds/`) reads it. Framework-free: the content model and zod only.

## iiRDS mapping

`iirds` in `openfolia.yaml` (optional; `iirdsMappingSchema`, `IirdsMapping`) maps the project's configuration to the iiRDS vocabulary for the API's iiRDS export, by the standard's names (the lists `IIRDS_TOPIC_TYPES`, `IIRDS_DOCUMENT_TYPES`, `IIRDS_INFORMATION_SUBJECTS`, `IIRDS_LIFECYCLE_PHASES`, `IIRDS_PRODUCT_CLASSES`, `IIRDS_QUALIFICATION_CLASSES`; a name it does not have is refused):

```yaml
iirds:
  baseIri: https://docs.example.com/iirds/ # absolute http(s), ending in "/": every IRI is made under it
  documentTypes: [OperatingInstructions] # each manual's, at least one
  manualDocumentTypes: { service: [MaintenanceInstructions] } # a manual's own, instead
  moduleTypes:
    task: GenericTask # a topic type
    safety: { topicType: GenericConcept, subjects: [SafetyInstruction] }
  audiences: { operator: Role, technician: SkillLevel }
  facets: { region: ProductVariant } # ProductVariant, Component, ProductFunction or ProductProperty
  variantAttributes: { model: ProductVariant }
  lifecyclePhases: { facet: phase, values: { use: Operation } } # a facet whose values are phases
```

Every map is optional. A value the configuration defines that the mapping leaves out, or a key naming nothing, is never refused: `iirdsMappingIssues(config)` lists them (`unmapped-*`, `unknown-mapping-key`; a `manualDocumentTypes` key naming no manual is not among them, since the configuration does not know the manuals) and an export leaves that metadata out with a warning. `moduleTypeMapping` reads a module type's topic type and subjects. `printConfig` writes the mapping canonically (empty maps left out).

## Its section of the configuration

`iirdsConfigSection` (`@openfolia/content-model`, "Config sections") is the mapping as a section of
`openfolia.yaml`: its key, its schema and its printer. `@openfolia/project-config` composes it with
the core's; this package's tests compose it alone.
