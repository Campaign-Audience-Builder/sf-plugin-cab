export const MAX_LOGIC_LENGTH = 500;
export const MAX_LOGIC_DEPTH = 16;
export const MAX_LOGIC_TOKENS = 128;

/**
 * Checks the custom logic of a visibility rule with the grammar of CAB: condition numbers, AND, OR, NOT, and
 * parentheses. AND and OR cannot be in one group. NOT is always in its own parentheses: "(NOT 1)".
 * Returns the problem, or undefined if the logic is correct.
 */
export function logicProblem(logic: string, conditionCount: number): string | undefined {
  if (logic.length > MAX_LOGIC_LENGTH) return `the logic has more than ${MAX_LOGIC_LENGTH} characters.`;
  const tokens = logic.toUpperCase().match(/[()]|[^\s()]+/g) ?? [];
  if (!tokens.length) return 'the logic is empty.';
  if (tokens.length > MAX_LOGIC_TOKENS) return `the logic has more than ${MAX_LOGIC_TOKENS} parts.`;
  const wrong = tokens.find((t) => !/^(\d+|[()]|AND|OR|NOT)$/.test(t));
  if (wrong) return `"${wrong}" is not permitted. Use numbers, AND, OR, NOT, and parentheses.`;
  const used = new Set(tokens.filter((t) => /^\d+$/.test(t)).map(Number));
  const unknown = [...used].find((n) => n < 1 || n > conditionCount);
  if (unknown !== undefined) return `condition ${unknown} does not exist.`;
  for (let n = 1; n <= conditionCount; n++) if (!used.has(n)) return `the logic does not use condition ${n}.`;

  let position = 0;
  const isNumber = (t: string | undefined): boolean => t !== undefined && /^\d+$/.test(t);
  const fail = (message: string): never => {
    throw new SyntaxError(message);
  };
  const close = (): void => {
    if (tokens[position++] !== ')') fail('a parenthesis is not closed.');
  };
  // "(" was read before this call.
  const parenthesized = (depth: number): void => {
    if (depth > MAX_LOGIC_DEPTH) fail(`the logic has more than ${MAX_LOGIC_DEPTH} levels of parentheses.`);
    if (tokens[position] === 'NOT') {
      position++;
      if (tokens[position] === '(') {
        position++;
        parenthesized(depth + 1);
      } else if (isNumber(tokens[position])) position++;
      else fail('NOT needs a condition number or a group.');
      close();
      return;
    }
    if (!group(depth)) fail('parentheses need two or more conditions, or NOT.');
    close();
  };
  const operand = (depth: number): void => {
    const token = tokens[position++];
    if (token === '(') parenthesized(depth + 1);
    else if (token === 'NOT') fail('put NOT in parentheses, for example (NOT 1).');
    else if (!isNumber(token)) fail('a condition number is missing.');
  };
  // Returns true if the group has an operator.
  function group(depth: number): boolean {
    operand(depth);
    let operator: string | undefined;
    while (tokens[position] === 'AND' || tokens[position] === 'OR') {
      if (operator && operator !== tokens[position]) fail('put AND and OR in different parentheses.');
      operator = tokens[position++];
      operand(depth);
    }
    return operator !== undefined;
  }
  try {
    group(0);
    if (position < tokens.length) fail('the logic has a part that does not belong to it.');
  } catch (error) {
    if (error instanceof SyntaxError) return error.message;
    throw error;
  }
  return undefined;
}
