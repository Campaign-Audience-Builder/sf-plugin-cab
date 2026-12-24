import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MockTestOrgData, TestContext } from '@salesforce/core/testSetup';
import { stubSfCommandUx } from '@salesforce/sf-plugins-core';
import { expect } from 'chai';
import CustomActionExport from '../../src/commands/cab/custom-action/export.js';
import CustomActionImport from '../../src/commands/cab/custom-action/import.js';
import CustomActionMigrate from '../../src/commands/cab/custom-action/migrate.js';

describe('custom action commands', () => {
  const $$ = new TestContext();
  const testOrg = new MockTestOrgData();
  let dir: string;
  let file: string;

  const failure = async (run: Promise<unknown>): Promise<string> => {
    try {
      await run;
    } catch (error) {
      return (error as Error).message;
    }
    throw new Error('expected an error');
  };

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'cab-command-'));
    file = join(dir, 'a.json');
    stubSfCommandUx($$.SANDBOX);
    await $$.stubAuths(testOrg);
  });

  afterEach(() => {
    $$.restore();
    rmSync(dir, { recursive: true, force: true });
  });

  it('needs a file for an import', async () => {
    expect(await failure(CustomActionImport.run(['-o', testOrg.username]))).to.include('file');
  });

  it('rejects --all together with --name', async () => {
    expect(await failure(CustomActionExport.run(['-o', testOrg.username, '--all', '--name', 'A']))).to.match(
      /--name|--all/
    );
  });

  it('does not accept --file for migrate', async () => {
    writeFileSync(file, '{}');
    const args = ['--source-org', testOrg.username, '-o', testOrg.username, '--all', '--file', file];
    expect(await failure(CustomActionMigrate.run(args))).to.include('--file');
  });

  it('accepts only the known answers for Data Studio items', async () => {
    writeFileSync(file, '{}');
    const args = ['-o', testOrg.username, '--file', file, '--different-data-studio', 'overwrite'];
    expect(await failure(CustomActionImport.run(args))).to.match(/use-target/);
  });

  it('checks the file before it connects to the org', async () => {
    writeFileSync(file, '{"format":"cab-custom-action","schemaVersion":1,"secret":"abc"}');
    const message = await failure(CustomActionImport.run(['-o', testOrg.username, '--file', file]));
    expect(message).to.include('secret: unknown key');
    expect(message).to.not.include('abc');
  });
});
