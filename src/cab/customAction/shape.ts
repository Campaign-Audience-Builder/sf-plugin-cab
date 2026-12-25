/**
 * A small description of a JSON format. One description gives the strict reader, the fixed key order,
 * and the JSON Schema of the format, so the three cannot disagree.
 */
export type Shape =
  | { type: 'string'; min?: number; max?: number; pattern?: string; values?: readonly string[]; about?: string }
  | { type: 'integer'; min: number; max: number; about?: string }
  | { type: 'boolean'; about?: string }
  | { type: 'const'; value: string | number | boolean; about?: string }
  | { type: 'null' }
  | { type: 'nullable'; of: Shape; about?: string }
  | { type: 'list'; of: Shape; min?: number; max?: number; about?: string }
  | { type: 'textMap'; max: number; about?: string }
  | {
      type: 'object';
      required: Record<string, Shape>;
      optional?: Record<string, Shape>;
      order: string[];
      about?: string;
      /** Only for the JSON Schema: a rule between keys. The reader checks this rule itself. */
      rule?: Record<string, unknown>;
    }
  | { type: 'oneOf'; pick: (value: Record<string, unknown>) => number; of: Shape[]; about?: string };

export type JsonObject = Record<string, unknown>;

export function isObject(value: unknown): value is JsonObject {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** Object shape. `order` is the key order in the file. Without it, the required keys come first. */
export function object(
  required: Record<string, Shape>,
  optional: Record<string, Shape> = {},
  order: string[] = [...Object.keys(required), ...Object.keys(optional)],
  about?: string,
  rule?: JsonObject
): Shape {
  return { type: 'object', required, optional, order, about, rule };
}

const key = (path: string, name: string): string =>
  /^[A-Za-z_][A-Za-z0-9_]*$/.test(name) ? (path ? `${path}.${name}` : name) : `${path}[${JSON.stringify(name)}]`;

function checkString(
  shape: Extract<Shape, { type: 'string' }>,
  value: unknown,
  path: string,
  problems: string[]
): void {
  if (typeof value !== 'string') {
    problems.push(`${path}: expected a text.`);
    return;
  }
  // The value can be a hidden default, so no message repeats it.
  if (shape.values && !shape.values.includes(value)) {
    problems.push(`${path}: expected one of ${shape.values.join(', ')}.`);
    return;
  }
  if (shape.min && value.length < shape.min) problems.push(`${path}: the text is empty.`);
  else if (shape.max && value.length > shape.max)
    problems.push(`${path}: the text has ${value.length} characters. The maximum is ${shape.max}.`);
  else if (shape.pattern && !new RegExp(shape.pattern, 'u').test(value))
    problems.push(`${path}: the text does not have the correct format.`);
}

function checkObject(
  shape: Extract<Shape, { type: 'object' }>,
  value: unknown,
  path: string,
  problems: string[]
): void {
  if (!isObject(value)) {
    problems.push(`${path || 'The file'}: expected an object.`);
    return;
  }
  for (const name of Object.keys(value)) {
    const field = Object.hasOwn(shape.required, name)
      ? shape.required[name]
      : Object.hasOwn(shape.optional ?? {}, name)
      ? shape.optional![name]
      : undefined;
    if (field) check(field, value[name], key(path, name), problems);
    else problems.push(`${key(path, name)}: unknown key.`);
  }
  for (const name of Object.keys(shape.required))
    if (!Object.hasOwn(value, name)) problems.push(`${key(path, name)}: this key is missing.`);
}

/** Adds one problem, with the path of the key, for each part of the value that does not fit the shape. */
export function check(shape: Shape, value: unknown, path: string, problems: string[]): void {
  switch (shape.type) {
    case 'string':
      return checkString(shape, value, path, problems);
    case 'integer':
      if (!Number.isInteger(value) || (value as number) < shape.min || (value as number) > shape.max)
        problems.push(`${path}: expected a whole number from ${shape.min} to ${shape.max}.`);
      return;
    case 'boolean':
      if (typeof value !== 'boolean') problems.push(`${path}: expected true or false.`);
      return;
    case 'const':
      if (value !== shape.value) problems.push(`${path}: expected ${JSON.stringify(shape.value)}.`);
      return;
    case 'null':
      if (value !== null) problems.push(`${path}: expected null.`);
      return;
    case 'nullable':
      if (value !== null) check(shape.of, value, path, problems);
      return;
    case 'textMap':
      if (!isObject(value)) problems.push(`${path}: expected an object.`);
      else
        for (const [name, text] of Object.entries(value))
          checkString({ type: 'string', max: shape.max }, text, key(path, name), problems);
      return;
    case 'list':
      if (!Array.isArray(value)) {
        problems.push(`${path}: expected a list.`);
        return;
      }
      if (shape.min && value.length < shape.min) problems.push(`${path}: the list is empty.`);
      if (shape.max && value.length > shape.max) problems.push(`${path}: the list has more than ${shape.max} items.`);
      value.forEach((item, i) => check(shape.of, item, `${path}[${i}]`, problems));
      return;
    case 'object':
      return checkObject(shape, value, path, problems);
    case 'oneOf': {
      if (!isObject(value)) {
        problems.push(`${path || 'The file'}: expected an object.`);
        return;
      }
      const index = shape.pick(value);
      if (index < 0) problems.push(`${key(path, 'kind')}: this kind is not permitted here.`);
      else check(shape.of[index], value, path, problems);
    }
  }
}

/** A copy with the keys in the order of the shape. Keys with no value (undefined) are left out. */
export function inOrder(shape: Shape, value: unknown): unknown {
  if (value === null || value === undefined) return value;
  if (shape.type === 'nullable') return inOrder(shape.of, value);
  if (shape.type === 'list') return (value as unknown[]).map((item) => inOrder(shape.of, item));
  if (shape.type === 'oneOf') return inOrder(shape.of[shape.pick(value as JsonObject)], value);
  if (shape.type === 'textMap')
    return Object.fromEntries(Object.entries(value as JsonObject).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
  if (shape.type !== 'object') return value;
  const out: JsonObject = {};
  for (const name of shape.order) {
    const item = (value as JsonObject)[name];
    if (item !== undefined) out[name] = inOrder(shape.required[name] ?? shape.optional![name], item);
  }
  return out;
}

/** The JSON Schema (draft-07) of a shape. */
export function toJsonSchema(shape: Shape): JsonObject {
  const about = 'about' in shape && shape.about ? { description: shape.about } : {};
  switch (shape.type) {
    case 'string':
      return {
        ...about,
        type: 'string',
        ...(shape.values ? { enum: [...shape.values] } : {}),
        ...(shape.min ? { minLength: shape.min } : {}),
        ...(shape.max ? { maxLength: shape.max } : {}),
        ...(shape.pattern ? { pattern: shape.pattern } : {}),
      };
    case 'integer':
      return { ...about, type: 'integer', minimum: shape.min, maximum: shape.max };
    case 'boolean':
      return { ...about, type: 'boolean' };
    case 'const':
      return { ...about, const: shape.value };
    case 'null':
      return { type: 'null' };
    case 'nullable':
      return { ...about, anyOf: [toJsonSchema(shape.of), { type: 'null' }] };
    case 'textMap':
      return { ...about, type: 'object', additionalProperties: { type: 'string', maxLength: shape.max } };
    case 'list':
      return {
        ...about,
        type: 'array',
        items: toJsonSchema(shape.of),
        ...(shape.min ? { minItems: shape.min } : {}),
        ...(shape.max ? { maxItems: shape.max } : {}),
      };
    case 'object':
      return {
        ...about,
        type: 'object',
        additionalProperties: false,
        required: Object.keys(shape.required),
        properties: Object.fromEntries(
          shape.order.map((name) => [name, toJsonSchema(shape.required[name] ?? shape.optional![name])])
        ),
        ...shape.rule,
      };
    case 'oneOf':
      return { ...about, oneOf: shape.of.map(toJsonSchema) };
  }
}
