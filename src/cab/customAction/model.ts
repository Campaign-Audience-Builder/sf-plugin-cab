/** The `cab-custom-action` file, version 1. One file holds one Custom Action. It has no record Ids. */
export const FORMAT = 'cab-custom-action';
export const SCHEMA_VERSION = 1;
export const MAX_FILE_BYTES = 256 * 1024;
export const MAX_FORM_LENGTH = 32_768;
export const MAX_DESCRIPTION_LENGTH = 15_000;
export const MAX_VALUE_LENGTH = 5000;

export const INPUT_KINDS = [
  'text',
  'longText',
  'number',
  'decimal',
  'date',
  'datetime',
  'boolean',
  'picklist',
  'sobject',
  'arrayScalar',
  'arrayObject',
  'keyValueMap',
] as const;
export type InputKind = (typeof INPUT_KINDS)[number];
export const SCALAR_KINDS = ['text', 'longText', 'number', 'decimal', 'date', 'datetime', 'boolean'] as const;
/** The operators of a condition in a Data Studio attribute. CAB refuses each other text, also "Equals". */
export const FILTER_OPERATORS = [
  'Equal',
  'Not Equal',
  'Less Than',
  'Greater Than',
  'Less Than or Equal',
  'Greater Than or Equal',
  'Is Null',
  'Starts With',
  'Ends With',
  'Contains',
  'Does Not Contain',
  'Includes',
  'Excludes',
  'Between',
  'Is Within',
  'Is Not Within',
] as const;
export const BINDING_POLICIES = ['fixedOnly', 'dataOnly', 'fixedOrData'] as const;
export type BindingPolicy = (typeof BINDING_POLICIES)[number];
export const FLOW_DATA_TYPES = ['String', 'Number', 'Boolean', 'Date', 'DateTime', 'SObject'] as const;
export const ATTRIBUTE_KINDS = ['SingleRecord', 'RelatedList', 'Rollup'] as const;
export const AGGREGATE_FUNCTIONS = ['COUNT', 'SUM', 'AVG', 'MIN', 'MAX'] as const;
export const RETURN_TYPES = ['Text', 'Number', 'Currency', 'Percent', 'Date', 'DateTime', 'Boolean'] as const;

export type ParameterValues = Record<string, string>;

export type FixedBinding = { kind: 'fixed'; dataType: string; value: string };
export type RecordFieldBinding = { kind: 'recordField'; fieldPath: string };
export type AttributeBinding = {
  kind: 'dataAttribute';
  attribute: string;
  fieldAPIName?: string;
  recordPosition?: number;
  anchorPath?: string;
  parameterValues?: ParameterValues;
};
export type FormulaBinding = {
  kind: 'dataFormula';
  formula: string;
  anchorPath?: string;
  parameterValues?: ParameterValues;
};
export type ScalarBinding = FixedBinding | RecordFieldBinding | AttributeBinding | FormulaBinding;
export type RelatedListBinding = {
  kind: 'arrayScalar';
  mode: 'relatedList';
  attribute: string;
  fieldAPIName: string;
  recordLimit?: number;
  parameterValues?: ParameterValues;
};
export type StaticListBinding = { kind: 'arrayScalar'; mode: 'staticList'; values: string[] };
export type Mapping = {
  key: string;
  dataType: string;
  sourceKind: 'field' | 'fixed';
  fieldAPIName?: string;
  fixedValue?: string;
};
export type ObjectListBinding = {
  kind: 'arrayObject';
  attribute: string;
  recordLimit?: number;
  parameterValues?: ParameterValues;
  mappings: Mapping[];
};
export type MapBinding = { kind: 'keyValueMap'; entries: Array<{ key: string; binding: ScalarBinding }> };
export type Binding = ScalarBinding | RelatedListBinding | StaticListBinding | ObjectListBinding | MapBinding;

export type VisibilityCondition = { inputApiName: string; operator: string; value?: string };
export type VisibilityRule =
  | VisibilityCondition
  | { logic: 'all' | 'any' | 'custom'; customLogic?: string; conditions: VisibilityCondition[] };

export type FormSection = { id: string; title: string; collapsedByDefault?: boolean };
export type FormInput = {
  apiName: string;
  label: string;
  helpText?: string;
  inputKind: InputKind;
  bindingPolicy?: BindingPolicy;
  required?: boolean;
  adminLocked?: boolean;
  sectionId?: string | null;
  allowExclude?: boolean;
  sobjectType?: string;
  picklistOptions?: Array<{ label: string; value: string }>;
  recordLimitDefault?: number;
  itemSchema?: Array<{ key: string; label: string; dataType: string; required?: boolean }>;
  defaultValue?: string;
  defaultBinding?: Binding;
  visibleWhen?: VisibilityRule;
};
export type ActionForm = { sections: FormSection[]; inputs: FormInput[] };

export type FlowInput = {
  apiName: string;
  label?: string;
  dataType: (typeof FLOW_DATA_TYPES)[number];
  objectType?: string;
  value?: string;
  audienceRecords?: boolean;
};

export type AttributeCondition = {
  number: number;
  field: string;
  operator: string;
  value?: string;
  relativeDate?: boolean;
  valueList?: boolean;
  parameter?: { key: string; label: string; helpText?: string };
};
export type RelationshipStep = {
  object: string;
  direction: 'parent' | 'child';
  lookupField: string;
  relationship?: string;
  sortField?: string;
  sortDescending?: boolean;
  allRecords?: boolean;
  filterLogic?: 'all' | 'any' | 'custom';
  customFilterLogic?: string;
  conditions?: AttributeCondition[];
};
export type AttributeStep = { attribute: string } | RelationshipStep;
export type FileAttribute = {
  key: string;
  name: string;
  description?: string;
  startObject: string;
  kind: (typeof ATTRIBUTE_KINDS)[number];
  aggregateFunction?: (typeof AGGREGATE_FUNCTIONS)[number];
  aggregateField?: string;
  steps: AttributeStep[];
};
export type FileFormula = {
  key: string;
  name: string;
  description?: string;
  object: string;
  expression: string;
  returnType: (typeof RETURN_TYPES)[number];
  treatBlankAsZero?: boolean;
};
export type FileDataStudio = { attributes: FileAttribute[]; formulas: FileFormula[] };

export type ActionFile = {
  format: typeof FORMAT;
  schemaVersion: typeof SCHEMA_VERSION;
  apiName: string;
  name: string;
  description?: string;
  successMessage?: string;
  audienceObject: string;
  apex?: { class: string; changesOnly?: boolean };
  flow?: { name: string; inputs: FlowInput[] };
  batchSize?: number;
  requiredPermission?: string;
  recordFields?: string[];
  form?: ActionForm;
  dataStudio?: FileDataStudio;
};

export const isLookupStep = (step: AttributeStep): step is { attribute: string } => 'attribute' in step;

/** Calls `visit` for each part of a binding that uses a Data Studio item. */
export function visitReferences(
  binding: Binding | undefined,
  visit: (type: 'attribute' | 'formula', key: string, holder: Binding) => void
): void {
  if (!binding) return;
  if (binding.kind === 'keyValueMap') binding.entries.forEach((e) => visitReferences(e.binding, visit));
  else if (binding.kind === 'dataFormula') visit('formula', binding.formula, binding);
  else if ('attribute' in binding) visit('attribute', binding.attribute, binding);
}
