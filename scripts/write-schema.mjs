#!/usr/bin/env node
// Writes the JSON Schema of a Custom Action file into the skill. The plugin code is the source of the format.
// Run: npm run schema (a unit test fails if the schema in the skill is old)
import { writeFileSync } from 'node:fs';
import { fileJsonSchema } from '../lib/cab/customAction/shapes.js';

const path = new URL('../skills/cab-custom-action/references/custom-action.schema.json', import.meta.url);
writeFileSync(path, JSON.stringify(fileJsonSchema(), null, 2) + '\n');
