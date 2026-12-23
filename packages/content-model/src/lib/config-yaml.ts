import { parse as parseYaml, stringify } from 'yaml';
import type { z } from 'zod';
import { DEFAULT_CALLOUT_LABEL_MIN_SIZE } from './callouts.js';
import type { ConfigSection } from './config-sections.js';
import {
  DEFAULT_MAX_HEADING_LEVEL,
  DEFAULT_PDF_STANDARD,
  ProjectConfig,
} from './config.js';
import { isConfiguredLanguage } from './direction.js';
import { type LocalizedText, printableText } from './localized-text.js';
import {
  DEFAULT_DELIVERY_ACCESS,
  DEFAULT_MISSING_LANGUAGE,
  DEFAULT_PDF_QR_CODE,
} from './delivery.js';

export class ConfigParseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConfigParseError';
  }
}

/** Reads the configuration file (`openfolia.yaml`) with `schema`, a `ProjectConfig`. */
export function configParser<S extends z.ZodType>(schema: S) {
  return (source: string): z.output<S> => {
    let data: unknown;
    try {
      data = parseYaml(source);
    } catch (e) {
      throw new ConfigParseError(`invalid YAML: ${(e as Error).message}`);
    }
    const result = schema.safeParse(data);
    if (!result.success) {
      throw new ConfigParseError(
        `invalid configuration: ${result.error.issues.map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`).join('; ')}`,
      );
    }
    return result.data;
  };
}

/**
 * The configuration file (`openfolia.yaml`) as `ProjectConfig`: the core's sections; unknown
 * keys, and the components' sections, are dropped. `@openfolia/project-config`'s reads them all.
 */
export const parseConfig: (source: string) => ProjectConfig =
  configParser(ProjectConfig);

/** The `languages` part: a direction only for a configured language, sorted by tag. */
function languagesDoc(languages: ProjectConfig['languages']) {
  const direction = Object.entries(languages.direction ?? {})
    .filter(([tag]) => isConfiguredLanguage(languages, tag))
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return {
    source: languages.source,
    targets: [...languages.targets],
    ...(direction.length > 0 && { direction: Object.fromEntries(direction) }),
  };
}

/**
 * Prints a configuration as canonical YAML: the schema's key order, what
 * equals a default left out (an empty list, no callout styles, `restricted: false`, `snippet: false`, `safety: false`, an
 * unarchived value, the default heading level, the default PDF standard and callout label size, a direction for a
 * language not configured), output labels and directions sorted by language and key. Comments
 * and the file's own order are not kept: the
 * file is the configuration as stored, so `printConfig(parseConfig(t))`
 * is `t` for every `t` this prints. The core's sections only: `@openfolia/project-config`'s
 * prints the components' too.
 */
export const printConfig: (config: ProjectConfig) => string = configPrinter([]);

/**
 * Prints a configuration as `printConfig` does, then each of `sections` it has, in order, as the
 * section prints it.
 */
export function configPrinter(sections: readonly ConfigSection[]) {
  return (config: ProjectConfig): string => {
    const doc = coreDoc(config);
    for (const { key, print } of sections) {
      const value = (config as Readonly<Record<string, unknown>>)[key];
      // What the section's own schema read (left out: not printed).
      if (value !== undefined) doc[key] = print(value as NonNullable<unknown>);
    }
    return stringify(doc, { lineWidth: 0 });
  };
}

/** The core's sections of `printConfig`'s document. */
function coreDoc(config: ProjectConfig): Record<string, unknown> {
  const option = ({ id, label }: { id: string; label: LocalizedText }) => ({
    id,
    label: printableText(label),
  });
  const doc: Record<string, unknown> = {
    languages: languagesDoc(config.languages),
    moduleTypes: config.moduleTypes.map((t) => ({
      ...option(t),
      ...(t.restricted && { restricted: true }),
      ...(t.snippet && { snippet: true }),
      ...(t.safety && { safety: true }),
    })),
    audiences: config.audiences.map(option),
  };
  if (config.facets.length > 0) {
    doc['facets'] = config.facets.map((f) => ({
      ...option(f),
      values: f.values.map(option),
    }));
  }
  if (config.variantAttributes.length > 0) {
    doc['variantAttributes'] = config.variantAttributes.map((a) =>
      a.kind === 'enum'
        ? {
            ...option(a),
            kind: a.kind,
            values: a.values.map((v) => ({
              ...option(v),
              ...(v.archived && { archived: true }),
            })),
          }
        : { ...option(a), kind: a.kind },
    );
  }
  if (config.textAttributes.length > 0) {
    doc['textAttributes'] = config.textAttributes.map(option);
  }
  if (config.safetySymbols.length > 0) {
    doc['safetySymbols'] = config.safetySymbols.map(option);
  }
  if (config.calloutStyles?.length) {
    doc['calloutStyles'] = config.calloutStyles.map(option);
  }
  const records = config.translations;
  if (records && Object.keys(records).length > 0) {
    doc['translations'] = Object.fromEntries(
      Object.keys(records)
        .sort()
        .map((lang) => {
          const record = records[lang] as NonNullable<typeof records>[string];
          return [
            lang,
            {
              sourceCommit: record.sourceCommit,
              blocks: Object.fromEntries(
                Object.keys(record.blocks)
                  .sort()
                  .map((k) => [k, record.blocks[k]]),
              ),
            },
          ];
        }),
    );
  }
  const labelLanguages = Object.keys(config.outputLabels).sort();
  if (labelLanguages.length > 0) {
    doc['outputLabels'] = Object.fromEntries(
      labelLanguages.map((lang) => {
        const set = config.outputLabels[lang] ?? {};
        const keys = Object.keys(set).sort() as (keyof typeof set)[];
        return [
          lang,
          Object.fromEntries(
            keys.flatMap((k) => (set[k] === undefined ? [] : [[k, set[k]]])),
          ),
        ];
      }),
    );
  }
  if (config.maxHeadingLevel !== DEFAULT_MAX_HEADING_LEVEL) {
    doc['maxHeadingLevel'] = config.maxHeadingLevel;
  }
  if (config.codeLanguages.length > 0) {
    doc['codeLanguages'] = config.codeLanguages.map(option);
  }
  if (
    config.release?.productFacet !== undefined ||
    config.release?.checkManufacturer === true
  ) {
    doc['release'] = {
      ...(config.release.productFacet !== undefined && {
        productFacet: config.release.productFacet,
      }),
      ...(config.release.checkManufacturer === true && {
        checkManufacturer: true,
      }),
    };
  }
  if (config.manufacturer !== undefined) {
    const m = config.manufacturer;
    doc['manufacturer'] = {
      name: m.name,
      ...(m.address.length > 0 && { address: [...m.address] }),
      ...(m.contact !== undefined && { contact: m.contact }),
      ...(m.website !== undefined && { website: m.website }),
    };
  }
  if (config.styleGuide !== undefined) doc['styleGuide'] = config.styleGuide;
  if (config.terminology?.forbiddenIsBlocking) {
    doc['terminology'] = { forbiddenIsBlocking: true };
  }
  const styleRules = printStyleRules(config.styleRules);
  if (styleRules) doc['styleRules'] = styleRules;
  // Absent: the default, which is never written.
  const minSize =
    config.pdf.calloutLabelMinSize ?? DEFAULT_CALLOUT_LABEL_MIN_SIZE;
  if (
    config.pdf.standard !== DEFAULT_PDF_STANDARD ||
    config.pdf.design !== undefined ||
    minSize !== DEFAULT_CALLOUT_LABEL_MIN_SIZE
  ) {
    doc['pdf'] = {
      ...(config.pdf.standard !== DEFAULT_PDF_STANDARD && {
        standard: config.pdf.standard,
      }),
      ...(config.pdf.design !== undefined && { design: config.pdf.design }),
      ...(minSize !== DEFAULT_CALLOUT_LABEL_MIN_SIZE && {
        calloutLabelMinSize: minSize,
      }),
    };
  }
  const delivery = printDelivery(config.delivery);
  if (delivery) doc['delivery'] = delivery;
  return doc;
}

/**
 * `styleRules` by language tag, sorted, each rule's keys in the schema's order, what is left out
 * left out; a language without a rule or a sentence length is not printed. Undefined when empty.
 */
function printStyleRules(
  styleRules: ProjectConfig['styleRules'] = {},
): Record<string, unknown> | undefined {
  const out: Record<string, unknown> = {};
  for (const lang of Object.keys(styleRules).sort()) {
    const entry = styleRules[lang];
    if (
      !entry ||
      (entry.maxSentenceWords === undefined && entry.rules.length === 0)
    ) {
      continue;
    }
    out[lang] = {
      ...(entry.maxSentenceWords !== undefined && {
        maxSentenceWords: entry.maxSentenceWords,
      }),
      ...(entry.rules.length > 0 && {
        rules: entry.rules.map((rule) => ({
          id: rule.id,
          ...(rule.words !== undefined && { words: rule.words }),
          ...(rule.pattern !== undefined && { pattern: rule.pattern }),
          ...(rule.matchCase === true && { matchCase: true }),
          message: rule.message,
          ...(rule.replacement !== undefined && {
            replacement: rule.replacement,
          }),
          ...(rule.severity === 'blocking' && { severity: 'blocking' }),
        })),
      }),
    };
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

/** `delivery` without its defaults, manuals sorted by ID; undefined when all of it is default. */
function printDelivery(
  delivery: ProjectConfig['delivery'],
): Record<string, unknown> | undefined {
  const out: Record<string, unknown> = {};
  if (delivery.access !== DEFAULT_DELIVERY_ACCESS) {
    out['access'] = delivery.access;
  }
  if (delivery.publicAudience !== undefined) {
    out['publicAudience'] = delivery.publicAudience;
  }
  if (delivery.missingLanguage !== DEFAULT_MISSING_LANGUAGE) {
    out['missingLanguage'] = delivery.missingLanguage;
  }
  if (delivery.pdfQrCode !== DEFAULT_PDF_QR_CODE) {
    out['pdfQrCode'] = delivery.pdfQrCode;
  }
  const manuals = Object.keys(delivery.manuals)
    .sort()
    .flatMap((id) => {
      const entry = delivery.manuals[id];
      if (!entry || (entry.slug === undefined && entry.formerly.length === 0))
        return [];
      return [
        [
          id,
          {
            ...(entry.slug !== undefined && { slug: entry.slug }),
            ...(entry.formerly.length > 0 && { formerly: [...entry.formerly] }),
          },
        ],
      ];
    });
  if (manuals.length > 0) out['manuals'] = Object.fromEntries(manuals);
  return Object.keys(out).length > 0 ? out : undefined;
}
