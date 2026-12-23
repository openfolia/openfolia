import { z } from 'zod';
import {
  configSchemas,
  type CoreConfigShape,
  ProjectConfig,
} from './config.js';
import { configParser, configPrinter } from './config-yaml.js';

/**
 * A section of `openfolia.yaml` that a component owns (an export's or an import's mapping), so
 * the content model reads the file without knowing it. The component defines
 * it (`defineConfigSection`); the composition point (`@openfolia/project-config`) composes the
 * configuration from the core and every section, once (`composeProjectConfig`).
 */
export interface ConfigSection<
  K extends string = string,
  S extends z.ZodType = z.ZodType,
  I extends ConfigSectionIssues | undefined = ConfigSectionIssues | undefined,
> {
  /** Its key at the top of `openfolia.yaml`: never one of the core's, nor another section's. */
  readonly key: K;
  /**
   * Its schema, objects made by `object`: `z.object` (unknown keys dropped) for reading the file,
   * `z.strictObject` (refused) for a configuration sent to be stored. Optional, with its
   * description: a configuration without the section is valid.
   */
  readonly schema: (object: typeof z.object) => S;
  /** Its canonical form in `openfolia.yaml` (`printConfig`), of a value its schema read. */
  readonly print: (value: NonNullable<z.output<S>>) => unknown;
  /** Its check against the rest of the configuration, when it has one (`configSectionIssues`). */
  readonly issues?: I;
}

/**
 * A section's check against the rest of the configuration (what the iiRDS mapping leaves
 * unmapped, what the DITA mapping names that is not configured): never refused, only reported,
 * by `GET /config` in its `meta` under `key`. `V` is the section's value.
 */
export interface ConfigSectionIssues<
  V = never,
  IK extends string = string,
  IS extends z.ZodType = z.ZodType,
> {
  /** The member of `meta` its issues are served under, e.g. `iirdsIssues`: a plain name. */
  readonly key: IK;
  /** That member's schema, for the API's response and its OpenAPI document: optional, described. */
  readonly schema: IS;
  /** The issues of the section's value, as its schema holds them, in the order served. */
  readonly check: (
    value: V,
    config: ProjectConfig,
  ) => NonNullable<z.output<IS>>;
}

/** A component's section of the configuration, frozen, for the composition point to compose. */
export function defineConfigSection<
  const K extends string,
  S extends z.ZodType,
  const IK extends string = never,
  IS extends z.ZodType = never,
>(section: {
  readonly key: K;
  readonly schema: (object: typeof z.object) => S;
  // The schema decides the value's type, not the printer or the check.
  readonly print: (value: NoInfer<NonNullable<z.output<S>>>) => unknown;
  readonly issues?: ConfigSectionIssues<
    NoInfer<NonNullable<z.output<S>>>,
    IK,
    IS
  >;
}): ConfigSection<
  K,
  S,
  [IK] extends [never]
    ? undefined
    : ConfigSectionIssues<NonNullable<z.output<S>>, IK, IS>
> {
  const { issues, ...rest } = section;
  return Object.freeze({
    ...rest,
    ...(issues && { issues: Object.freeze({ ...issues }) }),
  }) as never;
}

/** The check of a section `C`, if it has one. */
type IssuesOf<C> = C extends { readonly issues?: infer I }
  ? NonNullable<I>
  : never;

/** The sections' checks' schemas, by the key of `GET /config`'s `meta` each is served under. */
export type ConfigSectionIssueSchemas<S extends readonly ConfigSection[]> = {
  [
    C in S[number] as IssuesOf<C> extends { readonly key: infer IK }
      ? IK & string
      : never
  ]: IssuesOf<C>['schema'];
};

/** What `configSectionIssues` finds: each section's issues by its `meta` key, when it is there. */
export type ConfigSectionIssuesFound<S extends readonly ConfigSection[]> = {
  [IK in keyof ConfigSectionIssueSchemas<S>]?: NonNullable<
    z.output<ConfigSectionIssueSchemas<S>[IK]>
  >;
};

/**
 * The issues of each section with a check that `config` holds, in the sections' order: each
 * section's `issues.key` to its check's findings (empty when it finds none). A section the
 * configuration leaves out has no member.
 */
export function configSectionIssues<const S extends readonly ConfigSection[]>(
  sections: S,
  config: ProjectConfig & Readonly<Record<string, unknown>>,
): ConfigSectionIssuesFound<S> {
  const found: Record<string, unknown> = {};
  for (const { key, issues } of sections) {
    const value = config[key];
    if (issues && value !== undefined)
      found[issues.key] = issues.check(value as never, config);
  }
  return found as ConfigSectionIssuesFound<S>;
}

/** Each section's issues schema (`issues.schema`) by its `issues.key`, in the sections' order. */
export function configSectionIssueSchemas<
  const S extends readonly ConfigSection[],
>(sections: S): ConfigSectionIssueSchemas<S> {
  return Object.fromEntries(
    sections.flatMap(({ issues }) =>
      issues ? [[issues.key, issues.schema] as const] : [],
    ),
  ) as ConfigSectionIssueSchemas<S>;
}

/** The sections' members of the configuration's shape, by key. */
type SectionShape<S extends readonly ConfigSection[]> = {
  [C in S[number] as C['key']]: ReturnType<C['schema']>;
};

/** The configuration's schema with `S`'s sections after the core's. */
export type ComposedConfigSchema<S extends readonly ConfigSection[]> =
  z.ZodObject<CoreConfigShape & SectionShape<S>, z.core.$strip>;

/** What `composeProjectConfig` gives: the schemas, and reading and printing the file with them. */
export interface ComposedProjectConfig<S extends readonly ConfigSection[]> {
  /** The sections, in the order composed (and printed). */
  readonly sections: S;
  /** The configuration as `openfolia.yaml` holds it; unknown keys are dropped. */
  readonly ProjectConfig: ComposedConfigSchema<S>;
  /** The same, refusing unknown keys at every level: for a configuration sent to be stored. */
  readonly StrictProjectConfig: ComposedConfigSchema<S>;
  /** `openfolia.yaml` as `ProjectConfig` (`ConfigParseError` when it is not one). */
  readonly parseConfig: (source: string) => z.output<ComposedConfigSchema<S>>;
  /** A configuration as canonical YAML: the core's, then each section's, in order. */
  readonly printConfig: (config: z.output<ComposedConfigSchema<S>>) => string;
}

/** The keys of the core's sections (`languages`, `moduleTypes`, …), which no section may take. */
const CORE_KEYS: ReadonlySet<string> = new Set(
  Object.keys(ProjectConfig.shape),
);

/**
 * The project configuration with `sections` after the core's, in the order given; frozen. Refuses
 * a key that is not a plain name (`mapping`), is a core section's or another section's, or
 * a section a configuration cannot leave out, so no section replaces or reshapes another and a
 * file without it stays valid: whoever starts with it does not start.
 */
export function composeProjectConfig<const S extends readonly ConfigSection[]>(
  sections: S,
): ComposedProjectConfig<S> {
  const lenient: Record<string, z.ZodType> = {};
  const strict: Record<string, z.ZodType> = {};
  const issueKeys = new Set<string>();
  for (const section of sections) {
    const { key } = section;
    if (!/^[a-z][A-Za-z0-9]{0,63}$/.test(key) || key in Object.prototype)
      throw new Error(`The config section "${key}" is not a plain name`);
    if (CORE_KEYS.has(key))
      throw new Error(`The config section "${key}" is a core section`);
    if (Object.hasOwn(lenient, key))
      throw new Error(`The config section "${key}" is registered twice`);
    const issueKey = section.issues?.key;
    if (issueKey !== undefined) {
      if (
        !/^[a-z][A-Za-z0-9]{0,63}$/.test(issueKey) ||
        issueKey in Object.prototype
      )
        throw new Error(
          `The config section "${key}" serves its issues under "${issueKey}", not a plain name`,
        );
      if (issueKeys.has(issueKey))
        throw new Error(
          `The config section "${key}" serves its issues under "${issueKey}", as another section does`,
        );
      issueKeys.add(issueKey);
    }
    lenient[key] = section.schema(z.object);
    // The strict constructor builds the same shapes; only unknown keys differ.
    strict[key] = section.schema(z.strictObject as unknown as typeof z.object);
    for (const schema of [lenient[key], strict[key]])
      if (!schema.safeParse(undefined).success)
        throw new Error(
          `The config section "${key}" is not optional: a configuration without it is refused`,
        );
  }
  const frozen = Object.freeze([...sections]) as unknown as S;
  const ProjectConfig = configSchemas(false, lenient)
    .config as unknown as ComposedConfigSchema<S>;
  const StrictProjectConfig = configSchemas(true, strict)
    .config as unknown as ComposedConfigSchema<S>;
  return Object.freeze({
    sections: frozen,
    ProjectConfig,
    StrictProjectConfig,
    parseConfig: configParser(ProjectConfig),
    // It reads the core's members as the core's printer does, then each section's by its key.
    printConfig: configPrinter(
      frozen,
    ) as ComposedProjectConfig<S>['printConfig'],
  });
}

/** A record with its keys sorted, so the same map prints the same (for a section's `print`). */
export function sortedRecord<T>(
  record: Readonly<Record<string, T>>,
): Record<string, T> {
  return Object.fromEntries(
    Object.keys(record)
      .sort()
      .map((key) => [key, record[key] as T]),
  );
}
