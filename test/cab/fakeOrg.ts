import type { GraphNode } from '../../src/cab/graph.js';
import { ACTION_OBJECTS, DATA_STUDIO_OBJECTS, readFields } from '../../src/cab/customAction/org.js';
import type { CabOrg } from '../../src/cab/org.js';
import { FieldInfo, ObjectInfo, stripNs } from '../../src/cab/schema.js';

type Row = Record<string, unknown> & { Id: string };
type Described = { name: string; label: string; type: string; relationshipName: string | null; referenceTo: string[] };

const REFERENCES = ['FinalAction__c', 'DataAttribute__c', 'DataAttributeReference__c', 'AudienceFilterObject__c'];
const field = (name: string, label = name, type = 'string'): Described => ({
  name,
  label,
  type,
  relationshipName: null,
  referenceTo: [],
});
const lookup = (name: string, label: string, relationshipName: string, object: string): Described => ({
  ...field(name, label, 'reference'),
  relationshipName,
  referenceTo: [object],
});

const DESCRIBES: Record<string, Described[]> = {
  Contact: [
    field('Id', 'Contact ID', 'id'),
    field('Email', 'Email'),
    lookup('AccountId', 'Account', 'Account', 'Account'),
    lookup('OwnerId', 'Owner', 'Owner', 'User'),
  ],
  Account: [
    field('Id', 'Account ID', 'id'),
    field('Name', 'Account Name'),
    lookup('OwnerId', 'Owner', 'Owner', 'User'),
  ],
  User: [field('Email', 'User Email')],
  Gift__c: [
    lookup('Contact__c', 'Contact', 'Contact__r', 'Contact'),
    field('Amount__c', 'Amount', 'currency'),
    field('Date__c', 'Gift Date', 'date'),
  ],
};

function info(name: string, ns: string): ObjectInfo {
  const fields = readFields(name).map((f): [string, FieldInfo] => [
    f,
    {
      name: f,
      apiName: f.endsWith('__c') ? ns + f : f,
      type: REFERENCES.includes(f) ? 'reference' : 'string',
      createable: true,
      updateable: f !== 'FinalAction__c',
      calculated: false,
      autoNumber: false,
      custom: f.endsWith('__c'),
      referenceTo: [],
    },
  ]);
  return {
    name,
    apiName: ns + name,
    keyPrefix: null,
    createable: true,
    updateable: true,
    deletable: true,
    queryable: true,
    fields: new Map(fields),
  };
}

/** An org in memory: it holds the records of Custom Actions, and applies composite graphs as Salesforce does. */
export class FakeOrg {
  public readonly tables = new Map<string, Map<string, Row>>();
  public readonly graphs: GraphNode[][] = [];
  public classes = ['AllInputs', 'SendToPartner'];
  public deltaClasses = ['SendToPartner'];
  public flows = [
    { ApiName: 'Notify_Contact_Owners', IsActive: true, ProcessType: 'AutoLaunchedFlow', TriggerType: null },
  ];
  public permissions = ['Send_To_Partner'];
  public canManage = true;
  /** Returns an error text to refuse a node. */
  public refuse?: (node: GraphNode) => string | undefined;
  /** Runs before the next graph, for example to change a record. */
  public beforeGraph?: () => void;
  public readonly cab: CabOrg;
  private count = 0;

  public constructor(public readonly ns: 'lb__' | '', changes: Partial<CabOrg> = {}) {
    const objects = [...Object.keys(ACTION_OBJECTS), ...Object.keys(DATA_STUDIO_OBJECTS)];
    this.cab = {
      conn: {
        getApiVersion: () => '62.0',
        query: (soql: string) => Promise.resolve({ records: this.setup(soql) }),
        autoFetchQuery: (soql: string) => Promise.resolve({ records: this.select(soql) }),
        describe: (object: string) => Promise.resolve({ fields: DESCRIBES[object] }),
        request: (request: { body: string }) => Promise.resolve(this.apply(request.body)),
      },
      alias: 'fake',
      username: 'admin@example.com',
      orgId: `00D${ns}`,
      orgName: 'Fake',
      isSandbox: true,
      isScratch: false,
      cabVersion: '1.236.0',
      cabUnpackaged: false,
      schema: { ns, objects: new Map(objects.map((o) => [o, info(o, ns)])) },
      objectNames: new Set(Object.keys(DESCRIBES).map((o) => o.toLowerCase())),
      keyPrefixes: new Map([['003', 'Contact']]),
      ...changes,
    } as unknown as CabOrg;
  }

  public rows(object: string): Row[] {
    return [...(this.tables.get(object)?.values() ?? [])];
  }

  /** Adds a record. The field names have no namespace. */
  public add(object: string, values: Record<string, unknown>): string {
    const table = this.tables.get(object) ?? new Map<string, Row>();
    this.tables.set(object, table);
    const Id = `a0${String(++this.count).padStart(13, '0')}AAA`;
    table.set(Id, { ...values, Id });
    return Id;
  }

  private select(soql: string): Array<Record<string, unknown>> {
    const [, list, object, where] = /^SELECT (.*) FROM (\w+)(?: WHERE (.*))?$/.exec(soql)!;
    const isIn = /^(\w+) IN \((.*)\)$/.exec(where ?? '');
    const values = isIn?.[2].split(', ').map((v) => v.slice(1, -1));
    return this.rows(stripNs(object, this.ns))
      .filter((r) => !isIn || values!.includes(r[stripNs(isIn[1], this.ns)] as string))
      .map((r) => Object.fromEntries(list.split(', ').map((f) => [f, r[stripNs(f, this.ns)] ?? null])));
  }

  private setup(soql: string): Array<Record<string, unknown>> {
    if (soql.includes('FROM ApexTypeImplementor'))
      return this.deltaClasses.map((c) => ({ ClassName: c, ClassNamespacePrefix: null }));
    if (soql.includes('FROM ApexClass')) return this.classes.map((c) => ({ Name: c, NamespacePrefix: null }));
    if (soql.includes('FROM FlowDefinitionView')) return this.flows;
    if (soql.includes('FROM SetupEntityAccess')) return this.canManage ? [{}] : [];
    if (soql.includes('FROM CustomPermission'))
      return this.permissions.map((p) => ({ DeveloperName: p, NamespacePrefix: null }));
    throw new Error(`Unexpected query: ${soql}`);
  }

  private apply(text: string): unknown {
    this.beforeGraph?.();
    const nodes = (JSON.parse(text) as { graphs: Array<{ compositeRequest: GraphNode[] }> }).graphs[0].compositeRequest;
    this.graphs.push(nodes);
    const copy = new Map([...this.tables].map(([o, t]) => [o, new Map([...t].map(([id, r]) => [id, { ...r }]))]));
    const ids = new Map<string, string>();
    const responses = nodes.map((node) => {
      const refused = this.refuse?.(node);
      if (refused)
        return {
          referenceId: node.referenceId,
          httpStatusCode: 400,
          body: [{ errorCode: 'REFUSED', message: refused }],
        };
      this.write(node, ids);
      return { referenceId: node.referenceId, httpStatusCode: 201, body: { id: ids.get(node.referenceId) } };
    });
    const ok = responses.every((r) => r.httpStatusCode < 400);
    if (!ok) {
      this.tables.clear();
      copy.forEach((t, o) => this.tables.set(o, t));
    }
    return { graphs: [{ graphId: 'g1', isSuccessful: ok, graphResponse: { compositeResponse: responses } }] };
  }

  private write(node: GraphNode, ids: Map<string, string>): void {
    const [object, id] = node.url.split('/sobjects/')[1].split('/');
    const name = stripNs(object, this.ns);
    const values = Object.fromEntries(
      Object.entries(node.body ?? {}).map(([k, v]) => {
        if (k.endsWith('__c') && !k.startsWith(this.ns)) throw new Error(`${k} has no namespace.`);
        const linked =
          typeof v === 'string' ? v.replace(/^@\{(\w+)\.id\}$/, (_, r: string) => ids.get(r) ?? 'NO_ID') : v;
        return [stripNs(k, this.ns), linked];
      })
    );
    if (node.method === 'POST') ids.set(node.referenceId, this.add(name, values));
    else if (node.method === 'DELETE') {
      if (!this.tables.get(name)?.delete(id)) throw new Error(`${id} does not exist.`);
    } else Object.assign(this.tables.get(name)!.get(id)!, values);
    if (name === 'FinalAction__c') this.moveHiddenDefaults(id ?? ids.get(node.referenceId)!);
  }

  /** The trigger of CAB: hidden defaults go to their own field, and rows of removed inputs go away. */
  private moveHiddenDefaults(id: string): void {
    const action = this.tables.get('FinalAction__c')!.get(id)!;
    if (!action.InputSchema__c) return;
    const form = JSON.parse(action.InputSchema__c as string) as { inputs: Array<Record<string, unknown>> };
    const locked = JSON.parse((action.LockedDefaults__c as string) ?? '{}') as Record<string, unknown>;
    for (const input of form.inputs.filter((i) => i.adminLocked)) {
      const { defaultValue, defaultBinding } = input;
      if (defaultValue ?? defaultBinding) locked[input.apiName as string] = { defaultValue, defaultBinding };
      delete input.defaultValue;
      delete input.defaultBinding;
    }
    action.InputSchema__c = JSON.stringify(form);
    action.LockedDefaults__c = Object.keys(locked).length ? JSON.stringify(locked) : null;
    const open = form.inputs.filter((i) => !i.adminLocked).map((i) => i.apiName);
    for (const row of this.rows('FinalActionInput__c'))
      if (row.FinalAction__c === id && !row.AudienceScheduleAction__c && row.Value__c !== 'AUDIENCE_RESULTS')
        if (!open.includes(row.InputDeveloperName__c)) this.tables.get('FinalActionInput__c')!.delete(row.Id);
  }
}
