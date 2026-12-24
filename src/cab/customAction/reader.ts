import type { FileNode } from '../model.js';
import { findIdLikeValues } from '../exporter.js';
import type { CabOrg } from '../org.js';
import { queryIn, queryRaw, Raw, str } from '../read.js';
import { DataStudio } from './dataStudio.js';
import { formReferences } from './dataStudioRules.js';
import { canonicalFile, fileProblems } from './format.js';
import { ActionFile, Binding, isLookupStep, MAX_FILE_BYTES } from './model.js';
import { readFields } from './org.js';
import { ActionProblem, Converted, StoredAction, toFile } from './records.js';

/** All Custom Actions of an org, without the values of schedules. */
export async function loadActionHeaders(cab: CabOrg): Promise<Raw[]> {
  return queryRaw(cab, 'FinalAction__c', readFields('FinalAction__c'), 'IsTemplate__c = true');
}

/** The action records with their template rows. The plugin never reads the rows of schedules into a file. */
export async function loadStoredActions(cab: CabOrg, headers: Raw[]): Promise<StoredAction[]> {
  if (!headers.length) return [];
  const ids = headers.map((h) => h.Id);
  const [rows, fields] = await Promise.all([
    queryIn(cab, 'FinalActionInput__c', readFields('FinalActionInput__c'), 'FinalAction__c', ids),
    queryIn(
      cab,
      'FinalActionResultIncludedField__c',
      readFields('FinalActionResultIncludedField__c'),
      'FinalAction__c',
      ids
    ),
  ]);
  return headers.map((action) => ({
    action,
    inputs: rows.filter((r) => r.FinalAction__c === action.Id && !str(r.AudienceScheduleAction__c)),
    recordFields: fields.filter((f) => f.FinalAction__c === action.Id),
  }));
}

/** The name of a class in lower case, as an action stores it: with a prefix only if it has a namespace. */
const className = (name: string, namespace: string | null): string =>
  (namespace ? `${namespace}.${name}` : name).toLowerCase();

/** The classes that accept separate batches of members who left (lb.CustomAction.Delta). */
export async function loadDeltaClasses(cab: CabOrg): Promise<Set<string>> {
  const namespace = cab.schema.ns ? `'${cab.schema.ns.replace(/__$/, '')}'` : 'null';
  const result = await cab.conn.query<{ ClassName: string; ClassNamespacePrefix: string | null }>(
    'SELECT ClassName, ClassNamespacePrefix FROM ApexTypeImplementor ' +
      `WHERE InterfaceName = 'CustomAction.Delta' AND InterfaceNamespacePrefix = ${namespace} AND IsConcrete = true`
  );
  return new Set(result.records.map((r) => className(r.ClassName, r.ClassNamespacePrefix)));
}

export type ReadAction = Converted & { file: ActionFile };

/**
 * One action of an org as a complete file. The result has the same checks as a file that a person gives, so an
 * export never writes a file that the import refuses.
 */
export function readAction(stored: StoredAction, studio: DataStudio, deltaClasses: Set<string>): ReadAction {
  const changesOnly = deltaClasses.has((str(stored.action.MetadataApiName__c) ?? '').toLowerCase());
  const converted = toFile(stored, (type, id) => studio.keyOf(type, id), changesOnly);
  const items = studio.closure(formReferences(converted.file));
  const complete: ActionFile = {
    ...converted.file,
    ...(items.attributes.length || items.formulas.length ? { dataStudio: items } : {}),
  };
  // JSON removes the keys with no value, which the check would refuse.
  const file = JSON.parse(JSON.stringify(complete)) as ActionFile;
  const problems = fileProblems(file);
  if (problems.length) throw new ActionProblem(`The saved action is not valid. ${problems.slice(0, 5).join(' ')}`);
  const result = canonicalFile(file);
  if (Buffer.byteLength(JSON.stringify(result, null, 2)) > MAX_FILE_BYTES)
    throw new ActionProblem(`The file is larger than ${MAX_FILE_BYTES / 1024} KB.`);
  return { ...converted, file: result };
}

type Value = { path: string; value: string; hidden: boolean };

function bindingValues(binding: Binding | undefined, path: string, hidden: boolean): Value[] {
  if (!binding) return [];
  const parameters =
    'parameterValues' in binding
      ? Object.entries(binding.parameterValues ?? {}).map(([k, value]) => ({
          path: `${path}.parameterValues.${k}`,
          value,
          hidden,
        }))
      : [];
  if (binding.kind === 'fixed') return [{ path, value: binding.value, hidden }];
  if (binding.kind === 'arrayScalar' && binding.mode === 'staticList')
    return binding.values.map((value, i) => ({ path: `${path}.values[${i}]`, value, hidden }));
  if (binding.kind === 'arrayObject')
    return [
      ...parameters,
      ...binding.mappings.map((m) => ({ path: `${path}.${m.key}`, value: m.fixedValue ?? '', hidden })),
    ];
  if (binding.kind === 'keyValueMap')
    return binding.entries.flatMap((e) => bindingValues(e.binding, `${path}.${e.key}`, hidden));
  return parameters;
}

/** The fixed values of a file, with the place of each one for messages. */
export function fixedValues(file: ActionFile): Value[] {
  const out: Value[] = [];
  for (const input of file.form?.inputs ?? []) {
    const hidden = input.adminLocked === true;
    if (input.defaultValue) out.push({ path: input.apiName, value: input.defaultValue, hidden });
    out.push(...bindingValues(input.defaultBinding, input.apiName, hidden));
    for (const option of input.picklistOptions ?? [])
      out.push({ path: `${input.apiName} (option)`, value: option.value, hidden });
  }
  for (const input of file.flow?.inputs ?? [])
    if (input.value) out.push({ path: input.apiName, value: input.value, hidden: false });
  for (const attribute of file.dataStudio?.attributes ?? [])
    for (const step of attribute.steps)
      if (!isLookupStep(step))
        for (const c of step.conditions ?? [])
          out.push({ path: `${attribute.key} (${c.field})`, value: c.value ?? '', hidden: false });
  for (const formula of file.dataStudio?.formulas ?? [])
    for (const match of formula.expression.matchAll(/"([^"]*)"|'([^']*)'/g))
      out.push({ path: formula.key, value: match[1] ?? match[2], hidden: false });
  return out;
}

/** The places with a value that looks like a record Id of the org. A hidden value is not in the result. */
export function idLikePlaces(file: ActionFile, keyPrefixes: Map<string, string>): string[] {
  const places = fixedValues(file).flatMap((v) => {
    const node = { filters: [{ ref: 'f', fields: { FilterFieldAPIName__c: v.path, Value__c: v.value } }] };
    return findIdLikeValues([node as unknown as FileNode], keyPrefixes).map(
      (found) => `${v.path}: ${v.hidden ? 'hidden value' : found.value} (${found.object})`
    );
  });
  return [...new Set(places)];
}
