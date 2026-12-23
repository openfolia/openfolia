import { BUILTIN_PAGE_DESIGN_ID } from '@openfolia/content-model';
import { z } from 'zod';

/** The page design a manual is printed with (#589): `meta.design` of a manual and of a release's output. */
export const DesignInUse = z
  .object({
    id: z
      .string()
      .describe(
        `The design's ID (\`design/<id>.yaml\`); \`${BUILTIN_PAGE_DESIGN_ID}\` for the built-in design.`,
      ),
    name: z
      .string()
      .nullable()
      .describe(
        'The design’s name; null for the built-in design and for a design that is not there.',
      ),
    source: z
      .enum(['manual', 'project', 'builtin'])
      .describe(
        '`manual`: the manifest’s own `design`; `project`: the project’s default (`pdf.design` in the configuration); `builtin`: neither names one.',
      ),
    missing: z
      .boolean()
      .describe(
        'The design named is not in the content (or its file is no design): the PDF uses the built-in design, and the manual’s checks report `unknown-page-design`.',
      ),
  })
  .meta({ id: 'DesignInUse' });
