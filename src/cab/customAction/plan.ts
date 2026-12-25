import { Messages, SfError } from '@salesforce/core';
import { loadExistingClasses, targetClassName } from '../checks.js';
import { CabOrg, isProduction } from '../org.js';
import { Raw, str } from '../read.js';
import { DataStudio, differences, unfitReason } from './dataStudio.js';
import { DataStudioIndex, formReferences, ItemRef, orderItems, refId, sameName } from './dataStudioRules.js';
import { actionType, loadActions, loadReadContext } from './exportFlow.js';
import { actionPaths, anchorUses, attributePaths, TargetFields } from './fields.js';
import type { ActionFile, FormInput } from './model.js';
import { idLikePlaces, loadStoredActions, ReadAction, readAction } from './reader.js';
import { ActionProblem, audienceRows, StoredAction } from './records.js';

Messages.importMessagesDirectoryFromMetaUrl(import.meta.url);
const messages = Messages.loadMessages('@campaign-audience-builder/sf-plugin-cab', 'customActionImport');

export type InputFile = { path: string; file: ActionFile };

export type ActionPlan = {
  path: string;
  file: ActionFile;
  index: DataStudioIndex;
  action: 'create' | 'update' | 'unchanged' | 'blocked';
  /** The parts that an update changes. No text has a hidden value. */
  changes: string[];
  problems: string[];
  warnings: string[];
  stored?: StoredAction;
  current?: ReadAction;
  /** Records of the target that the update keeps: input name to record Id. */
  records: Map<string, string>;
  /** The Data Studio items of the action, each one after the items that it uses. */
  items: ItemRef[];
};

export type ItemPlan = {
  ref: ItemRef;
  status: 'missing' | 'same' | 'different' | 'unfit';
  /** For `different`: the parts that differ. For `unfit`: the reason. */
  detail: string[];
};

export type ImportPlan = {
  target: CabOrg;
  actions: ActionPlan[];
  items: Map<string, ItemPlan>;
  studio: DataStudio;
  fields: TargetFields;
  warnings: string[];
};

/** Stops if two files hold the same action, or the same Data Studio item with different definitions. */
export function checkFilesTogether(files: InputFile[]): void {
  const actions = new Map<string, string>();
  const items = new Map<string, { path: string; item: object }>();
  for (const { path, file } of files) {
    const twin = actions.get(file.apiName.toLowerCase());
    if (twin) throw stop(messages.getMessage('error.sameAction', [file.apiName, twin, path]));
    actions.set(file.apiName.toLowerCase(), path);
    for (const [type, list] of [
      ['attribute', file.dataStudio?.attributes ?? []],
      ['formula', file.dataStudio?.formulas ?? []],
    ] as const)
      for (const item of list) {
        const id = refId({ type, key: item.key });
        const other = items.get(id);
        if (other && differences(other.item as typeof item, item).length)
          throw stop(messages.getMessage('error.conflict', [item.key, other.path, path]));
        items.set(id, other ?? { path, item });
      }
  }
}

export function stop(message: string, actions: string[] = []): SfError {
  return new SfError(message, 'ImportStopped', actions, 1);
}

const short = (value: string | number | undefined): string => {
  const text = value === undefined || value === '' ? '(empty)' : `"${value}"`;
  return text.length > 60 ? `${text.slice(0, 57)}…"` : text;
};

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

function inputChanges(before: FormInput, after: FormInput): string | undefined {
  const parts = [...new Set([...Object.keys(before), ...Object.keys(after)])].filter(
    (k) => !same(before[k as keyof FormInput], after[k as keyof FormInput])
  );
  if (!parts.length) return undefined;
  const isDefault = (p: string): boolean => p === 'defaultValue' || p === 'defaultBinding';
  const names = parts.filter((p) => !isDefault(p));
  if (parts.some(isDefault)) names.push(before.adminLocked || after.adminLocked ? 'hidden value' : 'default');
  return messages.getMessage('change.input', [after.apiName, names.join(', ')]);
}

/** What an update changes, in short lines. Hidden values and long texts are not in the lines. */
export function describeChanges(before: ActionFile, after: ActionFile): string[] {
  const out: string[] = [];
  const scalar = (label: string, a: string | number | undefined, b: string | number | undefined): void => {
    if (!same(a, b)) out.push(`${label}: ${short(a)} → ${short(b)}`);
  };
  scalar('name', before.name, after.name);
  if (before.description !== after.description) out.push('description');
  scalar('success message', before.successMessage, after.successMessage);
  scalar('audience object', before.audienceObject, after.audienceObject);
  scalar('Apex class', before.apex?.class, after.apex?.class);
  scalar('flow', before.flow?.name, after.flow?.name);
  scalar('batch size', before.batchSize, after.batchSize);
  scalar('required permission', before.requiredPermission, after.requiredPermission);
  if (!same(before.recordFields, after.recordFields)) out.push('record fields');
  if (!same(before.form?.sections, after.form?.sections)) out.push('sections');

  type AnyInput = { apiName: string };
  const compare = <T extends AnyInput>(a: T[], b: T[], changed: (x: T, y: T) => string | undefined): void => {
    const old = new Map(a.map((i) => [i.apiName, i]));
    const current = new Set(b.map((i) => i.apiName));
    b.filter((i) => !old.has(i.apiName)).forEach((i) => out.push(messages.getMessage('change.added', [i.apiName])));
    a.filter((i) => !current.has(i.apiName)).forEach((i) =>
      out.push(messages.getMessage('change.removed', [i.apiName]))
    );
    for (const input of b) {
      const line = old.has(input.apiName) ? changed(old.get(input.apiName)!, input) : undefined;
      if (line) out.push(line);
    }
  };
  compare(before.form?.inputs ?? [], after.form?.inputs ?? [], inputChanges);
  compare(before.flow?.inputs ?? [], after.flow?.inputs ?? [], (x, y) =>
    same(x, y) ? undefined : messages.getMessage('change.input', [y.apiName, 'settings'])
  );
  const order = (f: ActionFile): string[] => (f.form?.inputs ?? []).map((i) => i.apiName);
  if (!out.length && !same(order(before), order(after))) out.push('order of the inputs');
  return out;
}

/** The Data Studio items that the action needs in this org. A different item of the target stays as it is. */
function neededItems(action: ActionPlan, studio: DataStudio): ItemRef[] {
  const found = new Map<string, ItemRef>();
  const queue = formReferences(action.file);
  for (let next = queue.pop(); next; next = queue.pop()) {
    if (found.has(refId(next))) continue;
    found.set(refId(next), next);
    const target = studio.get(next);
    const own = itemOf(action.index, next);
    if (!target || !own || !differences(own.item, target.item).length) queue.push(...action.index.referencesOf(next));
  }
  return orderItems([...found.values()], (ref) => action.index.referencesOf(ref)) ?? [];
}

export function itemOf(index: DataStudioIndex, ref: ItemRef): ReturnType<DataStudio['get']> {
  const key = ref.key.toLowerCase();
  if (ref.type === 'attribute') {
    const item = index.attributes.get(key);
    return item && { type: 'attribute', item };
  }
  const item = index.formulas.get(key);
  return item && { type: 'formula', item };
}

function planItem(ref: ItemRef, index: DataStudioIndex, studio: DataStudio, fields: TargetFields): ItemPlan {
  const own = itemOf(index, ref)!;
  const target = studio.get(ref);
  if (!target) return { ref, status: 'missing', detail: [] };
  const detail = differences(own.item, target.item);
  if (!detail.length) return { ref, status: 'same', detail };
  const reason = unfitReason(own, target, index, new DataStudioIndex(studio.closure([ref])), (object, field) =>
    fields.type(object, field)
  );
  return reason ? { ref, status: 'unfit', detail: [reason] } : { ref, status: 'different', detail };
}

type FlowInfo = { ApiName: string; IsActive: boolean; ProcessType: string; TriggerType: string | null };

async function loadFlows(cab: CabOrg, names: string[]): Promise<Map<string, FlowInfo>> {
  if (!names.length) return new Map();
  const result = await cab.conn.query<FlowInfo>(
    'SELECT ApiName, IsActive, ProcessType, TriggerType FROM FlowDefinitionView ' +
      `WHERE ApiName IN (${names.map((n) => `'${n}'`).join(', ')})`
  );
  return new Map(result.records.map((r) => [r.ApiName.toLowerCase(), r]));
}

async function loadPermissions(cab: CabOrg, names: string[]): Promise<Set<string>> {
  if (!names.length) return new Set();
  const plain = names.map((n) => `'${n.split('__').pop()!}'`);
  const result = await cab.conn.query<{ DeveloperName: string; NamespacePrefix: string | null }>(
    `SELECT DeveloperName, NamespacePrefix FROM CustomPermission WHERE DeveloperName IN (${plain.join(', ')})`
  );
  return new Set(
    result.records.map((r) => `${r.NamespacePrefix ? `${r.NamespacePrefix}__` : ''}${r.DeveloperName}`.toLowerCase())
  );
}

type Metadata = { classes: Set<string>; flows: Map<string, FlowInfo>; permissions: Set<string>; delta: Set<string> };

const deployCommand = (cab: CabOrg, type: 'ApexClass' | 'Flow', name: string): string =>
  `sf project deploy start -o ${cab.alias} -m ${type}:${name}`;

/** A missing class or flow, or one that does not fit. The command to deploy it is in the text. */
function metadataProblems(cab: CabOrg, file: ActionFile, metadata: Metadata): string[] {
  if (file.apex) {
    const name = file.apex.class;
    if (!metadata.classes.has(name))
      return [messages.getMessage('problem.class', [name, deployCommand(cab, 'ApexClass', name.split('.').pop()!)])];
    const delta = metadata.delta.has(name.toLowerCase());
    if (delta === (file.apex.changesOnly === true)) return [];
    return [messages.getMessage(delta ? 'problem.delta' : 'problem.noDelta', [name])];
  }
  const { name } = file.flow!;
  const flow = metadata.flows.get(name.toLowerCase());
  if (!flow) {
    const text = messages.getMessage('problem.flow', [name, deployCommand(cab, 'Flow', name)]);
    return [isProduction(cab) ? `${text} ${messages.getMessage('problem.flow.activate')}` : text];
  }
  if (flow.ProcessType !== 'AutoLaunchedFlow' || flow.TriggerType)
    return [messages.getMessage('problem.flowType', [name])];
  return flow.IsActive ? [] : [messages.getMessage('problem.flowInactive', [name])];
}

/** Fills the records of the target that the file does not hold. A record that nobody selected blocks the action. */
function recordProblems(plan: ActionPlan): string[] {
  const inputs = [
    ...(plan.file.form?.inputs ?? [])
      .filter((i) => i.inputKind === 'sobject')
      .map((i) => ({ apiName: i.apiName, object: i.sobjectType, needed: i.adminLocked === true })),
    ...(plan.file.flow?.inputs ?? [])
      .filter((i) => i.dataType === 'SObject' && !i.audienceRecords)
      .map((i) => ({ apiName: i.apiName, object: i.objectType, needed: true })),
  ];
  const before = plan.current?.file;
  const objectBefore = (name: string): string | undefined =>
    before?.form?.inputs.find((i) => i.apiName === name)?.sobjectType ??
    before?.flow?.inputs.find((i) => i.apiName === name)?.objectType;
  const missing: string[] = [];
  for (const input of inputs) {
    const record = plan.current?.recordDefaults.find((r) => r.apiName === input.apiName)?.value;
    if (record && sameName(objectBefore(input.apiName), input.object)) plan.records.set(input.apiName, record);
    else if (input.needed) missing.push(input.apiName);
  }
  return missing.length ? [messages.getMessage('problem.record', [missing.join(', ')])] : [];
}

function objectProblems(plan: ActionPlan, studio: DataStudio, fields: TargetFields): string[] {
  const { file } = plan;
  const objects = [
    file.audienceObject,
    ...(file.form?.inputs ?? []).map((i) => i.sobjectType),
    ...(file.flow?.inputs ?? []).map((i) => i.objectType),
    ...plan.items
      .filter((ref) => !studio.idOf(ref))
      .flatMap((ref) => {
        const own = itemOf(plan.index, ref);
        if (own?.type === 'formula') return [own.item.object];
        return own ? [own.item.startObject, ...own.item.steps.flatMap((s) => ('object' in s ? [s.object] : []))] : [];
      }),
  ].filter((o): o is string => Boolean(o));
  const missing = [...new Set(objects)].filter((o) => !fields.hasObject(o));
  return missing.map((o) => messages.getMessage('problem.object', [o]));
}

async function fieldProblems(plan: ActionPlan, studio: DataStudio, fields: TargetFields): Promise<string[]> {
  const { file, index } = plan;
  const uses = [
    ...actionPaths(file, index),
    ...plan.items.flatMap((ref) => {
      const own = itemOf(index, ref);
      return own?.type === 'attribute' && !studio.idOf(ref) ? attributePaths(own.item, index) : [];
    }),
  ];
  const missing = await fields.load(uses.filter((u) => fields.hasObject(u.object)));
  // The type of an aggregate field is necessary to compare two rollups. A missing field is not a problem here.
  await fields.load(
    plan.items.flatMap((ref) => {
      if (ref.type !== 'attribute') return [];
      const target = studio.get(ref);
      const own = itemOf(index, ref);
      return [
        ...(own?.type === 'attribute' ? attributePaths(own.item, index) : []),
        ...(target?.type === 'attribute'
          ? attributePaths(target.item, new DataStudioIndex(studio.closure([ref])))
          : []),
      ].filter((u) => fields.hasObject(u.object));
    })
  );
  const out = missing.map((u) => messages.getMessage('problem.field', [`${u.object}.${u.path}`]));
  for (const anchor of anchorUses(file)) {
    if (missing.some((u) => u.anchor && u.path === anchor.path)) continue;
    const end = anchor.path ? fields.anchorEnd(file.audienceObject, anchor.path) : file.audienceObject;
    if (end && !sameName(end, anchor.startObject))
      out.push(messages.getMessage('problem.startObject', [anchor.startObject, end]));
  }
  return [...new Set(out)];
}

const comparable = (file: ActionFile): string => {
  const rest: ActionFile = { ...file, dataStudio: undefined };
  const inputs = rest.flow && [...rest.flow.inputs].sort((a, b) => (a.apiName < b.apiName ? -1 : 1));
  return JSON.stringify(rest.flow ? { ...rest, flow: { ...rest.flow, inputs } } : rest);
};

function readCurrent(plan: ActionPlan, studio: DataStudio, delta: Set<string>): void {
  const { stored, file } = plan;
  if (!stored) return;
  const type = actionType(stored.action);
  if ((type === 'Flow') !== Boolean(file.flow)) {
    plan.problems.push(messages.getMessage('problem.type', [type, file.flow ? 'Flow' : 'Apex']));
    return;
  }
  try {
    plan.current = readAction(stored, studio, delta);
  } catch (error) {
    if (!(error instanceof ActionProblem)) throw error;
    // Without the current definition, there is no backup, so the plugin does not write.
    plan.problems.push(messages.getMessage('problem.current', [error.message]));
  }
}

export async function buildImportPlan(cab: CabOrg, files: InputFile[]): Promise<ImportPlan> {
  checkFilesTogether(files);
  const headers = await loadActions(cab);
  const byName = new Map<string, Raw>(headers.map((h) => [(str(h.ApiName__c) ?? '').toLowerCase(), h]));
  const matched = files.flatMap(({ file }) => byName.get(file.apiName.toLowerCase()) ?? []);
  const classes = files.flatMap(({ file }) => (file.apex ? [targetClassName(file.apex.class, cab.schema.ns)] : []));
  const flows = files.flatMap(({ file }) => (file.flow ? [file.flow.name] : []));
  const permissions = files.flatMap(({ file }) => (file.requiredPermission ? [file.requiredPermission] : []));
  const [stored, context, existingClasses, existingFlows, existingPermissions] = await Promise.all([
    loadStoredActions(cab, matched),
    loadReadContext(cab, classes.length > 0),
    loadExistingClasses(cab, classes),
    loadFlows(cab, flows),
    loadPermissions(cab, permissions),
  ]);
  const { studio, delta } = context;
  const metadata: Metadata = {
    classes: existingClasses,
    flows: existingFlows,
    permissions: existingPermissions,
    delta,
  };
  const fields = new TargetFields(cab);
  const plan: ImportPlan = { target: cab, actions: [], items: new Map(), studio, fields, warnings: [] };
  for (const { path, file: given } of files) {
    const file: ActionFile = given.apex
      ? { ...given, apex: { ...given.apex, class: targetClassName(given.apex.class, cab.schema.ns) } }
      : given;
    const action: ActionPlan = {
      path,
      file,
      index: new DataStudioIndex(file.dataStudio),
      action: 'create',
      changes: [],
      problems: [],
      warnings: [],
      stored: stored.find((s) => sameName(str(s.action.ApiName__c) ?? '', file.apiName)),
      records: new Map(),
      items: [],
    };
    plan.actions.push(action);
    // The describe calls of one action help the next one, so the actions run in order.
    // eslint-disable-next-line no-await-in-loop
    await planAction(plan, action, metadata);
  }
  return plan;
}

async function planAction(plan: ImportPlan, action: ActionPlan, metadata: Metadata): Promise<void> {
  const { target: cab, studio, fields } = plan;
  const { file } = action;
  readCurrent(action, studio, metadata.delta);
  if (action.current) {
    if (comparable(action.current.file) === comparable(file)) action.action = 'unchanged';
    else {
      action.action = 'update';
      action.changes = describeChanges(action.current.file, file);
    }
  }
  if (action.action === 'unchanged') return;

  try {
    action.items = neededItems(action, studio);
    action.problems.push(
      ...metadataProblems(cab, file, metadata),
      ...recordProblems(action),
      ...objectProblems(action, studio, fields),
      ...(await fieldProblems(action, studio, fields))
    );
    for (const ref of action.items) {
      const item = plan.items.get(refId(ref)) ?? planItem(ref, action.index, studio, fields);
      if (item.status === 'unfit')
        action.problems.push(messages.getMessage('problem.unfit', [ref.key, item.detail[0]]));
      plan.items.set(refId(ref), item);
    }
  } catch (error) {
    if (!(error instanceof ActionProblem)) throw error;
    action.problems.push(error.message);
  }

  if (file.requiredPermission && !metadata.permissions.has(file.requiredPermission.toLowerCase()))
    action.warnings.push(messages.getMessage('warning.permission', [file.requiredPermission]));
  if (action.records.size)
    action.warnings.push(messages.getMessage('warning.keptRecords', [[...action.records.keys()].join(', ')]));
  const rows = action.stored ? audienceRows(action.stored).map((r) => str(r.InputDeveloperName__c) ?? '') : [];
  if (rows.length) action.warnings.push(messages.getMessage('warning.audienceRows', [rows.join(', ')]));
  const ids = idLikePlaces(file, cab.keyPrefixes);
  if (ids.length) action.warnings.push(messages.getMessage('warning.ids', [ids.slice(0, 10).join('; ')]));
  if (action.problems.length) action.action = 'blocked';
}

/** The items that the actions of the plan still need. A blocked or unchanged action needs nothing. */
export function openItems(plan: ImportPlan, status: ItemPlan['status']): ItemPlan[] {
  const used = new Set(
    plan.actions
      .filter((a) => a.action === 'create' || a.action === 'update')
      .flatMap((a) => a.items.map((ref) => refId(ref)))
  );
  return [...plan.items.values()].filter((i) => i.status === status && used.has(refId(i.ref)));
}
