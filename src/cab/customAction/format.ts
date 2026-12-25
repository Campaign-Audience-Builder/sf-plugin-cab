import { dataStudioProblems, DataStudioIndex, ItemRef, orderItems, sameName } from './dataStudioRules.js';
import { logicProblem } from './logic.js';
import {
  ActionFile,
  Binding,
  BindingPolicy,
  FileAttribute,
  FileFormula,
  FlowInput,
  FORMAT,
  FormInput,
  InputKind,
  isLookupStep,
  RelationshipStep,
  SCALAR_KINDS,
  SCHEMA_VERSION,
  VisibilityRule,
} from './model.js';
import { check, inOrder, isObject } from './shape.js';
import { FILE_SHAPE } from './shapes.js';

const RESERVED_NAMES = new Set([
  'AUDIENCE_VERSION_ID',
  'AUDIENCE_RESULTS',
  'BATCH_SIZE',
  'GET_SUBSET',
  'NOTIFY_WHEN_DONE',
  'ACTIVATION_MODE',
  'AUDIENCE_RUN_ID',
  'SCOPE_RECORD_IDS',
]);
const DEFAULT_RECORD_LIMIT = 20;

export const isScalar = (kind: string): boolean => (SCALAR_KINDS as readonly string[]).includes(kind);

/** The only policy that a kind can have, or undefined if the author can select it. */
export function fixedPolicy(kind: InputKind): BindingPolicy | undefined {
  if (kind === 'arrayObject') return 'dataOnly';
  if (kind === 'keyValueMap') return 'fixedOrData';
  if (kind === 'picklist' || kind === 'sobject') return 'fixedOnly';
  return undefined;
}

export function policyOf(input: Pick<FormInput, 'inputKind' | 'bindingPolicy'>): BindingPolicy {
  return (
    fixedPolicy(input.inputKind) ??
    input.bindingPolicy ??
    (input.inputKind === 'arrayScalar' ? 'dataOnly' : 'fixedOnly')
  );
}

export function conditionsOf(rule: VisibilityRule | undefined): Array<{
  inputApiName: string;
  operator: string;
  value?: string;
}> {
  if (!rule) return [];
  return 'conditions' in rule ? rule.conditions : [rule];
}

/** Text that is not a value of the kind. A blank text is no value, so it is always correct. */
export function valueProblem(kind: string, value: string): string | undefined {
  const text = value.trim();
  if (!text) return undefined;
  switch (kind.toLowerCase()) {
    case 'number':
    case 'decimal':
      return /^[+-]?(\d+(\.\d*)?|\.\d+)(e[+-]?\d+)?$/i.test(text) ? undefined : 'expected a number.';
    case 'boolean':
      return /^(true|false)$/i.test(text) ? undefined : 'expected "true" or "false".';
    case 'date':
      return /^\d{4}-\d{2}-\d{2}$/.test(text) && !Number.isNaN(Date.parse(text))
        ? undefined
        : 'expected a date, for example 2027-01-31.';
    case 'datetime':
      return /^\d{4}-\d{2}-\d{2}([T ]\d{2}:\d{2}.*)?$/.test(text) && !Number.isNaN(Date.parse(text))
        ? undefined
        : 'expected a date and time, for example 2027-01-31T09:00:00Z.';
    default:
      return undefined;
  }
}

function bindingProblems(input: FormInput, binding: Binding, path: string): string[] {
  const out: string[] = [];
  const policy = policyOf(input);
  const kind = input.inputKind;
  const expected = ['arrayScalar', 'arrayObject', 'keyValueMap'].includes(kind) ? kind : 'a data binding';
  const fits = isScalar(kind)
    ? ['recordField', 'dataAttribute', 'dataFormula'].includes(binding.kind)
    : binding.kind === kind;
  if (!fits) return [`${path}.kind: an input of kind ${kind} cannot have this binding. Expected ${expected}.`];
  if (isScalar(kind) && policy === 'fixedOnly')
    out.push(`${path}: the binding policy "fixedOnly" does not permit a data binding.`);
  if (binding.kind === 'arrayScalar') {
    const permitted = binding.mode === 'staticList' ? policy !== 'dataOnly' : policy !== 'fixedOnly';
    if (!permitted) out.push(`${path}.mode: the binding policy "${policy}" does not permit this mode.`);
  }
  if (binding.kind === 'arrayObject') {
    const items = new Map((input.itemSchema ?? []).map((item) => [item.key, item]));
    const mapped = new Set<string>();
    binding.mappings.forEach((m, i) => {
      const at = `${path}.mappings[${i}]`;
      if (!items.has(m.key)) out.push(`${at}.key: "itemSchema" has no key "${m.key}".`);
      if (mapped.has(m.key)) out.push(`${at}.key: the key "${m.key}" occurs more than one time.`);
      mapped.add(m.key);
      if (m.sourceKind === 'field' && !m.fieldAPIName) out.push(`${at}.fieldAPIName: this key is missing.`);
      if (m.sourceKind === 'fixed') {
        const wrong = valueProblem(m.dataType, m.fixedValue ?? '');
        if (wrong) out.push(`${at}.fixedValue: ${wrong}`);
      }
      if (m.sourceKind === 'field' ? m.fixedValue !== undefined : m.fieldAPIName !== undefined)
        out.push(`${at}: use "fieldAPIName" for a field, or "fixedValue" for a fixed value.`);
    });
  }
  if (binding.kind === 'keyValueMap') {
    const seen = new Set<string>();
    binding.entries.forEach((e, i) => {
      const name = e.key.trim().toLowerCase();
      if (!name || seen.has(name)) out.push(`${path}.entries[${i}].key: the key is empty or occurs two times.`);
      seen.add(name);
      if (e.binding.kind === 'fixed') {
        const wrong = valueProblem(e.binding.dataType, e.binding.value);
        if (wrong) out.push(`${path}.entries[${i}].binding.value: ${wrong}`);
      }
    });
  }
  return out;
}

function visibilityProblems(input: FormInput, inputs: Map<string, FormInput>, path: string): string[] {
  const rule = input.visibleWhen;
  if (!rule) return [];
  const out: string[] = [];
  conditionsOf(rule).forEach((c, i) => {
    const at = 'conditions' in rule ? `${path}.conditions[${i}]` : path;
    const controller = inputs.get(c.inputApiName);
    if (!controller) out.push(`${at}.inputApiName: the form has no input "${c.inputApiName}".`);
    else if (controller === input) out.push(`${at}.inputApiName: an input cannot control itself.`);
    else if (controller.adminLocked) out.push(`${at}.inputApiName: "${c.inputApiName}" is a hidden input.`);
    else if (controller.visibleWhen)
      out.push(`${at}.inputApiName: "${c.inputApiName}" has its own visibility rule, so it cannot control others.`);
    else if (
      controller.inputKind === 'picklist' &&
      (c.operator === 'equals' || c.operator === 'notEquals') &&
      !(controller.picklistOptions ?? []).some((o) => o.value === (c.value ?? ''))
    )
      out.push(`${at}.value: "${c.inputApiName}" has no option with this value.`);
  });
  if ('conditions' in rule) {
    if (rule.logic === 'custom') {
      const wrong = logicProblem(rule.customLogic ?? '', rule.conditions.length);
      if (wrong) out.push(`${path}.customLogic: ${wrong}`);
    } else if (rule.customLogic !== undefined)
      out.push(`${path}.customLogic: use this key only with the logic "custom".`);
  }
  return out;
}

const KIND_KEYS: Array<[keyof FormInput, InputKind[]]> = [
  ['sobjectType', ['sobject']],
  ['picklistOptions', ['picklist']],
  ['itemSchema', ['arrayObject']],
  ['recordLimitDefault', ['arrayObject', 'arrayScalar']],
];

function defaultValueProblems(input: FormInput, path: string): string[] {
  const kind = input.inputKind;
  const value = input.defaultValue;
  if (!value) return [];
  if (kind === 'sobject') return [`${path}: a file cannot hold a Salesforce record. Select the record in Setup.`];
  if (kind !== 'picklist' && !isScalar(kind)) return [`${path}: use "defaultBinding" for an input of kind ${kind}.`];
  if (input.defaultBinding) return [`${path}: use "defaultValue" or "defaultBinding", not both.`];
  if (policyOf(input) === 'dataOnly') return [`${path}: the binding policy "dataOnly" does not permit a fixed value.`];
  if (kind === 'picklist') {
    const isOption = !input.picklistOptions?.length || input.picklistOptions.some((o) => o.value === value);
    return isOption ? [] : [`${path}: the value is not one of the options.`];
  }
  const wrong = valueProblem(kind, value);
  return wrong ? [`${path}: ${wrong}`] : [];
}

/** A user must be able to select a value. As in CAB, "a" and "A" are two values. */
function optionProblems(input: FormInput, path: string): string[] {
  if (input.inputKind !== 'picklist' || input.adminLocked) return [];
  const values = (input.picklistOptions ?? []).map((o) => o.value.trim());
  if (!values.length) return [`${path}: a picklist needs one option or more.`];
  return values.flatMap((value, i) =>
    values.indexOf(value) < i ? [`${path}[${i}].value: this value occurs more than one time.`] : []
  );
}

function inputProblems(input: FormInput, path: string): string[] {
  const out: string[] = [];
  const kind = input.inputKind;
  if (RESERVED_NAMES.has(input.apiName.toUpperCase()))
    out.push(`${path}.apiName: Campaign Audience Builder uses the name "${input.apiName}" itself.`);
  for (const [key, kinds] of KIND_KEYS)
    if (input[key] !== undefined && !kinds.includes(kind))
      out.push(`${path}.${key}: only an input of kind ${kinds.join(' or ')} can have this key.`);
  if (kind === 'sobject' && !input.sobjectType) out.push(`${path}.sobjectType: this key is missing.`);
  if (kind === 'arrayObject' && !input.itemSchema?.length) out.push(`${path}.itemSchema: this key is missing.`);
  const itemKeys = (input.itemSchema ?? []).map((i) => i.key.toLowerCase());
  if (new Set(itemKeys).size !== itemKeys.length) out.push(`${path}.itemSchema: a key occurs more than one time.`);
  const only = fixedPolicy(kind);
  if (only && input.bindingPolicy && input.bindingPolicy !== only)
    out.push(`${path}.bindingPolicy: an input of kind ${kind} always has the policy "${only}".`);

  out.push(...optionProblems(input, `${path}.picklistOptions`), ...defaultValueProblems(input, `${path}.defaultValue`));
  if (input.defaultBinding) out.push(...bindingProblems(input, input.defaultBinding, `${path}.defaultBinding`));
  // An import names a missing record itself, because the target org can have it.
  if (input.adminLocked && input.required && kind !== 'sobject' && !input.defaultValue && !input.defaultBinding)
    out.push(`${path}: a hidden required input needs a default.`);
  return out;
}

function formProblems(file: ActionFile): string[] {
  const form = file.form;
  if (!form) return [];
  const out: string[] = [];
  const sections = new Set<string>();
  form.sections.forEach((s, i) => {
    if (sections.has(s.id)) out.push(`form.sections[${i}].id: the id "${s.id}" occurs more than one time.`);
    sections.add(s.id);
  });
  const inputs = new Map(form.inputs.map((i) => [i.apiName, i]));
  const seen = new Set<string>();
  form.inputs.forEach((input, i) => {
    const path = `form.inputs[${i}]`;
    if (seen.has(input.apiName.toLowerCase()))
      out.push(`${path}.apiName: the name "${input.apiName}" occurs more than one time.`);
    seen.add(input.apiName.toLowerCase());
    if (input.sectionId && !sections.has(input.sectionId))
      out.push(`${path}.sectionId: the form has no section "${input.sectionId}".`);
    out.push(...inputProblems(input, path), ...visibilityProblems(input, inputs, `${path}.visibleWhen`));
  });
  return out;
}

function flowInputProblems(input: FlowInput, path: string): string[] {
  const out: string[] = [];
  if (input.dataType === 'SObject') {
    if (!input.objectType) out.push(`${path}.objectType: this key is missing.`);
    if (input.value) out.push(`${path}.value: a file cannot hold a Salesforce record. Select the record in Setup.`);
  } else {
    if (input.objectType) out.push(`${path}.objectType: only data type SObject can have this key.`);
    if (input.audienceRecords) out.push(`${path}.audienceRecords: only data type SObject can have this key.`);
    const wrong = valueProblem(input.dataType, input.value ?? '');
    if (wrong) out.push(`${path}.value: ${wrong}`);
  }
  return out;
}

function flowProblems(file: ActionFile): string[] {
  const seen = new Set<string>();
  return (file.flow?.inputs ?? []).flatMap((input, i) => {
    const path = `flow.inputs[${i}]`;
    const name = input.apiName.toLowerCase();
    const twice = seen.has(name) ? [`${path}.apiName: the name "${input.apiName}" occurs more than one time.`] : [];
    seen.add(name);
    return [...twice, ...flowInputProblems(input, path)];
  });
}

function typeProblems(file: ActionFile): string[] {
  if (file.flow)
    return (['apex', 'form', 'dataStudio'] as const)
      .filter((key) => file[key] !== undefined)
      .map((key) => `${key}: a Flow action cannot have this key.`);
  if (!file.apex) return ['apex: the file needs "apex" and "form", or "flow".'];
  return file.form ? [] : ['form: an Apex action needs this key.'];
}

/** All problems of a file, with the path of each key. An empty list means that the file is correct. */
export function fileProblems(data: unknown): string[] {
  const out: string[] = [];
  check(FILE_SHAPE, data, '', out);
  if (out.length) return out;
  const file = data as ActionFile;
  const fields = (file.recordFields ?? []).map((f) => f.toLowerCase());
  if (new Set(fields).size !== fields.length) out.push('recordFields: a field occurs more than one time.');
  return [...out, ...typeProblems(file), ...formProblems(file), ...flowProblems(file), ...dataStudioProblems(file)];
}

/** Says if the data is a Custom Action file of a format version that this plugin does not know yet. */
export function isNewerFormat(data: unknown): boolean {
  return isObject(data) && data.format === FORMAT && Number(data.schemaVersion) > SCHEMA_VERSION;
}

const some = <T>(value: T | undefined, empty: T): T | undefined => (value === empty ? undefined : value);
const parameters = (values: Record<string, string> | undefined): Record<string, string> | undefined =>
  values && Object.keys(values).length ? values : undefined;

function normalBinding<T extends Binding>(binding: T): T {
  const b = { ...binding };
  if ('parameterValues' in b) b.parameterValues = parameters(b.parameterValues);
  if (b.kind === 'dataAttribute') {
    b.fieldAPIName ??= 'Id';
    b.recordPosition = some(b.recordPosition, 1);
  } else if (b.kind === 'arrayObject') {
    b.recordLimit ??= DEFAULT_RECORD_LIMIT;
    b.mappings = b.mappings.map((m) => ({ ...m, fixedValue: some(m.fixedValue, '') }));
  } else if (b.kind === 'arrayScalar' && b.mode === 'relatedList') b.recordLimit ??= DEFAULT_RECORD_LIMIT;
  else if (b.kind === 'keyValueMap')
    b.entries = b.entries.map((e) => ({ key: e.key, binding: normalBinding(e.binding) }));
  return b;
}

function normalInput(input: FormInput): FormInput {
  const rule = input.visibleWhen;
  const condition = (c: { inputApiName: string; operator: string; value?: string }): typeof c => ({
    ...c,
    value: c.operator === 'isSet' || c.operator === 'isEmpty' ? '' : c.value ?? '',
  });
  return {
    ...input,
    helpText: some(input.helpText, ''),
    bindingPolicy: policyOf(input),
    required: input.required === true,
    adminLocked: input.adminLocked === true,
    sectionId: input.sectionId ?? null,
    allowExclude: input.allowExclude ? true : undefined,
    picklistOptions: input.inputKind === 'picklist' ? input.picklistOptions ?? [] : undefined,
    recordLimitDefault:
      input.inputKind === 'arrayObject' || input.inputKind === 'arrayScalar'
        ? input.recordLimitDefault ?? DEFAULT_RECORD_LIMIT
        : undefined,
    itemSchema: input.itemSchema?.map((i) => ({ ...i, required: i.required === true })),
    defaultValue: some(input.defaultValue, ''),
    defaultBinding: input.defaultBinding && normalBinding(input.defaultBinding),
    visibleWhen:
      rule && ('conditions' in rule ? { ...rule, conditions: rule.conditions.map(condition) } : condition(rule)),
  };
}

function normalStep(step: RelationshipStep): RelationshipStep {
  const conditions = [...(step.conditions ?? [])].sort((a, b) => a.number - b.number);
  return {
    ...step,
    sortDescending: step.direction === 'child' ? step.sortDescending ?? true : undefined,
    allRecords: step.allRecords ? true : undefined,
    filterLogic: conditions.length ? step.filterLogic ?? 'all' : undefined,
    conditions: conditions.length
      ? conditions.map((c) => ({
          ...c,
          value: c.value ?? '',
          relativeDate: c.relativeDate ? true : undefined,
          valueList: c.valueList ? true : undefined,
          parameter: c.parameter && { ...c.parameter, helpText: some(c.parameter.helpText, '') },
        }))
      : undefined,
  };
}

export function normalAttribute(attribute: FileAttribute): FileAttribute {
  return {
    ...attribute,
    description: some(attribute.description, ''),
    steps: attribute.steps.map((s) => (isLookupStep(s) ? s : normalStep(s))),
  };
}

export function normalFormula(formula: FileFormula): FileFormula {
  return {
    ...formula,
    description: some(formula.description, ''),
    treatBlankAsZero: formula.treatBlankAsZero === true,
  };
}

/**
 * The canonical form of a correct file: a fixed key order, each default with its value, and no empty keys. Two
 * files with the same meaning have the same canonical form.
 */
export function canonicalFile(file: ActionFile): ActionFile {
  const items = {
    attributes: (file.dataStudio?.attributes ?? []).map(normalAttribute),
    formulas: (file.dataStudio?.formulas ?? []).map(normalFormula),
  };
  const index = new DataStudioIndex(items);
  const ordered =
    orderItems(
      [
        ...items.attributes.map((a): ItemRef => ({ type: 'attribute', key: a.key })),
        ...items.formulas.map((f): ItemRef => ({ type: 'formula', key: f.key })),
      ],
      (ref) => index.referencesOf(ref)
    ) ?? [];
  const recordFields = (file.recordFields ?? []).filter((f) => !sameName(f, 'Id'));
  return inOrder(FILE_SHAPE, {
    ...file,
    description: some(file.description, ''),
    successMessage: some(file.successMessage, ''),
    apex: file.apex && { class: file.apex.class, changesOnly: file.apex.changesOnly === true },
    flow: file.flow && {
      name: file.flow.name,
      inputs: file.flow.inputs.map((i) => ({
        ...i,
        label: i.label === i.apiName ? undefined : some(i.label, ''),
        value: some(i.value, ''),
        audienceRecords: i.audienceRecords ? true : undefined,
      })),
    },
    requiredPermission: some(file.requiredPermission, ''),
    recordFields: recordFields.length
      ? recordFields.sort((a, b) => (a.toLowerCase() < b.toLowerCase() ? -1 : 1))
      : undefined,
    form: file.form && {
      sections: file.form.sections.map((s) => ({ ...s, collapsedByDefault: s.collapsedByDefault === true })),
      inputs: file.form.inputs.map(normalInput),
    },
    dataStudio: ordered.length
      ? {
          attributes: ordered
            .filter((r) => r.type === 'attribute')
            .map((r) => index.attributes.get(r.key.toLowerCase())),
          formulas: ordered.filter((r) => r.type === 'formula').map((r) => index.formulas.get(r.key.toLowerCase())),
        }
      : undefined,
  }) as ActionFile;
}

export function serializeFile(file: ActionFile): string {
  return JSON.stringify(canonicalFile(file), null, 2) + '\n';
}
