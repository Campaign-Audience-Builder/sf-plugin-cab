import {
  AGGREGATE_FUNCTIONS,
  ATTRIBUTE_KINDS,
  BINDING_POLICIES,
  FILTER_OPERATORS,
  FLOW_DATA_TYPES,
  FORMAT,
  INPUT_KINDS,
  MAX_DESCRIPTION_LENGTH,
  MAX_FORM_LENGTH,
  MAX_VALUE_LENGTH,
  RETURN_TYPES,
  SCALAR_KINDS,
  SCHEMA_VERSION,
} from './model.js';
import { MAX_LOGIC_LENGTH } from './logic.js';
import { JsonObject, object, Shape, toJsonSchema } from './shape.js';

const API_NAME = '^[A-Za-z][A-Za-z0-9_]*$';
const PATH = '^[A-Za-z][A-Za-z0-9_]*(\\.[A-Za-z][A-Za-z0-9_]*)*$';

const text = (max: number, about?: string): Shape => ({ type: 'string', max, about });
const required = (max: number, about?: string): Shape => ({ type: 'string', min: 1, max, pattern: '\\S', about });
const apiName = (max: number, about?: string): Shape => ({ type: 'string', min: 1, max, pattern: API_NAME, about });
const path = (about?: string, max = 255): Shape => ({ type: 'string', min: 1, max, pattern: PATH, about });
/** The name of an input in the form or of a variable in the flow. */
const inputName: Shape = apiName(85);
const oneOf = (values: readonly string[], about?: string): Shape => ({ type: 'string', values, about });
const flag = (about?: string): Shape => ({ type: 'boolean', about });
const list = (of: Shape, about?: string, limits: { min?: number; max?: number } = {}): Shape => ({
  type: 'list',
  of,
  about,
  ...limits,
});
const itemKey = (about: string): Shape => ({
  type: 'string',
  min: 3,
  max: 80,
  pattern: '^[A-Za-z][A-Za-z0-9_]*\\.[A-Za-z][A-Za-z0-9_]{0,39}$',
  about,
});

const attributeKey = itemKey('Key of a Data Studio attribute, for example Contact.Recent_Gifts.');
const formulaKey = itemKey('Key of a Data Studio formula, for example Contact.Engagement_Score.');
const recordLimit: Shape = {
  type: 'integer',
  min: 1,
  max: 200,
  about: 'The maximum number of records for each member.',
};
const parameterValues: Shape = {
  type: 'textMap',
  max: MAX_VALUE_LENGTH,
  about: 'The values for the parameters of the Data Studio item: parameter key to value.',
};
const anchorPath = path(
  'The lookup path from the audience object to the start object of the item, for example Account.'
);

const fixed = object({
  kind: { type: 'const', value: 'fixed' },
  dataType: oneOf(SCALAR_KINDS),
  value: text(MAX_VALUE_LENGTH),
});
const recordField = object({ kind: { type: 'const', value: 'recordField' }, fieldPath: path() });
const dataAttribute = object(
  { kind: { type: 'const', value: 'dataAttribute' }, attribute: attributeKey },
  {
    fieldAPIName: path('The field of the last object. A rollup has no field.'),
    recordPosition: { type: 'integer', min: 1, max: 200, about: '1 is the first record of a related list.' },
    anchorPath,
    parameterValues,
  }
);
const dataFormula = object(
  { kind: { type: 'const', value: 'dataFormula' }, formula: formulaKey },
  { anchorPath, parameterValues }
);
const scalarBinding: Shape = {
  type: 'oneOf',
  pick: (v) => ['fixed', 'recordField', 'dataAttribute', 'dataFormula'].indexOf(v.kind as string),
  of: [fixed, recordField, dataAttribute, dataFormula],
};
const relatedList = object(
  {
    kind: { type: 'const', value: 'arrayScalar' },
    mode: { type: 'const', value: 'relatedList' },
    attribute: attributeKey,
    fieldAPIName: path(),
  },
  { recordLimit, parameterValues }
);
const staticList = object({
  kind: { type: 'const', value: 'arrayScalar' },
  mode: { type: 'const', value: 'staticList' },
  values: list(text(MAX_VALUE_LENGTH)),
});
const objectList = object(
  {
    kind: { type: 'const', value: 'arrayObject' },
    attribute: attributeKey,
    mappings: list(
      object(
        { key: required(80), dataType: oneOf(SCALAR_KINDS), sourceKind: oneOf(['field', 'fixed']) },
        { fieldAPIName: path(), fixedValue: text(MAX_VALUE_LENGTH) }
      )
    ),
  },
  { recordLimit, parameterValues },
  ['kind', 'attribute', 'recordLimit', 'parameterValues', 'mappings']
);
const keyValueMap = object({
  kind: { type: 'const', value: 'keyValueMap' },
  entries: list(object({ key: required(255), binding: scalarBinding })),
});
const binding: Shape = {
  type: 'oneOf',
  about: 'The default that comes from Salesforce data. A plain default is in defaultValue.',
  pick: (v) => {
    if (v.kind === 'arrayScalar') return v.mode === 'staticList' ? 4 : 3;
    return ['recordField', 'dataAttribute', 'dataFormula', '', '', 'arrayObject', 'keyValueMap'].indexOf(
      (v.kind as string) || '-'
    );
  },
  of: [recordField, dataAttribute, dataFormula, relatedList, staticList, objectList, keyValueMap],
};

const condition = object(
  { inputApiName: inputName, operator: oneOf(['equals', 'notEquals', 'isSet', 'isEmpty']) },
  { value: text(MAX_VALUE_LENGTH) }
);
const visibleWhen: Shape = {
  type: 'oneOf',
  about: 'One condition, or a list of conditions with a logic. The input shows only when the rule is true.',
  pick: (v) => ('conditions' in v || 'logic' in v ? 1 : 0),
  of: [
    condition,
    object(
      { logic: oneOf(['all', 'any', 'custom']), conditions: list(condition, undefined, { min: 1, max: 20 }) },
      { customLogic: text(MAX_LOGIC_LENGTH, 'For logic "custom", for example "1 AND (2 OR 3)".') },
      ['logic', 'customLogic', 'conditions']
    ),
  ],
};

const formInput = object(
  { apiName: inputName, label: required(80), inputKind: oneOf(INPUT_KINDS) },
  {
    helpText: text(MAX_FORM_LENGTH),
    bindingPolicy: oneOf(BINDING_POLICIES, 'Who gives the value: a person (fixedOnly), data (dataOnly), or both.'),
    required: flag(),
    adminLocked: flag('A hidden input. Only the default gives its value. Do not store passwords here.'),
    sectionId: { type: 'nullable', of: required(80) },
    allowExclude: flag(),
    sobjectType: apiName(90, 'For kind sobject: the object of the record.'),
    picklistOptions: list(
      object({ label: required(255), value: required(255) }),
      'For kind picklist. An input that is not hidden needs one option or more. Each value occurs one time.'
    ),
    recordLimitDefault: recordLimit,
    itemSchema: list(
      object({ key: required(80), label: text(255), dataType: oneOf(SCALAR_KINDS) }, { required: flag() }),
      'For kind arrayObject: the keys of each row.'
    ),
    defaultValue: text(MAX_VALUE_LENGTH),
    defaultBinding: binding,
    visibleWhen,
  },
  [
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
  ],
  undefined,
  // The reader has this rule in inputProblems (format.ts), with the rule for repeated values.
  {
    if: {
      properties: { inputKind: { const: 'picklist' }, adminLocked: { not: { const: true } } },
      required: ['inputKind'],
    },
    then: { properties: { picklistOptions: { minItems: 1 } }, required: ['picklistOptions'] },
  }
);
const form = object(
  {
    sections: list(object({ id: required(80), title: text(255) }, { collapsedByDefault: flag() })),
    inputs: list(formInput),
  },
  {},
  undefined,
  'The form of an Apex action.'
);

const flow = object(
  {
    name: apiName(85, 'API name of the active autolaunched flow.'),
    inputs: list(
      object(
        { apiName: inputName, dataType: oneOf(FLOW_DATA_TYPES) },
        {
          label: text(80),
          objectType: apiName(90, 'For data type SObject.'),
          value: text(MAX_VALUE_LENGTH),
          audienceRecords: flag('True for the variable that receives the audience records.'),
        },
        ['apiName', 'label', 'dataType', 'objectType', 'value', 'audienceRecords']
      )
    ),
  },
  {},
  undefined,
  'For a Flow action. A file has "apex" and "form", or "flow".'
);
const apex = object(
  {
    class: {
      type: 'string',
      min: 1,
      max: 85,
      pattern: '^([A-Za-z][A-Za-z0-9_]*\\.)?[A-Za-z][A-Za-z0-9_]*$',
      about: 'The handler class. A class with a namespace has the prefix, for example "ns.MyAction".',
    },
  },
  { changesOnly: flag('True if the class implements lb.CustomAction.Delta.') },
  undefined,
  'For an Apex action.'
);

const attributeCondition = object(
  { number: { type: 'integer', min: 1, max: 999 }, field: path(), operator: oneOf(FILTER_OPERATORS) },
  {
    value: text(32_768),
    relativeDate: flag(),
    valueList: flag(),
    parameter: object(
      { key: apiName(80), label: text(80) },
      { helpText: text(255) },
      undefined,
      'The value comes from each use of the attribute.'
    ),
  }
);
const step: Shape = {
  type: 'oneOf',
  pick: (v) => ('attribute' in v ? 0 : 1),
  of: [
    object({ attribute: attributeKey }, {}, undefined, 'A step that uses a lookup attribute.'),
    object(
      { object: apiName(80), direction: oneOf(['parent', 'child']), lookupField: apiName(80) },
      {
        relationship: apiName(80, 'For direction child: the name of the child relationship.'),
        sortField: path(),
        sortDescending: flag(),
        allRecords: flag(),
        filterLogic: oneOf(['all', 'any', 'custom']),
        customFilterLogic: text(32_768),
        conditions: list(attributeCondition),
      }
    ),
  ],
};
const attribute = object(
  {
    key: attributeKey,
    name: required(80),
    startObject: apiName(80),
    kind: oneOf(ATTRIBUTE_KINDS),
    steps: list(step, undefined, { min: 1, max: 5 }),
  },
  {
    description: text(1000),
    aggregateFunction: oneOf(AGGREGATE_FUNCTIONS, 'For kind Rollup.'),
    aggregateField: path('For kind Rollup. COUNT has no field.'),
  },
  ['key', 'name', 'description', 'startObject', 'kind', 'aggregateFunction', 'aggregateField', 'steps']
);
const formula = object(
  {
    key: formulaKey,
    name: required(80),
    object: apiName(80),
    expression: required(3900, 'Use [Attribute_Name] and {Formula_Name} for other items of the same object.'),
    returnType: oneOf(RETURN_TYPES),
  },
  { description: text(255), treatBlankAsZero: flag() },
  ['key', 'name', 'description', 'object', 'expression', 'returnType', 'treatBlankAsZero']
);

export const FILE_SHAPE = object(
  {
    format: { type: 'const', value: FORMAT },
    schemaVersion: { type: 'const', value: SCHEMA_VERSION },
    apiName: apiName(80, 'Identifies the action in each org.'),
    name: required(80),
    audienceObject: apiName(80, 'For example Contact, Lead, or Account.'),
  },
  {
    description: text(MAX_DESCRIPTION_LENGTH),
    successMessage: text(255),
    apex,
    flow,
    batchSize: { type: 'integer', min: 1, max: 2000 },
    requiredPermission: apiName(85, 'API name of the custom permission that a user needs for the action.'),
    recordFields: list(path(undefined, 90), 'The fields of the audience object that the action reads.'),
    form,
    dataStudio: object(
      { attributes: list(attribute), formulas: list(formula) },
      {},
      undefined,
      'Each Data Studio item that the action needs, also through other items.'
    ),
  },
  [
    'format',
    'schemaVersion',
    'apiName',
    'name',
    'description',
    'successMessage',
    'audienceObject',
    'apex',
    'flow',
    'batchSize',
    'requiredPermission',
    'recordFields',
    'form',
    'dataStudio',
  ]
);

/** The published JSON Schema of the format: skills/cab-custom-action/references/custom-action.schema.json. */
export function fileJsonSchema(): JsonObject {
  return {
    $schema: 'http://json-schema.org/draft-07/schema#',
    title: 'Campaign Audience Builder Custom Action, version 1',
    ...toJsonSchema(FILE_SHAPE),
    oneOf: [
      { required: ['apex', 'form'], not: { required: ['flow'] } },
      { required: ['flow'], not: { anyOf: ['apex', 'form', 'dataStudio'].map((name) => ({ required: [name] })) } },
    ],
  };
}
