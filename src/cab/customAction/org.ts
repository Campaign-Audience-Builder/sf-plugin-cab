import { Messages, SfError } from '@salesforce/core';
import type { CabOrg } from '../org.js';
import { describeCandidates, ObjectInfo } from '../schema.js';

Messages.importMessagesDirectoryFromMetaUrl(import.meta.url);
const messages = Messages.loadMessages('@campaign-audience-builder/sf-plugin-cab', 'customAction');

/** The first CAB version with the fields that a Custom Action file needs. */
export const MIN_READ_VERSION = '1.235.0';
/**
 * The first CAB version whose triggers check a Custom Action that an API client writes. An older version saves a
 * wrong form with no check, so the plugin does not write to it.
 */
export const MIN_WRITE_VERSION = '1.235.0';

const ACTION_FIELDS = [
  'Name',
  'ApiName__c',
  'Description__c',
  'SuccessMessage__c',
  'BatchSize__c',
  'AudienceObject__c',
  'MetadataType__c',
  'MetadataApiName__c',
  'CustomPermissionName__c',
  'InputSchema__c',
  'LockedDefaults__c',
  'IsTemplate__c',
  'IsActive__c',
];
const INPUT_FIELDS = [
  'FinalAction__c',
  'InputDeveloperName__c',
  'Label__c',
  'DataType__c',
  'SObjectType__c',
  'IsCollection__c',
  'Value__c',
  'BindingConfig__c',
];
const ATTRIBUTE_FIELDS = [
  'IsDataAttribute__c',
  'DataAttribute__c',
  'DataAttributeKind__c',
  'DataAttributeStepNumber__c',
  'DataAttributeReference__c',
  'DataAttributeSortField__c',
  'DataAttributeSortDescending__c',
  'DataAttributeAllRecords__c',
  'DataAttributeParameters__c',
  'UniqueName__c',
  'Label__c',
  'Description__c',
  'SObjectName__c',
  'RollupFunction__c',
  'RollupField__c',
  'IsParentFilter__c',
  'LookupFieldName__c',
  'RelationshipName__c',
  'FilterLogic__c',
  'CustomFilterLogic__c',
  'CustomFilterLogicLong__c',
];
const CONDITION_FIELDS = [
  'AudienceFilterObject__c',
  'ConditionNumber__c',
  'FilterFieldAPIName__c',
  'Operator__c',
  'Value__c',
  'ValueLong__c',
  'IsRelativeDate__c',
  'IsValueList__c',
];
const FORMULA_FIELDS = [
  'Name',
  'UniqueName__c',
  'SObjectName__c',
  'Description__c',
  'Expression__c',
  'ReturnType__c',
  'TreatBlankAsZero__c',
];

/** The fields that the plugin writes, for each object. It reads these fields too. */
export const ACTION_OBJECTS: Record<string, string[]> = {
  FinalAction__c: ACTION_FIELDS,
  FinalActionInput__c: INPUT_FIELDS,
  FinalActionResultIncludedField__c: ['FinalAction__c', 'FieldDeveloperName__c'],
};
export const DATA_STUDIO_OBJECTS: Record<string, string[]> = {
  AudienceFilterObject__c: ATTRIBUTE_FIELDS,
  QueryFilter__c: CONDITION_FIELDS,
  DataFormula__c: FORMULA_FIELDS,
};
/** Fields that the plugin only reads. */
const READ_ONLY_FIELDS: Record<string, string[]> = {
  FinalActionInput__c: ['AudienceScheduleAction__c'],
  AudienceFilterObject__c: ['AudienceVersion__c', 'IsTemplate__c'],
  DataFormula__c: ['ReferencedAttributeIds__c', 'ReferencedFormulaIds__c'],
};

export const readFields = (object: string): string[] => [
  'Id',
  ...(ACTION_OBJECTS[object] ?? DATA_STUDIO_OBJECTS[object]),
  ...(READ_ONLY_FIELDS[object] ?? []),
];

/** Adds the objects of Custom Actions and Data Studio to the schema of the org. */
export async function withActionObjects(cab: CabOrg): Promise<CabOrg> {
  const extra = await describeCandidates(cab.conn, cab.schema.ns, cab.objectNames, [
    ...Object.keys(ACTION_OBJECTS),
    'DataFormula__c',
  ]);
  return { ...cab, schema: { ...cab.schema, objects: new Map([...cab.schema.objects, ...extra.objects]) } };
}

function compareVersions(a: string, b: string): number {
  const [x, y] = [a, b].map((v) => v.split('.').map(Number));
  return x[0] - y[0] || x[1] - y[1] || (x[2] ?? 0) - (y[2] ?? 0);
}

function versionError(cab: CabOrg, needed: string): SfError {
  return new SfError(
    messages.getMessage('error.version', [needed, cab.orgName, cab.cabVersion]),
    'CabVersionTooOld',
    messages.getMessages('error.version.actions', [needed, cab.alias])
  );
}

export function checkReadVersion(cab: CabOrg): void {
  if (cab.cabVersion && compareVersions(cab.cabVersion, MIN_READ_VERSION) < 0)
    throw versionError(cab, MIN_READ_VERSION);
}

/**
 * Stops if the triggers of the org do not check the action. An unknown version stops too. Only a scratch org with
 * CAB from source has no version to check: the result is then a warning.
 */
export function checkWriteVersion(cab: CabOrg): string[] {
  if (cab.cabVersion) {
    if (compareVersions(cab.cabVersion, MIN_WRITE_VERSION) < 0) throw versionError(cab, MIN_WRITE_VERSION);
    return [];
  }
  if (cab.cabUnpackaged && cab.isScratch) return [messages.getMessage('warning.unpackaged', [MIN_WRITE_VERSION])];
  throw new SfError(
    messages.getMessage('error.unknownVersion', [MIN_WRITE_VERSION, cab.orgName]),
    'CabVersionUnknown',
    messages.getMessages('error.unknownVersion.actions')
  );
}

type Need = 'read' | 'write' | 'create';

function objectProblems(info: ObjectInfo | undefined, name: string, need: Need, fields: string[]): string[] {
  if (!info?.queryable) return [`${name}: no read access`];
  const out: string[] = [];
  if (need !== 'read' && !info.createable) out.push(`${name}: no create access`);
  if (need === 'write' && !info.updateable) out.push(`${name}: no edit access`);
  if (need === 'write' && !info.deletable) out.push(`${name}: no delete access`);
  for (const field of fields) {
    const f = info.fields.get(field);
    // Describe does not show a field that the user cannot read.
    if (!f) out.push(`${name}.${field}: no read access`);
    else if (need !== 'read' && !f.createable) out.push(`${name}.${field}: no edit access`);
    // A master-detail field cannot change after the insert, so it is never updateable.
    else if (need === 'write' && !f.updateable && f.type !== 'reference') out.push(`${name}.${field}: no edit access`);
  }
  return out;
}

/**
 * Stops with the names of the fields that the user cannot read or write. A command never leaves out a field: a file
 * or an action with a missing form or a missing hidden default would look complete.
 */
export function checkFieldAccess(cab: CabOrg, objects: Record<string, string[]>, need: Need): void {
  const problems = Object.entries(objects).flatMap(([name, fields]) => {
    const info = cab.schema.objects.get(name);
    const reads = objectProblems(info, name, 'read', READ_ONLY_FIELDS[name] ?? []);
    return [...new Set([...reads, ...objectProblems(info, name, need, fields)])];
  });
  if (!problems.length) return;
  throw new SfError(
    messages.getMessage('error.access', [cab.username, cab.orgName, problems.join('\n  ')]),
    'MissingPermission',
    messages.getMessages('error.access.actions', [cab.username, cab.alias])
  );
}
