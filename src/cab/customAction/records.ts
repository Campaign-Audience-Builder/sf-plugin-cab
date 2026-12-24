import { Raw, str } from '../read.js';
import { DataStudioIndex, sameName } from './dataStudioRules.js';
import { conditionsOf, policyOf } from './format.js';
import {
  ActionFile,
  Binding,
  FlowInput,
  FormInput,
  InputKind,
  MAX_FORM_LENGTH,
  MAX_VALUE_LENGTH,
  ScalarBinding,
  VisibilityRule,
} from './model.js';
import { isObject, JsonObject } from './shape.js';

export const AUDIENCE_RECORDS = 'AUDIENCE_RESULTS';
export const FLOW_TYPE = 'Autolaunched Flow';

/** The records of one action in an org: the action, its template rows, and its record fields. */
export type StoredAction = { action: Raw; inputs: Raw[]; recordFields: Raw[] };

/** The action cannot be a file, or a file cannot be an action. The message tells the user what to do. */
export class ActionProblem extends Error {}

export type KeyOf = (type: 'attribute' | 'formula', id: string) => string;

const isAudienceRow = (row: Raw): boolean =>
  row.IsCollection__c === true && row.Value__c === AUDIENCE_RECORDS && !str(row.BindingConfig__c);

/**
 * The rows of an Apex action that pass all audience records in one collection. An older version of CAB made them.
 * The file has no key for them. An update keeps them.
 */
export function audienceRows(stored: StoredAction): Raw[] {
  return stored.action.MetadataType__c === FLOW_TYPE ? [] : stored.inputs.filter(isAudienceRow);
}

/** Inputs whose default is a Salesforce record. The file does not hold the record. */
export type RecordDefault = { apiName: string; value: string };

export type Converted = { file: ActionFile; recordDefaults: RecordDefault[]; hiddenDefaults: string[] };

function parseJson(raw: unknown, what: string): JsonObject {
  const source = str(raw);
  if (!source) return {};
  let value: unknown;
  try {
    value = JSON.parse(source);
  } catch {
    value = undefined;
  }
  if (!isObject(value)) throw new ActionProblem(`The ${what} is not valid JSON. Open the action in Setup and save it.`);
  return value;
}

function text(value: unknown): string | undefined {
  if (value === null || value === undefined || value === '') return undefined;
  return typeof value === 'string' ? value : JSON.stringify(value);
}

/** Reads the known keys of a stored object. A key that the format does not know stops the export. */
function known(value: JsonObject, keys: string[], ignored: string[], path: string): JsonObject {
  const extra = Object.keys(value).find(
    (k) => !keys.includes(k) && !ignored.includes(k) && value[k] !== null && value[k] !== undefined
  );
  if (extra)
    throw new ActionProblem(
      `The saved form has the key "${path}.${extra}", which this plugin does not know. Update the plugin.`
    );
  return value;
}

function objects(value: unknown): JsonObject[] {
  return Array.isArray(value) ? value.filter(isObject) : [];
}

function parameterValues(value: unknown): Record<string, string> | undefined {
  if (!value) return undefined;
  const map = isObject(value) ? value : parseJson(value, 'parameter value list');
  return Object.fromEntries(Object.entries(map).map(([k, v]) => [k, text(v) ?? '']));
}

const LABELS = ['displayLabel', 'fieldLabel', 'attributeName', 'attributeLabel', 'attributeKind', 'formulaName'];

/** A stored binding with keys in place of the Ids. */
function toFileBinding(raw: JsonObject, keyOf: KeyOf, path: string): Binding {
  const kind = raw.kind;
  const read = (keys: string[], ignored: string[] = []): JsonObject =>
    known(raw, ['kind', ...keys], [...LABELS, ...ignored], path);
  const id = (name: string, type: 'attribute' | 'formula'): string => {
    const value = text(raw[name]);
    if (!value) throw new ActionProblem(`The default at "${path}" has no Data Studio item. Select it in Setup.`);
    return keyOf(type, value);
  };
  if (kind === 'fixed') {
    read(['dataType', 'value']);
    return { kind, dataType: text(raw.dataType) ?? 'text', value: text(raw.value) ?? '' };
  }
  if (kind === 'recordField') {
    read(['fieldPath']);
    return { kind, fieldPath: text(raw.fieldPath) ?? '' };
  }
  if (kind === 'dataAttribute') {
    read(['attributeId', 'fieldAPIName', 'recordPosition', 'anchorPath', 'parameterValues']);
    return {
      kind,
      attribute: id('attributeId', 'attribute'),
      fieldAPIName: text(raw.fieldAPIName),
      recordPosition: raw.recordPosition ? Number(raw.recordPosition) : undefined,
      anchorPath: text(raw.anchorPath),
      parameterValues: parameterValues(raw.parameterValues),
    };
  }
  if (kind === 'dataFormula') {
    read(['formulaId', 'anchorPath', 'parameterValues']);
    return {
      kind,
      formula: id('formulaId', 'formula'),
      anchorPath: text(raw.anchorPath),
      parameterValues: parameterValues(raw.parameterValues),
    };
  }
  if (kind === 'arrayScalar' && raw.mode === 'staticList') {
    read(['mode', 'values']);
    return { kind, mode: 'staticList', values: Array.isArray(raw.values) ? raw.values.map(String) : [] };
  }
  const recordLimit = raw.recordLimit ? Number(raw.recordLimit) : undefined;
  if (kind === 'arrayScalar') {
    read(['mode', 'attributeId', 'fieldAPIName', 'recordLimit', 'anchorPath', 'parameterValues']);
    return {
      kind,
      mode: 'relatedList',
      attribute: id('attributeId', 'attribute'),
      fieldAPIName: text(raw.fieldAPIName) ?? '',
      recordLimit,
      parameterValues: parameterValues(raw.parameterValues),
    };
  }
  if (kind === 'arrayObject') {
    read(['attributeId', 'recordLimit', 'anchorPath', 'parameterValues', 'mappings'], ['targetObject']);
    return {
      kind,
      attribute: id('attributeId', 'attribute'),
      recordLimit,
      parameterValues: parameterValues(raw.parameterValues),
      mappings: objects(raw.mappings).map((m, i) => {
        known(
          m,
          ['key', 'dataType', 'sourceKind', 'fieldAPIName', 'fixedValue'],
          ['fieldLabel', '_propId'],
          `${path}.mappings[${i}]`
        );
        const fixed = m.sourceKind === 'fixed';
        return {
          key: text(m.key) ?? '',
          dataType: text(m.dataType) ?? 'text',
          sourceKind: fixed ? 'fixed' : 'field',
          fieldAPIName: fixed ? undefined : text(m.fieldAPIName),
          fixedValue: fixed ? text(m.fixedValue) : undefined,
        };
      }),
    };
  }
  if (kind === 'keyValueMap') {
    read(['entries']);
    return {
      kind,
      entries: objects(raw.entries).map((e, i) => {
        known(e, ['key', 'binding'], ['id'], `${path}.entries[${i}]`);
        const binding = isObject(e.binding) ? e.binding : { kind: 'fixed', dataType: 'text', value: '' };
        return {
          key: text(e.key) ?? '',
          binding: toFileBinding(binding, keyOf, `${path}.entries[${i}].binding`) as ScalarBinding,
        };
      }),
    };
  }
  throw new ActionProblem(`The default at "${path}" has a kind that this plugin does not know. Update the plugin.`);
}

function toFileRule(raw: unknown, path: string): VisibilityRule | undefined {
  if (!isObject(raw) || !Object.keys(raw).length) return undefined;
  const condition = (c: JsonObject, at: string): { inputApiName: string; operator: string; value: string } => {
    known(c, ['inputApiName', 'operator', 'value'], [], at);
    return {
      inputApiName: (text(c.inputApiName) ?? '').trim(),
      operator: text(c.operator)?.trim() ?? 'equals',
      value: text(c.value) ?? '',
    };
  };
  if ('conditions' in raw) {
    known(raw, ['logic', 'customLogic', 'conditions'], [], path);
    return {
      logic: (text(raw.logic) ?? '').trim().toLowerCase() as 'all',
      // CAB can keep a text here after a change to "all" or "any". Only the logic "custom" uses it.
      customLogic: raw.logic === 'custom' ? text(raw.customLogic) : undefined,
      conditions: objects(raw.conditions).map((c, i) => condition(c, `${path}.conditions[${i}]`)),
    };
  }
  // An old form can have an empty rule. It has no effect.
  if (!text(raw.inputApiName)) return undefined;
  return condition(raw, path);
}

const INPUT_KEYS = [
  'apiName',
  'label',
  'helpText',
  'inputKind',
  'bindingPolicy',
  'required',
  'adminLocked',
  'sectionId',
  'allowExclude',
  'sobjectType',
  'picklistOptions',
  'recordLimitDefault',
  'itemSchema',
  'defaultValue',
  'defaultBinding',
  'visibleWhen',
];

/** The default of an input: a fixed value or a data binding. A hidden default is in a list of its own. */
function readDefault(
  raw: JsonObject,
  locked: JsonObject,
  keyOf: KeyOf,
  path: string
): { value?: string; binding?: Binding } {
  const entry = raw.adminLocked === true ? locked[text(raw.apiName) ?? ''] : undefined;
  const source = isObject(entry)
    ? known(entry, ['defaultValue', 'defaultBinding'], [], `${path} (hidden default)`)
    : {};
  const rawBinding = source.defaultBinding ?? raw.defaultBinding;
  const binding =
    isObject(rawBinding) && Object.keys(rawBinding).length
      ? toFileBinding(rawBinding, keyOf, `${path}.defaultBinding`)
      : undefined;
  // For a data binding, CAB keeps a label in defaultValue. The file does not hold labels.
  if (binding && binding.kind !== 'fixed') return { binding };
  const value = binding ? text(binding.value) : text(source.defaultValue ?? raw.defaultValue);
  if (value && ['arrayScalar', 'arrayObject', 'keyValueMap'].includes(text(raw.inputKind) ?? ''))
    throw new ActionProblem(`The default at "${path}" does not fit the input. Select it again in Setup.`);
  return { value };
}

function toFileInput(raw: JsonObject, locked: JsonObject, keyOf: KeyOf, path: string): FormInput & { record?: string } {
  known(raw, INPUT_KEYS, ['id', 'isCollection', 'options', '_visibilityInvalid'], path);
  const kind = (text(raw.inputKind) ?? 'text') as InputKind;
  const { value, binding } = readDefault(raw, locked, keyOf, path);
  const options = Array.isArray(raw.picklistOptions) ? raw.picklistOptions : raw.options;
  const holdsList = kind === 'arrayObject' || kind === 'arrayScalar';
  return {
    apiName: text(raw.apiName) ?? '',
    label: text(raw.label) ?? text(raw.apiName) ?? '',
    helpText: text(raw.helpText),
    inputKind: kind,
    bindingPolicy: policyOf({ inputKind: kind, bindingPolicy: text(raw.bindingPolicy) as FormInput['bindingPolicy'] }),
    required: raw.required === true,
    adminLocked: raw.adminLocked === true,
    sectionId: text(raw.sectionId) ?? null,
    allowExclude: raw.allowExclude === true,
    sobjectType: kind === 'sobject' ? text(raw.sobjectType) : undefined,
    picklistOptions:
      kind === 'picklist'
        ? objects(options).map((o) => ({ label: text(o.label) ?? '', value: text(o.value) ?? '' }))
        : undefined,
    recordLimitDefault: holdsList && raw.recordLimitDefault ? Number(raw.recordLimitDefault) : undefined,
    itemSchema:
      kind === 'arrayObject'
        ? objects(raw.itemSchema).map((i) => ({
            key: text(i.key) ?? '',
            label: text(i.label) ?? '',
            dataType: text(i.dataType) ?? 'text',
            required: i.required === true,
          }))
        : undefined,
    defaultValue: kind === 'sobject' ? undefined : value,
    defaultBinding: binding,
    visibleWhen: toFileRule(raw.visibleWhen, `${path}.visibleWhen`),
    ...(kind === 'sobject' && value ? { record: value } : {}),
  };
}

/** A row has no order field. The Ids give the order of the insert, so a repeated export has the same order. */
const byId = (a: Raw, b: Raw): number => (a.Id < b.Id ? -1 : a.Id > b.Id ? 1 : 0);

function toFlowInputs(rows: Raw[]): Array<FlowInput & { record?: string }> {
  return [...rows].sort(byId).map((row) => {
    const apiName = str(row.InputDeveloperName__c) ?? '';
    const isRecord = row.DataType__c === 'SObject';
    const audienceRecords = isAudienceRow(row);
    if (row.IsCollection__c === true && !audienceRecords)
      throw new ActionProblem(`The flow input "${apiName}" is a collection with no audience records.`);
    if (str(row.BindingConfig__c) && parseJson(row.BindingConfig__c, 'flow input').kind !== 'fixed')
      throw new ActionProblem(`The flow input "${apiName}" uses Salesforce data. A file cannot hold this.`);
    const value = str(row.Value__c) ?? undefined;
    return {
      apiName,
      label: str(row.Label__c) ?? undefined,
      dataType: (str(row.DataType__c) ?? 'String') as FlowInput['dataType'],
      objectType: isRecord ? str(row.SObjectType__c) ?? undefined : undefined,
      value: isRecord ? undefined : value,
      audienceRecords,
      ...(isRecord && !audienceRecords && value ? { record: value } : {}),
    };
  });
}

/** Why an action cannot be a file, or undefined if it can. */
export function exportProblem(action: Raw): string | undefined {
  if (!str(action.ApiName__c)) return 'The action has no API name. Open it in Setup and save it.';
  if (action.MetadataType__c === FLOW_TYPE) return undefined;
  if (action.MetadataType__c !== 'Apex') return 'The action has no Apex class and no flow.';
  return str(action.InputSchema__c) ? undefined : 'The Apex action has no saved form. Open it in Setup and save it.';
}

/** The action in the file format, without `dataStudio` and with `changesOnly` from the class. */
export function toFile(stored: StoredAction, keyOf: KeyOf, changesOnly: boolean): Converted {
  const { action } = stored;
  const problem = exportProblem(action);
  if (problem) throw new ActionProblem(problem);
  const metadataName = str(action.MetadataApiName__c) ?? '';
  const file: ActionFile = {
    format: 'cab-custom-action',
    schemaVersion: 1,
    apiName: str(action.ApiName__c)!,
    name: str(action.Name) ?? '',
    description: str(action.Description__c) ?? undefined,
    successMessage: str(action.SuccessMessage__c) ?? undefined,
    // Setup reads an empty audience object as Contact.
    audienceObject: str(action.AudienceObject__c) ?? 'Contact',
    batchSize: action.BatchSize__c ? Number(action.BatchSize__c) : undefined,
    requiredPermission: str(action.CustomPermissionName__c) ?? undefined,
    recordFields: stored.recordFields.map((r) => str(r.FieldDeveloperName__c) ?? '').filter(Boolean),
  };
  const recordDefaults: RecordDefault[] = [];
  const withoutRecord = <T extends { apiName: string; record?: string }>(input: T): Omit<T, 'record'> => {
    const { record, ...rest } = input;
    if (record) recordDefaults.push({ apiName: input.apiName, value: record });
    return rest;
  };
  if (action.MetadataType__c === FLOW_TYPE) {
    file.flow = { name: metadataName, inputs: toFlowInputs(stored.inputs).map(withoutRecord) };
    return { file, recordDefaults, hiddenDefaults: [] };
  }
  const form = parseJson(action.InputSchema__c, 'saved form');
  known(form, ['version', 'sections', 'inputs'], [], 'form');
  if (form.version !== 1 || !Array.isArray(form.inputs))
    throw new ActionProblem('The saved form has a version that this plugin does not know. Update the plugin.');
  const locked = parseJson(action.LockedDefaults__c, 'list of hidden defaults');
  const inputs = objects(form.inputs).map((i, n) => toFileInput(i, locked, keyOf, `form.inputs[${n}]`));
  file.apex = { class: metadataName, changesOnly };
  file.form = {
    sections: objects(form.sections).map((s, i) => ({
      id: text(s.id) ?? `sec_${i + 1}`,
      title: text(s.title) ?? '',
      collapsedByDefault: s.collapsedByDefault === true,
    })),
    inputs: inputs.map(withoutRecord),
  };
  const hiddenDefaults = inputs
    .filter((i) => i.adminLocked && (i.defaultValue ?? i.defaultBinding ?? i.record))
    .map((i) => i.apiName);
  return { file, recordDefaults, hiddenDefaults };
}

/** What the target org knows about a Data Studio item and about labels. */
export type TargetNames = {
  attribute(key: string): { id: string; name: string; kind: string };
  formula(key: string): { id: string; name: string };
  /** The label of a field path, or the path itself. */
  fieldLabel(object: string | undefined, path: string): string;
};

export type RowValues = {
  InputDeveloperName__c: string;
  Label__c: string;
  DataType__c: string;
  SObjectType__c: string | null;
  IsCollection__c: boolean;
  Value__c: string | null;
  BindingConfig__c: string | null;
};
export type ActionValues = Record<string, string | number | boolean | null>;
export type NewRecords = { action: ActionValues; inputs: RowValues[]; recordFields: string[] };

type Context = { names: TargetNames; items: DataStudioIndex; audienceObject: string };

const parameterText = (values: Record<string, string> | undefined): string | null =>
  values && Object.keys(values).length ? JSON.stringify(values) : null;

/** A binding as CAB Setup stores it: Ids in place of the keys, and the labels of the target org. */
function toStoredBinding(binding: Binding, ctx: Context): JsonObject {
  const { names, items } = ctx;
  switch (binding.kind) {
    case 'fixed':
      return { kind: 'fixed', dataType: binding.dataType, value: binding.value };
    case 'recordField':
      return {
        kind: 'recordField',
        fieldPath: binding.fieldPath,
        displayLabel: names.fieldLabel(ctx.audienceObject, binding.fieldPath),
      };
    case 'dataAttribute': {
      const item = names.attribute(binding.attribute);
      const field = binding.fieldAPIName ?? 'Id';
      const position = binding.recordPosition ?? 1;
      const values = Object.values(binding.parameterValues ?? {});
      const label = [
        binding.anchorPath ? `${names.fieldLabel(ctx.audienceObject, binding.anchorPath)} → ` : '',
        item.name,
        item.kind === 'Rollup' ? '' : `: ${names.fieldLabel(items.endObject(binding.attribute), field)}`,
        values.length ? ` [${values.join(', ')}]` : '',
        item.kind === 'RelatedList' ? ` (${position})` : '',
      ].join('');
      return {
        kind: 'dataAttribute',
        attributeId: item.id,
        attributeKind: item.kind,
        attributeName: label,
        fieldAPIName: field,
        recordPosition: position,
        anchorPath: binding.anchorPath ?? null,
        parameterValues: parameterText(binding.parameterValues),
        displayLabel: label,
      };
    }
    case 'dataFormula': {
      const item = names.formula(binding.formula);
      const label = binding.anchorPath
        ? `${names.fieldLabel(ctx.audienceObject, binding.anchorPath)} → ${item.name}`
        : item.name;
      return {
        kind: 'dataFormula',
        formulaId: item.id,
        formulaName: item.name,
        anchorPath: binding.anchorPath ?? null,
        parameterValues: parameterText(binding.parameterValues),
        displayLabel: label,
      };
    }
    case 'arrayScalar': {
      if (binding.mode === 'staticList')
        return {
          kind: 'arrayScalar',
          mode: 'staticList',
          values: binding.values,
          displayLabel: binding.values.join(', '),
        };
      const item = names.attribute(binding.attribute);
      return {
        kind: 'arrayScalar',
        mode: 'relatedList',
        attributeId: item.id,
        attributeName: item.name,
        fieldAPIName: binding.fieldAPIName,
        fieldLabel: names.fieldLabel(items.endObject(binding.attribute), binding.fieldAPIName),
        recordLimit: binding.recordLimit ?? 20,
        anchorPath: null,
        parameterValues: parameterText(binding.parameterValues),
      };
    }
    case 'arrayObject': {
      const item = names.attribute(binding.attribute);
      const object = items.endObject(binding.attribute);
      return {
        kind: 'arrayObject',
        attributeId: item.id,
        attributeName: item.name,
        targetObject: object ?? '',
        recordLimit: binding.recordLimit ?? 20,
        anchorPath: null,
        parameterValues: parameterText(binding.parameterValues),
        mappings: binding.mappings.map((m) => ({
          key: m.key,
          dataType: m.dataType,
          sourceKind: m.sourceKind,
          fieldAPIName: m.fieldAPIName ?? '',
          fieldLabel: m.fieldAPIName ? names.fieldLabel(object, m.fieldAPIName) : '',
          fixedValue: m.fixedValue ?? '',
        })),
      };
    }
    case 'keyValueMap':
      return {
        kind: 'keyValueMap',
        entries: binding.entries.map((e, i) => ({
          id: `kv_${i + 1}`,
          key: e.key,
          binding: toStoredBinding(e.binding, ctx),
        })),
        displayLabel: binding.entries.map((e) => e.key).join(', '),
      };
  }
}

function toStoredRule(rule: VisibilityRule): JsonObject {
  const conditions = conditionsOf(rule).map((c) => ({
    inputApiName: c.inputApiName,
    operator: c.operator,
    value: c.value ?? '',
  }));
  if (!('conditions' in rule)) return conditions[0];
  return { logic: rule.logic, conditions, ...(rule.logic === 'custom' ? { customLogic: rule.customLogic } : {}) };
}

const ROW_TYPES: Partial<Record<InputKind, string>> = {
  number: 'Number',
  decimal: 'Number',
  date: 'Date',
  datetime: 'DateTime',
  boolean: 'Boolean',
  sobject: 'SObject',
};

/** The text of a data binding in the row of an input, as CAB Setup writes it. */
function rowText(binding: JsonObject): string {
  const limit = String(binding.recordLimit);
  let summary = String((binding.displayLabel as string) ?? '');
  if (binding.mode === 'relatedList')
    summary = `${binding.attributeName as string} → ${binding.fieldLabel as string} (Maximum: ${limit})`;
  else if (binding.kind === 'arrayObject') {
    const mapped = (binding.mappings as Array<{ fieldAPIName: string; fixedValue: string }>).filter(
      (m) => m.fieldAPIName || m.fixedValue
    ).length;
    summary = `${binding.attributeName as string} (${mapped} Fields, Maximum: ${limit})`;
  }
  return summary.length > MAX_VALUE_LENGTH ? `${summary.slice(0, MAX_VALUE_LENGTH - 3)}...` : summary;
}

/**
 * The records that CAB Setup stores for the same action. `records` holds the default records of the target for
 * inputs that point to a Salesforce record, because the file does not hold them.
 */
export function toRecords(
  file: ActionFile,
  names: TargetNames,
  items: DataStudioIndex,
  records: Map<string, string> = new Map()
): NewRecords {
  const ctx: Context = { names, items, audienceObject: file.audienceObject };
  const inputs: RowValues[] = [];
  let form: string | null = null;
  if (file.flow) {
    for (const input of file.flow.inputs)
      inputs.push({
        InputDeveloperName__c: input.apiName,
        Label__c: input.label ?? input.apiName,
        DataType__c: input.dataType,
        SObjectType__c: input.objectType ?? null,
        IsCollection__c: input.audienceRecords === true,
        Value__c: input.audienceRecords ? AUDIENCE_RECORDS : input.value ?? records.get(input.apiName) ?? null,
        BindingConfig__c: null,
      });
  } else {
    const stored = file.form!.inputs.map((input) => {
      const binding = input.defaultBinding && toStoredBinding(input.defaultBinding, ctx);
      const value = input.inputKind === 'sobject' ? records.get(input.apiName) : input.defaultValue;
      if (!input.adminLocked) {
        const rowBinding = binding ?? (value ? { kind: 'fixed', dataType: input.inputKind, value } : undefined);
        const bindingText = rowBinding ? JSON.stringify(rowBinding) : null;
        checkLength(bindingText, `The default of "${input.apiName}"`);
        inputs.push({
          InputDeveloperName__c: input.apiName,
          Label__c: input.label.slice(0, 80),
          DataType__c: ROW_TYPES[input.inputKind] ?? 'String',
          SObjectType__c: input.sobjectType ?? null,
          IsCollection__c: input.inputKind === 'arrayScalar' || input.inputKind === 'arrayObject',
          Value__c: (binding ? rowText(binding) : value) ?? null,
          BindingConfig__c: bindingText,
        });
      }
      return {
        apiName: input.apiName,
        label: input.label,
        helpText: input.helpText ?? null,
        inputKind: input.inputKind,
        bindingPolicy: policyOf(input),
        required: input.required === true,
        adminLocked: input.adminLocked === true,
        sectionId: input.sectionId ?? null,
        ...(input.allowExclude ? { allowExclude: true } : {}),
        ...(input.sobjectType ? { sobjectType: input.sobjectType } : {}),
        ...(input.picklistOptions ? { picklistOptions: input.picklistOptions } : {}),
        ...(input.recordLimitDefault ? { recordLimitDefault: input.recordLimitDefault } : {}),
        ...(input.itemSchema ? { itemSchema: input.itemSchema } : {}),
        ...(value ? { defaultValue: value } : {}),
        ...(binding ? { defaultBinding: binding } : {}),
        ...(input.visibleWhen ? { visibleWhen: toStoredRule(input.visibleWhen) } : {}),
      };
    });
    form = JSON.stringify({ version: 1, sections: file.form!.sections, inputs: stored });
    checkLength(form, 'The form');
  }
  return {
    action: {
      Name: file.name,
      ApiName__c: file.apiName,
      Description__c: file.description ?? null,
      SuccessMessage__c: file.successMessage ?? null,
      BatchSize__c: file.batchSize ?? null,
      AudienceObject__c: file.audienceObject,
      MetadataType__c: file.flow ? FLOW_TYPE : 'Apex',
      MetadataApiName__c: file.flow?.name ?? file.apex!.class,
      CustomPermissionName__c: file.requiredPermission ?? null,
      InputSchema__c: form,
      // CAB moves the hidden defaults out of the form. It joins them with the old ones, so an old one must go first.
      LockedDefaults__c: null,
    },
    inputs,
    recordFields: file.recordFields ?? [],
  };
}

function checkLength(value: string | null, what: string): void {
  if (value && value.length > MAX_FORM_LENGTH)
    throw new ActionProblem(`${what} has ${value.length} characters. The maximum is ${MAX_FORM_LENGTH}.`);
}

/** Matches new rows with stored rows by name, so a stored row keeps its Id. */
export function matchRows<T>(
  wanted: T[],
  stored: Raw[],
  nameOf: (item: T) => string,
  field: string
): { pairs: Array<{ item: T; id?: string }>; extra: Raw[] } {
  const free = [...stored];
  const pairs = wanted.map((item) => {
    const index = free.findIndex((row) => sameName(str(row[field]) ?? '', nameOf(item)));
    return index < 0 ? { item } : { item, id: free.splice(index, 1)[0].Id };
  });
  return { pairs, extra: free };
}
