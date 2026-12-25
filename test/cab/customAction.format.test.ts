import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Ajv } from 'ajv';
import { expect } from 'chai';
import { canonicalFile, fileProblems, serializeFile } from '../../src/cab/customAction/format.js';
import { logicProblem } from '../../src/cab/customAction/logic.js';
import type { ActionFile } from '../../src/cab/customAction/model.js';
import { parseActionFile } from '../../src/cab/customAction/readFile.js';
import { fileJsonSchema } from '../../src/cab/customAction/shapes.js';

const FIXTURES = join('test', 'fixtures', 'custom-action');
const SKILL = join('skills', 'cab-custom-action');
const EXAMPLE = join(SKILL, 'assets', 'example');
const jsonFiles = (dir: string): string[] =>
  readdirSync(dir)
    .filter((f) => f.endsWith('.json'))
    .map((f) => join(dir, f));
const golden = jsonFiles(FIXTURES);
const examples = jsonFiles(EXAMPLE);
const read = (path: string): ActionFile => JSON.parse(readFileSync(path, 'utf8')) as ActionFile;
const load = (name: string): ActionFile => read(join(FIXTURES, `${name}.json`));

type Change = (file: ActionFile) => void;
const input = (file: ActionFile, name: string): Record<string, unknown> =>
  file.form!.inputs.find((i) => i.apiName === name) as unknown as Record<string, unknown>;

const badOperator = { conditions: [{ number: 1, field: 'Amount__c', operator: 'Equals', value: '1' }] } as object;

describe('custom action format', () => {
  const schema = JSON.parse(readFileSync(join(SKILL, 'references', 'custom-action.schema.json'), 'utf8')) as object;
  const validate = new Ajv({ allErrors: true, strict: false }).compile(schema);

  it('has a JSON Schema that is equal to the format of the plugin (npm run schema writes it)', () => {
    expect(schema).to.deep.equal(fileJsonSchema());
  });

  for (const path of [...golden, ...examples]) {
    it(`accepts ${path} in the reader and in the JSON Schema`, () => {
      const file = read(path);
      expect(fileProblems(file)).to.deep.equal([]);
      expect(validate(file), JSON.stringify(validate.errors)).to.equal(true);
    });

    it(`keeps ${path} without a change`, () => {
      const file = read(path);
      expect(JSON.stringify(canonicalFile(file))).to.equal(JSON.stringify(file));
      expect(parseActionFile(serializeFile(file), path)).to.deep.equal(file);
    });
  }

  const both: Array<[string, Change, RegExp]> = [
    ['an unknown key', (f) => (input(f, 'subject').color = 'red'), /form\.inputs\[1\]\.color: unknown key/],
    [
      'an unknown key at the top',
      (f) => ((f as unknown as Record<string, unknown>).orgId = '1'),
      /^orgId: unknown key/,
    ],
    ['a missing key', (f) => delete input(f, 'subject').label, /form\.inputs\[1\]\.label: this key is missing/],
    [
      'an operator that CAB does not know',
      (f) => (f.dataStudio!.attributes[0].steps[0] = { ...f.dataStudio!.attributes[0].steps[0], ...badOperator }),
      /conditions\[0\]\.operator: expected one of Equal, /,
    ],
    [
      'a wrong kind of input',
      (f) => (input(f, 'subject').inputKind = 'color'),
      /inputs\[1\]\.inputKind: expected one of/,
    ],
    ['a wrong type', (f) => (input(f, 'subject').required = 'yes'), /inputs\[1\]\.required: expected true or false/],
    ['a limit above 200', (f) => (input(f, 'gifts').recordLimitDefault = 201), /recordLimitDefault: expected a whole/],
    ['apex and flow', (f) => (f.flow = { name: 'A', inputs: [] }), /^apex: a Flow action cannot have this key/],
    ['no form', (f) => delete f.form, /^form: an Apex action needs this key/],
    [
      'more than 20 conditions',
      (f): void => {
        const condition = { inputApiName: 'channel', operator: 'isSet' };
        input(f, 'subject').visibleWhen = { logic: 'any', conditions: Array.from({ length: 21 }, () => condition) };
      },
      /conditions: the list has more than 20 items/,
    ],
    ['a picklist without options', (f) => delete input(f, 'channel').picklistOptions, /needs one option or more/],
    ['a picklist with no option', (f) => (input(f, 'channel').picklistOptions = []), /needs one option or more/],
    [
      'an option without a label',
      (f) => (input(f, 'channel').picklistOptions = [{ label: ' ', value: 'email' }]),
      /picklistOptions\[0\]\.label: the text does not have the correct format/,
    ],
    [
      'an option without a value',
      (f) => (input(f, 'channel').picklistOptions = [{ label: 'Email', value: '' }]),
      /picklistOptions\[0\]\.value: the text is empty/,
    ],
  ];
  for (const [name, change, expected] of both) {
    it(`refuses ${name} in the reader and in the JSON Schema`, () => {
      const file = load('Send_To_Partner');
      change(file);
      expect(fileProblems(file).join('\n')).to.match(expected);
      expect(validate(file)).to.equal(false);
    });
  }

  // The limits of the import in CAB Setup: a file that one side accepts must also work on the other side.
  const parameter = (file: ActionFile): Record<string, unknown> => {
    const step = file.dataStudio!.attributes[0].steps[0] as { conditions: Array<Record<string, unknown>> };
    return step.conditions[0].parameter as Record<string, unknown>;
  };
  const limits: Array<[string, number, (file: ActionFile, text: string) => unknown]> = [
    ['the description', 15_000, (f, text) => (f.description = text)],
    ['the label of an input', 80, (f, text) => (input(f, 'subject').label = text)],
    ['the name of an input', 85, (f, text) => (input(f, 'subject').apiName = text)],
    ['the help text of an input', 32_768, (f, text) => (input(f, 'subject').helpText = text)],
    ['the label of a parameter', 80, (f, text) => (parameter(f).label = text)],
    ['the help text of a parameter', 255, (f, text) => (parameter(f).helpText = text)],
    ['a record field', 90, (f, text) => (f.recordFields = [text])],
  ];
  for (const [name, max, change] of limits) {
    it(`accepts ${max} characters for ${name}, and not more`, () => {
      const file = load('Send_To_Partner');
      change(file, 'a'.repeat(max));
      expect(fileProblems(file)).to.deep.equal([]);
      expect(validate(file)).to.equal(true);
      const tooLong = load('Send_To_Partner');
      change(tooLong, 'a'.repeat(max + 1));
      expect(fileProblems(tooLong).join('\n')).to.include(`The maximum is ${max}.`);
      expect(validate(tooLong)).to.equal(false);
    });
  }

  it('accepts 85 characters for a flow variable, and not more', () => {
    const file = load('Notify_Owners');
    file.flow!.inputs[1].apiName = 'a'.repeat(85);
    expect(fileProblems(file)).to.deep.equal([]);
    file.flow!.inputs[1].apiName = 'a'.repeat(86);
    expect(fileProblems(file).join('\n')).to.include('The maximum is 85.');
    expect(validate(file)).to.equal(false);
  });

  it('accepts the condition number 999, and not a higher number', () => {
    const file = load('Send_To_Partner');
    const step = file.dataStudio!.attributes[0].steps[0] as { conditions: Array<{ number: number }> };
    step.conditions[0].number = 999;
    expect(fileProblems(file)).to.deep.equal([]);
    expect(validate(file)).to.equal(true);
    step.conditions[0].number = 1000;
    expect(fileProblems(file).join('\n')).to.include('expected a whole number from 1 to 999');
    expect(validate(file)).to.equal(false);
  });

  it('accepts a hidden picklist without options, and options that differ only in case', () => {
    const file = load('Send_To_Partner');
    Object.assign(input(file, 'subject'), { inputKind: 'picklist', adminLocked: true, visibleWhen: undefined });
    delete input(file, 'subject').visibleWhen;
    (input(file, 'channel').picklistOptions as unknown[]).push({ label: 'Email 2', value: 'EMAIL' });
    expect(fileProblems(file)).to.deep.equal([]);
    expect(validate(file), JSON.stringify(validate.errors)).to.equal(true);
  });

  const readerOnly: Array<[string, Change, RegExp]> = [
    [
      'two inputs with one name',
      (f) => (input(f, 'subject').apiName = 'CHANNEL'),
      /"CHANNEL" occurs more than one time/,
    ],
    ['a reserved name', (f) => (input(f, 'subject').apiName = 'batch_size'), /uses the name "batch_size" itself/],
    ['an unknown section', (f) => (input(f, 'subject').sectionId = 'x'), /the form has no section "x"/],
    [
      'two options with one value',
      (f) => (input(f, 'channel').picklistOptions as unknown[]).push({ label: 'Again', value: ' email ' }),
      /picklistOptions\[2\]\.value: this value occurs more than one time/,
    ],
    ['a value that is no option', (f) => (input(f, 'channel').defaultValue = 'fax'), /not one of the options/],
    [
      'a rule with an unknown option',
      (f) => (input(f, 'subject').visibleWhen = { inputApiName: 'channel', operator: 'equals', value: 'fax' }),
      /visibleWhen\.value: "channel" has no option/,
    ],
    [
      'a rule on a hidden input',
      (f) => (input(f, 'subject').visibleWhen = { inputApiName: 'gifts', operator: 'isSet' }),
      /"gifts" is a hidden input/,
    ],
    [
      'an item that is not in the file',
      (f) => f.dataStudio!.formulas.pop(),
      /has no formula with the key "Contact.Engagement_Score"/,
    ],
    [
      'a formula with an item that is not in the file',
      (f) => f.dataStudio!.attributes.pop(),
      /has no attribute with the key "Contact.Total_Gifts"/,
    ],
    [
      'a missing parameter value',
      (f) => delete (input(f, 'gifts').defaultBinding as Record<string, unknown>).parameterValues,
      /a value for "minimum" is missing/,
    ],
    [
      'a circle of formulas',
      (f) => (f.dataStudio!.formulas[0].expression = '{Engagement_Score} + 1'),
      /items use each other in a circle/,
    ],
    [
      'a record as a value',
      (f): void => {
        Object.assign(input(f, 'subject'), {
          inputKind: 'sobject',
          sobjectType: 'User',
          defaultValue: '005000000000001',
        });
      },
      /a file cannot hold a Salesforce record/,
    ],
    [
      'a hidden required input without a default',
      (f) => Object.assign(input(f, 'subject'), { adminLocked: true, required: true }),
      /a hidden required input needs a default/,
    ],
  ];
  for (const [name, change, expected] of readerOnly) {
    it(`refuses ${name}`, () => {
      const file = load('Send_To_Partner');
      change(file);
      expect(fileProblems(file).join('\n')).to.match(expected);
    });
  }

  it('does not repeat a value of the file in a problem', () => {
    const file = load('All_Inputs');
    Object.assign(input(file, 'partnerCode'), { inputKind: 'number' });
    expect(fileProblems(file).join('\n'))
      .to.match(/expected a number/)
      .and.not.include('hidden-partner');
  });

  it('tells the user to update the plugin for a newer format', () => {
    const text = JSON.stringify({ ...load('Notify_Owners'), schemaVersion: 2 });
    expect(() => parseActionFile(text, 'x.json')).to.throw(/newer version of the plugin/);
    expect(() => parseActionFile('{"format":"cab-audiences/1"}', 'x.json')).to.throw(/not a Custom Action file/);
  });

  it('gives one canonical form to files with the same meaning', () => {
    const file = load('All_Inputs');
    const items = file.dataStudio!;
    items.attributes.reverse();
    items.formulas.reverse();
    items.attributes.forEach((a) =>
      a.steps.forEach((s) => 'sortDescending' in s && s.sortDescending && delete s.sortDescending)
    );
    delete input(file, 'email').adminLocked;
    delete file.apex!.changesOnly;
    file.description = '';
    expect(serializeFile(file)).to.equal(serializeFile(load('All_Inputs')));
  });
});

describe('visibility logic', () => {
  const nested = (levels: number): string => '('.repeat(levels) + '1 AND 2' + ' AND 2)'.repeat(levels);
  const cases: Array<[string, number, boolean]> = [
    ['1', 1, true],
    ['1 AND (2 OR 3)', 3, true],
    ['(NOT 1) and (NOT (2 OR 3))', 3, true],
    ['1 AND 2 OR 3', 3, false],
    ['1 AND NOT 2', 2, false],
    ['(1) AND 2', 2, false],
    ['((1 AND 2))', 2, false],
    ['1 AND 3', 2, false],
    ['1', 2, false],
    ['1 AND', 1, false],
    ['1 AND 2)', 2, false],
    ['1 XOR 2', 2, false],
    ['', 1, false],
    [nested(16), 2, true],
    [nested(17), 2, false],
    [Array.from({ length: 64 }, () => '1').join(' OR '), 1, true],
    [Array.from({ length: 65 }, () => '1').join(' OR '), 1, false],
    [`1${' '.repeat(500)}`, 1, false],
  ];
  for (const [logic, count, valid] of cases)
    it(`${valid ? 'accepts' : 'refuses'} "${logic.slice(0, 40)}" for ${count}`, () => {
      expect(logicProblem(logic, count) === undefined).to.equal(valid);
    });
});
