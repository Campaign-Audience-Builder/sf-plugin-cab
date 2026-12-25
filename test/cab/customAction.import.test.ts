import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect } from 'chai';
import { fileNameOf, runActionExport } from '../../src/cab/customAction/exportFlow.js';
import { serializeFile } from '../../src/cab/customAction/format.js';
import { ActionImportOptions, ActionImportOutcome, runActionImport } from '../../src/cab/customAction/importFlow.js';
import type { ActionFile, FormInput } from '../../src/cab/customAction/model.js';
import {
  checkFieldAccess,
  checkReadVersion,
  checkWriteVersion,
  ACTION_OBJECTS,
} from '../../src/cab/customAction/org.js';
import { parseActionFile } from '../../src/cab/customAction/readFile.js';
import type { CabOrg } from '../../src/cab/org.js';
import { FakeOrg } from './fakeOrg.js';

const FIXTURES = join('test', 'fixtures', 'custom-action');
const load = (name: string): ActionFile => parseActionFile(readFileSync(join(FIXTURES, `${name}.json`), 'utf8'), name);
const input = (file: ActionFile, name: string): FormInput => file.form!.inputs.find((i) => i.apiName === name)!;

describe('custom action import and export', () => {
  let dir: string;
  let lines: string[];
  const ui = {
    log: (text?: string) => lines.push(text ?? ''),
    warn: (text: string | Error) => {
      lines.push(String(text));
      return text;
    },
    spinner: { start: () => undefined, stop: () => undefined, status: '' },
    confirm: () => Promise.resolve(false),
  } as unknown as Parameters<typeof runActionImport>[0];
  const flags: ActionImportOptions = {
    dryRun: false,
    yes: true,
    available: false,
    failFast: false,
    missingDataStudio: 'create',
    differentDataStudio: 'use-target',
    verbose: false,
    json: true,
  };
  const run = (
    org: FakeOrg,
    files: ActionFile[],
    changes: Partial<ActionImportOptions> = {}
  ): Promise<ActionImportOutcome> =>
    runActionImport(
      ui,
      org.cab,
      files.map((file) => ({ path: join(dir, `${file.apiName}.json`), file })),
      { ...flags, ...changes }
    );
  const exportText = async (org: FakeOrg, name: string): Promise<string> => {
    const outputDir = mkdtempSync(join(dir, 'out-'));
    await runActionExport(ui, org.cab, { names: [name], outputDir, overwrite: false, verbose: false, json: true });
    return readFileSync(join(outputDir, `${name}.json`), 'utf8');
  };
  const failure = async (promise: Promise<unknown>): Promise<Error & { actions?: string[] }> => {
    try {
      await promise;
    } catch (error) {
      return error as Error;
    }
    throw new Error('expected an error');
  };

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'cab-action-'));
    lines = [];
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  for (const ns of ['lb__', ''] as const) {
    for (const name of ['Send_To_Partner', 'Notify_Owners', 'All_Inputs']) {
      it(`stores the golden records of ${name} and exports the same file (namespace "${ns}")`, async () => {
        const org = new FakeOrg(ns);
        const outcome = await run(org, [load(name)]);
        expect(outcome.actions[0]).to.include({ status: 'created' });
        expect(outcome.exitCode).to.equal(0);

        // Ids differ between orgs, so the golden records name each record by its object and its number.
        const records = Object.fromEntries([...org.tables.keys()].sort().map((o) => [o, org.rows(o)]));
        const golden = JSON.parse(readFileSync(join(FIXTURES, 'records', `${name}.json`), 'utf8')) as unknown;
        expect(records).to.deep.equal(golden);

        expect(await exportText(org, name)).to.equal(serializeFile(load(name)));
        const again = await run(org, [load(name)]);
        expect(again.counts.unchanged).to.equal(1);
      });
    }
  }

  it('creates each Data Studio item after the items that it uses, and before the action', async () => {
    const org = new FakeOrg('lb__');
    await run(org, [load('All_Inputs')]);
    const written = org.graphs.map((g) => (g[0].body!.lb__UniqueName__c ?? g[0].body!.lb__ApiName__c) as string);
    expect(written.at(-1)).to.equal('All_Inputs');
    const before = (a: string, b: string): void => {
      expect(written).to.include.members([a, b]);
      expect(written.indexOf(a)).to.be.lessThan(written.indexOf(b));
    };
    before('Account.Main_Contact', 'Account.Gifts_Of_Main_Contact');
    before('Contact.Total', 'Contact.Base');
    before('Contact.Base', 'Contact.Score');
  });

  it('creates an unavailable action, and an available action only with --available', async () => {
    const org = new FakeOrg('');
    await run(org, [load('Notify_Owners')]);
    await run(org, [load('Send_To_Partner')], { available: true });
    expect(org.rows('FinalAction__c').map((a) => a.IsActive__c)).to.deep.equal([false, true]);
  });

  it('updates an action: keeps row Ids, availability, and schedule rows, and masks hidden values', async () => {
    const org = new FakeOrg('lb__');
    await run(org, [load('All_Inputs')], { available: true });
    const id = org.rows('FinalAction__c')[0].Id;
    const schedule = org.add('FinalActionInput__c', {
      FinalAction__c: id,
      InputDeveloperName__c: 'note',
      AudienceScheduleAction__c: 'a0S',
      Value__c: 'x',
    });
    const oldRow = org.rows('FinalActionInput__c').find((r) => r.InputDeveloperName__c === 'urgent')!.Id;
    const file = load('All_Inputs');
    file.form!.inputs = file.form!.inputs.filter((i) => i.apiName !== 'note');
    input(file, 'urgent').label = 'Very urgent';
    input(file, 'partnerCode').defaultValue = 'new-secret-code';
    input(file, 'tags').defaultBinding = undefined;
    lines = [];
    const outcome = await run(org, [file]);

    expect(outcome.counts.updated).to.equal(1);
    const action = org.rows('FinalAction__c')[0];
    expect(action.IsActive__c).to.equal(true);
    expect(JSON.parse(action.LockedDefaults__c as string)).to.have.keys('partnerCode', 'headers');
    const rows = org.rows('FinalActionInput__c');
    expect(rows.find((r) => r.Id === oldRow)?.Label__c).to.equal('Very urgent');
    expect(rows.filter((r) => r.InputDeveloperName__c === 'note').map((r) => r.Id)).to.deep.equal([schedule]);
    const output = lines.join('\n') + JSON.stringify(outcome);
    expect(output).to.include('input partnerCode: hidden value changed');
    expect(output).to.not.match(/new-secret-code|hidden-partner|hidden-source/);

    // The backup restores the action.
    const [backup] = outcome.backupFiles;
    expect(lines.join('\n')).to.include('The backup includes hidden values');
    const restored = await run(org, [parseActionFile(readFileSync(backup, 'utf8'), backup)]);
    expect(restored.counts.updated).to.equal(1);
    expect(await exportText(org, 'All_Inputs')).to.equal(serializeFile(load('All_Inputs')));
  });

  it('keeps the old row for all audience records, and names it', async () => {
    const org = new FakeOrg('');
    await run(org, [load('Send_To_Partner')]);
    const row = org.add('FinalActionInput__c', {
      FinalAction__c: org.rows('FinalAction__c')[0].Id,
      InputDeveloperName__c: 'allRecords',
      IsCollection__c: true,
      Value__c: 'AUDIENCE_RESULTS',
    });
    lines = [];
    expect(await exportText(org, 'Send_To_Partner')).to.not.include('allRecords');
    expect(lines.join('\n')).to.match(/not in the file: allRecords/);
    const outcome = await run(org, [{ ...load('Send_To_Partner'), name: 'New name' }]);
    expect(outcome.counts.updated).to.equal(1);
    expect(org.rows('FinalActionInput__c').map((r) => r.Id)).to.include(row);
  });

  it('keeps the Salesforce record of the target, and does not export it', async () => {
    const org = new FakeOrg('');
    await run(org, [load('All_Inputs')]);
    const action = org.rows('FinalAction__c')[0];
    const form = JSON.parse(action.InputSchema__c as string) as { inputs: FormInput[] };
    form.inputs.find((i) => i.apiName === 'owner')!.defaultValue = '005000000000001AAA';
    action.InputSchema__c = JSON.stringify(form);
    lines = [];
    expect(await exportText(org, 'All_Inputs')).to.equal(serializeFile(load('All_Inputs')));
    expect(lines.join('\n')).to.match(/use a Salesforce record, which is not in the file: owner/);
    await run(org, [{ ...load('All_Inputs'), name: 'New name' }]);
    const row = org.rows('FinalActionInput__c').find((r) => r.InputDeveloperName__c === 'owner');
    expect(row?.Value__c).to.equal('005000000000001AAA');
  });

  it('blocks a new action that needs a Salesforce record', async () => {
    const file = load('Notify_Owners');
    file.flow!.inputs.push({ apiName: 'queue', dataType: 'SObject', objectType: 'User' });
    const outcome = await run(new FakeOrg(''), [file]);
    expect(outcome.actions[0].reason).to.include('Import this file in Setup to choose the record');
    expect(outcome.exitCode).to.equal(1);
  });

  it('names the flag for Data Studio items, and writes nothing without an answer', async () => {
    const org = new FakeOrg('');
    const missing = { missingDataStudio: undefined };
    expect((await failure(run(org, [load('Send_To_Partner')], missing))).message).to.include(
      '--missing-data-studio create'
    );
    expect((await failure(run(org, [load('Send_To_Partner')], { missingDataStudio: 'fail' }))).message).to.include(
      'Contact.Recent_Gifts'
    );
    org.canManage = false;
    expect((await failure(run(org, [load('Send_To_Partner')]))).message).to.include('Manage Data Attributes');
    expect(org.graphs).to.have.length(0);
  });

  it('uses an item with a different name, asks for a different item, and stops for an unfit item', async () => {
    const org = new FakeOrg('');
    await run(org, [load('Send_To_Partner')]);
    const attribute = org.rows('AudienceFilterObject__c').find((r) => r.UniqueName__c === 'Contact.Recent_Gifts')!;
    const count = org.rows('AudienceFilterObject__c').length;
    const next = { ...load('Send_To_Partner'), apiName: 'Second' };
    attribute.Label__c = 'Other name';
    attribute.Description__c = 'Other text';
    const ask = { differentDataStudio: undefined, missingDataStudio: undefined };
    expect((await run(org, [next], { ...ask, dryRun: true })).dataStudio.different).to.deep.equal([]);

    org.rows('QueryFilter__c')[0].ValueLong__c = '99';
    expect((await failure(run(org, [next], ask))).message).to.include('--different-data-studio use-target');
    expect((await run(org, [next])).counts.created).to.equal(1);
    expect(org.rows('AudienceFilterObject__c')).to.have.length(count);
    expect(org.rows('QueryFilter__c')[0].ValueLong__c).to.equal('99');

    attribute.DataAttributeKind__c = 'SingleRecord';
    const unfit = await run(org, [{ ...next, apiName: 'Third' }]);
    expect(unfit.actions[0].reason).to.include(
      'Contact.Recent_Gifts of this org does not fit. It has a different kind'
    );
  });

  it('stops before a write if two files define one item differently', async () => {
    const org = new FakeOrg('');
    const second = { ...load('Send_To_Partner'), apiName: 'Second' };
    second.dataStudio!.formulas[0].expression = '[Total_Gifts]';
    expect((await failure(run(org, [load('Send_To_Partner'), second]))).message).to.include(
      'Contact.Engagement_Score differently'
    );
    second.dataStudio!.formulas[0] = { ...load('Send_To_Partner').dataStudio!.formulas[0], name: 'Other name' };
    expect((await run(org, [load('Send_To_Partner'), second])).counts.created).to.equal(2);
    expect(org.rows('DataFormula__c')).to.have.length(1);
  });

  it('prints the deploy command for a missing class or flow, and never deploys', async () => {
    const org = new FakeOrg('', { isSandbox: false });
    org.classes = [];
    org.flows = [];
    const outcome = await run(org, [load('Send_To_Partner'), load('Notify_Owners')]);
    expect(outcome.actions[0].reason).to.include('sf project deploy start -o fake -m ApexClass:SendToPartner');
    expect(outcome.actions[1].reason).to.include('sf project deploy start -o fake -m Flow:Notify_Contact_Owners');
    expect(outcome.actions[1].reason).to.include('Then activate the flow');
    expect(org.graphs).to.have.length(0);
  });

  it('stops for a wrong changesOnly, a missing field, and a different type', async () => {
    const org = new FakeOrg('');
    org.deltaClasses = [];
    const file = load('Send_To_Partner');
    file.recordFields = ['Shoe_Size__c'];
    const { reason } = (await run(org, [file])).actions[0];
    expect(reason).to.include('does not implement lb.CustomAction.Delta');
    expect(reason).to.include('The field Contact.Shoe_Size__c is not available in this org');
    await run(org, [load('Notify_Owners')]);
    const other = await run(org, [{ ...load('All_Inputs'), apiName: 'Notify_Owners' }]);
    expect(other.actions[0].reason).to.include('cannot change the type');
  });

  it('keeps the first action if the second one fails, masks its hidden value, and gives exit code 68', async () => {
    const org = new FakeOrg('');
    org.refuse = (node) => (node.body?.ApiName__c === 'All_Inputs' ? 'Bad value hidden-partner' : undefined);
    const outcome = await run(org, [load('Notify_Owners'), load('All_Inputs')]);
    expect(outcome.exitCode).to.equal(68);
    expect(outcome.actions[1].reason).to.include('Bad value <hidden value>');
    expect(org.rows('FinalAction__c')).to.have.length(1);
    // The Data Studio items stay. The next import finds them by key.
    org.refuse = undefined;
    const graphs = org.graphs.length;
    expect((await run(org, [load('All_Inputs')])).counts.created).to.equal(1);
    expect(org.graphs).to.have.length(graphs + 1);
  });

  it('stops after the first failure with --fail-fast', async () => {
    const org = new FakeOrg('');
    org.refuse = (): string => 'no';
    const outcome = await run(org, [load('Notify_Owners'), load('All_Inputs')], { failFast: true });
    expect(outcome.actions.map((a) => a.status)).to.deep.equal(['failed', 'notProcessed']);
    expect(outcome.exitCode).to.equal(1);
  });

  it('does not overwrite a change of another person', async () => {
    const org = new FakeOrg('');
    await run(org, [load('Send_To_Partner')]);
    const file = { ...load('Send_To_Partner'), apiName: 'Second' };
    // A new Data Studio item is written first. During this write, another person creates the same action.
    file.dataStudio!.formulas[0].key = 'Contact.New_Score';
    input(file, 'score').defaultBinding = { kind: 'dataFormula', formula: 'Contact.New_Score' };
    org.beforeGraph = (): void => {
      org.beforeGraph = undefined;
      org.add('FinalAction__c', { ApiName__c: 'Second', Name: 'Other' });
    };
    expect((await run(org, [file])).actions[0].reason).to.include('changed after the plan');
  });

  it('changes nothing in a dry run', async () => {
    const org = new FakeOrg('');
    const outcome = await run(org, [load('Send_To_Partner')], {
      dryRun: true,
      missingDataStudio: undefined,
      yes: false,
    });
    expect(outcome.exitCode).to.equal(0);
    expect(outcome.dataStudio.missing).to.include('Contact.Engagement_Score');
    expect(org.graphs).to.have.length(0);
    expect(readdirSync(dir)).to.deep.equal([]);
  });

  it('exports with a warning that names the hidden inputs and not their values', async () => {
    const org = new FakeOrg('');
    const file = load('All_Inputs');
    input(file, 'partnerCode').defaultValue = '003000000000001AAA';
    input(file, 'urgent').inputKind = 'text';
    input(file, 'urgent').defaultValue = '003000000000002AAA';
    await run(org, [file]);
    lines = [];
    await exportText(org, 'All_Inputs');
    const output = lines.join('\n');
    expect(output).to.include("hidden values for these inputs: tags, headers, partnerCode. Don't store passwords");
    expect(output).to.include('partnerCode: hidden value (Contact)');
    expect(output).to.include('urgent: 003000000000002AAA (Contact)');
    expect(output).to.not.include('003000000000001AAA');
  });

  it('skips an action that it cannot export, and tells why', async () => {
    const org = new FakeOrg('');
    const file = JSON.stringify(load('All_Inputs')).replaceAll('Contact.Recent_Gifts', 'Contact.Latest_Gifts');
    await run(org, [load('Send_To_Partner'), JSON.parse(file) as ActionFile]);
    org.add('FinalAction__c', { ApiName__c: 'Old', Name: 'Old', MetadataType__c: 'Apex', MetadataApiName__c: 'Old' });
    const recent = org.rows('AudienceFilterObject__c').find((r) => r.UniqueName__c === 'Contact.Recent_Gifts')!;
    recent.UniqueName__c = null;
    const unknown = org.rows('FinalAction__c').find((r) => r.ApiName__c === 'All_Inputs')!;
    unknown.InputSchema__c = (unknown.InputSchema__c as string).replace('"allowExclude"', '"futureKey"');
    await run(org, [load('Notify_Owners')]);
    const outcome = await runActionExport(ui, org.cab, {
      all: true,
      outputDir: dir,
      overwrite: false,
      verbose: false,
      json: true,
    });
    expect(outcome.actions.map((a) => a.apiName)).to.deep.equal(['Notify_Owners']);
    const reasons: Record<string, string> = Object.fromEntries(
      outcome.skipped.map((s): [string, string] => [s.apiName ?? '', s.reason])
    );
    expect(reasons.Old).to.include('has no saved form');
    expect(reasons.Send_To_Partner).to.equal('Open Recent gifts in Data Studio and save it. Then export again.');
    expect(reasons.All_Inputs).to.include('form.inputs[0].futureKey');
  });

  it('does not replace a file with other content without --overwrite', async () => {
    const org = new FakeOrg('');
    await run(org, [load('Notify_Owners')]);
    const opts = { all: true, outputDir: dir, overwrite: false, verbose: false, json: true };
    await runActionExport(ui, org.cab, opts);
    await runActionExport(ui, org.cab, opts);
    org.rows('FinalAction__c')[0].Name = 'New name';
    expect((await failure(runActionExport(ui, org.cab, opts))).message).to.include('Nothing was written');
    await runActionExport(ui, org.cab, { ...opts, overwrite: true });
    expect(readFileSync(join(dir, 'Notify_Owners.json'), 'utf8')).to.include('New name');
  });

  it('makes a file name only from safe characters', () => {
    expect(fileNameOf('Send_To_Partner')).to.equal('Send_To_Partner.json');
    expect(fileNameOf('../../etc/x:y')).to.equal('______etc_x_y.json');
  });

  describe('checks of the org', () => {
    const version = (cabVersion: string | null, more: Partial<CabOrg> = {}): CabOrg =>
      new FakeOrg('lb__', { cabVersion, ...more }).cab;

    it('writes only to a CAB version whose triggers check the action', () => {
      expect(checkWriteVersion(version('1.235.0'))).to.deep.equal([]);
      expect(checkWriteVersion(version('2.0.0'))).to.deep.equal([]);
      expect(() => checkWriteVersion(version('1.234.9'))).to.throw('This command needs CAB 1.235.0 or newer');
      expect(() => checkWriteVersion(version(null))).to.throw('is not known');
      expect(() => checkWriteVersion(version(null, { cabUnpackaged: true }))).to.throw('is not known');
      expect(checkWriteVersion(version(null, { cabUnpackaged: true, isScratch: true }))).to.have.length(1);
    });

    it('reads from CAB 1.235 and newer', () => {
      expect(() => checkReadVersion(version('1.235.0'))).to.not.throw();
      expect(() => checkReadVersion(version('1.99.0'))).to.throw('needs CAB 1.235.0');
    });

    it('stops with the name of each field that the user cannot read or write', async () => {
      const org = new FakeOrg('');
      const fields = org.cab.schema.objects.get('FinalAction__c')!.fields;
      fields.delete('LockedDefaults__c');
      expect((await failure(exportText(org, 'x'))).message).to.include(
        'FinalAction__c.LockedDefaults__c: no read access'
      );
      expect(existsSync(join(dir, 'x.json'))).to.equal(false);
      fields.get('InputSchema__c')!.updateable = false;
      expect(() => checkFieldAccess(org.cab, ACTION_OBJECTS, 'read')).to.throw(/LockedDefaults/);
      expect(() => checkFieldAccess(org.cab, ACTION_OBJECTS, 'write')).to.throw(
        /FinalAction__c\.InputSchema__c: no edit access/
      );
      expect((await failure(run(org, [load('Notify_Owners')]))).message).to.include('InputSchema__c');
    });
  });
});
