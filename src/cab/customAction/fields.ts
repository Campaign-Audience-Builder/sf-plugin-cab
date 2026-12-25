import type { CabOrg } from '../org.js';
import { DataStudioIndex, sameName } from './dataStudioRules.js';
import { ActionFile, Binding, FileAttribute, isLookupStep } from './model.js';

type DescribedField = {
  name: string;
  label: string;
  type: string;
  relationshipName: string | null;
  referenceTo?: string[] | null;
};

/** One use of a field path. `anchor` is a path of lookups to a parent object, and has no field at its end. */
export type PathUse = { object: string; path: string; anchor?: boolean };

const useId = (use: PathUse): string =>
  `${use.object.toLowerCase()}|${use.path.toLowerCase()}|${use.anchor ? 'anchor' : 'field'}`;

/** The fields of the target org that a file uses, with their labels and types. */
export class TargetFields {
  private readonly described = new Map<string, Promise<DescribedField[] | undefined>>();
  private readonly resolved = new Map<string, { label: string; type: string; object?: string }>();

  public constructor(private readonly cab: CabOrg) {}

  /** Resolves the paths. Returns the paths that are not available to the user. */
  public async load(uses: PathUse[]): Promise<PathUse[]> {
    const unique = [...new Map(uses.map((u) => [useId(u), u])).values()];
    const found = await Promise.all(unique.map((use) => this.resolve(use)));
    return unique.filter((use, i) => {
      const hit = found[i];
      if (hit) this.resolved.set(useId(use), hit);
      return !hit;
    });
  }

  public hasObject(object: string): boolean {
    return this.cab.objectNames.has(object.toLowerCase());
  }

  public label(object: string | undefined, path: string): string {
    if (!object) return path;
    return (
      (this.resolved.get(useId({ object, path })) ?? this.resolved.get(useId({ object, path, anchor: true })))?.label ??
      path
    );
  }

  public type(object: string | undefined, path: string): string | undefined {
    return object ? this.resolved.get(useId({ object, path }))?.type : undefined;
  }

  /** The object at the end of a path of lookups. */
  public anchorEnd(object: string, path: string): string | undefined {
    return this.resolved.get(useId({ object, path, anchor: true }))?.object;
  }

  private async resolve(use: PathUse): Promise<{ label: string; type: string; object?: string } | undefined> {
    const parts = use.path.split('.');
    const labels: string[] = [];
    let objects = [use.object];
    for (const [i, part] of parts.entries()) {
      const isLookup = use.anchor === true || i < parts.length - 1;
      let hit: DescribedField | undefined;
      for (const object of objects) {
        // A path goes from one object to the next one, so the describes run in order.
        // eslint-disable-next-line no-await-in-loop
        const fields = await this.describe(object);
        hit = fields?.find((f) => sameName(isLookup ? f.relationshipName ?? '' : f.name, part));
        if (hit) break;
      }
      if (!hit) return undefined;
      labels.push(hit.label);
      if (!isLookup) return { label: hit.label, type: hit.type };
      objects = hit.referenceTo ?? [];
    }
    return { label: labels.join(' → '), type: 'reference', object: objects[0] };
  }

  private describe(object: string): Promise<DescribedField[] | undefined> {
    const key = object.toLowerCase();
    let fields = this.described.get(key);
    if (!fields) {
      fields = this.hasObject(object)
        ? this.cab.conn.describe(object).then((d) => d.fields as unknown as DescribedField[])
        : Promise.resolve(undefined);
      this.described.set(key, fields);
    }
    return fields;
  }
}

/** The fields that an attribute reads. */
export function attributePaths(attribute: FileAttribute, index: DataStudioIndex): PathUse[] {
  const out: PathUse[] = [];
  let previous: string | undefined = attribute.startObject;
  for (const step of attribute.steps) {
    if (isLookupStep(step)) {
      previous = index.endObject(step.attribute);
      continue;
    }
    const lookupObject = step.direction === 'parent' ? previous : step.object;
    if (lookupObject) out.push({ object: lookupObject, path: step.lookupField });
    if (step.sortField) out.push({ object: step.object, path: step.sortField });
    for (const c of step.conditions ?? []) out.push({ object: step.object, path: c.field });
    previous = step.object;
  }
  if (attribute.aggregateField && previous) out.push({ object: previous, path: attribute.aggregateField });
  return out;
}

function bindingPaths(binding: Binding | undefined, audienceObject: string, index: DataStudioIndex): PathUse[] {
  if (!binding || binding.kind === 'fixed') return [];
  if (binding.kind === 'keyValueMap')
    return binding.entries.flatMap((e) => bindingPaths(e.binding, audienceObject, index));
  if (binding.kind === 'recordField') return [{ object: audienceObject, path: binding.fieldPath }];
  const out: PathUse[] = [];
  if ('anchorPath' in binding && binding.anchorPath)
    out.push({ object: audienceObject, path: binding.anchorPath, anchor: true });
  if (!('attribute' in binding)) return out;
  const end = index.endObject(binding.attribute);
  if (!end) return out;
  if (binding.kind === 'arrayObject')
    out.push(...binding.mappings.flatMap((m) => (m.fieldAPIName ? [{ object: end, path: m.fieldAPIName }] : [])));
  else if (binding.fieldAPIName) out.push({ object: end, path: binding.fieldAPIName });
  return out;
}

/** The fields that the action itself reads: its record fields, and the fields of its data bindings. */
export function actionPaths(file: ActionFile, index: DataStudioIndex): PathUse[] {
  return [
    ...(file.recordFields ?? []).map((path) => ({ object: file.audienceObject, path })),
    ...(file.form?.inputs ?? []).flatMap((i) => bindingPaths(i.defaultBinding, file.audienceObject, index)),
  ];
}

/** The paths to a parent object, with the start object that the Data Studio item needs at the end of the path. */
export function anchorUses(file: ActionFile): Array<{ path: string; startObject: string }> {
  const out: Array<{ path: string; startObject: string }> = [];
  const visit = (binding: Binding | undefined): void => {
    if (!binding) return;
    if (binding.kind === 'keyValueMap') binding.entries.forEach((e) => visit(e.binding));
    else if (binding.kind === 'dataAttribute' || binding.kind === 'dataFormula') {
      const key = binding.kind === 'dataAttribute' ? binding.attribute : binding.formula;
      out.push({ path: binding.anchorPath ?? '', startObject: key.split('.')[0] });
    } else if ('attribute' in binding) out.push({ path: '', startObject: binding.attribute.split('.')[0] });
  };
  file.form?.inputs.forEach((i) => visit(i.defaultBinding));
  return out;
}
