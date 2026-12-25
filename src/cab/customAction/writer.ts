import { Messages } from '@salesforce/core';
import { NodeError, runNodes } from '../composite.js';
import { GraphBuilder, GraphPlan, ref } from '../graph.js';
import { Status, translateError } from '../importer.js';
import type { CabOrg } from '../org.js';
import { MAX_GRAPH_NODES } from '../plan.js';
import { Raw, str } from '../read.js';
import { addNs } from '../schema.js';
import { createItemGraph } from './dataStudio.js';
import { ItemRef, refId, sameName } from './dataStudioRules.js';
import { ActionPlan, ImportPlan, itemOf } from './plan.js';
import { fixedValues, loadActionHeaders, loadStoredActions } from './reader.js';
import {
  ActionProblem,
  AUDIENCE_RECORDS,
  audienceRows,
  matchRows,
  NewRecords,
  RowValues,
  StoredAction,
  TargetNames,
  toRecords,
} from './records.js';

Messages.importMessagesDirectoryFromMetaUrl(import.meta.url);
const messages = Messages.loadMessages('@campaign-audience-builder/sf-plugin-cab', 'customActionImport');

export type ActionResult = {
  apiName: string;
  name: string;
  file: string;
  status: Status;
  planned?: ActionPlan['action'];
  reason?: string;
  warnings: string[];
  targetId?: string;
};
export type ItemResult = { key: string; type: ItemRef['type']; status: 'created' | 'failed'; reason?: string };
export type WriteRun = { actions: ActionResult[]; items: ItemResult[] };

export type WriteOptions = {
  available: boolean;
  failFast: boolean;
  verbose: boolean;
  onProgress(done: number, total: number, label: string): void;
  shouldStop(): boolean;
};

/** One graph for one action: the action, its input rows, its record fields, and then the deletes. */
export function buildActionGraph(
  cab: CabOrg,
  apiVersion: string,
  next: NewRecords,
  stored: StoredAction | undefined,
  available: boolean
): GraphPlan {
  const g = new GraphBuilder(cab, apiVersion);
  const label = next.action.Name as string;
  const body = (values: Record<string, unknown>): Record<string, unknown> =>
    Object.fromEntries(Object.entries(values).map(([field, value]) => [addNs(field, cab.schema.ns), value]));
  let parent: string;
  if (stored) {
    parent = stored.action.Id;
    // An update never changes the availability and the key of an action.
    const values = Object.entries(next.action).filter(([field]) => field !== 'ApiName__c');
    g.patch('action', 'FinalAction__c', parent, body(Object.fromEntries(values)), `${label}: action`);
  } else {
    parent = ref('action');
    // The default of IsActive__c is true, so a new action needs an explicit value.
    g.post(
      'action',
      'FinalAction__c',
      body({ ...next.action, IsTemplate__c: true, IsActive__c: available }),
      `${label}: action`
    );
  }

  // CAB passes the audience records in these rows. The file has no key for them.
  const kept = stored ? audienceRows(stored) : [];
  const isKept = (name: unknown): boolean =>
    kept.some((r) => sameName(str(r.InputDeveloperName__c) ?? '', String(name)));
  const rows = matchRows<RowValues>(
    next.inputs.filter((r) => !isKept(r.InputDeveloperName__c)),
    (stored?.inputs ?? []).filter((r) => !kept.includes(r)),
    (r) => r.InputDeveloperName__c,
    'InputDeveloperName__c'
  );
  rows.pairs.forEach(({ item, id }, i) => {
    const what = `${label}: input ${item.InputDeveloperName__c}`;
    if (id) g.patch(`input${i + 1}`, 'FinalActionInput__c', id, body(item), what);
    else g.post(`input${i + 1}`, 'FinalActionInput__c', body({ ...item, FinalAction__c: parent }), what);
  });
  const fields = matchRows(next.recordFields, stored?.recordFields ?? [], (f) => f, 'FieldDeveloperName__c');
  fields.pairs.forEach(({ item, id }, i) => {
    if (!id)
      g.post(
        `field${i + 1}`,
        'FinalActionResultIncludedField__c',
        body({ FieldDeveloperName__c: item, FinalAction__c: parent }),
        `${label}: record field ${item}`
      );
  });
  fields.extra.forEach((r, i) =>
    g.delete(`oldField${i + 1}`, 'FinalActionResultIncludedField__c', r.Id, `${label}: old record field`)
  );
  // For a form, CAB deletes the rows of old inputs itself. A second delete here would fail.
  if (!next.action.InputSchema__c)
    rows.extra.forEach((r, i) => g.delete(`oldInput${i + 1}`, 'FinalActionInput__c', r.Id, `${label}: old input`));
  return g.build();
}

/** All values of an action, to see if a person changed it between the plan and the write. */
function fingerprint(stored: StoredAction | undefined): string {
  if (!stored) return '';
  const sorted = (rows: Raw[]): string[] => rows.map((r) => JSON.stringify(r, Object.keys(r).sort())).sort();
  return JSON.stringify([sorted([stored.action]), sorted(stored.inputs), sorted(stored.recordFields)]);
}

async function readAgain(cab: CabOrg, apiName: string): Promise<StoredAction | undefined> {
  const header = (await loadActionHeaders(cab)).find((h) => sameName(str(h.ApiName__c) ?? '', apiName));
  return header ? (await loadStoredActions(cab, [header]))[0] : undefined;
}

/** Salesforce can repeat a value in an error. A hidden value must not go into the output. */
function mask(action: ActionPlan, text: string): string {
  const values = [action.file, action.current?.file]
    .flatMap((f) => (f ? fixedValues(f) : []))
    .filter((v) => v.hidden && v.value.length > 2)
    .map((v) => v.value)
    .sort((a, b) => b.length - a.length);
  return values.reduce((out, value) => out.split(value).join('<hidden value>'), text);
}

export class ImportWriter {
  private readonly created = new Map<string, string>();
  private readonly failed = new Map<string, string>();
  private readonly items: ItemResult[] = [];
  private readonly cab: CabOrg;

  public constructor(private readonly plan: ImportPlan, private readonly opts: WriteOptions) {
    this.cab = plan.target;
  }

  /** Writes the actions in the order of the files. Each action is one transaction. */
  public async run(): Promise<WriteRun> {
    const actions: ActionResult[] = [];
    const total = this.plan.actions.filter((a) => a.action === 'create' || a.action === 'update').length;
    let done = 0;
    let stopped = false;
    for (const action of this.plan.actions) {
      const base = resultOf(action);
      if (action.action === 'unchanged' || action.action === 'blocked') {
        actions.push(base);
        continue;
      }
      if (stopped || this.opts.shouldStop()) {
        actions.push({ ...base, status: 'notProcessed' });
        continue;
      }
      this.opts.onProgress(++done, total, action.file.name);
      // The writes run in order, because two actions can use the same new Data Studio item.
      // eslint-disable-next-line no-await-in-loop
      const result = await this.writeAction(action, base).catch((error: Error) => {
        if (error instanceof ActionProblem) return { ...base, status: 'failed' as const, reason: error.message };
        // A lost connection can hide the result of a write. The next import reads the org again.
        return { ...base, status: 'failed' as const, reason: mask(action, error.message) };
      });
      actions.push(result);
      if (result.status === 'failed' && this.opts.failFast) stopped = true;
    }
    return { actions, items: this.items };
  }

  private async writeAction(action: ActionPlan, base: ActionResult): Promise<ActionResult> {
    for (const item of action.items) {
      // eslint-disable-next-line no-await-in-loop
      if (!this.idOf(item)) await this.createItem(action, item);
    }
    const now = await readAgain(this.cab, action.file.apiName);
    if (fingerprint(now) !== fingerprint(action.stored)) throw new ActionProblem(messages.getMessage('error.changed'));

    const next = toRecords(action.file, this.names(action), action.index, action.records);
    const graph = buildActionGraph(this.cab, this.cab.conn.getApiVersion(), next, action.stored, this.opts.available);
    if (graph.nodes.length > MAX_GRAPH_NODES)
      throw new ActionProblem(messages.getMessage('error.tooLarge', [MAX_GRAPH_NODES]));
    const result = await runNodes(this.cab.conn, graph.nodes);
    if (!result.ok) throw new ActionProblem(this.translate(action, action.file.name, result.error, graph));
    const targetId = action.stored?.action.Id ?? result.ids.get('action');
    const warnings = [...base.warnings];
    if (action.stored && action.file.form) warnings.push(...(await this.deleteOldRows(action, next)));
    return { ...base, status: action.stored ? 'updated' : 'created', warnings, targetId };
  }

  /** Deletes the rows of removed and hidden inputs that CAB did not delete with the form change. */
  private async deleteOldRows(action: ActionPlan, next: NewRecords): Promise<string[]> {
    const now = await readAgain(this.cab, action.file.apiName);
    const wanted = next.inputs.map((r) => r.InputDeveloperName__c);
    const rows = (now?.inputs ?? []).filter(
      (r) => r.Value__c !== AUDIENCE_RECORDS || r.IsCollection__c !== true || Boolean(str(r.BindingConfig__c))
    );
    const { extra } = matchRows(wanted, rows, (n) => n, 'InputDeveloperName__c');
    if (!extra.length) return [];
    const g = new GraphBuilder(this.cab, this.cab.conn.getApiVersion());
    extra.forEach((r, i) => g.delete(`old${i + 1}`, 'FinalActionInput__c', r.Id, `${action.file.name}: old input`));
    const graph = g.build();
    const result = await runNodes(this.cab.conn, graph.nodes);
    if (result.ok) return [];
    return [messages.getMessage('warning.oldRows', [this.translate(action, action.file.name, result.error, graph)])];
  }

  private async createItem(action: ActionPlan, item: ItemRef): Promise<void> {
    const id = refId(item);
    const earlier = this.failed.get(id);
    if (earlier) throw new ActionProblem(messages.getMessage('error.item', [item.key, earlier]));
    const graph = createItemGraph(
      this.cab,
      this.cab.conn.getApiVersion(),
      itemOf(action.index, item)!,
      action.index,
      (r) => this.idOf(r)
    );
    const result = await runNodes(this.cab.conn, graph.nodes);
    if (result.ok) {
      this.created.set(id, result.ids.get(graph.root)!);
      this.items.push({ key: item.key, type: item.type, status: 'created' });
      return;
    }
    const reason = this.translate(action, item.key, result.error, graph);
    this.failed.set(id, reason);
    this.items.push({ key: item.key, type: item.type, status: 'failed', reason });
    throw new ActionProblem(messages.getMessage('error.item', [item.key, reason]));
  }

  private idOf(item: ItemRef): string | undefined {
    return this.created.get(refId(item)) ?? this.plan.studio.idOf(item);
  }

  private names(action: ActionPlan): TargetNames {
    const find = (type: ItemRef['type'], key: string): { id: string; name: string; kind: string } => {
      const item: ItemRef = { type, key };
      const id = this.idOf(item);
      const definition = this.created.has(refId(item)) ? itemOf(action.index, item) : this.plan.studio.get(item);
      if (!id || !definition) throw new ActionProblem(messages.getMessage('error.noItem', [key]));
      return { id, name: definition.item.name, kind: definition.type === 'attribute' ? definition.item.kind : '' };
    };
    return {
      attribute: (key) => find('attribute', key),
      formula: (key) => find('formula', key),
      fieldLabel: (object, path) => this.plan.fields.label(object, path),
    };
  }

  private translate(action: ActionPlan, label: string, error: NodeError, graph: GraphPlan): string {
    return mask(action, translateError(label, error, graph.info, this.cab.schema.ns, this.opts.verbose));
  }
}

/** The result of an action that the import does not write, or did not write yet. */
export function resultOf(action: ActionPlan): ActionResult {
  return {
    apiName: action.file.apiName,
    name: action.file.name,
    file: action.path,
    status: action.action === 'blocked' || action.action === 'unchanged' ? action.action : 'notProcessed',
    planned: action.action,
    ...(action.problems.length ? { reason: action.problems.join(' ') } : {}),
    warnings: action.warnings,
    ...(action.stored ? { targetId: action.stored.action.Id } : {}),
  };
}
