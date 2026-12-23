/**
 * One kind of release output, as the component that builds it registers it: a file every
 * release gets, kept in the blob store (`ReleaseOutput.kind`).
 */
export interface ReleaseOutputDefinition {
  /** What the output's row and the API call it, e.g. `pdf`. Never renamed. */
  readonly kind: string;
  /** What it is, for whoever reads the code. */
  readonly description: string;
}

/** A component's output kinds (`defineReleaseOutputs`), under the component's name as their group. */
export interface ReleaseOutputGroup<
  O extends readonly ReleaseOutputDefinition[] =
    readonly ReleaseOutputDefinition[],
> {
  readonly group: string;
  readonly outputs: O;
}

/** A registered output kind: its definition and the group that registered it. */
export type RegisteredReleaseOutput<K extends string = string> =
  ReleaseOutputDefinition & { readonly kind: K; readonly group: string };

/**
 * A component's output kinds under its name, for `src/release-outputs.ts` to register. The kinds
 * stay literal types, so an output of a kind nobody registered does not compile.
 */
export function defineReleaseOutputs<
  const O extends readonly ReleaseOutputDefinition[],
>(group: string, outputs: O): ReleaseOutputGroup<O> {
  // Frozen, so no other module adds to a component's kinds before they are registered.
  return Object.freeze({
    group,
    outputs: Object.freeze(outputs.map((o) => Object.freeze({ ...o }))) as O,
  });
}

/**
 * Every group's output kinds in the order given, each frozen, the list too. The API does not
 * start when a kind is registered twice (within a group or across two): a component cannot
 * replace another's output.
 *
 * A `<component>.release-outputs.ts` imports nothing but this file: `core/release-output.ts`
 * reads the registry as it is imported, so a file that reached it would be a cycle.
 */
export function registerReleaseOutputs<
  const G extends readonly ReleaseOutputGroup[],
>(
  groups: G,
): readonly RegisteredReleaseOutput<G[number]['outputs'][number]['kind']>[] {
  const owner = new Map<string, string>();
  const registered: RegisteredReleaseOutput<
    G[number]['outputs'][number]['kind']
  >[] = [];
  for (const { group, outputs } of groups)
    for (const output of outputs) {
      const first = owner.get(output.kind);
      if (first !== undefined)
        throw new Error(
          `The release output "${output.kind}" is registered by ${first} and by ${group}`,
        );
      owner.set(output.kind, group);
      registered.push(Object.freeze({ ...output, group }));
    }
  return Object.freeze(registered);
}
