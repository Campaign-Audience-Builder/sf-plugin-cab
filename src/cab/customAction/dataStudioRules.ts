import {
  ActionFile,
  AttributeStep,
  FileAttribute,
  FileDataStudio,
  FileFormula,
  isLookupStep,
  RelationshipStep,
  visitReferences,
} from './model.js';

const lower = (text: string): string => text.toLowerCase();
export const sameName = (a: string | undefined, b: string | undefined): boolean => lower(a ?? '') === lower(b ?? '');

export type ItemType = 'attribute' | 'formula';
export type ItemRef = { type: ItemType; key: string };
export const refId = (ref: ItemRef): string => `${ref.type}:${lower(ref.key)}`;

/**
 * The Data Studio items that a formula uses: [Attribute] or [Attribute.Field], and {Formula}. Text in quotes is
 * not a reference. The items have the same start object as the formula.
 */
export function formulaReferences(formula: Pick<FileFormula, 'object' | 'expression'>): ItemRef[] {
  const out = new Map<string, ItemRef>();
  const token = /"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'|\[([^\]\n[]*)\]|\{([^}\n{]*)\}/g;
  for (const match of formula.expression.matchAll(token)) {
    const name = (match[1] ?? match[2])?.trim().split('.')[0];
    if (!name) continue;
    const ref: ItemRef = {
      type: match[1] === undefined ? 'formula' : 'attribute',
      key: `${formula.object}.${name}`,
    };
    out.set(refId(ref), ref);
  }
  return [...out.values()];
}

export function attributeReferences(attribute: Pick<FileAttribute, 'steps'>): ItemRef[] {
  return attribute.steps.filter(isLookupStep).map((step) => ({ type: 'attribute', key: step.attribute }));
}

/** The items that the form of an action names. */
export function formReferences(file: Pick<ActionFile, 'form'>): ItemRef[] {
  const out = new Map<string, ItemRef>();
  for (const input of file.form?.inputs ?? [])
    visitReferences(input.defaultBinding, (type, key) => out.set(refId({ type, key }), { type, key }));
  return [...out.values()];
}

export class DataStudioIndex {
  public readonly attributes: Map<string, FileAttribute>;
  public readonly formulas: Map<string, FileFormula>;

  public constructor(items: FileDataStudio | undefined) {
    this.attributes = new Map((items?.attributes ?? []).map((a) => [lower(a.key), a]));
    this.formulas = new Map((items?.formulas ?? []).map((f) => [lower(f.key), f]));
  }

  public has(ref: ItemRef): boolean {
    return (ref.type === 'attribute' ? this.attributes : this.formulas).has(lower(ref.key));
  }

  public referencesOf(ref: ItemRef): ItemRef[] {
    if (ref.type === 'attribute') {
      const attribute = this.attributes.get(lower(ref.key));
      return attribute ? attributeReferences(attribute) : [];
    }
    const formula = this.formulas.get(lower(ref.key));
    return formula ? formulaReferences(formula) : [];
  }

  /** The object of the records that an attribute gives, also through lookup attributes. */
  public endObject(key: string, seen: string[] = []): string | undefined {
    const last = this.attributes.get(lower(key))?.steps.at(-1);
    if (!last || seen.includes(lower(key))) return undefined;
    return isLookupStep(last) ? this.endObject(last.attribute, [...seen, lower(key)]) : last.object;
  }

  public parameterKeys(key: string): string[] {
    return parameterKeys(this.attributes.get(lower(key)));
  }
}

export function parameterKeys(attribute: FileAttribute | undefined): string[] {
  return [
    ...new Set(
      (attribute?.steps ?? [])
        .filter((s): s is RelationshipStep => !isLookupStep(s))
        .flatMap((s) => (s.conditions ?? []).flatMap((c) => (c.parameter ? [c.parameter.key] : [])))
    ),
  ];
}

/**
 * Puts each item after the items that it uses. Items with no order between them are in alphabetical order.
 * Returns undefined if items use each other in a circle.
 */
export function orderItems(refs: ItemRef[], referencesOf: (ref: ItemRef) => ItemRef[]): ItemRef[] | undefined {
  const known = new Map(refs.map((r) => [refId(r), r]));
  const out: ItemRef[] = [];
  const state = new Map<string, 'open' | 'done'>();
  const visit = (ref: ItemRef): boolean => {
    const id = refId(ref);
    if (state.get(id) === 'done') return true;
    if (state.get(id) === 'open') return false;
    state.set(id, 'open');
    const uses = referencesOf(ref)
      .map((r) => known.get(refId(r)))
      .filter((r): r is ItemRef => r !== undefined)
      .sort(byKey);
    for (const use of uses) if (!visit(use)) return false;
    state.set(id, 'done');
    out.push(ref);
    return true;
  };
  for (const ref of [...refs].sort(byKey)) if (!visit(ref)) return undefined;
  return out;
}

function byKey(a: ItemRef, b: ItemRef): number {
  if (a.type !== b.type) return a.type === 'attribute' ? -1 : 1;
  return lower(a.key) < lower(b.key) ? -1 : lower(a.key) > lower(b.key) ? 1 : 0;
}

function keyProblem(key: string, object: string): string | undefined {
  return key.startsWith(`${object}.`) ? undefined : `the key must start with "${object}.".`;
}

function duplicates(names: string[]): string[] {
  const seen = new Set<string>();
  return names.filter((name) => {
    if (seen.has(lower(name))) return true;
    seen.add(lower(name));
    return false;
  });
}

function stepProblems(step: RelationshipStep, path: string): string[] {
  const out: string[] = [];
  const add = (key: string, text: string): number => out.push(`${path}.${key}: ${text}`);
  if (step.direction === 'child' && !step.relationship) add('relationship', 'a child step needs this key.');
  if (step.direction === 'parent') {
    for (const key of ['relationship', 'sortField', 'sortDescending', 'allRecords'] as const)
      if (step[key] !== undefined) add(key, 'only a child step can have this key.');
  }
  const conditions = step.conditions ?? [];
  if (!conditions.length && step.filterLogic) add('filterLogic', 'the step has no conditions.');
  if (step.filterLogic === 'custom') {
    if (!step.customFilterLogic) add('customFilterLogic', 'the filter logic "custom" needs this key.');
  } else if (step.customFilterLogic) add('customFilterLogic', 'use this key only with the filter logic "custom".');
  duplicates(conditions.map((c) => String(c.number))).forEach((n) =>
    add('conditions', `the condition number ${n} occurs two times.`)
  );
  return out;
}

function attributeProblems(attribute: FileAttribute, path: string, index: DataStudioIndex): string[] {
  const out: string[] = [];
  const key = keyProblem(attribute.key, attribute.startObject);
  if (key) out.push(`${path}.key: ${key}`);
  if (attribute.kind === 'Rollup') {
    if (!attribute.aggregateFunction) out.push(`${path}.aggregateFunction: a rollup needs this key.`);
    else if (attribute.aggregateFunction !== 'COUNT' && !attribute.aggregateField)
      out.push(`${path}.aggregateField: ${attribute.aggregateFunction} needs a field.`);
  } else if (attribute.aggregateFunction ?? attribute.aggregateField)
    out.push(`${path}.aggregateFunction: only a rollup can have a function or a field.`);

  let previous: string | undefined = attribute.startObject;
  attribute.steps.forEach((step: AttributeStep, i) => {
    const at = `${path}.steps[${i}]`;
    if (!isLookupStep(step)) {
      out.push(...stepProblems(step, at));
      previous = step.object;
      return;
    }
    const lookup = index.attributes.get(lower(step.attribute));
    // referenceProblems reports a missing item.
    if (!lookup) return;
    if (lookup.kind !== 'SingleRecord') out.push(`${at}.attribute: a step can only use an attribute with one record.`);
    if (parameterKeys(lookup).length) out.push(`${at}.attribute: a step cannot use an attribute with parameters.`);
    if (previous && !sameName(lookup.startObject, previous))
      out.push(`${at}.attribute: the attribute starts at ${lookup.startObject}, not at ${previous}.`);
    previous = index.endObject(lookup.key);
  });
  const last = attribute.steps.at(-1);
  if (attribute.kind !== 'SingleRecord' && last && (isLookupStep(last) || last.direction === 'parent'))
    out.push(`${path}.kind: the last step gives one record, so the kind must be SingleRecord.`);
  const parameters = attribute.steps.flatMap((s) =>
    isLookupStep(s) ? [] : (s.conditions ?? []).flatMap((c) => (c.parameter ? [c.parameter.key] : []))
  );
  duplicates(parameters).forEach((name) =>
    out.push(`${path}.steps: the parameter "${name}" occurs more than one time.`)
  );
  return out;
}

function customLogicProblems(attribute: FileAttribute, path: string): string[] {
  return attribute.steps.flatMap((step, i) => {
    if (isLookupStep(step) || step.filterLogic !== 'custom' || !step.customFilterLogic) return [];
    // CAB checks the full grammar of a filter logic. This finds only a number with no condition.
    const numbers = (step.customFilterLogic.match(/\d+/g) ?? []).map(Number);
    const known = new Set((step.conditions ?? []).map((c) => c.number));
    const wrong = numbers.find((n) => !known.has(n));
    return wrong === undefined ? [] : [`${path}.steps[${i}].customFilterLogic: condition ${wrong} does not exist.`];
  });
}

/** The problems of the `dataStudio` part, and the references from the form to it. */
export function dataStudioProblems(file: ActionFile): string[] {
  const out: string[] = [];
  const items = file.dataStudio ?? { attributes: [], formulas: [] };
  const index = new DataStudioIndex(items);
  for (const [part, list] of [
    ['attributes', items.attributes],
    ['formulas', items.formulas],
  ] as const)
    duplicates(list.map((i) => i.key)).forEach((k) =>
      out.push(`dataStudio.${part}: the key "${k}" occurs more than one time.`)
    );
  const missing = (ref: ItemRef, path: string): void => {
    if (!index.has(ref)) out.push(`${path}: "dataStudio" has no ${ref.type} with the key "${ref.key}".`);
  };
  items.attributes.forEach((a, i) => {
    const path = `dataStudio.attributes[${i}]`;
    out.push(...attributeProblems(a, path, index), ...customLogicProblems(a, path));
    attributeReferences(a).forEach((ref) => missing(ref, `${path}.steps`));
  });
  items.formulas.forEach((f, i) => {
    const path = `dataStudio.formulas[${i}]`;
    const key = keyProblem(f.key, f.object);
    if (key) out.push(`${path}.key: ${key}`);
    formulaReferences(f).forEach((ref) => missing(ref, `${path}.expression`));
  });
  const all: ItemRef[] = [
    ...items.attributes.map((a): ItemRef => ({ type: 'attribute', key: a.key })),
    ...items.formulas.map((f): ItemRef => ({ type: 'formula', key: f.key })),
  ];
  if (!orderItems(all, (ref) => index.referencesOf(ref))) out.push('dataStudio: items use each other in a circle.');

  (file.form?.inputs ?? []).forEach((input, i) => {
    const path = `form.inputs[${i}].defaultBinding`;
    visitReferences(input.defaultBinding, (type, key, holder) => {
      missing({ type, key }, path);
      if (type !== 'attribute' || !index.has({ type, key })) return;
      const attribute = index.attributes.get(lower(key))!;
      if ((holder.kind === 'arrayObject' || holder.kind === 'arrayScalar') && attribute.kind !== 'RelatedList')
        out.push(`${path}.attribute: this input needs a related list, but "${key}" is a ${attribute.kind}.`);
      const given = Object.keys('parameterValues' in holder ? holder.parameterValues ?? {} : {});
      const expected = parameterKeys(attribute);
      expected
        .filter((name) => !given.includes(name))
        .forEach((name) => out.push(`${path}.parameterValues: a value for "${name}" is missing.`));
      given
        .filter((name) => !expected.includes(name))
        .forEach((name) => out.push(`${path}.parameterValues.${name}: the attribute has no such parameter.`));
    });
  });
  return out;
}
