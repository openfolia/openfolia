import { createTestApp, type TestApp } from './test-app.js';
import {
  configAt as configAtOf,
  DIRECTION_ISSUES,
  expectMeta,
  git,
  withDirection,
} from './config-meta.js';

/**
 * `GET /config`'s `meta` (#999): the check of each configuration section that has one, under its
 * key and in the sections' order, then the language directions' check. Pinned as served, the
 * order of every key included, so a change in how the sections' checks are found leaves it as it
 * is. Without a mapping: `config-direction-meta.e2e.spec.ts`.
 */
let t: TestApp;
let sample: string;
beforeAll(async () => {
  t = await createTestApp();
  sample = git('show', 'main:openfolia.yaml');
});
afterAll(() => t?.close());

const configAt = (config: string) => configAtOf(t, config);

const FULL_IIRDS = `iirds:
  baseIri: https://docs.example.com/iirds/
  documentTypes: [OperatingInstructions]
  moduleTypes:
    concept: GenericConcept
    procedure: GenericTask
  audiences:
    public: Role
    internal: Role
  facets:
    region: ProductVariant
  variantAttributes:
    model: ProductVariant
`;

const PARTIAL_IIRDS = `iirds:
  baseIri: https://docs.example.com/iirds/
  documentTypes: [OperatingInstructions]
  moduleTypes:
    concept: GenericConcept
    ghost: GenericTask
  audiences:
    public: Role
  facets:
    region: ProductVariant
`;

const CLEAN_DITA = `dita:
  moduleTypes:
    task: procedure
`;

const BROKEN_DITA = `dita:
  moduleTypes:
    task: ghost
  textKeys:
    prodname: nobody
  hazardSymbols:
    fire: w999
`;

const IIRDS_ISSUES = [
  {
    code: 'unmapped-module-type',
    path: 'moduleTypes.procedure',
    message: 'Module type "procedure" has no iiRDS topic type or subject.',
  },
  {
    code: 'unmapped-audience',
    path: 'audiences.internal',
    message: 'Audience "internal" has no iiRDS qualification class.',
  },
  {
    code: 'unmapped-variant-attribute',
    path: 'variantAttributes.model',
    message: 'Variant attribute "model" has no iiRDS product metadata class.',
  },
  {
    code: 'unknown-mapping-key',
    path: 'moduleTypes.ghost',
    message:
      '"ghost" in iirds.moduleTypes names nothing the configuration holds.',
  },
];

const DITA_ISSUES = [
  {
    code: 'unknown-module-type',
    path: 'moduleTypes.task',
    message: '"ghost" is no configured module type.',
  },
  {
    code: 'unknown-text-attribute',
    path: 'textKeys.prodname',
    message: '"nobody" is no configured text attribute.',
  },
  {
    code: 'unknown-safety-symbol',
    path: 'hazardSymbols.fire',
    message: '"w999" is no configured safety symbol.',
  },
];

describe('GET /config meta (#999)', () => {
  it('serves each issue: the iiRDS mapping’s, the DITA mapping’s, then the directions’', async () => {
    expectMeta(
      await configAt(
        `${withDirection(sample)}\n${PARTIAL_IIRDS}${BROKEN_DITA}`,
      ),
      {
        iirdsIssues: IIRDS_ISSUES,
        ditaIssues: DITA_ISSUES,
        directionIssues: DIRECTION_ISSUES,
      },
    );
  });

  it('serves empty lists for mappings without problems', async () => {
    expectMeta(await configAt(`${sample}\n${FULL_IIRDS}${CLEAN_DITA}`), {
      iirdsIssues: [],
      ditaIssues: [],
    });
  });

  it('serves only the check of the mapping there is', async () => {
    expectMeta(await configAt(`${sample}\n${BROKEN_DITA}`), {
      ditaIssues: DITA_ISSUES,
    });
    expectMeta(await configAt(`${sample}\n${PARTIAL_IIRDS}`), {
      iirdsIssues: IIRDS_ISSUES,
    });
    expectMeta(await configAt(`${sample}\n${CLEAN_DITA}`), { ditaIssues: [] });
  });
});
