import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { expect } from 'chai';
import type { ActionFile } from '../../src/cab/customAction/model.js';
import { FILTER_OPERATORS, INPUT_KINDS } from '../../src/cab/customAction/model.js';
import CustomActionExport from '../../src/commands/cab/custom-action/export.js';
import CustomActionImport from '../../src/commands/cab/custom-action/import.js';
import CustomActionList from '../../src/commands/cab/custom-action/list.js';
import CustomActionMigrate from '../../src/commands/cab/custom-action/migrate.js';

const SKILL = join('skills', 'cab-custom-action');
const EXAMPLE = join(SKILL, 'assets', 'example');
const text = (...path: string[]): string => readFileSync(join(SKILL, ...path), 'utf8').replace(/\r\n/g, '\n');
const documents = [
  'SKILL.md',
  ...readdirSync(join(SKILL, 'references'))
    .filter((f) => f.endsWith('.md'))
    .map((f) => `references/${f}`),
];

describe('custom action skill', () => {
  it('has a name that is equal to its folder, and a description', () => {
    const header = /^---\nname: (.+)\ndescription: (.+)\n---\n/.exec(text('SKILL.md'));
    expect(header?.[1]).to.equal('cab-custom-action');
    expect(header?.[2].length).to.be.within(50, 1024);
  });

  for (const document of documents) {
    it(`has only links to files that exist in ${document}`, () => {
      const links = [...text(document).matchAll(/\]\(([^)#]+)\)/g)].map((m) => m[1]).filter((l) => !l.includes('://'));
      const missing = links.filter((l) => !existsSync(join(SKILL, dirname(document), l)));
      expect(missing).to.deep.equal([]);
    });

    it(`shows only commands and flags that the plugin has in ${document}`, () => {
      const commands = {
        list: CustomActionList,
        export: CustomActionExport,
        import: CustomActionImport,
        migrate: CustomActionMigrate,
      };
      for (const [, name, rest] of text(document)
        .replace(/\\\n/g, ' ')
        .matchAll(/sf cab custom-action (\w+)([^\n`]*)/g)) {
        const command = commands[name as keyof typeof commands];
        expect(command, name).to.not.equal(undefined);
        const flags = [...rest.matchAll(/--([\w-]+)/g)].map((m) => m[1]);
        expect([...Object.keys(command.flags), 'json']).to.include.members(flags);
      }
    });
  }

  it('uses only the current Apex names', () => {
    for (const file of [...documents.map((d) => text(d)), text('assets', 'example', 'TagContacts.cls')])
      expect(file).to.not.include('FinalAction');
  });

  it('names each input kind and each filter operator', () => {
    const json = text('references', 'action-json.md');
    for (const word of [...INPUT_KINDS, ...FILTER_OPERATORS]) expect(json).to.include(`\`${word}\``);
  });

  it('has an example class that reads the inputs of its JSON file', () => {
    const file = JSON.parse(text('assets', 'example', 'Tag_Contacts.json')) as ActionFile;
    const code = text('assets', 'example', 'TagContacts.cls');
    const used = [...code.matchAll(/\.get\w+\('(\w+)'\)/g)].map((m) => m[1]);
    expect([...new Set(used)]).to.have.members(file.form!.inputs.map((i) => i.apiName));
    expect(code).to.include(`class ${file.apex!.class} extends lb.CustomActionHandler`);
    expect(code.includes('lb.CustomAction.Delta')).to.equal(file.apex!.changesOnly);
  });

  it('has an example flow with the variables of its JSON file', () => {
    const file = JSON.parse(text('assets', 'example', 'Create_Tasks.json')) as ActionFile;
    const flow = readFileSync(join(EXAMPLE, `${file.flow!.name}.flow-meta.xml`), 'utf8');
    const variables = [...flow.matchAll(/<variables>([\s\S]*?)<\/variables>/g)]
      .map((m) => m[1])
      .filter((v) => v.includes('<isInput>true</isInput>'))
      .map((v) => /<name>(\w+)<\/name>/.exec(v)?.[1]);
    expect(variables).to.have.members(file.flow!.inputs.map((i) => i.apiName));
  });
});
