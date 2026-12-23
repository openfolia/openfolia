import { z } from 'zod';
import { stringify } from 'yaml';
import {
  parseConfig,
  printConfig,
  ProjectConfig,
  StrictProjectConfig,
} from '@openfolia/project-config';

// What `openfolia.yaml` reads as, with every section the API knows (the iiRDS export's and the
// DITA import's among them), as it was before the components registered their own sections:
// the same files accepted and refused, with the same messages, the same output and the same
// schema (the OpenAPI document and the configuration reference are made from it).

const core = {
  languages: { source: 'en', targets: ['de'] },
  moduleTypes: [
    { id: 'task', label: 'Task' },
    { id: 'safety', label: 'Safety' },
    { id: 'concept', label: 'Concept' },
  ],
  audiences: [
    { id: 'operator', label: 'Operator' },
    { id: 'technician', label: 'Technician' },
  ],
  facets: [
    {
      id: 'line',
      label: 'Product line',
      values: [{ id: 'alpha', label: 'Alpha' }],
    },
    {
      id: 'phase',
      label: 'Phase',
      values: [
        { id: 'use', label: 'Use' },
        { id: 'care', label: 'Care' },
      ],
    },
  ],
  variantAttributes: [
    {
      id: 'model',
      label: 'Model',
      kind: 'enum',
      values: [{ id: 'small', label: 'Small' }],
    },
    { id: 'software', label: 'Software', kind: 'version' },
  ],
  textAttributes: [{ id: 'product-name', label: 'Product name' }],
  safetySymbols: [{ id: 'w017', label: 'Hot surface' }],
};

const iirds = {
  baseIri: 'https://docs.example.com/iirds/',
  documentTypes: ['OperatingInstructions'],
  manualDocumentTypes: {
    service: ['MaintenanceInstructions', 'RepairInstructions'],
  },
  moduleTypes: {
    task: 'GenericTask',
    safety: { topicType: 'GenericConcept', subjects: ['SafetyInstruction'] },
  },
  audiences: { technician: 'SkillLevel', operator: 'Role' },
  facets: { line: 'ProductVariant' },
  variantAttributes: { software: 'ProductProperty', model: 'ProductVariant' },
  lifecyclePhases: { facet: 'phase', values: { use: 'Operation' } },
};

const dita = {
  moduleTypes: { task: 'task' },
  outputclasses: { howto: 'task' },
  defaultModuleType: 'concept',
  profiling: {
    product: { variantAttribute: 'model', values: { 'small-unit': 'small' } },
    audience: { audience: { user: 'operator' } },
  },
  textKeys: { prodname: 'product-name' },
  hazardSymbols: { 'hot.svg': 'w017' },
  ditavalDefault: 'all',
};

const yaml = (config: unknown) => stringify(config, { lineWidth: 0 });

/** The issues a schema reports, as `[path, message]`. */
const issues = (schema: z.ZodType, data: unknown) => {
  const result = schema.safeParse(data);
  return result.success
    ? []
    : result.error.issues.map((i) => [i.path.join('.'), i.message]);
};

/** What `parseConfig` refuses the file with. */
const refusal = (text: string) => {
  try {
    parseConfig(text);
  } catch (e) {
    return `${(e as Error).name}: ${(e as Error).message}`;
  }
  return 'accepted';
};

describe('openfolia.yaml with every section', () => {
  it('reads every section, in the schema’s order, and prints it back canonically', () => {
    const config = parseConfig(yaml({ ...core, dita, iirds }));
    expect(Object.keys(config)).toEqual([
      'languages',
      'moduleTypes',
      'audiences',
      'facets',
      'variantAttributes',
      'textAttributes',
      'safetySymbols',
      'outputLabels',
      'maxHeadingLevel',
      'codeLanguages',
      'pdf',
      'delivery',
      'iirds',
      'dita',
    ]);
    expect(config).toMatchSnapshot();
    const printed = printConfig(config);
    expect(printed).toMatchSnapshot();
    expect(printConfig(parseConfig(printed))).toBe(printed);
    expect(StrictProjectConfig.parse({ ...core, iirds, dita })).toEqual(config);
  });

  it('leaves out a section the file has not, and prints none for it', () => {
    const config = parseConfig(yaml(core));
    expect('iirds' in config).toBe(false);
    expect('dita' in config).toBe(false);
    expect(printConfig(config)).not.toMatch(/^(iirds|dita):/m);
  });

  it('fills a section’s defaults, and leaves them out when printing', () => {
    const config = parseConfig(
      yaml({
        ...core,
        iirds: { baseIri: iirds.baseIri, documentTypes: ['QuickGuide'] },
        dita: {},
      }),
    );
    expect(config.iirds).toEqual({
      baseIri: iirds.baseIri,
      documentTypes: ['QuickGuide'],
      manualDocumentTypes: {},
      moduleTypes: {},
      audiences: {},
      facets: {},
      variantAttributes: {},
    });
    expect(config.dita).toEqual({
      moduleTypes: {},
      outputclasses: {},
      profiling: {},
      textKeys: {},
      hazardSymbols: {},
      ditavalDefault: 'none',
    });
    expect(printConfig(config)).toMatchSnapshot();
  });

  it('drops an unknown key when reading and refuses it when stored, at the top and in a section', () => {
    const extra = {
      ...core,
      extra: 1,
      iirds: { ...iirds, extra: 1 },
      dita: { ...dita, extra: 1 },
    };
    const config = parseConfig(yaml(extra));
    expect('extra' in config).toBe(false);
    expect('extra' in (config.iirds ?? {})).toBe(false);
    expect('extra' in (config.dita ?? {})).toBe(false);
    expect(issues(ProjectConfig, extra)).toEqual([]);
    expect(issues(StrictProjectConfig, extra)).toMatchInlineSnapshot(`
      [
        [
          "iirds",
          "Unrecognized key: "extra"",
        ],
        [
          "dita",
          "Unrecognized key: "extra"",
        ],
        [
          "",
          "Unrecognized key: "extra"",
        ],
      ]
    `);
  });

  it('refuses what it refused, with the same messages', () => {
    const cases: Record<string, unknown> = {
      'source also a target': {
        ...core,
        languages: { source: 'en', targets: ['en'] },
      },
      'duplicate module type': {
        ...core,
        moduleTypes: [...core.moduleTypes, { id: 'task', label: 'Again' }],
      },
      'iirds: a topic type the standard has not': {
        ...core,
        iirds: { ...iirds, moduleTypes: { task: 'Task' } },
      },
      'iirds: a qualification class the standard has not': {
        ...core,
        iirds: { ...iirds, audiences: { operator: 'Qualification' } },
      },
      'iirds: no document type': {
        ...core,
        iirds: { ...iirds, documentTypes: [] },
      },
      'iirds: a document type twice': {
        ...core,
        iirds: { ...iirds, documentTypes: ['QuickGuide', 'QuickGuide'] },
      },
      'iirds: a bad base IRI': {
        ...core,
        iirds: { ...iirds, baseIri: 'ftp://example.com/' },
      },
      'iirds: no base IRI': {
        ...core,
        iirds: { documentTypes: ['QuickGuide'] },
      },
      'iirds: a module type mapping without a topic type or subjects': {
        ...core,
        iirds: { ...iirds, moduleTypes: { task: {} } },
      },
      'iirds: the lifecycle phase facet also mapped': {
        ...core,
        iirds: { ...iirds, facets: { phase: 'Component' } },
      },
      'iirds: not a mapping': { ...core, iirds: 'yes' },
      'iirds: null': { ...core, iirds: null },
      'dita: a name of two words': {
        ...core,
        dita: { moduleTypes: { 'two words': 'concept' } },
      },
      'dita: a name with parentheses': {
        ...core,
        dita: { textKeys: { 'a(b)': 'x' } },
      },
      'dita: an unknown DITAVAL default': {
        ...core,
        dita: { ditavalDefault: 'some' },
      },
      'dita: a profiling attribute that is neither': {
        ...core,
        dita: { profiling: { product: { values: {} } } },
      },
      'dita: a list': { ...core, dita: [] },
      'dita: null': { ...core, dita: null },
    };
    const refusals = Object.fromEntries(
      Object.entries(cases).map(([name, config]) => [
        name,
        refusal(yaml(config)),
      ]),
    );
    expect(refusals).toMatchInlineSnapshot(`
      {
        "dita: a list": "ConfigParseError: invalid configuration: dita: Invalid input: expected object, received array",
        "dita: a name of two words": "ConfigParseError: invalid configuration: dita.moduleTypes.two words: Invalid key in record",
        "dita: a name with parentheses": "ConfigParseError: invalid configuration: dita.textKeys.a(b): Invalid key in record",
        "dita: a profiling attribute that is neither": "ConfigParseError: invalid configuration: dita.profiling.product: Invalid input",
        "dita: an unknown DITAVAL default": "ConfigParseError: invalid configuration: dita.ditavalDefault: Invalid option: expected one of "none"|"all"",
        "dita: null": "ConfigParseError: invalid configuration: dita: Invalid input: expected object, received null",
        "duplicate module type": "ConfigParseError: invalid configuration: moduleTypes: duplicate module type id",
        "iirds: a bad base IRI": "ConfigParseError: invalid configuration: iirds.baseIri: an absolute http or https IRI ending in "/", without query or fragment",
        "iirds: a document type twice": "ConfigParseError: invalid configuration: iirds.documentTypes: duplicate document type",
        "iirds: a module type mapping without a topic type or subjects": "ConfigParseError: invalid configuration: iirds.moduleTypes.task: a topic type, information subjects or both",
        "iirds: a qualification class the standard has not": "ConfigParseError: invalid configuration: iirds.audiences.operator: Invalid option: expected one of "Role"|"SkillLevel"",
        "iirds: a topic type the standard has not": "ConfigParseError: invalid configuration: iirds.moduleTypes.task: Invalid input",
        "iirds: no base IRI": "ConfigParseError: invalid configuration: iirds.baseIri: Invalid input: expected string, received undefined",
        "iirds: no document type": "ConfigParseError: invalid configuration: iirds.documentTypes: Too small: expected array to have >=1 items",
        "iirds: not a mapping": "ConfigParseError: invalid configuration: iirds: Invalid input: expected object, received string",
        "iirds: null": "ConfigParseError: invalid configuration: iirds: Invalid input: expected object, received null",
        "iirds: the lifecycle phase facet also mapped": "ConfigParseError: invalid configuration: iirds.lifecyclePhases.facet: the lifecycle phase facet must not also be mapped in "facets"",
        "source also a target": "ConfigParseError: invalid configuration: languages.targets: source language must not also be a target",
      }
    `);
    const stored = Object.fromEntries(
      Object.entries(cases).map(([name, config]) => [
        name,
        issues(StrictProjectConfig, config),
      ]),
    );
    expect(stored).toMatchSnapshot();
    expect(refusal('languages: [')).toMatchInlineSnapshot(`
      "ConfigParseError: invalid YAML: Flow sequence in block collection must be sufficiently indented and end with a ] at line 1, column 13:

      languages: [
                  ^
      "
    `);
  });

  it('refuses a label without the source language only when stored', () => {
    const config = {
      ...core,
      moduleTypes: [{ id: 'task', label: { de: 'Handlung' } }],
    };
    expect(refusal(yaml(config))).toBe('accepted');
    expect(issues(StrictProjectConfig, config)).toMatchInlineSnapshot(`
      [
        [
          "moduleTypes.task",
          "the label of moduleTypes.task has no version in the source language "en"",
        ],
      ]
    `);
  });
});

describe('the configuration’s schema', () => {
  it('keeps its names', () => {
    expect(z.globalRegistry.get(ProjectConfig)?.id).toBe('ProjectConfig');
    expect(z.globalRegistry.get(StrictProjectConfig)?.id).toBe(
      'StrictProjectConfig',
    );
  });

  it('is the same JSON Schema as read (the configuration reference) and as stored (the OpenAPI document)', () => {
    // What the docs generator renders the configuration reference from.
    expect(
      z.toJSONSchema(ProjectConfig, { io: 'input', unrepresentable: 'any' }),
    ).toMatchSnapshot();
    expect(
      z.toJSONSchema(ProjectConfig, { io: 'output', unrepresentable: 'any' }),
    ).toMatchSnapshot();
    expect(
      z.toJSONSchema(StrictProjectConfig, {
        io: 'input',
        unrepresentable: 'any',
      }),
    ).toMatchSnapshot();
  });
});
