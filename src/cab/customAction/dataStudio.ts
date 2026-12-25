import type { CabOrg } from '../org.js';
import { GraphBuilder, GraphPlan, ref } from '../graph.js';
import { queryIn, queryRaw, Raw, str } from '../read.js';
import { addNs } from '../schema.js';
import {
  attributeReferences,
  DataStudioIndex,
  formulaReferences,
  ItemRef,
  parameterKeys,
  refId,
  sameName,
} from './dataStudioRules.js';
import { normalAttribute, normalFormula } from './format.js';
import { FileAttribute, FileDataStudio, FileFormula, isLookupStep, RelationshipStep } from './model.js';
import { readFields } from './org.js';
import { ActionProblem, ActionValues } from './records.js';
import { isObject } from './shape.js';

type AttributeRecords = { root: Raw; steps: Raw[]; conditions: Map<string, Raw[]> };

/** The Data Studio of an org: each attribute and each formula, by Id and by key. */
export class DataStudio {
  private readonly attributes = new Map<string, AttributeRecords>();
  private readonly formulas = new Map<string, Raw>();
  private readonly idsByKey = new Map<string, string>();

  public constructor(nodes: Raw[], conditions: Raw[], formulas: Raw[]) {
    const byStep = new Map<string, Raw[]>();
    for (const c of conditions) {
      const step = str(c.AudienceFilterObject__c) ?? '';
      byStep.set(step, [...(byStep.get(step) ?? []), c]);
    }
    for (const root of nodes.filter((n) => !str(n.DataAttribute__c)))
      this.attributes.set(root.Id, { root, steps: [], conditions: byStep });
    for (const step of nodes) this.attributes.get(str(step.DataAttribute__c) ?? '')?.steps.push(step);
    for (const a of this.attributes.values())
      a.steps.sort((x, y) => Number(x.DataAttributeStepNumber__c ?? 0) - Number(y.DataAttributeStepNumber__c ?? 0));
    for (const f of formulas) this.formulas.set(f.Id, f);
    const addKey = (type: ItemRef['type'], raw: Raw): void => {
      const key = str(raw.UniqueName__c);
      if (key) this.idsByKey.set(refId({ type, key }), raw.Id);
    };
    this.attributes.forEach((a) => addKey('attribute', a.root));
    this.formulas.forEach((f) => addKey('formula', f));
  }

  /** The key of the item with this Id. Stops if the org shows no item, or if the item has no key. */
  public keyOf(type: ItemRef['type'], id: string): string {
    const find = <T>(items: Map<string, T>): T | undefined =>
      items.get(id) ?? [...items].find(([k]) => k.slice(0, 15) === id.slice(0, 15))?.[1];
    const raw = type === 'attribute' ? find(this.attributes)?.root : find(this.formulas);
    if (!raw)
      throw new ActionProblem(`The action uses a Data Studio ${type} that is not available. Select it again in Setup.`);
    const key = str(raw.UniqueName__c);
    if (key) return key;
    const name = str(raw.Label__c) ?? str(raw.Name) ?? type;
    throw new ActionProblem(`Open ${name} in Data Studio and save it. Then export again.`);
  }

  public idOf(item: ItemRef): string | undefined {
    return this.idsByKey.get(refId(item));
  }

  public get(
    item: ItemRef
  ): { type: 'attribute'; item: FileAttribute } | { type: 'formula'; item: FileFormula } | undefined {
    const id = this.idOf(item);
    if (!id) return undefined;
    return item.type === 'attribute'
      ? { type: 'attribute', item: this.fileAttribute(this.attributes.get(id)!) }
      : { type: 'formula', item: fileFormula(this.formulas.get(id)!) };
  }

  /** The items of the list, and each item that they use, also through other items. */
  public closure(start: ItemRef[]): FileDataStudio {
    const out: FileDataStudio = { attributes: [], formulas: [] };
    const seen = new Set<string>();
    const queue = [...start];
    for (let next = queue.pop(); next; next = queue.pop()) {
      if (seen.has(refId(next))) continue;
      seen.add(refId(next));
      const found = this.get(next);
      if (!found) {
        // A formula can use an attribute whose key is not stored yet. CAB then makes the key from the label.
        const unsaved = [...this.attributes.values()].find(
          (a) => !str(a.root.UniqueName__c) && sameName(labelKey(a.root), next.key)
        );
        throw new ActionProblem(
          unsaved
            ? `Open ${str(unsaved.root.Label__c) ?? next.key} in Data Studio and save it. Then export again.`
            : `The Data Studio ${next.type} ${next.key} is not available. Check it in Data Studio.`
        );
      }
      if (found.type === 'attribute') {
        out.attributes.push(found.item);
        queue.push(...attributeReferences(found.item));
      } else {
        out.formulas.push(found.item);
        queue.push(...formulaReferences(found.item));
      }
    }
    return out;
  }

  private fileAttribute(records: AttributeRecords): FileAttribute {
    const { root } = records;
    return normalAttribute({
      key: str(root.UniqueName__c)!,
      name: str(root.Label__c) ?? '',
      description: str(root.Description__c) ?? undefined,
      startObject: str(root.SObjectName__c) ?? '',
      kind: (str(root.DataAttributeKind__c) ?? 'SingleRecord') as FileAttribute['kind'],
      aggregateFunction: (str(root.RollupFunction__c) ?? undefined) as FileAttribute['aggregateFunction'],
      aggregateField: str(root.RollupField__c) ?? undefined,
      steps: records.steps.map((step) => {
        const reference = str(step.DataAttributeReference__c);
        if (reference) return { attribute: this.keyOf('attribute', reference) };
        return fileStep(step, records.conditions.get(step.Id) ?? []);
      }),
    });
  }
}

/** The key that CAB makes from a label. */
function labelKey(root: Raw): string {
  let name = (str(root.Label__c) ?? '').replace(/[^A-Za-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
  if (!name) name = 'Entry';
  if (!/^[A-Za-z]/.test(name)) name = `X_${name}`;
  return `${str(root.SObjectName__c) ?? ''}.${name.slice(0, 40).replace(/_+$/, '')}`;
}

type Declaration = { conditionNumber: number; key: string; label: string; helpText?: string };

function declarations(step: Raw): Declaration[] {
  const source = str(step.DataAttributeParameters__c);
  if (!source) return [];
  try {
    const list = JSON.parse(source) as unknown;
    if (Array.isArray(list) && list.every(isObject)) return list as unknown as Declaration[];
  } catch {
    // The error below tells the user what to do.
  }
  throw new ActionProblem(
    'The parameters of a Data Studio attribute are not valid. Save the attribute in Data Studio.'
  );
}

function fileStep(step: Raw, conditions: Raw[]): RelationshipStep {
  const child = step.IsParentFilter__c !== true;
  const parameters = new Map(declarations(step).map((d) => [Number(d.conditionNumber), d]));
  const logic = str(step.FilterLogic__c);
  return {
    object: str(step.SObjectName__c) ?? '',
    direction: child ? 'child' : 'parent',
    lookupField: str(step.LookupFieldName__c) ?? '',
    relationship: child ? str(step.RelationshipName__c) ?? undefined : undefined,
    sortField: child ? str(step.DataAttributeSortField__c) ?? undefined : undefined,
    sortDescending: child ? step.DataAttributeSortDescending__c !== false : undefined,
    allRecords: child && step.DataAttributeAllRecords__c === true,
    filterLogic: logic && logic !== 'none' ? (logic as RelationshipStep['filterLogic']) : undefined,
    customFilterLogic:
      logic === 'custom'
        ? str(step.CustomFilterLogicLong__c) ?? str(step.CustomFilterLogic__c) ?? undefined
        : undefined,
    conditions: conditions.map((c) => {
      const number = Number(c.ConditionNumber__c);
      const parameter = parameters.get(number);
      return {
        number,
        field: str(c.FilterFieldAPIName__c) ?? '',
        operator: str(c.Operator__c) ?? '',
        value: str(c.ValueLong__c) ?? str(c.Value__c) ?? '',
        relativeDate: c.IsRelativeDate__c === true,
        valueList: c.IsValueList__c === true,
        parameter: parameter && {
          key: parameter.key,
          label: parameter.label ?? '',
          helpText: parameter.helpText ?? undefined,
        },
      };
    }),
  };
}

function fileFormula(raw: Raw): FileFormula {
  return normalFormula({
    key: str(raw.UniqueName__c)!,
    name: str(raw.Name) ?? '',
    description: str(raw.Description__c) ?? undefined,
    object: str(raw.SObjectName__c) ?? '',
    expression: str(raw.Expression__c) ?? '',
    returnType: (str(raw.ReturnType__c) ?? 'Text') as FileFormula['returnType'],
    treatBlankAsZero: raw.TreatBlankAsZero__c === true,
  });
}

export async function loadDataStudio(cab: CabOrg): Promise<DataStudio> {
  const [nodes, formulas] = await Promise.all([
    queryRaw(
      cab,
      'AudienceFilterObject__c',
      readFields('AudienceFilterObject__c'),
      'IsDataAttribute__c = true AND IsTemplate__c = false AND AudienceVersion__c = null'
    ),
    queryRaw(cab, 'DataFormula__c', readFields('DataFormula__c')),
  ]);
  const steps = nodes.filter((n) => str(n.DataAttribute__c)).map((n) => n.Id);
  const conditions = await queryIn(
    cab,
    'QueryFilter__c',
    readFields('QueryFilter__c'),
    'AudienceFilterObject__c',
    steps
  );
  return new DataStudio(nodes, conditions, formulas);
}

/** The definition of an item without its key, name, and description. */
function definition(item: FileAttribute | FileFormula): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(item).filter(([part]) => part !== 'key' && part !== 'name' && part !== 'description')
  );
}

/** The parts in which two definitions differ. A different name or description is not a difference. */
export function differences(a: FileAttribute | FileFormula, b: FileAttribute | FileFormula): string[] {
  const [x, y] = [definition(a), definition(b)];
  return [...new Set([...Object.keys(x), ...Object.keys(y)])].filter(
    (part) => JSON.stringify(x[part]) !== JSON.stringify(y[part])
  );
}

/** The type of the value of a rollup. `fieldType` is the type of a field in the target org. */
function rollupType(
  attribute: FileAttribute,
  index: DataStudioIndex,
  fieldType: (object: string | undefined, field: string) => string | undefined
): string {
  if (attribute.aggregateFunction === 'COUNT' || !attribute.aggregateField) return 'number';
  const type = fieldType(index.endObject(attribute.key), attribute.aggregateField) ?? '';
  return ['currency', 'date', 'datetime'].includes(type) ? type : 'number';
}

/**
 * Why the item of the target cannot take the place of the item in the file, or undefined if it fits: a different
 * kind, object, result type, or parameter.
 */
export function unfitReason(
  fileItem: { type: 'attribute'; item: FileAttribute } | { type: 'formula'; item: FileFormula },
  targetItem: { type: 'attribute'; item: FileAttribute } | { type: 'formula'; item: FileFormula },
  file: DataStudioIndex,
  target: DataStudioIndex,
  fieldType: (object: string | undefined, field: string) => string | undefined
): string | undefined {
  if (fileItem.type === 'formula' && targetItem.type === 'formula') {
    if (!sameName(fileItem.item.object, targetItem.item.object)) return 'a different object';
    return fileItem.item.returnType === targetItem.item.returnType ? undefined : 'a different result type';
  }
  const a = fileItem.item as FileAttribute;
  const b = targetItem.item as FileAttribute;
  if (a.kind !== b.kind) return 'a different kind';
  if (!sameName(a.startObject, b.startObject) || !sameName(file.endObject(a.key), target.endObject(b.key)))
    return 'a different object';
  if (a.kind === 'Rollup' && rollupType(a, file, fieldType) !== rollupType(b, target, fieldType))
    return 'a different result type';
  if (parameterKeys(a).sort().join() !== parameterKeys(b).sort().join()) return 'different parameters';
  return undefined;
}

const withNs = (cab: CabOrg, values: ActionValues): Record<string, unknown> =>
  Object.fromEntries(Object.entries(values).map(([field, value]) => [addNs(field, cab.schema.ns), value]));

/** One graph for one new item: the attribute, its steps in order, and their conditions, or the formula. */
export function createItemGraph(
  cab: CabOrg,
  apiVersion: string,
  found: { type: 'attribute'; item: FileAttribute } | { type: 'formula'; item: FileFormula },
  file: DataStudioIndex,
  idOf: (item: ItemRef) => string | undefined
): GraphPlan & { root: string } {
  const g = new GraphBuilder(cab, apiVersion);
  const label = found.item.key;
  if (found.type === 'formula') {
    const f = found.item;
    g.post(
      'item',
      'DataFormula__c',
      withNs(cab, {
        Name: f.name,
        UniqueName__c: f.key,
        SObjectName__c: f.object,
        Description__c: f.description ?? null,
        Expression__c: f.expression,
        ReturnType__c: f.returnType,
        TreatBlankAsZero__c: f.treatBlankAsZero === true,
      }),
      `${label}: formula`
    );
    return { ...g.build(), root: 'item' };
  }
  const a = found.item;
  g.post(
    'item',
    'AudienceFilterObject__c',
    withNs(cab, {
      IsDataAttribute__c: true,
      SObjectName__c: a.startObject,
      Label__c: a.name,
      Description__c: a.description ?? null,
      DataAttributeKind__c: a.kind,
      RollupFunction__c: a.aggregateFunction ?? null,
      RollupField__c: a.aggregateField ?? null,
      UniqueName__c: a.key,
    }),
    `${label}: attribute`
  );
  a.steps.forEach((step, i) => {
    g.post(
      `step${i + 1}`,
      'AudienceFilterObject__c',
      withNs(cab, stepValues(step, i, file, idOf)),
      `${label}: step ${i + 1}`
    );
  });
  a.steps.forEach((step, i) => {
    if (isLookupStep(step)) return;
    for (const c of step.conditions ?? [])
      g.post(
        `step${i + 1}c${c.number}`,
        'QueryFilter__c',
        withNs(cab, {
          AudienceFilterObject__c: ref(`step${i + 1}`),
          ConditionNumber__c: c.number,
          FilterFieldAPIName__c: c.field,
          Operator__c: c.operator,
          Value__c: (c.value ?? '').slice(0, 250),
          ValueLong__c: c.value ?? '',
          IsRelativeDate__c: c.relativeDate === true,
          IsValueList__c: c.valueList === true,
        }),
        `${label}: condition ${c.number} of step ${i + 1}`
      );
  });
  return { ...g.build(), root: 'item' };
}

function stepValues(
  step: FileAttribute['steps'][number],
  index: number,
  file: DataStudioIndex,
  idOf: (item: ItemRef) => string | undefined
): ActionValues {
  const place: ActionValues = {
    IsDataAttribute__c: true,
    DataAttribute__c: ref('item'),
    DataAttributeStepNumber__c: index + 1,
  };
  if (isLookupStep(step)) {
    return {
      ...place,
      DataAttributeReference__c: idOf({ type: 'attribute', key: step.attribute }) ?? null,
      SObjectName__c: file.endObject(step.attribute) ?? null,
      IsParentFilter__c: false,
      FilterLogic__c: 'none',
    };
  }
  const child = step.direction === 'child';
  const conditions = step.conditions ?? [];
  const custom = step.filterLogic === 'custom' ? step.customFilterLogic ?? null : null;
  const parameters = conditions.flatMap((c) =>
    c.parameter
      ? [
          {
            conditionNumber: c.number,
            key: c.parameter.key,
            label: c.parameter.label,
            helpText: c.parameter.helpText ?? null,
          },
        ]
      : []
  );
  return {
    ...place,
    SObjectName__c: step.object,
    IsParentFilter__c: !child,
    LookupFieldName__c: step.lookupField,
    RelationshipName__c: child ? step.relationship ?? null : null,
    DataAttributeSortField__c: child ? step.sortField ?? null : null,
    DataAttributeSortDescending__c: step.sortDescending !== false,
    DataAttributeAllRecords__c: child && step.allRecords === true,
    FilterLogic__c: conditions.length ? step.filterLogic ?? 'all' : 'none',
    CustomFilterLogic__c: custom?.slice(0, 255) ?? null,
    CustomFilterLogicLong__c: custom,
    DataAttributeParameters__c: parameters.length ? JSON.stringify(parameters) : null,
  };
}
